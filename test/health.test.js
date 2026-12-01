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
        first: async () => tokens.find((t) => t.token_hash === a[0] && !t.revoked_at) ?? null,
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
const ctx = (db, userId = "u1", scopes = ["mcp:read", "mcp:write"]) => ({ env: { DB: db }, userId, scopes });
const call = async (name, args, c) => (await (await handleMcp(rpc("tools/call", { name, arguments: args }), c)).json()).result;
const link = async (db, userId = "u1") => JSON.parse((await call("link_health", {}, ctx(db, userId))).content[0].text);
const ingest = (db, token, body = { date: "2099-01-01", steps: 8000 }) =>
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
  await ingest(db, mine.token, { date: "2099-01-02", steps: 9000 });
  await ingest(db, mine.token, { date: "2099-01-01", sleep_hours: 7 });
  await ingest(db, theirs.token, { date: "2099-01-01", steps: 1 });
  const r = await call("get_health_history", { days: 30 }, ctx(db, "u1", ["mcp:read"]));
  const rows = JSON.parse(r.content[0].text);
  assert.deepEqual(rows.map((x) => x.date), ["2099-01-01", "2099-01-02"]);
  assert.ok(rows.every((x) => x.steps !== 1));
});
test("tools/list: link_health and get_health_history annotations", async () => {
  const list = await (await handleMcp(rpc("tools/list", {}), ctx(memDb()))).json();
  const by = Object.fromEntries(list.result.tools.map((t) => [t.name, t]));
  assert.equal(by.link_health.annotations.readOnlyHint, false);
  assert.equal(by.link_health.annotations.destructiveHint, false);
  assert.equal(by.get_health_history.annotations.readOnlyHint, true);
});
