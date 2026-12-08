import { exerciseKey } from "./routine.js";
// #83: coaching numbers and signals, computed here so every chat gets the same judgement.
// The chat model (Claude/ChatGPT) turns them into advice; the server runs no LLM.
// Pure: no DB, no clock. Dates are the user's local YYYY-MM-DD; `today` is passed in.

const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
const dayNum = (d) => Date.parse(d + "T00:00:00Z") / 86400000;
const age = (today, d) => dayNum(today) - dayNum(d); // 0 = today
const within = (today, d, from, to) => { const a = age(today, d); return a >= from && a <= to; };

// Epley estimated 1RM; 1 rep is the weight itself. Reps are capped at 12: Epley overestimates high-rep sets, and a
// lighter set of 25 must not read as a stronger lift.
export const E1RM_MAX_REPS = 12;
export const e1rm = (weight_kg, reps) => (reps === 1 ? weight_kg : round1(weight_kg * (1 + Math.min(reps, E1RM_MAX_REPS) / 30)));

// Acute:chronic workload ratio bands (Gabbett 2016): under 0.8 detraining, 0.8-1.3 sweet spot, over 1.5 injury risk.
export const acwrFlag = (acwr) => (acwr === null ? "no_data" : acwr < 0.8 ? "low" : acwr <= 1.3 ? "ok" : acwr <= 1.5 ? "high" : "spike");

const MESSAGES = {
  load_spike: "최근 7일 운동량이 4주 평균의 1.5배를 넘었어요. 부상 위험이 커지는 구간이라 이번 주는 강도나 시간을 줄이는 게 좋아요.",
  load_high: "최근 7일 운동량이 4주 평균보다 많이 늘었어요(1.3~1.5배). 더 늘리기보다 지금 수준을 유지하세요.",
  load_low: "최근 7일 운동량이 4주 평균보다 많이 줄었어요. 체력 유지를 위해 가볍게라도 다시 시작해 보세요.",
  no_rest_7d: "7일 연속 운동했어요. 회복을 위해 하루는 쉬거나 아주 가볍게 하세요.",
  inactive_7d: "마지막 운동 뒤 7일 이상 지났어요. 짧은 운동으로 다시 시작해 보세요.",
  short_sleep: "최근 평균 수면이 6시간 미만이에요. 수면이 부족한 날은 고강도 운동을 줄이세요.",
  strength_progress: "최근 2주 추정 1RM(맨몸 운동은 최고 횟수)이 그 전 2주보다 올랐어요.",
  weight_off_goal: "최근 2주 체중 변화가 목표와 반대 방향이에요. 식사량을 점검해 보세요.",
  low_protein: "기록한 식사 기준으로 단백질이 목표의 80%에 못 미쳐요. 빠뜨린 끼니가 있다면 기록해 주세요.",
};

// last_session_date: newest session date overall (may be older than the given rows).
// first_workout_date: oldest workout date overall; without 28 days of history the load ratio is not judged.
// A lift went up: estimated 1RM, or best reps for a bodyweight exercise with both windows.
export const liftUp = (x) => x.change_pct > 0 || (x.best_reps_14d != null && x.best_reps_prev_14d != null && x.best_reps_14d > x.best_reps_prev_14d);

export function coachingStatus({ today, workouts, sets, sleep, weights, meals, goal, target, last_session_date = null, first_workout_date = null }) {
  // --- load: minutes of synced workouts. Strength sets have no duration, so they count as sessions only.
  const w28 = workouts.filter((w) => within(today, w.date, 0, 27));
  const w7 = w28.filter((w) => within(today, w.date, 0, 6));
  const sum = (ws) => ws.reduce((t, w) => t + (w.duration_min ?? 0), 0);
  const last7 = sum(w7), weekly = sum(w28) / 4;
  const first = [...workouts.map((w) => w.date), ...(first_workout_date ? [first_workout_date] : [])]
    .filter((d) => age(today, d) >= 0).sort()[0] ?? null;
  const history = first !== null && age(today, first) >= 27;
  // classify on the raw ratio (1.504 is a spike); only the shown value is rounded
  const ratio = history && weekly > 0 ? last7 / weekly : null;
  const acwr = ratio === null ? null : round2(ratio);
  const byType = new Map();
  for (const w of w7) {
    const t = byType.get(w.type) ?? { type: w.type, minutes: 0, count: 0 };
    t.minutes += w.duration_min ?? 0; t.count += 1; byType.set(w.type, t);
  }
  const load = {
    last_7d_min: last7, weekly_avg_28d_min: round1(weekly), acwr, flag: acwrFlag(ratio), sessions_7d: w7.length, sessions_28d: w28.length,
    by_type_7d: [...byType.values()].sort((a, b) => b.minutes - a.minutes),
  };

  // --- strength: best e1RM (or reps for bodyweight) in the last 14 days vs the 14 before, per exercise.
  const per = new Map();
  const bump = (x, k, v) => { x[k] = Math.max(x[k] ?? 0, v); };
  // A row is one set row {weight_kg, reps, sets} or one pre-aggregated date x exercise {best_e1rm, best_reps, volume_kg}
  // (the tool aggregates in SQL so a busy month never hits the row cap).
  const agg = (s) => s.best_e1rm !== undefined || s.best_reps !== undefined;
  for (const s of sets) {
    const a = age(today, s.date);
    if (a < 0 || a > 27) continue;
    // one series per exercise however it is spaced or cased ('벤치 프레스' = '벤치프레스'); the newest spelling is shown
    const k = exerciseKey(s.exercise);
    const x = per.get(k) ?? { exercise: s.exercise, last_date: s.date };
    const when = a <= 13 ? "recent" : "prev";
    if (agg(s)) {
      if (s.best_e1rm != null) bump(x, `${when}_e1rm`, s.best_e1rm);
      if (s.best_reps != null) bump(x, `${when}_reps`, s.best_reps);
    } else if (s.weight_kg === 0) bump(x, `${when}_reps`, s.reps);
    else bump(x, `${when}_e1rm`, e1rm(s.weight_kg, s.reps));
    if (s.date > x.last_date) x.last_date = s.date;
    if (s.date >= x.last_date) x.exercise = s.exercise;
    per.set(k, x);
  }
  const r1 = (v) => (v === undefined ? null : round1(v));
  // Any weighted row makes it a weighted exercise (e1RM); only bodyweight rows: best reps.
  const exercises = [...per.values()].map((x) => (x.recent_e1rm === undefined && x.prev_e1rm === undefined
    ? { exercise: x.exercise, best_reps_14d: x.recent_reps ?? null, best_reps_prev_14d: x.prev_reps ?? null, last_date: x.last_date }
    : { exercise: x.exercise, best_e1rm_14d: r1(x.recent_e1rm), best_e1rm_prev_14d: r1(x.prev_e1rm),
        change_pct: x.recent_e1rm !== undefined && x.prev_e1rm ? round1((x.recent_e1rm / x.prev_e1rm - 1) * 100) : null, last_date: x.last_date }))
    .sort((a, b) => b.last_date.localeCompare(a.last_date) || a.exercise.localeCompare(b.exercise));
  const vol = (from, to) => sets.filter((s) => within(today, s.date, from, to)).reduce((t, s) => t + (agg(s) ? s.volume_kg ?? 0 : s.weight_kg * s.reps * (s.sets ?? 1)), 0);
  const strength = { volume_7d_kg: round1(vol(0, 6)), volume_prev_7d_kg: round1(vol(7, 13)), exercises };

  // --- recovery
  const sessionDays = new Set([...workouts.map((w) => w.date), ...sets.map((s) => s.date)].filter((d) => age(today, d) >= 0));
  const lastSession = [...sessionDays, ...(last_session_date && age(today, last_session_date) >= 0 ? [last_session_date] : [])].sort().at(-1) ?? null;
  const nights = sleep.filter((s) => s.sleep_hours != null && within(today, s.date, 0, 6));
  const recovery = {
    days_since_last_session: lastSession === null ? null : age(today, lastSession),
    active_days_7d: [...sessionDays].filter((d) => age(today, d) <= 6).length,
    sleep_avg_7d_h: nights.length ? round1(nights.reduce((t, s) => t + s.sleep_hours, 0) / nights.length) : null,
    sleep_nights_7d: nights.length,
  };

  // --- body and nutrition
  const w14 = weights.filter((w) => within(today, w.date, 0, 13)).sort((a, b) => a.date.localeCompare(b.date));
  const change14 = w14.length >= 2 ? round1(w14.at(-1).weight_kg - w14[0].weight_kg) : null;
  const latest = w14.at(-1)?.weight_kg ?? null;
  // weekly rate as % of body weight, from the 14-day change (needs points at least 7 days apart)
  const span = w14.length >= 2 ? age(w14.at(-1).date, w14[0].date) : 0;
  const body = { goal, weight_latest_kg: latest, weight_change_14d_kg: change14, weight_span_days: w14.length >= 2 ? span : null,
    weekly_rate_pct: span >= 7 ? round1((((w14.at(-1).weight_kg - w14[0].weight_kg) / span) * 7 / latest) * 100) : null };
  // finished days only: today's meals so far would pull the average down
  const m7 = meals.filter((m) => within(today, m.date, 1, 7));
  // protein only over days whose meals all carry it: a missing value is unknown, not 0 g
  const p7 = m7.filter((m) => m.protein_g != null);
  const mavg = (ms, k) => (ms.length ? round1(ms.reduce((t, m) => t + (m[k] ?? 0), 0) / ms.length) : null);
  const nutrition = { days_logged_7d: m7.length, protein_days_7d: p7.length, avg_kcal: mavg(m7, "kcal"), avg_protein_g: mavg(p7, "protein_g"),
    target_kcal: target?.kcal ?? null, target_protein_g: target?.protein_g ?? null };

  // --- signals
  const sig = [];
  if (load.flag === "spike") sig.push("load_spike");
  else if (load.flag === "high") sig.push("load_high");
  else if (load.flag === "low") sig.push("load_low");
  if (recovery.active_days_7d >= 7) sig.push("no_rest_7d");
  if (recovery.days_since_last_session !== null && recovery.days_since_last_session >= 7) sig.push("inactive_7d");
  if (recovery.sleep_nights_7d >= 3 && recovery.sleep_avg_7d_h < 6) sig.push("short_sleep");
  if (exercises.some(liftUp)) sig.push("strength_progress");
  const dw = body.weight_change_14d_kg;
  if (dw !== null && span >= 7 && ((goal === "cut" && dw >= 0.5) || (goal === "bulk" && dw <= -0.5))) sig.push("weight_off_goal");
  if (nutrition.protein_days_7d >= 3 && nutrition.target_protein_g && nutrition.avg_protein_g < 0.8 * nutrition.target_protein_g) sig.push("low_protein");

  return {
    date: today, load, strength, recovery, body, nutrition,
    signals: sig.map((code) => ({ code, message: MESSAGES[code] })),
    disclaimer: "운동·식단 참고용 추정치이며 의료 조언이 아닙니다. 통증이나 질환이 있으면 전문가와 상의하세요.",
  };
}
