import { test } from "node:test";
import assert from "node:assert/strict";
import { hrMaxFromBirthYear, hrStats, HR_ZONES } from "../src/lib/heart.js";
import { validateWorkoutHr, validateHrId, HR_LIMITS } from "../src/lib/validate.js";
import { handleWorkoutHr, handleWorkoutHistory } from "../src/ingest.js";
import { sha256Hex } from "../src/lib/token.js";
import { recordConsents, HEART_RATE_CONSENT_VERSIONS } from "../src/auth/consents.js";
import { TERMS_VERSION, consentPage } from "../src/auth/consent-page.js";
import { d1 } from "./d1.js";

// #125 stage 2: heart rate during workouts, zones by % of estimated max HR (208 - 0.7 x age, Tanaka).

test("hrMaxFromBirthYear: Tanaka from the profile's birth year, null without one", () => {
  const now = new Date("2026-12-09T00:00:00Z");
  assert.equal(hrMaxFromBirthYear(1996, now), 187); // age 30: 208 - 21
  assert.equal(hrMaxFromBirthYear(null, now), null);
  assert.equal(hrMaxFromBirthYear(2030, now), null);
});

test("hrStats: average and max over buckets that have a value; zone seconds by % of max", () => {
  assert.deepEqual(HR_ZONES, [0.5, 0.6, 0.7, 0.8, 0.9]);
  // max 200: zone edges 100, 120, 140, 160, 180
  const s = hrStats([90, 100, 119, null, 120, 140, 160, 180, 199], 15, 200);
  assert.equal(s.avg, 139);
  assert.equal(s.max, 199);
  assert.deepEqual(s.zones, [15, 30, 15, 15, 15, 30]); // [below 50%, z1..z5]; a null bucket counts nowhere
  assert.equal(hrStats([150], 15, null).zones, null);
  assert.equal(hrStats([null], 15, 200), null);
});

test("validateWorkoutHr: 1..20 workouts, bucket 15..900 s, 1..600 values of 25..250 or null, one value at least", () => {
  const ok = { external_id: "w1", bucket_sec: 15, bpm: [120, null, 130] };
  assert.equal(validateWorkoutHr({ workouts: [ok] }).ok, true);
  assert.equal(HR_LIMITS.workouts, 20);
  const bad = (w, error) => assert.deepEqual(validateWorkoutHr({ workouts: [{ ...ok, ...w }] }), { ok: false, error }, JSON.stringify(w));
  bad({ external_id: "" }, "invalid_external_id");
  bad({ bucket_sec: 10 }, "invalid_bucket_sec");
  bad({ bucket_sec: 15.5 }, "invalid_bucket_sec");
  bad({ bpm: [] }, "invalid_bpm");
  bad({ bpm: [null] }, "invalid_bpm");
  bad({ bpm: [251] }, "invalid_bpm");
  bad({ bpm: [120.5] }, "invalid_bpm");
  bad({ bpm: Array(601).fill(100) }, "invalid_bpm");
  assert.deepEqual(validateWorkoutHr({ workouts: Array(21).fill(ok) }), { ok: false, error: "invalid_workouts" });
  assert.deepEqual(validateWorkoutHr({}), { ok: false, error: "invalid_workouts" });
});

async function seed(db, id, birthYear) {
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES (?, 'google', ?, 'x', 'x')").run(id, `sub-${id}`);
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, ?, 'x')").run(await sha256Hex(`tok-${id}`), id);
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES (?, 'sensitive_health', '2026-12-10-heart-rate', 'x')").run(id);
  if (birthYear) db.s.prepare("INSERT INTO profiles (user_id, birth_year, updated_at) VALUES (?, ?, 'x')").run(id, birthYear);
}
const start = new Date(Date.now() - 86400000).toISOString();
const addWorkout = (db, u, id) =>
  db.s.prepare("INSERT INTO workouts (user_id, external_id, type, start_at, end_at, received_at) VALUES (?, ?, 'running', ?, ?, 'x')")
    .run(u, id, start, new Date(Date.parse(start) + 1800000).toISOString());
const post = (db, body, user = "u1") =>
  handleWorkoutHr(new Request("https://x/ingest/workout-hr", { method: "POST", headers: { Authorization: `Bearer tok-${user}` }, body: JSON.stringify(body) }), { DB: db });
const get = (db, q, user = "u1") =>
  handleWorkoutHr(new Request(`https://x/ingest/workout-hr${q}`, { headers: { Authorization: `Bearer tok-${user}` } }), { DB: db });

test("POST saves heart rate only for this user's known workouts and says which", async () => {
  const db = d1();
  await seed(db, "u1");
  await seed(db, "u2");
  addWorkout(db, "u1", "w1");
  addWorkout(db, "u2", "w2");
  const res = await post(db, { workouts: [
    { external_id: "w1", bucket_sec: 15, bpm: [120, 130] },
    { external_id: "w2", bucket_sec: 15, bpm: [100] }, // someone else's workout
    { external_id: "nope", bucket_sec: 15, bpm: [100] }, // not synced yet
  ] });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, saved: ["w1"] });
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM workout_heart_rate").get().n, 1);
  // resend replaces
  await post(db, { workouts: [{ external_id: "w1", bucket_sec: 30, bpm: [140] }] });
  assert.deepEqual({ ...db.s.prepare("SELECT bucket_sec, bpm FROM workout_heart_rate WHERE user_id = 'u1'").get() }, { bucket_sec: 30, bpm: "[140]" });
});

test("auth, method and validation errors", async () => {
  const db = d1();
  await seed(db, "u1");
  const anon = await handleWorkoutHr(new Request("https://x/ingest/workout-hr", { method: "POST", body: "{}" }), { DB: db });
  assert.equal(anon.status, 401);
  assert.equal((await handleWorkoutHr(new Request("https://x/ingest/workout-hr", { method: "PUT", headers: { Authorization: "Bearer tok-u1" } }), { DB: db })).status, 405);
  const bad = await post(db, { workouts: [] });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "invalid_workouts");
  const big = await handleWorkoutHr(new Request("https://x/ingest/workout-hr", { method: "POST", headers: { Authorization: "Bearer tok-u1" }, body: "x".repeat(70000) }), { DB: db });
  assert.equal(big.status, 413);
});

test("GET ?id= returns one workout's samples for the graph; 404 for another user's or unknown", async () => {
  const db = d1();
  await seed(db, "u1");
  await seed(db, "u2");
  addWorkout(db, "u1", "w1");
  await post(db, { workouts: [{ external_id: "w1", bucket_sec: 15, bpm: [120, null, 130] }] });
  const res = await get(db, "?id=w1");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: "w1", start_at: start, bucket_sec: 15, bpm: [120, null, 130] });
  assert.equal((await get(db, "?id=w1", "u2")).status, 404);
  assert.equal((await get(db, "")).status, 400);
  assert.equal((await get(db, `?id=${"x".repeat(101)}`)).status, 400);
});

test("the workout feed carries hr stats per workout and the max HR it used", async () => {
  const db = d1();
  await seed(db, "u1", 1996);
  addWorkout(db, "u1", "w1");
  addWorkout(db, "u1", "w0");
  await post(db, { workouts: [{ external_id: "w1", bucket_sec: 15, bpm: [100, 150, 180] }] });
  const body = await (await handleWorkoutHistory(new Request("https://x/ingest/workouts", { headers: { Authorization: "Bearer tok-u1" } }), { DB: db })).json();
  const age = new Date().getUTCFullYear() - 1996;
  const max = Math.round(208 - 0.7 * age);
  assert.deepEqual(body.hr_max, { bpm: max, basis: "age" });
  const w1 = body.workouts.find((w) => w.id === "w1");
  assert.deepEqual(w1.hr, hrStats([100, 150, 180], 15, max));
  assert.equal(body.workouts.find((w) => w.id === "w0").hr, null);
});

test("no birth year: stats without zones, hr_max null", async () => {
  const db = d1();
  await seed(db, "u1");
  addWorkout(db, "u1", "w1");
  await post(db, { workouts: [{ external_id: "w1", bucket_sec: 15, bpm: [100] }] });
  const body = await (await handleWorkoutHistory(new Request("https://x/ingest/workouts", { headers: { Authorization: "Bearer tok-u1" } }), { DB: db })).json();
  assert.equal(body.hr_max, null);
  assert.deepEqual(body.workouts[0].hr, { avg: 100, max: 100, zones: null });
});

test("the app's zone edges are the server's", async () => {
  const { ZONE_SHARES } = await import("../app/src/history.js");
  assert.deepEqual(ZONE_SHARES, HR_ZONES);
});

test("both endpoints need the separate health-data consent (403 health_consent_required)", async () => {
  const db = d1();
  await seed(db, "u1");
  db.s.prepare("DELETE FROM consents WHERE user_id = 'u1'").run();
  for (const res of [await post(db, { workouts: [{ external_id: "w1", bucket_sec: 15, bpm: [100] }] }), await get(db, "?id=w1"),
    await handleWorkoutHistory(new Request("https://x/ingest/workouts", { headers: { Authorization: "Bearer tok-u1" } }), { DB: db })]) {
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "health_consent_required");
  }
});

test("validateHrId: a workout id as /ingest/health takes it", () => {
  assert.deepEqual(validateHrId("w1"), { ok: true, value: "w1" });
  for (const bad of [null, "", "x".repeat(101)]) assert.deepEqual(validateHrId(bad), { ok: false, error: "invalid_id" });
});

// Review of 863d17e: an account that consented before heart rate was in the consent text has no consent for it.
test("consent from before heart rate joined the text: heart rate is neither taken nor shown (403 heart_rate_consent_required)", async () => {
  const db = d1();
  await seed(db, "u1", 1996);
  addWorkout(db, "u1", "w1");
  db.s.prepare("INSERT INTO workout_heart_rate (user_id, external_id, bucket_sec, bpm, received_at) VALUES ('u1', 'w1', 15, '[120]', 'x')").run();
  db.s.prepare("UPDATE consents SET version = '2026-12-10-health-notice' WHERE user_id = 'u1'").run();
  for (const res of [await post(db, { workouts: [{ external_id: "w1", bucket_sec: 15, bpm: [100] }] }), await get(db, "?id=w1")]) {
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "heart_rate_consent_required");
  }
  const feed = await (await handleWorkoutHistory(new Request("https://x/ingest/workouts", { headers: { Authorization: "Bearer tok-u1" } }), { DB: db })).json();
  assert.equal(feed.hr_consent, false);
  assert.equal(feed.workouts[0].hr, null);
  assert.equal(db.s.prepare("SELECT bpm FROM workout_heart_rate").get().bpm, "[120]"); // nothing overwritten
  // reconnecting at the new version opens it
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES ('u1', 'sensitive_health', '2026-12-10-heart-rate', 'y')").run();
  assert.equal((await get(db, "?id=w1")).status, 200);
});

// Review of 915fcdb: the gate is a list of versions, so a TERMS_VERSION bump must be added to it while the text still
// lists heart rate; otherwise everyone who reconnects would be refused forever.
test("consent given through the current consent screen opens heart rate", async () => {
  assert.ok(HEART_RATE_CONSENT_VERSIONS.includes(TERMS_VERSION), `add ${TERMS_VERSION} to HEART_RATE_CONSENT_VERSIONS if the text still lists heart rate`);
  assert.match(consentPage({ scope: [], clientName: "c", redirectHost: "h" }, "hd"), /운동 중 심박수/);
  const db = d1();
  await seed(db, "u1");
  db.s.prepare("DELETE FROM consents WHERE user_id = 'u1'").run();
  await recordConsents(db, "u1", "now");
  addWorkout(db, "u1", "w1");
  const res = await post(db, { workouts: [{ external_id: "w1", bucket_sec: 15, bpm: [100] }] });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).saved, ["w1"]);
});

test("a heart-rate refusal is not activity (review of 915fcdb)", async () => {
  const db = d1();
  await seed(db, "u1");
  db.s.prepare("UPDATE consents SET version = '2026-12-10-health-notice' WHERE user_id = 'u1'").run();
  db.s.prepare("UPDATE users SET last_active_at = 'old' WHERE id = 'u1'").run();
  assert.equal((await get(db, "?id=w1")).status, 403);
  assert.equal(db.s.prepare("SELECT last_active_at FROM users WHERE id = 'u1'").get().last_active_at, "old");
});

// Review of d0e0af5: the app checks consent with an empty body before reading any heart rate.
test("an empty body is the consent check: 403 without heart-rate consent, 400 invalid_workouts with it", async () => {
  const db = d1();
  await seed(db, "u1");
  const ok = await post(db, { workouts: [] });
  assert.deepEqual([ok.status, (await ok.json()).error], [400, "invalid_workouts"]);
  db.s.prepare("UPDATE consents SET version = '2026-12-10-health-notice' WHERE user_id = 'u1'").run();
  const no = await post(db, { workouts: [] });
  assert.deepEqual([no.status, (await no.json()).error], [403, "heart_rate_consent_required"]);
});
