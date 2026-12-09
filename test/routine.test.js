import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { validateRoutine, MAX_ROUTINE_DAYS, MAX_ROUTINE_EXERCISES } from "../src/lib/validate.js";
import { routineState } from "../src/mcp/routine.js";
import { pickCoach, COACH_IDS } from "../src/mcp/coaches.js";
import { d1 } from "./d1.js";

// #98 self-trainer: the user's own routine, the day that is up next, and each day prefilled from last time.
const A = { name: "A 가슴", exercises: [{ exercise: "벤치프레스", sets: 3, reps: 10, weight_kg: 60 }, { exercise: "딥스", sets: 3, reps: 12 }] };
const B = { name: "B 하체", exercises: [{ exercise: "스쿼트", sets: 5, reps: 5, weight_kg: 80 }, { exercise: "런지", sets: 3, reps: 10, weight_kg: 10 }] };
const C = { name: "C 등", exercises: [{ exercise: "데드리프트", sets: 3, reps: 5, weight_kg: 100 }] };
const R = { name: "3분할", days: [A, B, C] };
const row = (date, exercise, weight_kg, reps, sets = 1) => ({ date, exercise, weight_kg, reps, sets });

test("validateRoutine: 1-7 days, 1-15 exercises a day, the set limits; names trimmed; weight optional (0 = bodyweight)", () => {
  const v = validateRoutine({ name: " 3분할 ", days: [{ name: " A ", exercises: [{ exercise: " 딥스 ", sets: 3, reps: 12 }] }] });
  assert.deepEqual(v, { ok: true, value: { name: "3분할", days: [{ name: "A", exercises: [{ exercise: "딥스", sets: 3, reps: 12, weight_kg: 0 }] }] } });
  assert.equal(validateRoutine({ days: [] }).error, "invalid_days");
  assert.equal(validateRoutine({ days: Array(MAX_ROUTINE_DAYS + 1).fill(A) }).error, "invalid_days");
  assert.equal(validateRoutine({ days: [{ name: "", exercises: A.exercises }] }).error, "invalid_day_name");
  assert.equal(validateRoutine({ days: [{ name: "A", exercises: [] }] }).error, "invalid_exercises");
  assert.equal(validateRoutine({ days: [{ name: "A", exercises: Array(MAX_ROUTINE_EXERCISES + 1).fill(A.exercises[0]) }] }).error, "invalid_exercises");
  assert.equal(validateRoutine({ days: [{ name: "A", exercises: [{ exercise: "x", sets: 0, reps: 5 }] }] }).error, "invalid_sets");
  assert.equal(validateRoutine({ days: [{ name: "A", exercises: [{ exercise: "x", sets: 3, reps: 5, weight_kg: -1 }] }] }).error, "invalid_weight_kg");
  assert.equal(validateRoutine({ name: "x".repeat(41), days: [A] }).error, "invalid_name");
  assert.equal(validateRoutine({ days: [A] }).value.name, null);
});

test("routineState: no history starts at the first day, prefilled from the routine's own targets", () => {
  const s = routineState(R, [], "2026-12-05");
  assert.deepEqual(s.today, { index: 0, done_today: false, last_date: null });
  assert.deepEqual(s.days[0].entries, [
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 3, target: true },
    { exercise: "딥스", weight_kg: 0, reps: 12, sets: 3, target: true }]);
  assert.equal(s.days[1].name, "B 하체");
});

test("routineState: the day after the one the last session matched, wrapping around; spacing and case don't matter", () => {
  const afterA = routineState(R, [row("2026-12-03", "벤치 프레스", 60, 10, 3), row("2026-12-03", "딥스", 0, 12, 3)], "2026-12-05");
  assert.deepEqual(afterA.today, { index: 1, done_today: false, last_date: "2026-12-03" });
  const afterC = routineState(R, [row("2026-12-01", "벤치프레스", 60, 10), row("2026-12-04", "데드리프트", 100, 5, 3)], "2026-12-05");
  assert.equal(afterC.today.index, 0);
});

test("routineState: a session that matches no day (under half its exercises) is skipped for the one before it", () => {
  const rows = [row("2026-12-02", "스쿼트", 80, 5, 5), row("2026-12-02", "런지", 10, 10, 3), row("2026-12-04", "턱걸이", 0, 8, 3)];
  assert.deepEqual(routineState(R, rows, "2026-12-05").today, { index: 2, done_today: false, last_date: "2026-12-02" });
});

test("routineState: a day already done today stays on today, marked done; future rows are ignored", () => {
  const rows = [row("2026-12-05", "스쿼트", 80, 5, 5), row("2026-12-05", "런지", 10, 10, 3), row("2026-12-09", "데드리프트", 100, 5)];
  assert.deepEqual(routineState(R, rows, "2026-12-05").today, { index: 1, done_today: true, last_date: "2026-12-05" });
});

test("routineState: each exercise is prefilled with what was done the last time it was done, in that order", () => {
  const rows = [row("2026-11-20", "스쿼트", 70, 5, 5), row("2026-11-27", "스쿼트", 82.5, 5, 3), row("2026-11-27", "스쿼트", 85, 3, 2),
    row("2026-11-27", "런지", 12, 10, 3)];
  assert.deepEqual(routineState(R, rows, "2026-12-05").days[1].entries, [
    { exercise: "스쿼트", weight_kg: 82.5, reps: 5, sets: 3 },
    { exercise: "스쿼트", weight_kg: 85, reps: 3, sets: 2 },
    { exercise: "런지", weight_kg: 12, reps: 10, sets: 3 }]);
});

test("self-trainer coach: picked for a saved routine unless another coach is asked for; follows the routine", () => {
  assert.ok(COACH_IDS.includes("self"));
  const c = pickCoach("cut", undefined, true);
  assert.equal(c.id, "self");
  assert.equal(c.name, "셀프 트레이너");
  assert.equal(c.chosen_by, "routine");
  assert.equal(c.saved_goal, "cut");
  assert.equal(pickCoach("cut", "bulk", true).id, "bulk");
  assert.equal(pickCoach("cut").id, "cut");
  assert.equal(pickCoach(null, "self", true).chosen_by, "request");
  assert.match(c.brief, /routine/i);
});

// --- through MCP, with real migrations ---
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ALL = ["mcp:read", "mcp:write"];
const mcp = async (db, method, params, userId = "u1", scopes = ALL) =>
  (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;
const feature = (db, name, args, userId, scopes) => mcp(db, "tools/call", { name: "run_feature", arguments: { name, arguments: args } }, userId, scopes);
const seoul = (n = 0) => new Date(Date.now() + 9 * 3600000 - n * 86400000).toISOString().slice(0, 10);
function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  return db;
}

test("save_routine needs mcp:write and validates; get_routine returns the newest with today's day, only for the caller", async () => {
  const db = setup();
  assert.equal((await feature(db, "get_routine", {}, "u1", ["mcp:read"])).content[0].text, "null");
  const ro = await feature(db, "save_routine", R, "u1", ["mcp:read"]);
  assert.equal(ro.isError, true);
  assert.equal((await feature(db, "save_routine", { days: [] })).content[0].text, "invalid_days");
  assert.equal((await feature(db, "save_routine", { name: "old", days: [C] })).isError, undefined);
  const saved = JSON.parse((await feature(db, "save_routine", R)).content[0].text);
  assert.equal(saved.days, 3);
  await feature(db, "log_sets", { date: seoul(2), entries: [{ exercise: "벤치프레스", weight_kg: 62.5, reps: 10, sets: 3 }, { exercise: "딥스", weight_kg: 0, reps: 12, sets: 3 }] });
  const got = JSON.parse((await feature(db, "get_routine", {}, "u1", ["mcp:read"])).content[0].text);
  assert.equal(got.name, "3분할");
  assert.equal(got.today.index, 1);
  assert.equal(got.days[0].entries[0].weight_kg, 62.5);
  assert.equal((await feature(db, "get_routine", {}, "u2", ["mcp:read"])).content[0].text, "null");
});

test("get_today carries the routine for the card and says which day is up; get_coaching_status brings the self-trainer", async () => {
  const db = setup();
  await feature(db, "save_routine", R);
  const today = await mcp(db, "tools/call", { name: "get_today", arguments: {} }, "u1", ["mcp:read"]);
  const out = today.structuredContent;
  assert.equal(out.routine.today.index, 0);
  assert.equal(out.routine.days.length, 3);
  assert.match(out.say, /A 가슴/);
  const coach = (await mcp(db, "tools/call", { name: "get_coaching_status", arguments: {} }, "u1", ["mcp:read"])).structuredContent;
  assert.equal(coach.coach.id, "self");
  const none = (await mcp(db, "tools/call", { name: "get_today", arguments: {} }, "u2", ["mcp:read"])).structuredContent;
  assert.equal(none.routine, null);
});

// --- review of 35f7aed ---
const AA = { name: "A 고반복", exercises: [{ exercise: "스쿼트", sets: 3, reps: 10, weight_kg: 60 }, { exercise: "벤치프레스", sets: 3, reps: 10, weight_kg: 40 }] };
const BB = { name: "B 저반복", exercises: [{ exercise: "스쿼트", sets: 5, reps: 5, weight_kg: 80 }, { exercise: "벤치프레스", sets: 5, reps: 5, weight_kg: 60 }] };
const SAME = { name: "같은 종목", days: [AA, BB] };

test("routineState: a session saved from the card with its routine day wins over matching by exercise", () => {
  const rows = [{ ...row("2026-12-03", "스쿼트", 60, 10, 3), routine_id: 7, routine_day: 0 },
    { ...row("2026-12-04", "스쿼트", 80, 5, 5), routine_id: 7, routine_day: 1 }];
  assert.equal(routineState(SAME, rows, "2026-12-05", { routineId: 7 }).today.index, 0);
  // a day recorded under an older routine is matched by exercise instead
  const old = rows.map((r) => ({ ...r, routine_id: 3 }));
  assert.equal(routineState(SAME, old, "2026-12-05", { routineId: 7 }).today.uncertain, true);
});

test("routineState: a tie between days without a recorded day is flagged uncertain", () => {
  const s = routineState(SAME, [row("2026-12-04", "스쿼트", 80, 5, 5), row("2026-12-04", "벤치프레스", 60, 5, 5)], "2026-12-05");
  assert.equal(s.today.uncertain, true);
  assert.equal(routineState(R, [row("2026-12-03", "벤치프레스", 60, 10, 3)], "2026-12-05").today.uncertain, undefined);
});

test("routineState: prefill comes from each exercise's own last rows, however old", () => {
  const last = [row("2026-05-01", "스쿼트", 150, 4, 1)];
  const s = routineState(R, [], "2026-12-05", { lastRows: last });
  assert.deepEqual(s.days[1].entries[0], { exercise: "스쿼트", weight_kg: 150, reps: 4, sets: 1 });
});

test("log_sets takes the routine day from the card; get_routine then goes to the next day even with the same exercises", async () => {
  const db = setup();
  const { id } = JSON.parse((await feature(db, "save_routine", SAME)).content[0].text);
  const r = await feature(db, "log_sets", { date: seoul(2), routine: { id, day: 0 }, entries: [{ exercise: "스쿼트", weight_kg: 60, reps: 10, sets: 3 }] });
  assert.equal(r.isError, undefined, r.content[0].text);
  await feature(db, "log_sets", { date: seoul(1), routine: { id, day: 1 }, entries: [{ exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 5 }] });
  const got = JSON.parse((await feature(db, "get_routine", {}, "u1", ["mcp:read"])).content[0].text);
  assert.equal(got.today.index, 0);
  assert.equal((await feature(db, "log_sets", { date: seoul(0), routine: { id: "x", day: 0 }, entries: [{ exercise: "a", weight_kg: 0, reps: 1 }] })).content[0].text, "invalid_routine");
});

test("get_routine prefills an exercise last done long ago instead of calling it new", async () => {
  const db = setup();
  await feature(db, "save_routine", R);
  db.s.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at) VALUES ('u1', ?, '스쿼트', 150, 4, 1, 'x')").run(seoul(300));
  const got = JSON.parse((await feature(db, "get_routine", {}, "u1", ["mcp:read"])).content[0].text);
  assert.deepEqual(got.days[1].entries[0], { exercise: "스쿼트", weight_kg: 150, reps: 4, sets: 1 });
});

// --- review of f51475f ---
test("routineState: an exercise twice in a day (top set + back-off) gets last time's rows once", () => {
  const D = { name: "벤치", days: [{ name: "A", exercises: [{ exercise: "벤치프레스", sets: 3, reps: 5, weight_kg: 80 }, { exercise: "벤치프레스", sets: 2, reps: 12, weight_kg: 50 }] }] };
  const rows = [row("2026-12-01", "벤치프레스", 80, 5, 3), row("2026-12-01", "벤치프레스", 50, 12, 2)];
  assert.deepEqual(routineState(D, rows, "2026-12-05").days[0].entries, [
    { exercise: "벤치프레스", weight_kg: 80, reps: 5, sets: 3 }, { exercise: "벤치프레스", weight_kg: 50, reps: 12, sets: 2 }]);
  // never done: both routine entries as targets
  assert.equal(routineState(D, [], "2026-12-05").days[0].entries.length, 2);
});

test("routineState: rows already saved today are marked saved, so the card doesn't send them again", () => {
  const e = routineState(R, [row("2026-12-05", "스쿼트", 80, 5, 3)], "2026-12-05").days[1].entries;
  assert.deepEqual(e[0], { exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 3, saved: true });
});

test("routineState: dayOf maps a tag from an earlier version of the routine", () => {
  const rows = [{ ...row("2026-12-04", "스쿼트", 80, 5, 5), routine_id: 3, routine_day: 1 }];
  const dayOf = (id, d) => (id === 3 ? d : null);
  assert.equal(routineState(SAME, rows, "2026-12-05", { routineId: 9, dayOf }).today.index, 0);
});

test("re-saving the same days keeps the card's day tags: the next day survives a rename", async () => {
  const db = setup();
  const { id } = JSON.parse((await feature(db, "save_routine", SAME)).content[0].text);
  await feature(db, "log_sets", { date: seoul(1), routine: { id, day: 1 }, entries: [{ exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 5 }] });
  await feature(db, "save_routine", { ...SAME, name: "새 이름" });
  const got = JSON.parse((await feature(db, "get_routine", {}, "u1", ["mcp:read"])).content[0].text);
  assert.equal(got.today.index, 0);
  assert.equal(got.today.uncertain, undefined);
});

test("prefill finds names that differ only by any whitespace or case (NBSP, ideographic space)", async () => {
  const db = setup();
  await feature(db, "save_routine", R);
  db.s.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at) VALUES ('u1', ?, ?, 90, 5, 3, 'x')").run(seoul(3), "스 쿼　트");
  const got = JSON.parse((await feature(db, "get_routine", {}, "u1", ["mcp:read"])).content[0].text);
  assert.equal(got.days[1].entries[0].weight_kg, 90);
});

test("validateRoutine: an empty name is no name", () => {
  assert.equal(validateRoutine({ name: "", days: [A] }).value.name, null);
});

// --- review of 3b5e787 ---
const ABC = { name: "3분할", days: [
  { name: "A", exercises: [{ exercise: "벤치프레스", sets: 3, reps: 10 }, { exercise: "딥스", sets: 3, reps: 10 }] },
  { name: "B", exercises: [{ exercise: "스쿼트", sets: 3, reps: 5 }, { exercise: "런지", sets: 3, reps: 10 }] },
  { name: "C", exercises: [{ exercise: "스쿼트", sets: 3, reps: 5 }, { exercise: "데드리프트", sets: 3, reps: 5 }, { exercise: "로우", sets: 3, reps: 8 }] }] };

test("routineState: one exercise logged in chat today doesn't make today 'done'; the card's tag yesterday still decides", () => {
  const rows = [{ ...row("2026-12-04", "벤치프레스", 60, 10, 3), routine_id: 1, routine_day: 0 }, row("2026-12-05", "스쿼트", 80, 5, 1)];
  assert.deepEqual(routineState(ABC, rows, "2026-12-05", { routineId: 1 }).today, { index: 1, done_today: false, last_date: "2026-12-04" });
  // a full untagged match today still counts as done today
  const full = [row("2026-12-05", "스쿼트", 80, 5, 1), row("2026-12-05", "런지", 10, 10, 1)];
  assert.equal(routineState(ABC, full, "2026-12-05").today.done_today, true);
});

test("routineState: a day that is a subset of another loses the tie to the day that holds the whole session", () => {
  const D = { name: "x", days: [{ name: "A", exercises: [{ exercise: "벤치", sets: 1, reps: 1 }, { exercise: "로우", sets: 1, reps: 1 }] },
    { name: "B", exercises: [{ exercise: "벤치", sets: 1, reps: 1 }, { exercise: "로우", sets: 1, reps: 1 }, { exercise: "OHP", sets: 1, reps: 1 }] },
    { name: "C", exercises: [{ exercise: "스쿼트", sets: 1, reps: 1 }] }] };
  const rows = ["벤치", "로우", "OHP"].map((e) => row("2026-12-04", e, 40, 5));
  const t = routineState(D, rows, "2026-12-05").today;
  assert.equal(t.index, 2);
  assert.equal(t.uncertain, undefined);
});

test("routineState: after saving part of an exercise today, the rest of last time's sets stay to do", () => {
  const rows = [row("2026-12-01", "벤치프레스", 60, 10, 3), row("2026-12-05", "벤치프레스", 60, 10, 1)];
  assert.deepEqual(routineState(R, rows, "2026-12-05").days[0].entries.filter((e) => e.exercise === "벤치프레스"), [
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 1, saved: true },
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 2 }]);
});

test("oldDayMap: earlier routine versions' days map to current days with the same name and exercises", async () => {
  const { oldDayMap } = await import("../src/mcp/routine.js");
  const dayOf = oldDayMap(SAME, 9, [{ id: 3, days: [BB, AA] }]);
  assert.equal(dayOf(3, 0), 1);
  assert.equal(dayOf(3, 1), 0);
  assert.equal(dayOf(9, 1), 1);
  assert.equal(dayOf(4, 0), null);
});

test("coach self without a saved routine falls back to the goal coach", () => {
  assert.equal(pickCoach("cut", "self", false).id, "cut");
  assert.equal(pickCoach("cut", "self", true).id, "self");
});

// --- review of f7d6578 ---
test("routineState: a first-time exercise half saved today keeps the routine's remaining target sets", () => {
  const D = { name: "x", days: [{ name: "A", exercises: [{ exercise: "스쿼트", sets: 3, reps: 5, weight_kg: 60 }] }] };
  assert.deepEqual(routineState(D, [row("2026-12-05", "스쿼트", 60, 5, 1)], "2026-12-05").days[0].entries, [
    { exercise: "스쿼트", weight_kg: 60, reps: 5, sets: 1, saved: true },
    { exercise: "스쿼트", weight_kg: 60, reps: 5, sets: 2, target: true }]);
});

test("routineState: mixed day tags on one date go by majority; an even split is uncertain", () => {
  const t = (day) => ({ ...row("2026-12-04", "스쿼트", 80, 5), routine_id: 1, routine_day: day });
  assert.equal(routineState(ABC, [t(0), t(2), t(2)], "2026-12-05", { routineId: 1 }).today.index, 0);
  assert.equal(routineState(ABC, [t(0), t(2)], "2026-12-05", { routineId: 1 }).today.uncertain, true);
});

test("coach self without a routine says why it fell back", async () => {
  const { coachReport } = await import("../src/mcp/coaches.js");
  const { coachingStatus } = await import("../src/mcp/coaching.js");
  const c = pickCoach("cut", "self", false);
  assert.equal(c.fallback_from, "self");
  const v = coachReport(coachingStatus({ today: "2026-12-05", workouts: [], sets: [], sleep: [], weights: [], meals: [], goal: "cut", target: null }), c);
  assert.ok(v.signals.some((s) => s.code === "routine_missing" && s.level === "info"));
});
