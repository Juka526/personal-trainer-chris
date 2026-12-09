process.env.TZ = "Asia/Seoul";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sessions, weekStart, weekTotals, change, weeklyMinutes, sportSplit, paceTrend, detail, typeLabel, formatPace, formatMinutes,
} from "../app/src/history.js";

// #125: the app's 기록 screen. Times are local (Asia/Seoul here); the server sends UTC ISO.
const w = (id, type, start, end, over = {}) => ({ id, type, start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), distance_km: null, energy_kcal: null, source_app: null, ...over });

test("sessions: the #56 evening (two apps writing one run) becomes one session led by the fullest record", () => {
  const list = [
    w("a", "walking", "2026-12-02T20:46+09:00", "2026-12-02T21:12+09:00", { source_app: "Samsung Health" }),
    w("b", "running", "2026-12-02T20:59+09:00", "2026-12-02T21:53+09:00", { source_app: "Nike Run Club", distance_km: 7, energy_kcal: 450 }),
    w("c", "running", "2026-12-02T21:20+09:00", "2026-12-02T21:59+09:00", { source_app: "Samsung Health", energy_kcal: 300 }),
  ];
  const out = sessions(list);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "b");
  assert.equal(out[0].minutes, 54);
  assert.deepEqual(out[0].others.map((x) => x.id).sort(), ["a", "c"]);
});

test("sessions: back-to-back workouts from the same app stay apart; newest first", () => {
  const out = sessions([
    w("a", "running", "2026-12-02T07:00+09:00", "2026-12-02T07:30+09:00", { source_app: "Nike Run Club" }),
    w("b", "running", "2026-12-02T07:10+09:00", "2026-12-02T07:40+09:00", { source_app: "Nike Run Club" }),
  ]);
  assert.deepEqual(out.map((x) => x.id), ["b", "a"]);
  assert.ok(out.every((x) => x.others.length === 0));
});

test("sessions: 50% of the shorter overlaps joins, 49% doesn't", () => {
  const base = w("a", "running", "2026-12-02T07:00+09:00", "2026-12-02T08:40+09:00", { source_app: "A" }); // 100 min
  const half = w("b", "running", "2026-12-02T08:15+09:00", "2026-12-02T09:05+09:00", { source_app: "B" }); // 50 min, 25 overlap
  const less = w("c", "running", "2026-12-02T08:15+09:00", "2026-12-02T09:06+09:00", { source_app: "B" }); // 51 min, 25 overlap
  assert.equal(sessions([base, half]).length, 1);
  assert.equal(sessions([base, less]).length, 2);
});

test("sessions: tie-break is more totals, then longer, then earlier; zero-length records stand alone", () => {
  const a = w("a", "running", "2026-12-02T07:00+09:00", "2026-12-02T07:30+09:00", { source_app: "A" });
  const b = w("b", "running", "2026-12-02T07:00+09:00", "2026-12-02T07:40+09:00", { source_app: "B" });
  assert.equal(sessions([a, b])[0].id, "b");
  const c = w("c", "running", "2026-12-02T06:59+09:00", "2026-12-02T07:29+09:00", { source_app: "C" });
  assert.equal(sessions([a, c])[0].id, "c");
  const z = w("z", "other", "2026-12-02T07:10+09:00", "2026-12-02T07:10+09:00", { source_app: "Z" });
  const out = sessions([a, z]);
  assert.equal(out.length, 2);
  assert.equal(out.find((x) => x.id === "z").minutes, 0);
  assert.deepEqual(sessions([]), []);
});

test("weekStart: Monday of the week, across a year end", () => {
  assert.equal(weekStart(new Date("2026-12-13T23:59+09:00")), "2026-12-07"); // Sunday
  assert.equal(weekStart(new Date("2026-12-07T00:00+09:00")), "2026-12-07"); // Monday
  assert.equal(weekStart(new Date("2027-01-01T12:00+09:00")), "2026-12-28");
});

test("weekTotals: this week since Monday vs last Monday-Sunday, a merged session counted once", () => {
  const now = new Date("2026-12-09T12:00+09:00"); // Wednesday
  const list = sessions([
    w("sun", "running", "2026-12-06T23:30+09:00", "2026-12-07T00:10+09:00", { source_app: "A", distance_km: 5, energy_kcal: 300 }),
    w("mon", "strength_training", "2026-12-07T00:00+09:00", "2026-12-07T01:00+09:00", { source_app: "A" }),
    w("dup", "strength_training", "2026-12-07T00:05+09:00", "2026-12-07T00:55+09:00", { source_app: "B", energy_kcal: 200 }),
    w("old", "running", "2026-11-29T08:00+09:00", "2026-11-29T08:30+09:00", { source_app: "A" }), // two weeks ago
  ]);
  const t = weekTotals(list, now);
  assert.deepEqual(t.this, { count: 1, minutes: 50, km: 0, kcal: 200 }); // the dup with kcal leads the merged pair
  assert.deepEqual(t.last, { count: 1, minutes: 40, km: 5, kcal: 300 });
});

test("change: percent vs last week, null when last week was zero", () => {
  assert.equal(change(5, 0), null);
  assert.equal(change(3, 4), -25);
  assert.equal(change(4, 3), 33);
});

test("weeklyMinutes: exactly N weeks, oldest first, empty weeks 0", () => {
  const now = new Date("2026-12-09T12:00+09:00");
  const out = weeklyMinutes(sessions([w("a", "running", "2026-12-08T07:00+09:00", "2026-12-08T07:30+09:00")]), now);
  assert.equal(out.length, 12);
  assert.equal(out[0].week, "2026-09-21");
  assert.deepEqual(out[11], { week: "2026-12-07", minutes: 30 });
  assert.ok(out.slice(0, 11).every((x) => x.minutes === 0));
});

test("sportSplit: minutes per type since `from`, biggest first, shares sum to 1", () => {
  const list = sessions([
    w("a", "running", "2026-12-08T07:00+09:00", "2026-12-08T07:30+09:00"),
    w("b", "strength_training", "2026-12-08T18:00+09:00", "2026-12-08T19:30+09:00"),
    w("c", "running", "2026-11-01T07:00+09:00", "2026-11-01T09:00+09:00"),
  ]);
  const out = sportSplit(list, "2026-12-01");
  assert.deepEqual(out.map((x) => [x.type, x.minutes]), [["strength_training", 90], ["running", 30]]);
  assert.equal(out.reduce((s, x) => s + x.share, 0), 1);
  assert.deepEqual(sportSplit([], "2026-12-01"), []);
});

test("paceTrend: runs of 0.5 km or more, last 28 days vs the 56 before, faster is negative", () => {
  const now = new Date("2026-12-09T12:00+09:00");
  const list = sessions([
    w("new", "running", "2026-12-05T07:00+09:00", "2026-12-05T07:25+09:00", { distance_km: 5 }), // 300 s/km
    w("short", "running", "2026-12-06T07:00+09:00", "2026-12-06T07:05+09:00", { distance_km: 0.4 }),
    w("old", "running", "2026-10-20T07:00+09:00", "2026-10-20T07:30+09:00", { distance_km: 5 }), // 360 s/km
    w("walk", "walking", "2026-12-05T08:00+09:00", "2026-12-05T09:00+09:00", { distance_km: 5 }),
  ]);
  const p = paceTrend(list, now);
  assert.deepEqual(p.runs, [{ date: "2026-10-20", secPerKm: 360 }, { date: "2026-12-05", secPerKm: 300 }]);
  assert.equal(p.recent, 300);
  assert.equal(p.before, 360);
  assert.equal(p.changePct, -17);
  const onlyNew = paceTrend(list.filter((x) => x.id === "new"), now);
  assert.equal(onlyNew.before, null);
  assert.equal(onlyNew.changePct, null);
});

test("detail: that local day's sets only, with every source app", () => {
  const [s] = sessions([
    w("a", "strength_training", "2026-12-08T00:30+09:00", "2026-12-08T01:30+09:00", { source_app: "Apple Watch", energy_kcal: 250 }),
    w("b", "strength_training", "2026-12-08T00:35+09:00", "2026-12-08T01:25+09:00", { source_app: "Fleek" }),
  ]);
  const sets = [
    { date: "2026-12-08", exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 3 },
    { date: "2026-12-07", exercise: "벤치프레스", weight_kg: 60, reps: 8, sets: 3 },
  ];
  const d = detail(s, sets);
  assert.equal(d.date, "2026-12-08");
  assert.equal(d.minutes, 60);
  assert.equal(d.kcal, 250);
  assert.equal(d.secPerKm, undefined);
  assert.deepEqual(d.sources, ["Apple Watch", "Fleek"]);
  assert.deepEqual(d.sets.map((x) => x.exercise), ["스쿼트"]);
});

test("labels and formats", () => {
  assert.equal(typeLabel("running"), "달리기");
  assert.equal(typeLabel("strength_training"), "근력 운동");
  assert.equal(typeLabel("rowing"), "rowing");
  assert.equal(formatPace(332), "5'32\"/km");
  assert.equal(formatMinutes(65), "1시간 5분");
  assert.equal(formatMinutes(40), "40분");
});
