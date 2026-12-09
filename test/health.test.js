import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { handleIngest } from "../src/ingest.js";
import { sha256Hex } from "../src/lib/token.js";

// In-memory ingest_tokens + health_daily, matched on the SQL each code path sends.
function memDb() {
  const tokens = [], health = [];
  return {
    tokens, health,
    batch: async (stmts) => { for (const st of stmts) await st.run(); },
    prepare(sql) {
      return { bind: (...a) => ({
        first: async () => { const t = tokens.find((x) => x.token_hash === a[0] && !x.revoked_at); return t ? { ...t, health_ok: 1 } : null; }, // every account here gave the health consent
        all: async () => ({ results: health.filter((h) => h.user_id === a[0] && h.date >= a[1]).sort((x, y) => x.date.localeCompare(y.date))
          .map(({ user_id, ...rest }) => rest) }),
        run: async () => {
          if (/^UPDATE ingest_tokens/.test(sql)) tokens.filter((t) => t.user_id === a[1] && !t.revoked_at).forEach((t) => { t.revoked_at = a[0]; });
          else if (/^INSERT INTO ingest_tokens/.test(sql)) tokens.push({ token_hash: a[0], user_id: a[1], created_at: a[2], revoked_at: null });
          else if (/^UPDATE users SET last_active_at/.test(sql)) { /* activity touch: not modeled here */ }
          else if (/^INSERT INTO health_daily/.test(sql)) health.push({ user_id: a[0], date: a[1], weight_kg: a[3], steps: a[4], sleep_hours: a[5] });
          else throw new Error(`unexpected sql: ${sql}`);
          return { meta: { changes: 1 } };
        },
      }) };
    },
  };
}
const rpc = (method, params) =>
  new Request("https://trainer.example/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ctx = (db, userId = "u1", scopes = ["mcp:read", "mcp:write"]) => ({ env: { DB: db }, userId, scopes, healthConsent: true });
const call = async (name, args, c) => (await (await handleMcp(rpc("tools/call", { name, arguments: args }), c)).json()).result;
const link = async (db, userId = "u1") => JSON.parse((await call("link_health", {}, ctx(db, userId))).content[0].text);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const yesterday = daysAgo(1), today = daysAgo(0);
const ingest = (db, token, body = { date: yesterday, steps: 8000 }) =>
  handleIngest(new Request("https://trainer.example/ingest/health", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), { DB: db });

test("link_health: issued token works on /ingest/health, endpoint uses request origin", async () => {
  const db = memDb();
  const r = await link(db);
  assert.match(r.token, /^[0-9a-f]{48}$/);
  assert.equal(r.endpoint, "https://trainer.example/ingest/health");
  assert.equal((await ingest(db, r.token)).status, 200);
});
test("link_health: reissue revokes the previous token", async () => {
  const db = memDb();
  const old = await link(db);
  const fresh = await link(db);
  assert.equal((await ingest(db, old.token)).status, 401);
  assert.equal((await ingest(db, fresh.token)).status, 200);
  assert.equal(db.tokens.filter((t) => t.user_id === "u1" && !t.revoked_at).length, 1);
});
test("link_health: only the hash is stored, never the raw token", async () => {
  const db = memDb();
  const r = await link(db);
  assert.equal(db.tokens.length, 1);
  assert.equal(db.tokens[0].token_hash, await sha256Hex(r.token));
  assert.ok(!JSON.stringify(db.tokens).includes(r.token));
});
test("link_health: reissue doesn't touch another user's token", async () => {
  const db = memDb();
  const other = await link(db, "u2");
  await link(db, "u1");
  assert.equal((await ingest(db, other.token)).status, 200);
});
// #47: app users (Android Health Connect / iPhone app) got only iPhone Shortcut steps.
test("link_health: the response itself says which steps to give (clients may hold an old tool description)", async () => {
  const db = memDb();
  const r = await link(db);
  const keys = Object.keys(r);
  assert.deepEqual(keys.slice(0, 2), ["token", "instructions"]);
  assert.match(r.instructions, /Android.*app_steps/s);
  assert.match(r.instructions, /iPhone.*shortcut_steps/s); // the iPhone app isn't released yet (#21)
  assert.match(r.instructions, /endpoint.*method.*headers/s); // shortcut_steps refer to them
  assert.match(r.instructions, /development build.*app_steps/s); // the owner's own iPhone app build (#19)
  for (const key of r.instructions.match(/\b[a-z]+_[a-z_]+\b|\b(endpoint|method|headers)\b/g)) assert.ok(key in r, `instructions names ${key}`);
  assert.ok(keys.indexOf("app_steps") < keys.indexOf("shortcut_steps"));
});
test("link_health: app steps use the app's own button labels and setup hints", async () => {
  const r = await link(memDb());
  const steps = r.app_steps.join(" ");
  const app = readFileSync(new URL("../app/App.js", import.meta.url), "utf8");
  for (const label of steps.match(/"[^"]+"/g)) assert.ok(app.includes(label.slice(1, -1)), `${label} is a label in app/App.js`);
  assert.match(r.app_steps[0], /already has a token.*"이 기기에서 토큰 지우기"/); // the paste box only shows with no token
  assert.match(steps, /Samsung Health/);
  assert.match(steps, /Health Connect.*Play Store/s);
  for (const st of r.app_steps.filter((x) => /Health Connect|Samsung Health/.test(x))) assert.match(st, /^Android/, st); // iPhone dev builds get app_steps too
  assert.match(r.devices_note, /same token/i);
  assert.match(r.devices_note, /any previous token/i); // also true for a first-time user
});
test("link_health: the Shortcut uses an app-open trigger, not a time of day", async () => {
  const r = await link(memDb());
  assert.match(r.shortcut_steps[0], /App.*is Opened/);
  assert.doesNotMatch(r.shortcut_steps[0], /> Time of Day/);
  assert.match(r.shortcut_steps[0], /protects Health data while/);
});
test("link_health: the Shortcut must send weight_date with weight_kg (review #54)", async () => {
  const r = await link(memDb());
  const st = r.shortcut_steps.find((x) => /Weight/.test(x));
  assert.match(st, /always send its date as weight_date/);
  assert.doesNotMatch(st, /optional; also send/);
});
test("link_health needs mcp:write", async () => {
  const db = memDb();
  const r = await call("link_health", {}, ctx(db, "u1", ["mcp:read"]));
  assert.match(r.content[0].text, /insufficient_scope/);
  assert.equal(db.tokens.length, 0);
});
test("get_health_history: my rows only, oldest first", async () => {
  const db = memDb();
  const mine = await link(db, "u1");
  const theirs = await link(db, "u2");
  await ingest(db, mine.token, { date: today, steps: 9000 });
  await ingest(db, mine.token, { date: yesterday, sleep_hours: 7 });
  await ingest(db, theirs.token, { date: yesterday, steps: 1 });
  const r = await call("get_health_history", { days: 30 }, ctx(db, "u1", ["mcp:read"]));
  const rows = JSON.parse(r.content[0].text);
  assert.deepEqual(rows.map((x) => x.date), [yesterday, today]);
  assert.ok(rows.every((x) => x.steps !== 1));
});
test("tools/list: link_health and get_health_history annotations", async () => {
  const list = await (await handleMcp(rpc("tools/list", {}), ctx(memDb()))).json();
  const by = Object.fromEntries(list.result.tools.map((t) => [t.name, t]));
  assert.equal(by.link_health.annotations.readOnlyHint, false);
  assert.equal(by.link_health.annotations.destructiveHint, false);
  assert.equal(by.get_health_history.annotations.readOnlyHint, true);
});
