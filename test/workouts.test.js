import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { handleIngest } from "../src/ingest.js";
import { validateWorkout, MAX_WORKOUTS } from "../src/lib/validate.js";
import { sha256Hex } from "../src/lib/token.js";
import { d1 } from "./d1.js";

async function seed(db, id) {
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES (?, 'google', ?, 'x', 'x')").run(id, `sub-${id}`);
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, ?, 'x')").run(await sha256Hex(`tok-${id}`), id);
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES (?, 'sensitive_health', 'v', 'x')").run(id);
}
const ingest = (db, userId, body) =>
  handleIngest(new Request("https://x/ingest/health", { method: "POST", headers: { Authorization: `Bearer tok-${userId}` }, body: JSON.stringify(body) }), { DB: db });
const rows = (db, userId) => db.s.prepare("SELECT * FROM workouts WHERE user_id = ? ORDER BY start_at").all(userId);
const recent = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();
const run = (over = {}) => ({ external_id: "HK-1", type: "running", start_at: recent(60), end_at: recent(30), distance_km: 5.2, energy_kcal: 320, source_app: "Nike Run Club", ...over });
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const history = async (db, userId, args = {}) =>
  JSON.parse((await (await handleMcp(rpc("tools/call", { name: "run_feature", arguments: { name: "get_workout_history", arguments: args } }), { env: { DB: db }, userId, scopes: ["mcp:read"], healthConsent: true })).json()).result.content[0].text);

test("ingest: workouts only (no daily metrics) are saved", async () => {
  const db = d1();
  await seed(db, "u1");
  const res = await ingest(db, "u1", { workouts: [run()] });
  assert.equal(res.status, 200);
  assert.equal(rows(db, "u1").length, 1);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM health_daily").get().n, 0);
});

test("ingest: daily metrics and workouts in one request", async () => {
  const db = d1();
  await seed(db, "u1");
  assert.equal((await ingest(db, "u1", { date: "2026-12-01", steps: 9000, workouts: [run()] })).status, 200);
  assert.equal(rows(db, "u1").length, 1);
  assert.equal(db.s.prepare("SELECT steps FROM health_daily WHERE user_id = 'u1'").get().steps, 9000);
});

test("ingest: same external_id twice leaves one row, updated", async () => {
  const db = d1();
  await seed(db, "u1");
  await ingest(db, "u1", { workouts: [run()] });
  await ingest(db, "u1", { workouts: [run({ distance_km: 5.5 })] });
  const r = rows(db, "u1");
  assert.equal(r.length, 1);
  assert.equal(r[0].distance_km, 5.5);
});

// #114 review: automatic syncs resend the same workouts every run; one whose totals failed to aggregate that time
// must not wipe the saved ones (closes #91).
test("ingest: a resend without distance or calories keeps the saved ones", async () => {
  const db = d1();
  await seed(db, "u1");
  await ingest(db, "u1", { workouts: [run({ distance_km: 5, energy_kcal: 300 })] });
  const { distance_km, energy_kcal, ...bare } = run();
  await ingest(db, "u1", { workouts: [bare] });
  const r = rows(db, "u1");
  assert.deepEqual([r[0].distance_km, r[0].energy_kcal], [5, 300]);
  await ingest(db, "u1", { workouts: [run({ distance_km: 6 })] }); // a real new value still replaces it
  assert.equal(rows(db, "u1")[0].distance_km, 6);
});

test("ingest: the same external_id from two users is two rows", async () => {
  const db = d1();
  await seed(db, "u1");
  await seed(db, "u2");
  await ingest(db, "u1", { workouts: [run()] });
  await ingest(db, "u2", { workouts: [run()] });
  assert.equal(rows(db, "u1").length, 1);
  assert.equal(rows(db, "u2").length, 1);
});

test("ingest: one bad workout rejects the whole request, nothing saved", async () => {
  const db = d1();
  await seed(db, "u1");
  const res = await ingest(db, "u1", { date: "2026-12-01", steps: 1, workouts: [run(), run({ external_id: "HK-2", energy_kcal: -5 })] });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_energy_kcal");
  assert.equal(rows(db, "u1").length, 0);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM health_daily").get().n, 0);
});

test("ingest: workouts must be a non-empty array within MAX_WORKOUTS", async () => {
  const db = d1();
  await seed(db, "u1");
  for (const workouts of ["x", [], Array.from({ length: MAX_WORKOUTS + 1 }, (_, i) => run({ external_id: `HK-${i}` }))]) {
    const res = await ingest(db, "u1", { workouts });
    assert.equal((await res.json()).error, "invalid_workouts");
  }
});

test("validateWorkout: field errors are invalid_<field>", () => {
  const bad = {
    external_id: [undefined, "", "x".repeat(101)],
    type: [undefined, "", "x".repeat(51)],
    start_at: [undefined, "yesterday"],
    end_at: [undefined, "nope", recent(90)], // before start_at
    distance_km: [-1, 1001],
    energy_kcal: [-1, 20001],
    source_app: ["", "x".repeat(61)],
  };
  for (const [field, values] of Object.entries(bad)) {
    for (const v of values) assert.equal(validateWorkout(run({ [field]: v })).error, `invalid_${field}`, `${field}=${v}`);
  }
  assert.equal(validateWorkout(null).error, "invalid_workouts");
});

test("validateWorkout: times with an offset are stored as UTC", () => {
  const v = validateWorkout(run({ start_at: "2026-12-01T07:00:00+09:00", end_at: "2026-12-01T07:30:00+09:00" }));
  assert.equal(v.value.start_at, "2026-11-30T22:00:00.000Z");
  assert.equal(v.value.end_at, "2026-11-30T22:30:00.000Z");
});

test("get_workout_history: my workouts only, oldest first, with duration", async () => {
  const db = d1();
  await seed(db, "u1");
  await seed(db, "u2");
  await ingest(db, "u1", { workouts: [run({ external_id: "b", start_at: recent(60), end_at: recent(30) }), run({ external_id: "a", start_at: recent(200), end_at: recent(155) })] });
  await ingest(db, "u2", { workouts: [run({ external_id: "theirs", type: "yoga" })] });
  const r = await history(db, "u1");
  assert.deepEqual(r.map((w) => w.duration_min), [45, 30]);
  assert.ok(r.every((w) => w.type === "running"));
  assert.ok(r.every((w) => !("user_id" in w)));
});

test("get_workout_history: days limits the window", async () => {
  const db = d1();
  await seed(db, "u1");
  await ingest(db, "u1", { workouts: [run({ external_id: "old", start_at: recent(60 * 24 * 10), end_at: recent(60 * 24 * 10 - 30) }), run()] });
  assert.equal((await history(db, "u1", { days: 7 })).length, 1);
  assert.equal((await history(db, "u1", { days: 30 })).length, 2);
});

test("get_workout_history is a read-only feature: in list_features, not in tools/list", async () => {
  const c = { env: { DB: d1() }, userId: "u1", scopes: ["mcp:read"], healthConsent: true };
  const tools = (await (await handleMcp(rpc("tools/list", {}), c)).json()).result.tools;
  assert.ok(!tools.some((t) => t.name === "get_workout_history"));
  const feats = JSON.parse((await (await handleMcp(rpc("tools/call", { name: "list_features", arguments: {} }), c)).json()).result.content[0].text);
  const f = (feats.features ?? feats).find((x) => x.name === "get_workout_history");
  assert.ok(f);
  assert.equal(f.readOnly ?? f.read_only ?? f.annotations?.readOnlyHint, true);
});
