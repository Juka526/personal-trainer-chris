import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleMcp } from "../src/mcp/server.js";
import { handleIngest } from "../src/ingest.js";
import { upsertUser } from "../src/auth/users.js";
import { consentPage, TERMS_VERSION } from "../src/auth/consent-page.js";
import { createHash } from "node:crypto";
import { touchActive, runRetention } from "../src/lib/account.js";
import { sha256Hex } from "../src/lib/token.js";
import { d1 } from "./d1.js";

const count = (db, table, userId) => db.s.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(userId).n;
const userRow = (db, id) => db.s.prepare("SELECT * FROM users WHERE id = ?").get(id);

function seedUser(db, id, lastActive) {
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES (?, 'google', ?, ?, ?)").run(id, `sub-${id}`, "2020-01-01T00:00:00.000Z", lastActive);
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES (?, 'service_terms', 'v', 'x')").run(id);
  db.s.prepare("INSERT INTO health_daily (user_id, date, steps, received_at) VALUES (?, '2026-01-01', 1, 'x')").run(id);
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES (?, '2026-01-01', 80, 'chat_text', 'x')").run(id);
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, ?, 'x')").run(`h-${id}`, id);
  db.s.prepare("INSERT INTO profiles (user_id, sex, birth_year, height_cm, updated_at) VALUES (?, 'male', 2000, 175, 'x')").run(id);
  db.s.prepare("INSERT INTO inquiries (user_id, category, message, created_at) VALUES (?, 'bug', 'm', 'x')").run(id);
  db.s.prepare("INSERT INTO workouts (user_id, external_id, type, start_at, end_at, received_at) VALUES (?, 'w', 'running', 'x', 'x', 'x')").run(id);
  db.s.prepare("INSERT INTO workout_heart_rate (user_id, external_id, bucket_sec, bpm, received_at) VALUES (?, 'w', 15, '[120]', 'x')").run(id);
  db.s.prepare("INSERT INTO plans (user_id, kind, content, created_at) VALUES (?, 'workout', 'p', 'x')").run(id);
  db.s.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at) VALUES (?, '2026-01-01', 'b', 60, 10, 3, 'x')").run(id);
  db.s.prepare("INSERT INTO usage_events (user_id, tool_name, created_at) VALUES (?, 'get_profile', 'x')").run(id);
  db.s.prepare("INSERT INTO routines (user_id, content, created_at) VALUES (?, '{}', 'x')").run(id);
  db.s.prepare("INSERT INTO meal_logs (user_id, date, meal_type, food_name, amount, unit, kcal, source, source_url, created_at) VALUES (?, '2026-01-01', 'lunch', 'm', 100, 'g', 100, 'web', 'https://e.x', 'x')").run(id);
  db.s.prepare("INSERT INTO watch_workouts (user_id, target, date, title, workout, created_at) VALUES (?, 'apple_watch', '2026-01-01', 't', '{}', 'x')").run(id);
}
const TABLES = ["consents", "health_daily", "body_measurements", "ingest_tokens", "profiles", "inquiries", "workouts", "plans", "strength_sets", "usage_events", "meal_logs", "watch_workouts", "routines", "workout_heart_rate"];
const gone = (db, id) => !userRow(db, id) && TABLES.every((t) => count(db, t, id) === 0);
// usage_events gains a row per tool call (the delete_my_data attempt itself), so >= 1 there.
const intact = (db, id) => !!userRow(db, id) && TABLES.every((t) => (t === "usage_events" ? count(db, t, id) >= 1 : count(db, t, id) === 1));

// Grants listed one per page. The list doesn't shrink on revoke (KV list is eventually consistent).
function fakeOauth(grants, purgeResults = [{ done: true }]) {
  const revoked = [], purgeCalls = [];
  return {
    revoked, purgeCalls,
    async listUserGrants(userId, { cursor } = {}) {
      const mine = grants.filter((g) => g.userId === userId);
      const i = Number(cursor ?? 0);
      return { items: mine.slice(i, i + 1), cursor: i + 1 < mine.length ? String(i + 1) : undefined };
    },
    async revokeGrant(id, userId) { revoked.push(`${userId}/${id}`); },
    async purgeExpiredData(opts) { purgeCalls.push(opts); return purgeResults.shift() ?? { done: true }; },
  };
}
const fakeKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };

const rpc = (body) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) });
const deleteMyData = async (env, userId, args = { confirm: true }) =>
  (await (await handleMcp(rpc({ method: "tools/call", params: { name: "delete_my_data", arguments: args } }), { env, userId, scopes: ["mcp:read", "mcp:write"] })).json()).result;

test("migration backfills last_active_at from created_at", () => {
  const s = new DatabaseSync(":memory:");
  const files = readdirSync("migrations").sort();
  s.exec(readFileSync(`migrations/${files[0]}`, "utf8"));
  s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's', '2026-01-05T00:00:00.000Z')").run();
  for (const f of files.slice(1)) s.exec(readFileSync(`migrations/${f}`, "utf8"));
  assert.equal(s.prepare("SELECT last_active_at FROM users WHERE id = 'u1'").get().last_active_at, "2026-01-05T00:00:00.000Z");
});

test("delete_my_data revokes every OAuth grant of this user and deletes all their rows", async () => {
  const db = d1();
  seedUser(db, "u1", "2026-12-01T00:00:00.000Z");
  seedUser(db, "u2", "2026-12-01T00:00:00.000Z");
  const oauth = fakeOauth([{ id: "g1", userId: "u1" }, { id: "g2", userId: "u1" }, { id: "g3", userId: "u2" }]);
  const r = await deleteMyData({ DB: db, OAUTH_PROVIDER: oauth }, "u1");
  assert.equal(r.isError, undefined);
  assert.deepEqual(oauth.revoked.sort(), ["u1/g1", "u1/g2"]);
  assert.ok(gone(db, "u1"));
  assert.ok(intact(db, "u2"));
});

test("delete_my_data without confirm=true: nothing revoked or deleted", async () => {
  const db = d1();
  seedUser(db, "u1", "2026-12-01T00:00:00.000Z");
  const oauth = fakeOauth([{ id: "g1", userId: "u1" }]);
  assert.equal((await deleteMyData({ DB: db, OAUTH_PROVIDER: oauth }, "u1", {})).isError, true);
  assert.deepEqual(oauth.revoked, []);
  assert.ok(intact(db, "u1"));
});

test("retention: deletes only accounts inactive for more than 12 months, with their grants", async () => {
  const db = d1();
  seedUser(db, "exact", "2025-12-02T00:00:00.000Z"); // exactly 12 months: kept
  seedUser(db, "old", "2025-12-01T23:59:59.999Z"); // 12 months + 1 ms: deleted
  seedUser(db, "recent", "2026-11-30T00:00:00.000Z");
  const oauth = fakeOauth([{ id: "g1", userId: "old" }, { id: "g2", userId: "exact" }]);
  const r = await runRetention({ DB: db, OAUTH_KV: fakeKv() }, oauth, new Date("2026-12-02T00:00:00.000Z"));
  assert.equal(r.deletedUsers, 1);
  assert.ok(gone(db, "old"));
  assert.ok(intact(db, "exact"));
  assert.ok(intact(db, "recent"));
  assert.deepEqual(oauth.revoked, ["old/g1"]);
});

test("retention: removes ingest tokens revoked more than 30 days ago only", async () => {
  const db = d1();
  seedUser(db, "u1", "2026-12-01T00:00:00.000Z");
  const ins = db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at, revoked_at) VALUES (?, 'u1', 'x', ?)");
  ins.run("stale", "2026-11-01T23:59:59.999Z");
  ins.run("edge", "2026-11-02T00:00:00.000Z");
  const r = await runRetention({ DB: db, OAUTH_KV: fakeKv() }, fakeOauth([]), new Date("2026-12-02T00:00:00.000Z"));
  assert.equal(r.deletedTokens, 1);
  const left = db.s.prepare("SELECT token_hash FROM ingest_tokens ORDER BY token_hash").all().map((x) => x.token_hash);
  assert.deepEqual(left, ["edge", "h-u1"]);
});

test("retention: KV purge resumes from the saved cursor and clears it when done", async () => {
  const kv = fakeKv();
  const oauth = fakeOauth([], [{ done: false, cursor: "c1" }, { done: true }]);
  await runRetention({ DB: d1(), OAUTH_KV: kv }, oauth, new Date());
  assert.equal(oauth.purgeCalls[0].cursor, undefined);
  assert.equal([...kv.m.values()][0], "c1");
  await runRetention({ DB: d1(), OAUTH_KV: kv }, oauth, new Date());
  assert.equal(oauth.purgeCalls[1].cursor, "c1");
  assert.equal(kv.m.size, 0);
});

test("touchActive writes at most once per UTC day", async () => {
  const db = d1();
  seedUser(db, "u1", "2026-12-01T23:00:00.000Z");
  await touchActive(db, "u1", new Date("2026-12-02T00:10:00.000Z"));
  assert.equal(userRow(db, "u1").last_active_at, "2026-12-02T00:10:00.000Z");
  await touchActive(db, "u1", new Date("2026-12-02T23:59:00.000Z"));
  assert.equal(userRow(db, "u1").last_active_at, "2026-12-02T00:10:00.000Z");
  db.s.prepare("UPDATE users SET last_active_at = NULL").run();
  await touchActive(db, "u1", new Date("2026-12-03T00:00:00.000Z"));
  assert.equal(userRow(db, "u1").last_active_at, "2026-12-03T00:00:00.000Z");
});

test("ingest with a valid token counts as activity", async () => {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES ('u1', 'google', 's', 'x', '2020-01-01T00:00:00.000Z')").run();
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, 'u1', 'x')").run(await sha256Hex("tok"));
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES ('u1', 'sensitive_health', 'v', 'x')").run();
  const res = await handleIngest(new Request("https://x/ingest/health", { method: "POST", headers: { Authorization: "Bearer tok" }, body: JSON.stringify({ date: "2026-12-01", steps: 1 }) }), { DB: db });
  assert.equal(res.status, 200);
  assert.ok(userRow(db, "u1").last_active_at > "2026-01-01");
});

test("new user starts with last_active_at set", async () => {
  const db = d1();
  const id = await upsertUser(db, "google", "s1");
  assert.ok(userRow(db, id).last_active_at);
});

test("consent page states the 12-month inactivity deletion", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /마지막 사용 후 12개월/);
});

test("consent page lists the saved profile (sex, birth year, height)", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /성별·출생연도·키/);
});

test("consent page lists saved plans as stored data", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /운동·식단 플랜/);
});

test("consent page lists strength set records as stored data (#30)", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /근력 운동 세트 기록/);
});

test("consent page lists feature usage records as stored data (#52)", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /기능 사용 기록\(어떤 기능을 언제 썼는지, 입력 내용은 제외\)/);
});

test("consent page lists meal records as stored data (#53)", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /채팅으로 기록한 식사/);
});

test("consent page lists workout records as stored data", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /운동 기록/);
});

test("consent page lists sent inquiries as stored data", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /보낸 문의 내용/);
});

// Consent text and TERMS_VERSION move together: a text change without a version bump fails here.
// On a deliberate change, bump TERMS_VERSION and set the new hash.
test("consent text is pinned to TERMS_VERSION", () => {
  const html = consentPage({ scope: ["mcp:read", "mcp:write"], clientName: "c", redirectHost: "h" }, "hd");
  const hash = createHash("sha256").update(html).digest("hex").slice(0, 16);
  assert.deepEqual({ version: TERMS_VERSION, hash }, { version: "2026-12-10-heart-rate", hash: "d9f81e6b9d0d69b4" });
});
