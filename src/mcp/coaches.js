// #93: one coach per goal. The saved profile goal (cut / maintain / bulk) picks the coach; the user can ask for
// another one by id. A coach is data, not a model: a mission, the weekly weight-rate band, its own signals, the order
// it ranks every signal in, and a short brief that tells the chat model how this coach talks and what it checks first.
// Pure: no DB, no clock.

import { liftUp } from "./coaching.js";

// self: the self-trainer (#98) for users who keep their own routine; not a profile goal.
export const COACH_IDS = ["cut", "maintain", "bulk", "self"];

export const COACHES = {
  cut: {
    id: "cut",
    name: "감량 코치",
    mission: "근육은 지키면서 체중을 주에 0.5~1%씩 줄여요.",
    rate_pct: [-1, -0.25], // weekly weight change as % of body weight; outside = too fast / stalled
    priority: ["load_spike", "cut_too_fast", "strength_drop", "low_protein", "kcal_over", "weight_off_goal", "cut_stalled",
      "short_sleep", "no_rest_7d", "inactive_7d", "load_high", "load_low", "strength_progress", "goal_missing"],
    brief:
      "Fat-loss coach. Check first: weekly weight rate (aim -0.5 to -1% of body weight), calories vs target, protein (keeps muscle), strength holding. Keep heavy lifting in the plan; add steps before extra cardio. Never suggest eating under the saved target by more than 500 kcal or crash diets. Calm, specific, one change at a time.",
  },
  maintain: {
    id: "maintain",
    name: "건강·체력 코치",
    mission: "일주일에 150분 이상 움직이고 체중은 지금 수준을 지켜요.",
    rate_pct: null,
    priority: ["load_spike", "inactive_7d", "below_150min", "short_sleep", "weight_drift", "no_rest_7d", "load_high", "load_low",
      "low_protein", "weight_off_goal", "strength_progress", "goal_missing"],
    brief:
      "Health and fitness coach. Check first: consistency (150+ active minutes and 3+ active days a week), sleep, weight staying within about 1.5 kg. Favor habits the user can keep (walks, short sessions) over intensity. Encouraging and practical.",
  },
  bulk: {
    id: "bulk",
    name: "근성장 코치",
    mission: "체중을 주에 0.25~0.5%씩 늘리면서 근력을 꾸준히 올려요.",
    rate_pct: [0.1, 0.5],
    priority: ["load_spike", "strength_stall", "kcal_under", "bulk_stalled", "weight_off_goal", "bulk_too_fast", "low_protein",
      "short_sleep", "no_rest_7d", "inactive_7d", "load_high", "load_low", "strength_progress", "goal_missing"],
    brief:
      "Muscle-gain coach. Check first: progressive overload per exercise (estimated 1RM or reps going up), calories at or above target, weekly weight gain of +0.25 to +0.5% of body weight (faster is mostly fat). Suggest the next load from get_set_history. Direct and motivating.",
  },
  self: {
    id: "self",
    name: "셀프 트레이너",
    mission: "내 루틴을 내 방식대로 꾸준히 이어가요.",
    rate_pct: null,
    // the original self order, with the saved goal's warnings slotted in (#113 follow-up)
    priority: ["load_spike", "cut_too_fast", "bulk_too_fast", "no_rest_7d", "short_sleep", "inactive_7d", "strength_drop", "kcal_over",
      "kcal_under", "load_high", "load_low", "weight_off_goal", "low_protein", "cut_stalled", "bulk_stalled", "weight_drift",
      "below_150min", "strength_stall", "strength_progress", "goal_missing"],
    brief:
      "Self-trainer for a user who keeps their own routine (get_routine). The user leads: do not rewrite or replace the routine, do not push a new program. Help them continue it: say which day is up next and what they did last time. Speak up for safety signals (load spike, no rest, short sleep), long breaks, and the saved goal's warnings (weight rate or drift, calories, protein, strength, weekly active minutes); keep any fix inside their routine (food, rest, sessions they already do) and suggest a load change only when asked. Never suggest eating under the saved target by more than 500 kcal or crash diets. Brief and practical.",
  },
};

const MESSAGES = {
  cut_too_fast: "체중이 주에 체중의 1%보다 빨리 줄고 있어요. 근손실을 막으려면 식사량을 조금 늘리세요.",
  cut_stalled: "최근 2주 체중이 거의 줄지 않았어요. 식사 기록과 활동량을 점검해 보세요.",
  kcal_over: "기록한 식사 기준으로 평균 칼로리가 목표보다 10% 이상 많아요.",
  strength_drop: "일부 종목의 추정 1RM이 2주 전보다 5% 이상 떨어졌어요. 감량 중 근손실 신호일 수 있어요.",
  bulk_too_fast: "체중이 주에 체중의 0.5%보다 빨리 늘고 있어요. 늘어나는 체중 중 지방 비율이 커질 수 있어요.",
  bulk_stalled: "최근 2주 체중이 거의 늘지 않았어요. 하루 섭취량을 200~300kcal 늘려 보세요.",
  kcal_under: "기록한 식사 기준으로 평균 칼로리가 목표보다 10% 이상 적어요. 빠뜨린 끼니가 있다면 기록해 주세요.",
  strength_stall: "최근 2주 동안 추정 1RM이나 최고 횟수가 오른 종목이 없어요. 무게나 횟수를 조금씩 올려 보세요.",
  below_150min: "최근 7일 운동 시간이 150분보다 적어요(동기화된 운동 기준).",
  weight_drift: "최근 2주 체중이 1.5kg 이상 바뀌었어요. 유지가 목표라면 식사량을 점검하세요.",
  // self-trainer (#98): the user decides the load, so a stall is only reported
  strength_stall_self: "최근 2주 동안 추정 1RM이나 최고 횟수가 오른 종목이 없어요.",
  routine_missing: "저장된 루틴이 없어서 목표 코치가 맡았어요. 지금 하는 루틴을 저장하면 셀프 트레이너를 부를 수 있어요.",
  goal_missing: "저장된 목표가 없어서 건강·체력 코치가 맡았어요. 감량·유지·증량 중 목표를 정하면 맞는 코치로 바뀌어요.",
};

// The coach for a saved goal, or the one the user asked for. chosen_by tells the model why.
// saved_goal is the profile goal, which a requested coach does not change.
// A saved routine (#98) means the user keeps their own program: the self-trainer, unless they ask for another coach.
export function pickCoach(goal, requested, hasRoutine = false) {
  const saved_goal = goal ?? null;
  const pick = (id, chosen_by) => {
    const { rate_pct, ...c } = COACHES[id];
    // self gives the saved goal's rate warnings, so it reports that goal's band
    const band = id === "self" ? (COACHES[saved_goal]?.rate_pct ?? null) : rate_pct;
    return { ...c, weekly_rate_alert_pct: band, chosen_by, saved_goal };
  };
  // self needs a saved routine: fall back to the goal coach and say so (fallback_from -> routine_missing signal)
  if (requested === "self" && !hasRoutine) { const c = pickCoach(goal, null, false); return { ...c, fallback_from: "self" }; }
  if (requested && COACHES[requested]) return pick(requested, requested === goal ? "goal" : "request");
  if (hasRoutine) return pick("self", "routine");
  if (goal && COACHES[goal]) return pick(goal, "goal");
  return pick("maintain", "default");
}

// status (coachingStatus output) + coach -> extra signals for that coach.
export function coachSignals(status, coach) {
  const out = [];
  const rate = status.body.weekly_rate_pct;
  const offGoal = status.signals.some((s) => s.code === "weight_off_goal");
  const n = status.nutrition, ex = status.strength.exercises.filter((x) => x.change_pct != null);
  // lifts with both windows: weighted by e1RM, bodyweight by best reps
  const comparable = status.strength.exercises.filter((x) => x.change_pct != null || (x.best_reps_14d != null && x.best_reps_prev_14d != null));
  const enoughMeals = n.days_logged_7d >= 3 && n.target_kcal;
  if (coach.chosen_by === "default") out.push("goal_missing");
  if (coach.fallback_from === "self") out.push("routine_missing");
  // The self-trainer also gives the saved goal's warnings (user decision 2026-12-08): they are health signals, not
  // a new program. goal = the coach whose rules apply, band = its weekly rate alert band.
  const goal = coach.id === "self" ? coach.saved_goal : coach.id;
  const band = COACHES[goal]?.rate_pct ?? null;
  if (goal === "cut") {
    if (rate !== null && rate < band[0]) out.push("cut_too_fast");
    else if (rate !== null && rate > band[1] && !offGoal) out.push("cut_stalled");
    if (enoughMeals && n.avg_kcal > 1.1 * n.target_kcal) out.push("kcal_over");
    if (ex.some((x) => x.change_pct <= -5)) out.push("strength_drop");
  }
  if (goal === "bulk") {
    if (rate !== null && rate > band[1]) out.push("bulk_too_fast");
    else if (rate !== null && rate < band[0] && !offGoal) out.push("bulk_stalled");
    if (enoughMeals && n.avg_kcal < 0.9 * n.target_kcal) out.push("kcal_under");
    if (comparable.length && !comparable.some(liftUp)) out.push("strength_stall");
  }
  if (goal === "maintain") {
    if (status.load.sessions_28d > 0 && status.load.last_7d_min < 150) out.push("below_150min");
    if (status.body.weight_change_14d_kg !== null && status.body.weight_span_days >= 7 && Math.abs(status.body.weight_change_14d_kg) >= 1.5) out.push("weight_drift");
  }
  return out.map((code) => ({ code, message: (coach.id === "self" && MESSAGES[code + "_self"]) || MESSAGES[code] }));
}

const GOOD = new Set(["strength_progress"]);
const INFO = new Set(["goal_missing", "routine_missing"]);

// The data the tool returns: status + the coach's own signals, ranked by the coach's priority, each with a level for the card.
export function coachReport(status, coach) {
  const all = [...status.signals, ...coachSignals(status, coach)];
  const rank = (c) => { const i = coach.priority.indexOf(c); return i < 0 ? coach.priority.length : i; };
  const signals = all
    .filter((s, i) => all.findIndex((t) => t.code === s.code) === i)
    .sort((a, b) => rank(a.code) - rank(b.code))
    .map((s) => ({ ...s, level: GOOD.has(s.code) ? "good" : INFO.has(s.code) ? "info" : "warn" }));
  const { priority, ...c } = coach;
  return { ...status, coach: c, signals };
}
