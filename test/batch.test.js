import { test } from "node:test";
import assert from "node:assert/strict";
import { handleIngest } from "../src/ingest.js";
import { MAX_DAYS, MAX_WORKOUTS } from "../src/lib/validate.js";
import { sha256Hex } from "../src/lib/token.js";
import { d1 } from "./d1.js";

async function setup() {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES ('u1', 'google', 's', 'x', 'x')").run();
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, 'u1', 'x')").run(await sha256Hex("tok"));
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES (?, 'sensitive_health', 'v', 'x')").run("u1");
  return db;
}
const post = (db, body, raw) =>
  handleIngest(new Request("https://x/ingest/health", { method: "POST", headers: { Authorization: "Bearer tok" }, body: raw ?? JSON.stringify(body) }), { DB: db });
const count = (db, t) => db.s.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
const day = (i, over = {}) => ({ date: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), steps: 5000 + i, sleep_hours: 7, ...over });
const workout = (i) => {
  const start = Date.UTC(2025, 0, 1, 7) + i * 86400000;
  return { external_id: `HK-${String(i).padStart(6, "0")}-AAAAAAAA-BBBB-CCCC`, type: "running", start_at: new Date(start).toISOString(),
    end_at: new Date(start + 1800000).toISOString(), distance_km: 5.123, energy_kcal: 312.5, source_app: "Nike Run Club" };
};

test("days[] + workouts[] in one request are all saved", async () => {
  const db = await setup();
  const res = await post(db, { days: [day(0), day(1), day(2)], workouts: [workout(0), workout(1)] });
  assert.equal(res.status, 200);
  assert.equal(count(db, "health_daily"), 3);
  assert.equal(count(db, "workouts"), 2);
});

test("the single-day form still works", async () => {
  const db = await setup();
  assert.equal((await post(db, { date: "2026-12-01", steps: 1 })).status, 200);
  assert.equal(count(db, "health_daily"), 1);
});

test("a full batch (MAX_DAYS days + MAX_WORKOUTS workouts) fits the body limit and is saved", async () => {
  const db = await setup();
  const res = await post(db, { days: Array.from({ length: MAX_DAYS }, (_, i) => day(i)), workouts: Array.from({ length: MAX_WORKOUTS }, (_, i) => workout(i)) });
  assert.equal(res.status, 200);
  assert.equal(count(db, "health_daily"), MAX_DAYS);
  assert.equal(count(db, "workouts"), MAX_WORKOUTS);
});

test("over the item caps is rejected", async () => {
  const db = await setup();
  assert.equal((await (await post(db, { days: Array.from({ length: MAX_DAYS + 1 }, (_, i) => day(i)) })).json()).error, "invalid_days");
  assert.equal((await (await post(db, { workouts: Array.from({ length: MAX_WORKOUTS + 1 }, (_, i) => workout(i)) })).json()).error, "invalid_workouts");
  for (const days of ["x", []]) assert.equal((await (await post(db, { days })).json()).error, "invalid_days");
  assert.equal(count(db, "health_daily") + count(db, "workouts"), 0);
});

test("one bad day rejects the whole request, nothing saved", async () => {
  const db = await setup();
  const res = await post(db, { days: [day(0), day(1, { steps: -1 })], workouts: [workout(0)] });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_steps");
  assert.equal(count(db, "health_daily") + count(db, "workouts"), 0);
});

test("days[] and a top-level date can't be mixed", async () => {
  const db = await setup();
  assert.equal((await (await post(db, { date: "2026-12-01", steps: 1, days: [day(0)] })).json()).error, "invalid_days");
});

test("413 over the body limit", async () => {
  const db = await setup();
  const res = await post(db, null, JSON.stringify({ date: "2026-12-01", steps: 1, pad: "x".repeat(70000) }));
  assert.equal(res.status, 413);
});

test("a full batch costs at most 3 D1 calls (free plan: 50 per request; a batch counts as one)", async () => {
  const db = await setup();
  let calls = 0;
  const counted = {
    prepare: (sql) => ({ bind: (...a) => {
      const st = db.prepare(sql).bind(...a);
      return { ...st, run: () => (calls++, st.run()), first: () => (calls++, st.first()), all: () => (calls++, st.all()) };
    } }),
    batch: (stmts) => (calls++, db.batch(stmts)),
  };
  const res = await post(counted, { days: Array.from({ length: MAX_DAYS }, (_, i) => day(i)), workouts: Array.from({ length: MAX_WORKOUTS }, (_, i) => workout(i)) });
  assert.equal(res.status, 200);
  assert.ok(calls <= 3, `${calls} calls`);
});
