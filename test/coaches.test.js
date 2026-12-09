import { test } from "node:test";
import assert from "node:assert/strict";
import { COACHES, COACH_IDS, pickCoach, coachSignals, coachReport } from "../src/mcp/coaches.js";
import { coachingStatus } from "../src/mcp/coaching.js";
import { handleMcp } from "../src/mcp/server.js";
import { d1 } from "./d1.js";

// #93: one coach per goal, picked from the saved goal, with its own signals and ranking.
const TODAY = "2026-12-05";
const ago = (n) => new Date(Date.parse(TODAY + "T00:00:00Z") - n * 86400000).toISOString().slice(0, 10);
const base = { today: TODAY, workouts: [], sets: [], sleep: [], weights: [], meals: [], goal: null, target: null };
const codes = (v) => v.signals.map((s) => s.code);
const view = (input, coach) => coachReport(coachingStatus(input), pickCoach(input.goal, coach));

test("the saved goal picks the coach; a request wins; no goal is the health coach with goal_missing", () => {
  assert.deepEqual(COACH_IDS, ["cut", "maintain", "bulk", "self"]);
  assert.equal(pickCoach("cut").name, "감량 코치");
  assert.equal(pickCoach("bulk").chosen_by, "goal");
  assert.equal(pickCoach("cut", "bulk").id, "bulk");
  assert.equal(pickCoach("cut", "bulk").chosen_by, "request");
  assert.equal(pickCoach(null).id, "maintain");
  assert.equal(pickCoach(null).chosen_by, "default");
  assert.equal(pickCoach("cut", "nope").id, "cut");
  const v = view(base);
  assert.deepEqual(codes(v), ["goal_missing"]);
  assert.equal(v.signals[0].level, "info");
});

test("every coach has a Korean name and mission, an English brief, and a message for each of its signals", () => {
  for (const id of COACH_IDS) {
    const c = COACHES[id];
    assert.match(c.name, /(코치|트레이너)$/);
    assert.match(c.mission, /[가-힣]/);
    assert.ok(c.brief.length > 50);
  }
  // a status that trips every coach-only signal it can
  const s = { load: { flag: "ok", last_7d_min: 30 }, body: { weekly_rate_pct: -2, weight_change_14d_kg: 3 },
    nutrition: { days_logged_7d: 3, target_kcal: 2000, avg_kcal: 3000 }, strength: { exercises: [{ change_pct: -10 }] }, signals: [] };
  for (const id of COACH_IDS) for (const x of coachSignals(s, pickCoach(null, id))) assert.match(x.message, /[가-힣]/, x.code);
});

test("weekly rate: % of body weight per week from the 14-day change", () => {
  const s = coachingStatus({ ...base, weights: [{ date: ago(14 - 1), weight_kg: 80 }, { date: ago(0), weight_kg: 78.4 }] });
  // -1.6 kg over 13 days -> -0.862 kg/week -> -1.1% of 78.4
  assert.equal(s.body.weekly_rate_pct, -1.1);
  assert.equal(s.body.weight_latest_kg, 78.4);
  assert.equal(coachingStatus({ ...base, weights: [{ date: ago(3), weight_kg: 80 }, { date: ago(0), weight_kg: 79 }] }).body.weekly_rate_pct, null);
});

test("cut coach: too fast, stalled, over calories, strength drop", () => {
  const fast = view({ ...base, goal: "cut", weights: [{ date: ago(13), weight_kg: 80 }, { date: ago(0), weight_kg: 78 }] });
  assert.ok(codes(fast).includes("cut_too_fast"));
  const stalled = view({ ...base, goal: "cut", weights: [{ date: ago(13), weight_kg: 80 }, { date: ago(0), weight_kg: 80 }] });
  assert.ok(codes(stalled).includes("cut_stalled"));
  // gaining on a cut is weight_off_goal, not also cut_stalled
  const up = view({ ...base, goal: "cut", weights: [{ date: ago(13), weight_kg: 80 }, { date: ago(0), weight_kg: 81 }] });
  assert.ok(codes(up).includes("weight_off_goal"));
  assert.ok(!codes(up).includes("cut_stalled"));
  const meals = [1, 2, 3].map((d) => ({ date: ago(d), kcal: 2300, protein_g: 150 }));
  assert.ok(codes(view({ ...base, goal: "cut", meals, target: { kcal: 2000, protein_g: 150 } })).includes("kcal_over"));
  const sets = [{ date: ago(20), exercise: "스쿼트", weight_kg: 100, reps: 5, sets: 1 }, { date: ago(2), exercise: "스쿼트", weight_kg: 90, reps: 5, sets: 1 }];
  assert.ok(codes(view({ ...base, goal: "cut", sets })).includes("strength_drop"));
});

test("bulk coach: stalled weight, under calories, no lift going up", () => {
  const flat = view({ ...base, goal: "bulk", weights: [{ date: ago(13), weight_kg: 70 }, { date: ago(0), weight_kg: 70 }] });
  assert.ok(codes(flat).includes("bulk_stalled"));
  const fast = view({ ...base, goal: "bulk", weights: [{ date: ago(13), weight_kg: 70 }, { date: ago(0), weight_kg: 71.5 }] });
  assert.ok(codes(fast).includes("bulk_too_fast"));
  const meals = [1, 2, 3].map((d) => ({ date: ago(d), kcal: 2500, protein_g: 150 }));
  assert.ok(codes(view({ ...base, goal: "bulk", meals, target: { kcal: 3000, protein_g: 150 } })).includes("kcal_under"));
  const same = [{ date: ago(20), exercise: "벤치프레스", weight_kg: 60, reps: 5, sets: 3 }, { date: ago(2), exercise: "벤치프레스", weight_kg: 60, reps: 5, sets: 3 }];
  assert.ok(codes(view({ ...base, goal: "bulk", sets: same })).includes("strength_stall"));
  const up = [{ ...same[0] }, { ...same[1], weight_kg: 62.5 }];
  assert.ok(!codes(view({ ...base, goal: "bulk", sets: up })).includes("strength_stall"));
});

test("maintain coach: under 150 minutes and weight drift; no workouts at all is not 'under 150'", () => {
  const w = [run(ago(27), 30), run(ago(2), 60)];
  assert.ok(codes(view({ ...base, goal: "maintain", workouts: w })).includes("below_150min"));
  assert.ok(!codes(view({ ...base, goal: "maintain" })).includes("below_150min"));
  const drift = view({ ...base, goal: "maintain", weights: [{ date: ago(13), weight_kg: 70 }, { date: ago(0), weight_kg: 71.6 }] });
  assert.ok(codes(drift).includes("weight_drift"));
  const oneDay = view({ ...base, goal: "maintain", weights: [{ date: ago(1), weight_kg: 70 }, { date: ago(0), weight_kg: 71.6 }] });
  assert.ok(!codes(oneDay).includes("weight_drift"), "a day apart is water or a different scale");
});
function run(date, min) { return { type: "running", date, duration_min: min }; }

test("signals are ranked by the coach and carry a level; the card gets coach info, not the ranking table", () => {
  const sets = [{ date: ago(20), exercise: "벤치프레스", weight_kg: 60, reps: 5, sets: 3 }, { date: ago(2), exercise: "벤치프레스", weight_kg: 65, reps: 5, sets: 3 }];
  const input = { ...base, goal: "cut", sets, weights: [{ date: ago(13), weight_kg: 80 }, { date: ago(0), weight_kg: 78 }],
    workouts: [run(ago(1), 30), run(ago(10), 30)] };
  const v = view(input);
  const c = codes(v);
  assert.ok(c.indexOf("cut_too_fast") < c.indexOf("strength_progress"));
  assert.equal(v.signals.find((s) => s.code === "strength_progress").level, "good");
  assert.equal(v.signals.find((s) => s.code === "cut_too_fast").level, "warn");
  assert.equal(new Set(c).size, c.length);
  assert.deepEqual(Object.keys(v.coach).sort(), ["brief", "chosen_by", "id", "mission", "name", "saved_goal", "weekly_rate_alert_pct"]);
});

// --- through MCP ---
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const call = async (db, args) => (await (await handleMcp(rpc("tools/call", { name: "get_coaching_status", arguments: args }),
  { env: { DB: db }, userId: "u1", scopes: ["mcp:read"], healthConsent: true })).json()).result;

test("get_coaching_status uses the saved goal, takes a coach override, and rejects an unknown coach", async () => {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's', 'x')").run();
  db.s.prepare("INSERT INTO profiles (user_id, goal, updated_at) VALUES ('u1', 'bulk', 'x')").run();
  const r = await call(db, {});
  assert.equal(r.structuredContent.coach.id, "bulk");
  assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent);
  assert.equal((await call(db, { coach: "cut" })).structuredContent.coach.name, "감량 코치");
  const bad = await call(db, { coach: "yoga" });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /^invalid_coach/);
});

test("a requested coach judges by its own goal: saved cut + coach bulk uses bulk for direction and the target (review #84)", async () => {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's', 'x')").run();
  db.s.prepare("INSERT INTO profiles (user_id, sex, birth_year, height_cm, activity, goal, updated_at) VALUES ('u1', 'male', 1995, 175, 'moderate', 'cut', 'x')").run();
  const d = (n) => { const t = new Date(Date.now() + 9 * 3600000 - n * 86400000); return t.toISOString().slice(0, 10); };
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES ('u1', ?, 70, 'chat_text', 'x')").run(d(13));
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES ('u1', ?, 70.6, 'chat_text', 'x')").run(d(0));
  const cut = (await call(db, {})).structuredContent;
  assert.ok(codes(cut).includes("weight_off_goal"));
  const bulk = (await call(db, { coach: "bulk" })).structuredContent;
  assert.equal(bulk.coach.id, "bulk");
  assert.equal(bulk.coach.saved_goal, "cut");
  assert.equal(bulk.body.goal, "bulk");
  assert.ok(!codes(bulk).includes("weight_off_goal"));
  assert.ok(bulk.nutrition.target_kcal > cut.nutrition.target_kcal, "bulk target, not the cut deficit");
});

test("weekly_rate_alert_pct is the alert band, the mission states the aim", () => {
  assert.deepEqual(pickCoach("cut").weekly_rate_alert_pct, [-1, -0.25]);
  assert.deepEqual(pickCoach("bulk").weekly_rate_alert_pct, [0.1, 0.5]);
  assert.equal(pickCoach("maintain").weekly_rate_alert_pct, null);
});

test("no saved goal: a requested coach and the default coach still get a calorie and protein target (review #84, 0c7131f)", async () => {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's', 'x')").run();
  db.s.prepare("INSERT INTO profiles (user_id, sex, birth_year, height_cm, activity, updated_at) VALUES ('u1', 'male', 1995, 175, 'moderate', 'x')").run();
  const d = (n) => new Date(Date.now() + 9 * 3600000 - n * 86400000).toISOString().slice(0, 10);
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES ('u1', ?, 70, 'chat_text', 'x')").run(d(0));
  for (const n of [1, 2, 3]) db.s.prepare("INSERT INTO meal_logs (user_id, date, meal_type, food_name, amount, unit, kcal, protein_g, source, source_url, created_at) VALUES ('u1', ?, 'lunch', 'm', 1, 'g', 4000, 20, 'web', 'https://e.x', 'x')").run(d(n));
  const cut = (await call(db, { coach: "cut" })).structuredContent;
  assert.ok(cut.nutrition.target_kcal > 0);
  assert.ok(codes(cut).includes("kcal_over"));
  assert.ok(codes(cut).includes("low_protein"));
  const def = (await call(db, {})).structuredContent;
  assert.ok(def.nutrition.target_protein_g > 0);
  assert.ok(codes(def).includes("low_protein"));
});

test("asking for the coach of the saved goal is 'goal', not 'request'; coach: null is no request", async () => {
  assert.equal(pickCoach("cut", "cut").chosen_by, "goal");
  const { validateCoachQuery } = await import("../src/lib/validate.js");
  assert.deepEqual(validateCoachQuery({ coach: null }), { ok: true, value: {} });
});

test("maintain: under 150 minutes also for a new user (any workout in 28 days), not only with 28 days of history", () => {
  assert.ok(codes(view({ ...base, goal: "maintain", workouts: [run(ago(2), 30)] })).includes("below_150min"));
});

test("bulk: bodyweight lifts count for progress and stall by best reps", () => {
  const same = [{ date: ago(20), exercise: "턱걸이", weight_kg: 0, reps: 8, sets: 3 }, { date: ago(2), exercise: "턱걸이", weight_kg: 0, reps: 8, sets: 3 }];
  assert.ok(codes(view({ ...base, goal: "bulk", sets: same })).includes("strength_stall"));
  const up = [same[0], { ...same[1], reps: 10 }];
  const v = view({ ...base, goal: "bulk", sets: up });
  assert.ok(!codes(v).includes("strength_stall"));
  assert.ok(codes(v).includes("strength_progress"));
});

test("maintain: below_150min counts any workout row in 28 days, even one recorded as 0 minutes", () => {
  assert.ok(codes(view({ ...base, goal: "maintain", workouts: [run(ago(3), 0)] })).includes("below_150min"));
});

test("self-trainer also gives the saved goal's coach warnings (user decision 2026-12-08)", () => {
  const w = [{ date: ago(13), weight_kg: 80 }, { date: ago(0), weight_kg: 78 }];
  const c = pickCoach("cut", undefined, true);
  const v = coachReport(coachingStatus({ ...base, goal: "cut", weights: w }), c);
  assert.equal(v.coach.id, "self");
  assert.ok(codes(v).includes("cut_too_fast"));
  const meals = [1, 2, 3].map((d) => ({ date: ago(d), kcal: 2500, protein_g: 150 }));
  assert.ok(codes(coachReport(coachingStatus({ ...base, goal: "bulk", meals, target: { kcal: 3000, protein_g: 150 } }), pickCoach("bulk", undefined, true))).includes("kcal_under"));
  // no saved goal: nothing extra
  assert.deepEqual(codes(coachReport(coachingStatus({ ...base, weights: w }), pickCoach(null, undefined, true))), []);
});

test("self-trainer: a stall is stated as a fact, no load increase it wasn't asked for (#98)", () => {
  const same = [{ date: ago(20), exercise: "벤치프레스", weight_kg: 60, reps: 8, sets: 3 }, { date: ago(2), exercise: "벤치프레스", weight_kg: 60, reps: 8, sets: 3 }];
  const self = coachReport(coachingStatus({ ...base, goal: "bulk", sets: same }), pickCoach("bulk", undefined, true));
  const s = self.signals.find((x) => x.code === "strength_stall");
  assert.ok(s);
  assert.doesNotMatch(s.message, /올려/);
  // the bulk coach itself still suggests progressing
  assert.match(view({ ...base, goal: "bulk", sets: same }).signals.find((x) => x.code === "strength_stall").message, /올려/);
});

test("self-trainer: maintain goal's warnings too, and the saved goal's weekly rate band", () => {
  assert.ok(codes(coachReport(coachingStatus({ ...base, goal: "maintain", workouts: [run(ago(3), 30)] }), pickCoach("maintain", undefined, true))).includes("below_150min"));
  assert.deepEqual(pickCoach("cut", undefined, true).weekly_rate_alert_pct, COACHES.cut.rate_pct);
  assert.deepEqual(pickCoach("bulk", "self", true).weekly_rate_alert_pct, COACHES.bulk.rate_pct);
  assert.equal(pickCoach("maintain", undefined, true).weekly_rate_alert_pct, null);
  assert.equal(pickCoach(null, undefined, true).weekly_rate_alert_pct, null);
});

test("self-trainer brief: names every goal warning it may show and keeps the cut safety line", () => {
  const b = COACHES.self.brief;
  for (const w of [/weight/, /calorie/, /protein/, /strength/, /active minutes/]) assert.match(b, w);
  assert.match(b, /500 kcal/);
});

test("self-trainer priority keeps the earlier order of its original signals (#98 follow-up)", () => {
  const before = ["load_spike", "no_rest_7d", "short_sleep", "inactive_7d", "load_high", "load_low", "weight_off_goal", "low_protein", "strength_progress", "goal_missing"];
  assert.deepEqual(COACHES.self.priority.filter((c) => before.includes(c)), before);
});
