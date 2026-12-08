import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { coachingStatus, e1rm, acwrFlag } from "../src/mcp/coaching.js";
import { d1 } from "./d1.js";
import { seoulDate } from "../src/lib/validate.js";

// #83: get_coaching_status. Numbers and signals are computed on the server; the chat model coaches from them.
const TODAY = "2026-12-05";
const ago = (n, d = TODAY) => new Date(Date.parse(d + "T00:00:00Z") - n * 86400000).toISOString().slice(0, 10);
const run = (dateStr, min, type = "running") => ({ type, date: dateStr, duration_min: min });
const codes = (s) => s.signals.map((x) => x.code);
const empty = { today: TODAY, workouts: [], sets: [], sleep: [], weights: [], meals: [], goal: null, target: null };

test("e1rm is Epley, and 1 rep is the weight itself", () => {
  assert.equal(e1rm(100, 1), 100);
  assert.equal(e1rm(100, 5), 116.7);
  assert.equal(e1rm(0, 20), 0);
});

test("acwr flag boundaries", () => {
  assert.equal(acwrFlag(null), "no_data");
  assert.equal(acwrFlag(0.79), "low");
  assert.equal(acwrFlag(0.8), "ok");
  assert.equal(acwrFlag(1.3), "ok");
  assert.equal(acwrFlag(1.31), "high");
  assert.equal(acwrFlag(1.5), "high");
  assert.equal(acwrFlag(1.51), "spike");
});

test("no data: no_data load, no signals except inactive is not claimed without any history", () => {
  const s = coachingStatus(empty);
  assert.equal(s.load.flag, "no_data");
  assert.equal(s.load.acwr, null);
  assert.equal(s.recovery.days_since_last_session, null);
  assert.deepEqual(s.signals, []);
  assert.match(s.disclaimer, /의료/);
});

test("load: acute 7 days vs weekly average of 28 days; a spike is flagged", () => {
  // 3 weeks before: 60, 60, 60 (+20 on day 27). Last 7 days: 200 min.
  const workouts = [run(ago(27), 20), run(ago(20), 60), run(ago(14), 60), run(ago(9), 60), run(ago(1), 100), run(ago(0), 100)];
  const s = coachingStatus({ ...empty, workouts });
  assert.equal(s.load.last_7d_min, 200);
  assert.equal(s.load.weekly_avg_28d_min, 100); // 400 / 4
  assert.equal(s.load.acwr, 2);
  assert.equal(s.load.flag, "spike");
  assert.equal(s.load.sessions_7d, 2);
  assert.deepEqual(s.load.by_type_7d, [{ type: "running", minutes: 200, count: 2 }]);
  assert.ok(codes(s).includes("load_spike"));
});

test("load: steady weeks are ok, no load signal", () => {
  const workouts = [0, 7, 14, 21].flatMap((w) => [run(ago(w + 1), 50), run(ago(w + 6), 50)]);
  const s = coachingStatus({ ...empty, workouts });
  assert.equal(s.load.flag, "ok");
  assert.ok(!codes(s).some((c) => c.startsWith("load_")));
});

test("recovery: days since last session counts strength sets too; 7 straight days and 7 idle days are signals", () => {
  const sets = [{ date: ago(2), exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 3 }];
  assert.equal(coachingStatus({ ...empty, sets, workouts: [run(ago(5), 30)] }).recovery.days_since_last_session, 2);

  const daily = [0, 1, 2, 3, 4, 5, 6].map((d) => run(ago(d), 30));
  assert.ok(codes(coachingStatus({ ...empty, workouts: daily })).includes("no_rest_7d"));

  const idle = coachingStatus({ ...empty, workouts: [run(ago(10), 30)] });
  assert.equal(idle.recovery.days_since_last_session, 10);
  assert.ok(codes(idle).includes("inactive_7d"));
});

test("sleep: average only from nights with data; short sleep needs 3 nights", () => {
  const two = coachingStatus({ ...empty, sleep: [{ date: ago(1), sleep_hours: 5 }, { date: ago(2), sleep_hours: 5 }] });
  assert.equal(two.recovery.sleep_avg_7d_h, 5);
  assert.ok(!codes(two).includes("short_sleep"));
  const three = coachingStatus({ ...empty, sleep: [1, 2, 3].map((d) => ({ date: ago(d), sleep_hours: 5.5 })) });
  assert.ok(codes(three).includes("short_sleep"));
  assert.equal(coachingStatus(empty).recovery.sleep_avg_7d_h, null);
});

test("strength: best e1RM of the last 14 days vs the 14 before, per exercise", () => {
  const sets = [
    { date: ago(20), exercise: "벤치프레스", weight_kg: 60, reps: 5, sets: 3 },
    { date: ago(3), exercise: "벤치프레스", weight_kg: 65, reps: 5, sets: 3 },
    { date: ago(3), exercise: "푸시업", weight_kg: 0, reps: 20, sets: 2 },
  ];
  const s = coachingStatus({ ...empty, sets });
  const bench = s.strength.exercises.find((x) => x.exercise === "벤치프레스");
  assert.deepEqual(bench, { exercise: "벤치프레스", best_e1rm_14d: 75.8, best_e1rm_prev_14d: 70, change_pct: 8.3, last_date: ago(3) });
  assert.equal(s.strength.volume_7d_kg, 975);
  assert.ok(codes(s).includes("strength_progress"));
  // bodyweight exercises: no e1RM, best reps instead
  assert.deepEqual(s.strength.exercises.find((x) => x.exercise === "푸시업"),
    { exercise: "푸시업", best_reps_14d: 20, best_reps_prev_14d: null, last_date: ago(3) });
});

test("body and nutrition: weight moving against the goal, low protein over 3+ logged days", () => {
  const weights = [{ date: ago(13), weight_kg: 70 }, { date: ago(0), weight_kg: 71 }];
  const meals = [1, 2, 3].map((d) => ({ date: ago(d), kcal: 2000, protein_g: 80 }));
  const s = coachingStatus({ ...empty, weights, meals, goal: "cut", target: { kcal: 2000, protein_g: 140 } });
  assert.equal(s.body.weight_change_14d_kg, 1);
  assert.equal(s.nutrition.days_logged_7d, 3);
  assert.equal(s.nutrition.avg_kcal, 2000);
  assert.equal(s.nutrition.avg_protein_g, 80);
  assert.ok(codes(s).includes("weight_off_goal"));
  assert.ok(codes(s).includes("low_protein"));
  // same weight change with a bulk goal is on track
  assert.ok(!codes(coachingStatus({ ...empty, weights, goal: "bulk" })).includes("weight_off_goal"));
});

test("every signal has a Korean message", () => {
  const s = coachingStatus({ ...empty, workouts: [run(ago(10), 30)] });
  for (const x of s.signals) assert.match(x.message, /[가-힣]/);
});

// --- through MCP, with real migrations ---
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const call = async (db, userId) => {
  const r = (await (await handleMcp(rpc("tools/call", { name: "run_feature", arguments: { name: "get_coaching_status", arguments: {} } }),
    { env: { DB: db }, userId, scopes: ["mcp:read"] })).json()).result;
  assert.equal(r.isError, undefined, r.content[0].text);
  return JSON.parse(r.content[0].text);
};

test("get_coaching_status is read-only and only sees the caller's data", async () => {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  // Starts at 00:00 today in Seoul: "an hour ago" fell on yesterday's date when the suite ran just after midnight.
  const startMs = Date.parse(`${seoulDate()}T00:00:00+09:00`);
  const start = new Date(startMs).toISOString(), end = new Date(startMs + 3600000).toISOString();
  db.s.prepare("INSERT INTO workouts (user_id, external_id, type, start_at, end_at, received_at) VALUES ('u2', 'w1', 'running', ?, ?, 'x')").run(start, end);
  db.s.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at) VALUES ('u2', '2026-01-01', '스쿼트', 80, 5, 1, 'x')").run();
  const mine = await call(db, "u1");
  assert.equal(mine.load.last_7d_min, 0);
  assert.equal(mine.recovery.days_since_last_session, null);
  const theirs = await call(db, "u2");
  assert.equal(theirs.load.last_7d_min, 60);
  assert.equal(theirs.recovery.days_since_last_session, 0);

  const list = (await (await handleMcp(rpc("tools/call", { name: "list_features", arguments: {} }), { env: { DB: db }, userId: "u1", scopes: ["mcp:read"] })).json()).result;
  const f = JSON.parse(list.content[0].text).find((x) => x.name === "get_coaching_status");
  assert.equal(f.readOnly, true);
});

test("last_session_date older than the rows still gives days since last session", () => {
  const s = coachingStatus({ ...empty, last_session_date: ago(40) });
  assert.equal(s.recovery.days_since_last_session, 40);
  assert.ok(codes(s).includes("inactive_7d"));
});

test("load needs 28 days of history: a new user with 7 or 14 days is no_data, not a spike (review #84)", () => {
  const week = [run(ago(1), 30), run(ago(3), 30), run(ago(5), 30)];
  const s7 = coachingStatus({ ...empty, workouts: week });
  assert.equal(s7.load.flag, "no_data");
  assert.equal(s7.load.acwr, null);
  assert.equal(s7.load.last_7d_min, 90);
  assert.ok(!codes(s7).some((c) => c.startsWith("load_")));
  const twoWeeks = [...week, run(ago(10), 30), run(ago(13), 30)];
  assert.equal(coachingStatus({ ...empty, workouts: twoWeeks }).load.flag, "no_data");
  // an older workout outside the rows counts as history (first_workout_date from the DB)
  assert.equal(coachingStatus({ ...empty, workouts: twoWeeks, first_workout_date: ago(60) }).load.flag, "spike");
});

test("weight signals need two weights at least 7 days apart (review #84)", () => {
  const close = [{ date: ago(1), weight_kg: 80 }, { date: ago(0), weight_kg: 80.5 }];
  const s = coachingStatus({ ...empty, weights: close, goal: "cut" });
  assert.equal(s.body.weight_change_14d_kg, 0.5);
  assert.equal(s.body.weight_span_days, 1);
  assert.ok(!codes(s).includes("weight_off_goal"));
});

test("nutrition averages finished days only: today's meals so far are left out (review #84)", () => {
  const meals = [{ date: ago(0), kcal: 400, protein_g: 20 }, ...[1, 2].map((d) => ({ date: ago(d), kcal: 3000, protein_g: 150 })),
    { date: ago(8), kcal: 100, protein_g: 1 }];
  const s = coachingStatus({ ...empty, meals, target: { kcal: 3000, protein_g: 150 } });
  assert.equal(s.nutrition.days_logged_7d, 2);
  assert.equal(s.nutrition.avg_kcal, 3000);
  assert.equal(s.nutrition.avg_protein_g, 150);
});

test("e1RM caps reps at 12: a lighter high-rep set is not 'stronger' (review #84, 0c7131f)", () => {
  assert.equal(e1rm(40, 25), e1rm(40, 12));
  const sets = [{ date: ago(20), exercise: "벤치프레스", weight_kg: 60, reps: 5, sets: 1 }, { date: ago(2), exercise: "벤치프레스", weight_kg: 40, reps: 25, sets: 1 }];
  assert.ok(!codes(coachingStatus({ ...empty, sets })).includes("strength_progress"));
});

test("nutrition messages say they are based on logged meals", () => {
  const meals = [1, 2, 3].map((d) => ({ date: ago(d), kcal: 2000, protein_g: 10 }));
  const s = coachingStatus({ ...empty, meals, target: { kcal: 2000, protein_g: 140 } });
  assert.match(s.signals.find((x) => x.code === "low_protein").message, /기록한 식사 기준/);
});

// --- review of 35f7aed ---
test("the load flag uses the raw ratio; only the shown acwr is rounded", () => {
  // 21 earlier days: 624 min, last 7 days: 376 -> 376 / 250 = 1.504 -> spike, shown as 1.5
  const workouts = [run(ago(27), 312), run(ago(20), 312), run(ago(1), 376)];
  const s = coachingStatus({ ...empty, workouts });
  assert.equal(s.load.acwr, 1.5);
  assert.equal(s.load.flag, "spike");
});

test("sets may come pre-aggregated per date and exercise (best_e1rm, best_reps, volume_kg)", () => {
  const sets = [{ date: ago(20), exercise: "스쿼트", best_e1rm: 116.7, best_reps: null, volume_kg: 500 },
    { date: ago(1), exercise: "스쿼트", best_e1rm: 105, best_reps: null, volume_kg: 450 },
    { date: ago(1), exercise: "턱걸이", best_e1rm: null, best_reps: 10, volume_kg: 0 }];
  const s = coachingStatus({ ...empty, sets });
  assert.equal(s.strength.exercises.find((x) => x.exercise === "스쿼트").change_pct, -10);
  assert.equal(s.strength.volume_7d_kg, 450);
  assert.equal(s.strength.exercises.find((x) => x.exercise === "턱걸이").best_reps_14d, 10);
  assert.equal(s.recovery.days_since_last_session, 1);
});

test("protein: days without protein data don't count as 0 g", () => {
  const meals = [1, 2, 3].map((d) => ({ date: ago(d), kcal: 2000, protein_g: null }));
  const s = coachingStatus({ ...empty, meals, target: { kcal: 2000, protein_g: 140 } });
  assert.equal(s.nutrition.avg_protein_g, null);
  assert.equal(s.nutrition.protein_days_7d, 0);
  assert.ok(!codes(s).includes("low_protein"));
  assert.equal(s.nutrition.avg_kcal, 2000);
});

test("strength_progress names reps for bodyweight lifts", () => {
  const sets = [{ date: ago(20), exercise: "턱걸이", weight_kg: 0, reps: 8, sets: 3 }, { date: ago(2), exercise: "턱걸이", weight_kg: 0, reps: 10, sets: 3 }];
  assert.match(coachingStatus({ ...empty, sets }).signals.find((x) => x.code === "strength_progress").message, /횟수/);
});

test("get_coaching_status compares the full 28 days even with many distinct sets a day", async () => {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's', 'x')").run();
  const day = (n) => new Date(Date.now() + 9 * 3600000 - n * 86400000).toISOString().slice(0, 10);
  const ins = db.s.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at) VALUES ('u1', ?, ?, ?, ?, 1, 'x')");
  ins.run(day(20), "스쿼트", 100, 5);
  ins.run(day(1), "스쿼트", 90, 5);
  for (let n = 0; n < 14; n++) for (let k = 0; k < 75; k++) ins.run(day(n), "컬", 10 + k, 8);
  const s = await call(db, "u1");
  assert.equal(s.strength.exercises.find((x) => x.exercise === "스쿼트").change_pct, -10);
});

test("no-protein meals through the tool: avg_protein_g is null", async () => {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's', 'x')").run();
  const day = (n) => new Date(Date.now() + 9 * 3600000 - n * 86400000).toISOString().slice(0, 10);
  for (const n of [1, 2, 3]) db.s.prepare("INSERT INTO meal_logs (user_id, date, meal_type, food_name, amount, unit, kcal, source, source_url, created_at) VALUES ('u1', ?, 'lunch', 'm', 1, 'g', 2000, 'web', 'https://e.x', 'x')").run(day(n));
  const s = await call(db, "u1");
  assert.equal(s.nutrition.avg_protein_g, null);
  assert.equal(s.nutrition.avg_kcal, 2000);
});

test("strength groups names that differ by spacing or case (chat '벤치 프레스' vs card '벤치프레스')", () => {
  const sets = [{ date: ago(20), exercise: "벤치 프레스", weight_kg: 60, reps: 5, sets: 1 }, { date: ago(2), exercise: "벤치프레스", weight_kg: 65, reps: 5, sets: 1 }];
  const s = coachingStatus({ ...empty, sets });
  assert.equal(s.strength.exercises.length, 1);
  assert.equal(s.strength.exercises[0].change_pct, 8.3);
});

test("weekly rate uses the raw weight change, not the 0.1 kg rounded one", () => {
  // +0.14 kg over 7 days on 70 kg = 0.2%/week (rounded change 0.1 would give 0.1%)
  const s = coachingStatus({ ...empty, weights: [{ date: ago(7), weight_kg: 70 }, { date: ago(0), weight_kg: 70.14 }] });
  assert.equal(s.body.weekly_rate_pct, 0.2);
});
