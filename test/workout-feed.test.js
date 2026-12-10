import { test } from "node:test";
import assert from "node:assert/strict";
import { handleWorkoutHistory } from "../src/ingest.js";
import { validateHistoryDays } from "../src/lib/validate.js";
import { sha256Hex } from "../src/lib/token.js";
import { d1 } from "./d1.js";

// #125: GET /ingest/workouts, the app's 기록 screen. Read-only, ingest token, this user's rows only.
async function seed(db, id) {
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES (?, 'google', ?, 'x', 'x')").run(id, `sub-${id}`);
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, ?, 'x')").run(await sha256Hex(`tok-${id}`), id);
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES (?, 'sensitive_health', 'v', 'x')").run(id);
}
const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
const addWorkout = (db, u, id, startDaysAgo, over = {}) =>
  db.s.prepare("INSERT INTO workouts (user_id, external_id, type, start_at, end_at, distance_km, energy_kcal, source_app, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'x')")
    .run(u, id, over.type ?? "running", ago(startDaysAgo), ago(startDaysAgo - 0.02), over.distance_km ?? null, over.energy_kcal ?? null, over.source_app ?? null);
const addSet = (db, u, date, exercise) =>
  db.s.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at) VALUES (?, ?, ?, 60, 8, 3, 'x')").run(u, date, exercise);
const get = (db, query = "", token = "tok-u1", method = "GET") =>
  handleWorkoutHistory(new Request(`https://x/ingest/workouts${query}`, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} }), { DB: db });
const seoul = (daysAgo) => new Date(Date.now() + 9 * 3600000 - daysAgo * 86400000).toISOString().slice(0, 10);

test("validateHistoryDays: 1..84, default 84", () => {
  assert.deepEqual(validateHistoryDays(null), { ok: true, value: 84 });
  assert.deepEqual(validateHistoryDays("7"), { ok: true, value: 7 });
  for (const bad of ["0", "85", "1.5", "abc", "", "-3"]) assert.deepEqual(validateHistoryDays(bad), { ok: false, error: "invalid_days" }, bad);
});

test("401 without or with a wrong token, 405 for POST, 400 for a bad days", async () => {
  const db = d1();
  await seed(db, "u1");
  assert.equal((await get(db, "", null)).status, 401);
  assert.equal((await get(db, "", "nope")).status, 401);
  assert.equal((await get(db, "", "tok-u1", "POST")).status, 405);
  const bad = await get(db, "?days=85");
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "invalid_days");
});

test("this user's workouts in the window, newest first; sets by date; nobody else's", async () => {
  const db = d1();
  await seed(db, "u1");
  await seed(db, "u2");
  addWorkout(db, "u1", "old", 3, { distance_km: 5, energy_kcal: 300, source_app: "Nike Run Club" });
  addWorkout(db, "u1", "new", 1, { type: "strength_training" });
  addWorkout(db, "u1", "too-old", 90);
  addWorkout(db, "u2", "other", 1);
  addSet(db, "u1", seoul(1), "스쿼트");
  addSet(db, "u1", seoul(100), "벤치프레스");
  addSet(db, "u2", seoul(1), "데드리프트");
  const res = await get(db);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.workouts.map((w) => w.id), ["new", "old"]);
  assert.deepEqual(Object.keys(body.workouts[1]).sort(), ["distance_km", "end_at", "energy_kcal", "hr", "id", "source_app", "start_at", "type"]);
  assert.equal(body.workouts[1].source_app, "Nike Run Club");
  assert.deepEqual(body.sets, [{ date: seoul(1), exercise: "스쿼트", weight_kg: 60, reps: 8, sets: 3 }]);
  const week = await (await get(db, "?days=2")).json();
  assert.deepEqual(week.workouts.map((w) => w.id), ["new"]);
});

test("caps at 500 workouts", async () => {
  const db = d1();
  await seed(db, "u1");
  for (let i = 0; i < 505; i++) addWorkout(db, "u1", `w${i}`, 1 + i / 1000);
  const body = await (await get(db)).json();
  assert.equal(body.workouts.length, 500);
  assert.equal(body.workouts[0].id, "w0");
});

test("sets: newest date first, same date in the order logged, capped at 1000 (review)", async () => {
  const db = d1();
  await seed(db, "u1");
  addSet(db, "u1", seoul(2), "a");
  addSet(db, "u1", seoul(1), "b");
  addSet(db, "u1", seoul(1), "c");
  assert.deepEqual((await (await get(db)).json()).sets.map((x) => x.exercise), ["b", "c", "a"]);
  for (let i = 0; i < 1000; i++) addSet(db, "u1", seoul(3), `s${i}`);
  assert.equal((await (await get(db)).json()).sets.length, 1000);
});
