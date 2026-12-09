import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { handleWatchWorkouts, handleWatchAck } from "../src/ingest.js";
import { validateWatchWorkout, validateWatchTarget, seoulDate, WATCH_WORKOUTS_PER_DAY, WATCH_LIMITS } from "../src/lib/validate.js";
import { sha256Hex } from "../src/lib/token.js";
import { d1 } from "./d1.js";

// #64: structured workouts sent from chat to the user's watch. The server stores them as pending; the iOS app
// fetches them (GET /ingest/watch-workouts), schedules them with WorkoutKit and reports back (POST .../ack).
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ALL = ["mcp:read", "mcp:write"];
const mcp = async (db, method, params, userId = "u1", scopes = ALL) =>
  (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;
const feature = (db, name, args, userId = "u1", scopes = ALL) =>
  mcp(db, "tools/call", { name: "run_feature", arguments: { name, arguments: args } }, userId, scopes);
const ok = (r) => { assert.equal(r.isError, undefined, r.content[0].text); return JSON.parse(r.content[0].text); };
const errText = (r) => { assert.equal(r.isError, true, r.content[0].text); return r.content[0].text; };

const NOW = new Date("2026-12-04T03:00:00Z"); // 12:00 in Seoul
const day = (n, now = new Date()) => seoulDate(new Date(now.getTime() + n * 86400000));

// 10 min warm-up, 5 x (400 m at 4:30-5:00/km, 90 s recovery), open cool-down.
const intervals = (over = {}) => ({
  sport: "running",
  title: "400m 인터벌",
  date: day(1),
  warmup: { goal: { type: "time", seconds: 600 } },
  blocks: [{
    repeat: 5,
    steps: [
      { purpose: "work", goal: { type: "distance", meters: 400 }, alert: { type: "pace", min_sec_per_km: 270, max_sec_per_km: 300 } },
      { purpose: "recovery", goal: { type: "time", seconds: 90 } },
    ],
  }],
  cooldown: {},
  ...over,
});

const v = (w, now = NOW) => validateWatchWorkout(w, now);
const err = (w, now = NOW) => { const r = v(w, now); assert.equal(r.ok, false, JSON.stringify(r)); return r.error; };

test("validate: a full interval workout is normalized with defaults", () => {
  const r = v(intervals({ date: day(1, NOW), time: "06:30" }));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.value, {
    target: "apple_watch", sport: "running", location: "outdoor", title: "400m 인터벌", date: day(1, NOW), time: "06:30",
    warmup: { goal: { type: "time", seconds: 600 } },
    blocks: [{ repeat: 5, steps: [
      { purpose: "work", goal: { type: "distance", meters: 400 }, alert: { type: "pace", min_sec_per_km: 270, max_sec_per_km: 300 } },
      { purpose: "recovery", goal: { type: "time", seconds: 90 } },
    ] }],
    cooldown: { goal: { type: "open" } },
  });
});

test("validate: unknown keys are dropped, title trimmed, repeat defaults to 1", () => {
  const r = v({ sport: "cycling", location: "indoor", title: "  템포 ", date: day(0, NOW), extra: 1,
    blocks: [{ steps: [{ purpose: "work", goal: { type: "time", seconds: 1200 }, alert: { type: "heart_rate", min_bpm: 140, max_bpm: 155 }, x: 1 }] }] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.value.title, "템포");
  assert.equal(r.value.extra, undefined);
  assert.deepEqual(r.value.blocks, [{ repeat: 1, steps: [{ purpose: "work", goal: { type: "time", seconds: 1200 }, alert: { type: "heart_rate", min_bpm: 140, max_bpm: 155 } }] }]);
  assert.equal(r.value.warmup, undefined);
});

test("validate: every alert type", () => {
  for (const alert of [
    { type: "pace", min_sec_per_km: 240, max_sec_per_km: 240 },
    { type: "heart_rate", min_bpm: 120, max_bpm: 150 },
    { type: "heart_rate_zone", zone: 2 },
    { type: "power", min_watts: 200, max_watts: 250 },
    { type: "cadence", min_rpm: 85, max_rpm: 95 },
  ]) {
    const r = v(intervals({ date: day(1, NOW), blocks: [{ steps: [{ purpose: "work", alert }] }] }));
    assert.equal(r.ok, true, `${alert.type}: ${r.error}`);
    assert.deepEqual(r.value.blocks[0].steps[0].alert, alert);
  }
});

test("validate: error names", () => {
  const d = day(1, NOW);
  const step = (s) => intervals({ date: d, blocks: [{ steps: [{ purpose: "work", ...s }] }] });
  assert.equal(err(null), "invalid_json");
  assert.equal(err(intervals({ date: d, target: "garmin" })), "invalid_target"); // not yet (#60)
  assert.equal(err(intervals({ date: d, sport: "golf" })), "invalid_sport");
  assert.equal(err(intervals({ date: d, location: "space" })), "invalid_location");
  assert.equal(err(intervals({ date: d, title: " " })), "invalid_title");
  assert.equal(err(intervals({ date: d, title: "x".repeat(WATCH_LIMITS.title + 1) })), "invalid_title");
  assert.equal(err(intervals({ date: d, title: "a\nb" })), "invalid_title");
  assert.equal(err(intervals({ date: "2026-13-01" })), "invalid_date");
  assert.equal(err(intervals({ date: day(-2, NOW) })), "invalid_date"); // past (one day of slack for time zones)
  assert.equal(err(intervals({ date: day(WATCH_LIMITS.days_ahead + 1, NOW) })), "invalid_date");
  assert.equal(err(intervals({ date: d, time: "24:00" })), "invalid_time");
  assert.equal(err(intervals({ date: d, time: "6:30" })), "invalid_time");
  assert.equal(err(intervals({ date: d, blocks: [] })), "invalid_blocks");
  assert.equal(err(intervals({ date: d, blocks: Array(WATCH_LIMITS.blocks + 1).fill({ steps: [{ purpose: "work" }] }) })), "invalid_blocks");
  assert.equal(err(intervals({ date: d, blocks: [{ repeat: 0, steps: [{ purpose: "work" }] }] })), "invalid_repeat");
  assert.equal(err(intervals({ date: d, blocks: [{ repeat: WATCH_LIMITS.repeat + 1, steps: [{ purpose: "work" }] }] })), "invalid_repeat");
  assert.equal(err(intervals({ date: d, blocks: [{ steps: [] }] })), "invalid_steps");
  assert.equal(err(intervals({ date: d, blocks: [{ steps: Array(WATCH_LIMITS.steps + 1).fill({ purpose: "work" }) }] })), "invalid_steps");
  assert.equal(err(step({ purpose: "rest" })), "invalid_purpose");
  assert.equal(err(step({ goal: { type: "time", seconds: 0 } })), "invalid_goal");
  assert.equal(err(step({ goal: { type: "distance", meters: 1e7 } })), "invalid_goal");
  assert.equal(err(step({ goal: { type: "laps" } })), "invalid_goal");
  assert.equal(err(step({ alert: { type: "pace", min_sec_per_km: 300, max_sec_per_km: 270 } })), "invalid_alert"); // min > max
  assert.equal(err(step({ alert: { type: "pace", min_sec_per_km: 10, max_sec_per_km: 20 } })), "invalid_alert");
  assert.equal(err(step({ alert: { type: "heart_rate", min_bpm: 120 } })), "invalid_alert");
  assert.equal(err(step({ alert: { type: "heart_rate_zone", zone: 6 } })), "invalid_alert");
  assert.equal(err(step({ alert: { type: "speed" } })), "invalid_alert");
  assert.equal(err(intervals({ date: d, warmup: { goal: { type: "time", seconds: -1 } } })), "invalid_goal");
  assert.equal(err(intervals({ date: d, cooldown: "x" })), "invalid_cooldown");
});

test("send_workout_to_watch -> get_watch_workouts round trip, per user", async () => {
  const db = setup();
  const r = ok(await feature(db, "send_workout_to_watch", intervals()));
  assert.equal(r.status, "pending");
  assert.equal(r.target, "apple_watch");
  assert.equal(r.app_linked, false); // no ingest token yet: the model should send the user to link_health
  assert.ok(Number.isInteger(r.id));
  const list = ok(await feature(db, "get_watch_workouts", {}, "u1", ["mcp:read"]));
  assert.deepEqual(list.map((w) => [w.id, w.title, w.date, w.status, w.error]), [[r.id, "400m 인터벌", day(1), "pending", null]]);
  assert.deepEqual(ok(await feature(db, "get_watch_workouts", {}, "u2", ["mcp:read"])), []);
});

test("send_workout_to_watch: app_linked when the user has a live ingest token", async () => {
  const db = setup();
  await token(db, "u1");
  assert.equal(ok(await feature(db, "send_workout_to_watch", intervals())).app_linked, true);
});

test("send_workout_to_watch: needs mcp:write, validation errors by name, daily limit", async () => {
  const db = setup();
  assert.match(errText(await feature(db, "send_workout_to_watch", intervals(), "u1", ["mcp:read"])), /insufficient_scope/);
  assert.equal(errText(await feature(db, "send_workout_to_watch", intervals({ sport: "golf" }))), "invalid_sport");
  for (let i = 0; i < WATCH_WORKOUTS_PER_DAY; i++) {
    db.s.prepare("INSERT INTO watch_workouts (user_id, target, date, title, workout, created_at) VALUES ('u1', 'apple_watch', ?, 't', '{}', ?)").run(day(1), new Date().toISOString());
  }
  assert.equal(errText(await feature(db, "send_workout_to_watch", intervals())), "rate_limited");
});

test("get_watch_workouts: newest first, limit", async () => {
  const db = setup();
  for (const t of ["a", "b", "c"]) ok(await feature(db, "send_workout_to_watch", intervals({ title: t })));
  assert.deepEqual(ok(await feature(db, "get_watch_workouts", { limit: 2 })).map((w) => w.title), ["c", "b"]);
  assert.equal(errText(await feature(db, "get_watch_workouts", { limit: 0 })), "invalid_limit");
});

// --- the app side: GET pending, POST ack ---

async function token(db, userId) {
  const t = `tok-${userId}`;
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, ?, 'x')").run(await sha256Hex(t), userId);
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES (?, 'sensitive_health', 'v', 'x')").run(userId);
  return t;
}
const get = async (db, t, target = "apple_watch") => {
  const res = await handleWatchWorkouts(new Request(`https://x/ingest/watch-workouts?target=${target}`, { headers: t ? { Authorization: `Bearer ${t}` } : {} }), { DB: db });
  return { status: res.status, json: await res.json() };
};
const ack = async (db, t, body, raw) => {
  const res = await handleWatchAck(new Request("https://x/ingest/watch-workouts/ack", {
    method: "POST", headers: { Authorization: `Bearer ${t}` }, body: raw ?? JSON.stringify(body) }), { DB: db });
  return { status: res.status, json: await res.json() };
};

function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  return db;
}

test("GET pending: only this user's pending workouts, with the full workout and id", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const a = ok(await feature(db, "send_workout_to_watch", intervals()));
  ok(await feature(db, "send_workout_to_watch", intervals({ title: "u2" }), "u2"));
  const r = await get(db, t1);
  assert.equal(r.status, 200);
  assert.equal(r.json.workouts.length, 1);
  const w = r.json.workouts[0];
  assert.equal(w.id, a.id);
  assert.equal(w.title, "400m 인터벌");
  assert.equal(w.blocks[0].repeat, 5);
  assert.equal(w.blocks[0].steps[0].alert.max_sec_per_km, 300);
});

test("GET pending: skips stale dates, 401 without a valid token, 400 for an unknown target, 405 for POST", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  db.s.prepare("INSERT INTO watch_workouts (user_id, target, date, title, workout, created_at) VALUES ('u1', 'apple_watch', '2020-01-01', 'old', '{}', 'x')").run();
  assert.deepEqual((await get(db, t1)).json.workouts, []);
  assert.equal((await get(db, undefined)).status, 401);
  assert.equal((await get(db, "nope")).status, 401);
  assert.equal((await get(db, t1, "fitbit")).json.error, "invalid_target");
  const post = await handleWatchWorkouts(new Request("https://x/ingest/watch-workouts?target=apple_watch", { method: "POST", headers: { Authorization: `Bearer ${t1}` } }), { DB: db });
  assert.equal(post.status, 405);
});

test("ack: scheduled and failed update only this user's pending rows; then GET no longer returns them", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const a = ok(await feature(db, "send_workout_to_watch", intervals({ title: "a" })));
  const b = ok(await feature(db, "send_workout_to_watch", intervals({ title: "b" })));
  const other = ok(await feature(db, "send_workout_to_watch", intervals({ title: "other" }), "u2"));
  const r = await ack(db, t1, { results: [{ id: a.id, ok: true }, { id: b.id, ok: false, error: "unsupported_alert" }, { id: other.id, ok: true }] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, updated: 2 });
  assert.deepEqual((await get(db, t1)).json.workouts, []);
  const list = ok(await feature(db, "get_watch_workouts", {}));
  assert.deepEqual(list.map((w) => [w.title, w.status, w.error]), [["b", "failed", "unsupported_alert"], ["a", "scheduled", null]]);
  assert.equal(ok(await feature(db, "get_watch_workouts", {}, "u2"))[0].status, "pending");
  // A second ack of the same id changes nothing (already not pending).
  assert.deepEqual((await ack(db, t1, { results: [{ id: a.id, ok: false, error: "x" }] })).json, { ok: true, updated: 0 });
});

test("ack: validation", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  assert.equal((await ack(db, t1, null, "{broken")).json.error, "invalid_json");
  assert.equal((await ack(db, t1, { results: [] })).json.error, "invalid_results");
  assert.equal((await ack(db, t1, { results: [{ id: "1", ok: true }] })).json.error, "invalid_id");
  assert.equal((await ack(db, t1, { results: [{ id: 1, ok: "yes" }] })).json.error, "invalid_ok");
  assert.equal((await ack(db, t1, { results: [{ id: 1, ok: false, error: "x".repeat(101) }] })).json.error, "invalid_error");
  assert.equal((await ack(db, "nope", { results: [{ id: 1, ok: true }] })).status, 401);
});

test("validateWatchTarget", () => {
  assert.deepEqual(validateWatchTarget("apple_watch"), { ok: true, value: "apple_watch" });
  for (const bad of [null, "", "garmin", "fitbit"]) assert.deepEqual(validateWatchTarget(bad), { ok: false, error: "invalid_target" });
});

test("get_watch_workouts: a pending workout whose date has passed shows as expired", async () => {
  const db = setup();
  db.s.prepare("INSERT INTO watch_workouts (user_id, target, date, title, workout, created_at) VALUES ('u1', 'apple_watch', '2020-01-01', 'old', '{}', 'x')").run();
  db.s.prepare("INSERT INTO watch_workouts (user_id, target, date, title, workout, status, created_at) VALUES ('u1', 'apple_watch', '2020-01-02', 'done', '{}', 'scheduled', 'x')").run();
  ok(await feature(db, "send_workout_to_watch", intervals({ title: "new" })));
  assert.deepEqual(ok(await feature(db, "get_watch_workouts", {})).map((w) => [w.title, w.status]), [["new", "pending"], ["done", "scheduled"], ["old", "expired"]]);
});

test("send_workout_to_watch schema shares the validator's limits", async () => {
  const { TOOLS } = await import("../src/mcp/tools.js");
  const { WATCH_RANGES } = await import("../src/lib/validate.js");
  const step = TOOLS.find((t) => t.name === "send_workout_to_watch").inputSchema.properties.warmup.properties;
  assert.equal(step.goal.properties.seconds.maximum, WATCH_RANGES.seconds[1]);
  assert.equal(step.alert.properties.max_sec_per_km.minimum, WATCH_RANGES.pace[0]);
  assert.equal(step.alert.properties.max_bpm.maximum, WATCH_RANGES.bpm[1]);
});

// --- cancel (#64, user decision 2026-12-05: cancel only, as a destructive dedicated tool) ---
const cancel = (db, args, userId = "u1", scopes = ALL) => mcp(db, "tools/call", { name: "cancel_watch_workout", arguments: args }, userId, scopes);
const pick = (o, ...k) => Object.fromEntries(k.map((x) => [x, o[x]]));
const statusOf = (db, id) => db.s.prepare("SELECT status FROM watch_workouts WHERE id = ?").get(id).status;

test("cancel_watch_workout: destructive dedicated tool, not a feature", async () => {
  const db = setup();
  const tool = (await mcp(db, "tools/list", {})).tools.find((t) => t.name === "cancel_watch_workout");
  assert.equal(tool.annotations.destructiveHint, true);
  assert.match(errText(await feature(db, "cancel_watch_workout", { id: 1 })), /destructive_feature_requires_dedicated_tool/);
});

test("cancel: a pending workout is no longer handed out; the app confirms it is off the watch, then canceled", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const a = ok(await feature(db, "send_workout_to_watch", intervals()));
  assert.deepEqual(pick(ok(await cancel(db, { id: a.id })), "id", "status"), { id: a.id, status: "canceling" });
  assert.deepEqual((await get(db, t1)).json, { workouts: [], cancel: [a.id] });
  assert.deepEqual((await ack(db, t1, { canceled: [a.id] })).json, { ok: true, updated: 1 });
  assert.equal(ok(await feature(db, "get_watch_workouts", {}))[0].status, "canceled");
});

// Review of e8ea9c3: the app scheduled it but its ack was lost, so the row still says pending. Canceling must still
// send the id to the app (it removes it from the watch, or confirms it isn't there), never mark it canceled blind.
test("cancel: a workout on the watch whose ack was lost is still removed by the app", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const a = ok(await feature(db, "send_workout_to_watch", intervals()));
  await get(db, t1); // scheduled on the watch; the ack never arrives
  ok(await cancel(db, { id: a.id }));
  assert.deepEqual((await get(db, t1)).json.cancel, [a.id]);
  assert.equal(statusOf(db, a.id), "canceling");
});

test("cancel: an expired (date passed while pending) workout can be canceled too", async () => {
  const db = setup();
  db.s.prepare("INSERT INTO watch_workouts (user_id, target, date, title, workout, created_at) VALUES ('u1', 'apple_watch', '2020-01-01', 'old', '{}', 'x')").run();
  const id = db.s.prepare("SELECT id FROM watch_workouts").get().id;
  assert.deepEqual(pick(ok(await cancel(db, { id })), "id", "status"), { id, status: "canceling" });
});

test("cancel: a scheduled workout becomes canceling; the app removes it from the watch and acks canceled", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const a = ok(await feature(db, "send_workout_to_watch", intervals()));
  await ack(db, t1, { results: [{ id: a.id, ok: true }] });
  assert.deepEqual(pick(ok(await cancel(db, { id: a.id })), "id", "status"), { id: a.id, status: "canceling" });
  assert.deepEqual((await get(db, t1)).json.cancel, [a.id]);
  assert.deepEqual((await ack(db, t1, { canceled: [a.id] })).json, { ok: true, updated: 1 });
  assert.equal(statusOf(db, a.id), "canceled");
  assert.deepEqual((await get(db, t1)).json.cancel, []);
});

test("cancel: a late ok ack for a workout being canceled leaves it canceling, so it is removed next time", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const a = ok(await feature(db, "send_workout_to_watch", intervals()));
  await get(db, t1); // the app has the pending list in hand
  ok(await cancel(db, { id: a.id })); // canceled while the app is scheduling it
  assert.deepEqual((await ack(db, t1, { results: [{ id: a.id, ok: true }] })).json, { ok: true, updated: 0 });
  assert.equal(statusOf(db, a.id), "canceling");
  assert.deepEqual((await get(db, t1)).json.cancel, [a.id]);
});

test("cancel: other users' ids and finished rows are not_found / not_cancelable; needs mcp:write; id validated", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const mine = ok(await feature(db, "send_workout_to_watch", intervals()));
  const theirs = ok(await feature(db, "send_workout_to_watch", intervals(), "u2"));
  assert.match(errText(await cancel(db, { id: theirs.id })), /^not_found/);
  assert.equal(statusOf(db, theirs.id), "pending");
  assert.match(errText(await cancel(db, { id: mine.id }, "u1", ["mcp:read"])), /insufficient_scope/);
  assert.equal(errText(await cancel(db, { id: "1" })), "invalid_id");
  await ack(db, t1, { results: [{ id: mine.id, ok: false, error: "unsupported_alert" }] });
  assert.match(errText(await cancel(db, { id: mine.id })), /^not_cancelable/);
  const c = ok(await feature(db, "send_workout_to_watch", intervals()));
  ok(await cancel(db, { id: c.id }));
  assert.match(errText(await cancel(db, { id: c.id })), /^not_cancelable/); // already canceling
});

test("ack: canceled ids only change this user's canceling rows; validation", async () => {
  const db = setup();
  const t1 = await token(db, "u1");
  const t2 = await token(db, "u2");
  const b = ok(await feature(db, "send_workout_to_watch", intervals(), "u2"));
  await ack(db, t2, { results: [{ id: b.id, ok: true }] });
  ok(await cancel(db, { id: b.id }, "u2"));
  assert.deepEqual((await ack(db, t1, { canceled: [b.id] })).json, { ok: true, updated: 0 });
  assert.equal(statusOf(db, b.id), "canceling");
  assert.equal((await ack(db, t1, {})).json.error, "invalid_results");
  assert.equal((await ack(db, t1, { canceled: [] })).json.error, "invalid_canceled");
  assert.equal((await ack(db, t1, { canceled: ["1"] })).json.error, "invalid_canceled");
});

// Follow-up to the review of 1404b2e null counts as omitted for every optional field, as models send it.
test("validate: null optional fields are treated as omitted", () => {
  const r = v(intervals({ date: day(1, NOW), target: null, location: null, time: null, warmup: null, cooldown: null,
    blocks: [{ repeat: null, steps: [{ purpose: "work", goal: null, alert: null }] }] }));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.value, { target: "apple_watch", sport: "running", location: "outdoor", title: "400m 인터벌", date: day(1, NOW),
    blocks: [{ repeat: 1, steps: [{ purpose: "work", goal: { type: "open" } }] }] });
});

// Codex review of f05103d: the published schema must accept the same nulls the validator treats as omitted.
// Minimal JSON Schema check (type incl. arrays of types, enum, properties, required, items, min/max) — no dependency.
const schemaErrors = (s, x, path = "$") => {
  const types = [].concat(s.type ?? []);
  const kind = x === null ? "null" : Array.isArray(x) ? "array" : Number.isInteger(x) ? "integer" : typeof x;
  if (types.length && !types.includes(kind) && !(kind === "integer" && types.includes("number"))) return [`${path}: ${kind}`];
  if (s.enum && !s.enum.includes(x)) return [`${path}: enum`];
  if (x === null) return [];
  const errs = [];
  if (typeof x === "number" && ((s.minimum != null && x < s.minimum) || (s.maximum != null && x > s.maximum))) errs.push(`${path}: range`);
  if (kind === "object") {
    for (const k of s.required ?? []) if (!(k in x)) errs.push(`${path}.${k}: required`);
    for (const [k, sub] of Object.entries(s.properties ?? {})) if (k in x) errs.push(...schemaErrors(sub, x[k], `${path}.${k}`));
  }
  if (kind === "array" && s.items) x.forEach((it, i) => errs.push(...schemaErrors(s.items, it, `${path}[${i}]`)));
  return errs;
};

test("send_workout_to_watch schema: accepts the nulls the validator treats as omitted, still rejects null required fields", async () => {
  const { TOOLS } = await import("../src/mcp/tools.js");
  const schema = TOOLS.find((t) => t.name === "send_workout_to_watch").inputSchema;
  const withNulls = intervals({ date: day(1, NOW), target: null, location: null, time: null, warmup: null, cooldown: null,
    blocks: [{ repeat: null, steps: [{ purpose: "work", goal: null, alert: null }] }] });
  assert.deepEqual(schemaErrors(schema, withNulls), []);
  assert.equal(v(withNulls).ok, true);
  assert.deepEqual(schemaErrors(schema, intervals({ date: day(1, NOW) })), []);
  for (const bad of [{ sport: null }, { title: null }, { blocks: [{ steps: [{ purpose: null }] }] }, { blocks: [{ steps: null }] }]) {
    const x = intervals({ date: day(1, NOW), ...bad });
    assert.notDeepEqual(schemaErrors(schema, x), [], JSON.stringify(bad));
    assert.equal(v(x).ok, false, JSON.stringify(bad));
  }
});

// Codex review of f05103d: with one token on two iPhones, any phone confirms a removal, so the user must open the app
// on the iPhone paired with the watch the workout was scheduled on.
test("cancel guidance names the iPhone paired with the watch that has the workout", async () => {
  const { TOOLS } = await import("../src/mcp/tools.js");
  const d = TOOLS.find((t) => t.name === "cancel_watch_workout").description;
  assert.match(d, /paired with the Apple Watch the workout was scheduled on/);
  assert.match(d, /never scheduled/); // review of 6d6c9f7: any supported iPhone can confirm one that never reached a watch
  assert.match(d, /stays canceling/); // and only unsupported iPhones leave it canceling
  // Review of e57ea34: clients with a cached description still get the guidance, in the success response.
  const db = setup();
  const { id } = ok(await feature(db, "send_workout_to_watch", intervals({ date: day(1) })));
  const r = ok(await cancel(db, { id }));
  assert.equal(r.status, "canceling");
  assert.match(r.next, /paired with the Apple Watch/);
});
