import { ACTIVITIES, GOALS } from "../mcp/macros.js";
import { COACH_IDS } from "../mcp/coaches.js";

export function isRealDate(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const num = (min, max) => (v) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const isoTime = (v) => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const SOURCES = ["chat_text", "chat_screenshot", "shortcut"];

function run(body, rules, metricKeys) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "invalid_json" };
  if (body.date === undefined) return { ok: false, error: "date_required" };
  const value = {};
  for (const [key, check] of Object.entries(rules)) {
    if (body[key] === undefined) continue;
    if (!check(body[key])) return { ok: false, error: `invalid_${key}` };
    value[key] = body[key];
  }
  if (!metricKeys.some((k) => value[k] !== undefined)) return { ok: false, error: "no_metrics" };
  return { ok: true, value };
}

// Exported so the app (app/src/payload.js) can mirror them; test/app-payload.test.js checks they stay equal.
export const HEALTH_RANGES = { weight_kg: [20, 300], steps: [0, 100000], sleep_hours: [0, 24] };
export const WORKOUT_MAX_CHARS = { external_id: 100, type: 50, source_app: 60 };

// Dates are the user's local date, so up to tomorrow in UTC; later is a mistaken year (e.g. a Shortcut "YYYY"
// week-year in late December) that would otherwise be the latest weight forever (review #54, same rule as validateSets).
export function validateHealth(body, now = new Date()) {
  const r = HEALTH_RANGES;
  const latest = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
  const day = (v) => isRealDate(v) && v <= latest;
  // weight_date may be after date: the Shortcut sends yesterday's steps with the latest weigh-in, often today's.
  return run(
    body,
    { date: day, weight_date: day, weight_kg: num(...r.weight_kg), steps: num(...r.steps), sleep_hours: num(...r.sleep_hours) },
    ["weight_kg", "steps", "sleep_hours"],
  );
}

// Profile card and set_profile / log_body_measurement share these (#73): age bounds the birth year, kg is a weight.
export const PROFILE_LIMITS = { age: [14, 100], height_cm: [100, 250], weight_kg: [20, 300] };

export function validateBody(body) {
  const r = run(
    body,
    {
      date: isRealDate,
      measured_at: isoTime,
      weight_kg: num(...PROFILE_LIMITS.weight_kg),
      skeletal_muscle_kg: num(1, 100),
      body_fat_pct: num(1, 70),
      body_fat_kg: num(0.5, 200),
      source: (v) => SOURCES.includes(v),
      device: (v) => typeof v === "string" && v.length <= 60,
    },
    ["weight_kg", "skeletal_muscle_kg", "body_fat_pct", "body_fat_kg"],
  );
  if (r.ok) r.value.source ??= "chat_text";
  return r;
}

// Partial profile: only given fields are checked and returned. Birth year must mean age 14..100 this year.
export function validateProfile(body, year = new Date().getUTCFullYear()) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "invalid_json" };
  const rules = {
    sex: (v) => v === "male" || v === "female",
    birth_year: (v) => Number.isInteger(v) && v >= year - PROFILE_LIMITS.age[1] && v <= year - PROFILE_LIMITS.age[0],
    height_cm: num(...PROFILE_LIMITS.height_cm),
    activity: (v) => ACTIVITIES.includes(v),
    goal: (v) => GOALS.includes(v),
  };
  const value = {};
  for (const [key, check] of Object.entries(rules)) {
    if (body[key] === undefined) continue;
    if (!check(body[key])) return { ok: false, error: `invalid_${key}` };
    value[key] = body[key];
  }
  if (!Object.keys(value).length) return { ok: false, error: "no_fields" };
  return { ok: true, value };
}

// Per-request caps for backfill. A full request (both caps, realistic fields) stays well under MAX_INGEST_CHARS (checked on the body text length).
export const MAX_DAYS = 100;
export const MAX_WORKOUTS = 100;
export const WORKOUT_RANGES = { distance_km: [0, 1000], energy_kcal: [0, 20000] };
export const MAX_INGEST_CHARS = 65536;
const str = (max) => (v) => typeof v === "string" && v.length >= 1 && v.length <= max;

// One workout. Times may carry any offset; they are returned as UTC ISO so string order is time order.
export function validateWorkout(w) {
  if (w === null || typeof w !== "object" || Array.isArray(w)) return { ok: false, error: "invalid_workouts" };
  const rules = {
    external_id: str(WORKOUT_MAX_CHARS.external_id), type: str(WORKOUT_MAX_CHARS.type), start_at: isoTime, end_at: isoTime,
    distance_km: num(...WORKOUT_RANGES.distance_km), energy_kcal: num(...WORKOUT_RANGES.energy_kcal), source_app: str(WORKOUT_MAX_CHARS.source_app),
  };
  const required = ["external_id", "type", "start_at", "end_at"];
  const value = {};
  for (const [key, check] of Object.entries(rules)) {
    if (w[key] === undefined) {
      if (required.includes(key)) return { ok: false, error: `invalid_${key}` };
      continue;
    }
    if (!check(w[key])) return { ok: false, error: `invalid_${key}` };
    value[key] = w[key];
  }
  value.start_at = new Date(value.start_at).toISOString();
  value.end_at = new Date(value.end_at).toISOString();
  if (value.end_at < value.start_at) return { ok: false, error: "invalid_end_at" };
  return { ok: true, value };
}

export function validateWorkouts(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_WORKOUTS) return { ok: false, error: "invalid_workouts" };
  const value = [];
  for (const w of list) {
    const v = validateWorkout(w);
    if (!v.ok) return v;
    value.push(v.value);
  }
  return { ok: true, value };
}

// Ingest body: one day ({date, ...metrics}), many days ({days: [...]}), and/or {workouts: [...]}.
// Daily metrics are optional only when workouts are sent. Returns every item validated, or the first error.
export function validateIngest(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "invalid_json" };
  let workouts = [];
  if (body.workouts !== undefined) {
    const w = validateWorkouts(body.workouts);
    if (!w.ok) return w;
    workouts = w.value;
  }
  let days = [];
  if (body.days !== undefined) {
    if (body.date !== undefined || !Array.isArray(body.days) || body.days.length < 1 || body.days.length > MAX_DAYS) {
      return { ok: false, error: "invalid_days" };
    }
    for (const d of body.days) {
      const v = validateHealth(d);
      if (!v.ok) return v;
      days.push(v.value);
    }
  } else if (body.workouts === undefined || body.date !== undefined) {
    const v = validateHealth(body);
    if (!v.ok) return v;
    days = [v.value];
  }
  return { ok: true, value: { days, workouts } };
}

export const PLAN_KINDS = ["workout", "diet"];
export const MAX_PLAN_CHARS = 8000;
export const PLANS_PER_DAY = 30;
export const MAX_PLAN_HISTORY = 10;

export function validatePlan(args) {
  if (!PLAN_KINDS.includes(args?.kind)) return { ok: false, error: "invalid_kind" };
  const content = typeof args.content === "string" ? args.content.trim() : "";
  const len = [...content].length;
  if (len < 1 || len > MAX_PLAN_CHARS) return { ok: false, error: "invalid_content" };
  return { ok: true, value: { kind: args.kind, content } };
}

// get_current_plan input: optional kind (default both) and how many older plans to include per kind.
export function validatePlanQuery(args) {
  if (args?.kind !== undefined && !PLAN_KINDS.includes(args.kind)) return { ok: false, error: "invalid_kind" };
  const history = args?.history ?? 0;
  if (!Number.isInteger(history) || history < 0 || history > MAX_PLAN_HISTORY) return { ok: false, error: "invalid_history" };
  return { ok: true, value: { kinds: args?.kind ? [args.kind] : PLAN_KINDS, history } };
}

export const MAX_SET_ENTRIES = 30;
export const SET_ROWS_PER_DAY = 300;
export const MAX_EXERCISE_CHARS = 60;
// [min, max] per log_sets entry field; the workout card's steppers use the same values (#62).
export const SET_LIMITS = { weight_kg: [0, 1000], reps: [1, 1000], sets: [1, 100] };
// Control characters would flow back into the model's context verbatim.
const isExercise = (v) => typeof v === "string" && v.trim().length >= 1 && [...v.trim()].length <= MAX_EXERCISE_CHARS && !/[\u0000-\u001f\u007f]/.test(v);
const intIn = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;

// log_sets input: one date and 1..30 entries {exercise, weight_kg (0 = bodyweight), reps, sets = 1}. All or nothing.
// The date is the user's local date, so up to tomorrow in UTC is allowed; later is a mistaken year that would
// otherwise sort as the newest set forever.
export function validateSets(args, now = new Date()) {
  const latest = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
  if (!isRealDate(args?.date) || args.date > latest) return { ok: false, error: "invalid_date" };
  if (!Array.isArray(args.entries) || args.entries.length < 1 || args.entries.length > MAX_SET_ENTRIES) return { ok: false, error: "invalid_entries" };
  const value = [];
  for (const e of args.entries) {
    if (!isExercise(e?.exercise)) return { ok: false, error: "invalid_exercise" };
    if (!num(...SET_LIMITS.weight_kg)(e.weight_kg)) return { ok: false, error: "invalid_weight_kg" };
    if (!intIn(...SET_LIMITS.reps)(e.reps)) return { ok: false, error: "invalid_reps" };
    const sets = e.sets ?? 1;
    if (!intIn(...SET_LIMITS.sets)(sets)) return { ok: false, error: "invalid_sets" };
    value.push({ exercise: e.exercise.trim(), weight_kg: e.weight_kg, reps: e.reps, sets });
  }
  // #98: the routine and day (0-based) the workout card followed, if any
  if (args.routine != null) {
    const r = args.routine;
    if (!Number.isSafeInteger(r?.id) || r.id < 1 || !intIn(0, MAX_ROUTINE_DAYS - 1)(r.day)) return { ok: false, error: "invalid_routine" };
    return { ok: true, value: { date: args.date, entries: value, routine: { id: r.id, day: r.day } } };
  }
  return { ok: true, value: { date: args.date, entries: value } };
}

// get_set_history input: days (1..365, default 30) and an optional part of the exercise name.
export function validateSetQuery(args) {
  const days = args?.days ?? 30;
  if (!intIn(1, 365)(days)) return { ok: false, error: "invalid_days" };
  if (args?.exercise != null && !isExercise(args.exercise)) return { ok: false, error: "invalid_exercise" };
  return { ok: true, value: { days, exercise: args?.exercise?.trim() ?? undefined } };
}

// #98 save_routine input: the user's own routine. 1..7 days, each 1..15 exercises {exercise, sets, reps, weight_kg = 0}.
export const MAX_ROUTINE_DAYS = 7;
export const MAX_ROUTINE_EXERCISES = 15;
export const MAX_ROUTINE_NAME = 40;
export const MAX_ROUTINE_DAY_NAME = 30;
export const ROUTINES_PER_DAY = 30;
const isLabel = (v, max) => typeof v === "string" && v.trim().length >= 1 && [...v.trim()].length <= max && !/[\u0000-\u001f\u007f]/.test(v);

export function validateRoutine(args) {
  if (args?.name != null && args.name !== "" && !isLabel(args.name, MAX_ROUTINE_NAME)) return { ok: false, error: "invalid_name" };
  if (!Array.isArray(args?.days) || args.days.length < 1 || args.days.length > MAX_ROUTINE_DAYS) return { ok: false, error: "invalid_days" };
  const days = [];
  for (const d of args.days) {
    if (!isLabel(d?.name, MAX_ROUTINE_DAY_NAME)) return { ok: false, error: "invalid_day_name" };
    if (!Array.isArray(d.exercises) || d.exercises.length < 1 || d.exercises.length > MAX_ROUTINE_EXERCISES) return { ok: false, error: "invalid_exercises" };
    const exercises = [];
    for (const e of d.exercises) {
      if (!isExercise(e?.exercise)) return { ok: false, error: "invalid_exercise" };
      if (!intIn(...SET_LIMITS.sets)(e.sets)) return { ok: false, error: "invalid_sets" };
      if (!intIn(...SET_LIMITS.reps)(e.reps)) return { ok: false, error: "invalid_reps" };
      const weight_kg = e.weight_kg ?? 0;
      if (!num(...SET_LIMITS.weight_kg)(weight_kg)) return { ok: false, error: "invalid_weight_kg" };
      exercises.push({ exercise: e.exercise.trim(), sets: e.sets, reps: e.reps, weight_kg });
    }
    days.push({ name: d.name.trim(), exercises });
  }
  return { ok: true, value: { name: args.name ? args.name.trim() : null, days } };
}

// get_coaching_status input: an optional coach id (cut / maintain / bulk, or self for the self-trainer).
export function validateCoachQuery(args) {
  if (args?.coach == null) return { ok: true, value: {} };
  if (!COACH_IDS.includes(args.coach)) return { ok: false, error: "invalid_coach" };
  return { ok: true, value: { coach: args.coach } };
}

// delete_sets input: a real date and the exact exercise name (trimmed). Exact, not a partial match, since it deletes.
export function validateSetDelete(args) {
  if (!isRealDate(args?.date)) return { ok: false, error: "invalid_date" };
  if (!isExercise(args.exercise)) return { ok: false, error: "invalid_exercise" };
  return { ok: true, value: { date: args.date, exercise: args.exercise.trim() } };
}

export const MAX_FOOD_QUERY = 50;
export const MAX_FOOD_RESULTS = 20;

// search_food input: words (all must match, at most 5 used) and an optional result limit (default 10).
export function validateFoodQuery(args) {
  const query = typeof args?.query === "string" ? args.query.trim() : "";
  if (query.length < 1 || [...query].length > MAX_FOOD_QUERY) return { ok: false, error: "invalid_query" };
  const limit = args.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_FOOD_RESULTS) return { ok: false, error: "invalid_limit" };
  return { ok: true, value: { query, words: query.split(/\s+/).slice(0, 5), limit } };
}

export const INQUIRY_CATEGORIES = ["bug", "feature", "question", "other"];

export function validateInquiry(args) {
  if (!INQUIRY_CATEGORIES.includes(args?.category)) return { ok: false, error: "invalid_category" };
  const message = typeof args.message === "string" ? args.message.trim() : "";
  const len = [...message].length;
  if (len < 1 || len > 2000) return { ok: false, error: "invalid_message" };
  return { ok: true, value: { category: args.category, message } };
}

export const HISTORY_GROUPS = ["none", "week", "month", "year"];

// get_body_history range: from/to win over all, all wins over days. Returns query bounds (null = open).
export function validateHistoryQuery(a, now = Date.now()) {
  const { days = 30, from, to, all, device, group = "none" } = a ?? {};
  if (!Number.isInteger(days) || days < 1 || days > 3650) return { ok: false, error: "invalid_days" };
  if (from !== undefined && !isRealDate(from)) return { ok: false, error: "invalid_from" };
  if (to !== undefined && !isRealDate(to)) return { ok: false, error: "invalid_to" };
  if (from && to && from > to) return { ok: false, error: "invalid_range" };
  if (all !== undefined && typeof all !== "boolean") return { ok: false, error: "invalid_all" };
  if (device !== undefined && (typeof device !== "string" || device.length > 60)) return { ok: false, error: "invalid_device" };
  if (!HISTORY_GROUPS.includes(group)) return { ok: false, error: "invalid_group" };
  const ranged = from !== undefined || to !== undefined;
  const lo = ranged ? from ?? null : all ? null : new Date(now - days * 86400000).toISOString().slice(0, 10);
  return { ok: true, value: { from: lo, to: ranged ? to ?? null : null, device: device ?? null, group } };
}

export const validateId =(v) => (Number.isSafeInteger(v) && v > 0 ? { ok: true, value: v } : { ok: false, error: "invalid_id" });

// run_feature arguments: omitted or a plain object.
export const validateFeatureArgs = (v = {}) =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? { ok: true, value: v } : { ok: false, error: "invalid_arguments" };

// The user's local date. Users are in Korea (UTC+9, no DST), so "today" for meals and get_today is this, not UTC.
export const seoulDate = (now = new Date()) => new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
// Watch workouts (#64) accept dates from yesterday in Seoul, for users west of Korea; older pending ones are stale.
export const seoulYesterday = (now = new Date()) => seoulDate(new Date(now.getTime() - 86400000));

// GET /ingest/workouts?days= (#125): the app's 기록 screen reads up to 12 weeks; omitted = all 12.
export const HISTORY_MAX_DAYS = 84;
export const validateHistoryDays = (raw) => {
  if (raw === null) return { ok: true, value: HISTORY_MAX_DAYS };
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return n >= 1 && n <= HISTORY_MAX_DAYS ? { ok: true, value: n } : { ok: false, error: "invalid_days" };
};

// GET /ingest/workout-hr?id= (#125): a workout's external id, as /ingest/health accepts it.
export const validateHrId = (v) => (str(WORKOUT_MAX_CHARS.external_id)(v) ? { ok: true, value: v } : { ok: false, error: "invalid_id" });

// POST /ingest/workout-hr (#125 stage 2): heart rate of up to 20 synced workouts per request (stays under MAX_INGEST_CHARS).
export const HR_LIMITS = { workouts: 20, buckets: 600, bucket_sec: [15, 900], bpm: [25, 250] };
export function validateWorkoutHr(body) {
  const list = body?.workouts;
  if (!Array.isArray(list) || list.length < 1 || list.length > HR_LIMITS.workouts) return { ok: false, error: "invalid_workouts" };
  const value = [];
  for (const w of list) {
    if (w === null || typeof w !== "object" || Array.isArray(w)) return { ok: false, error: "invalid_workouts" };
    if (!str(WORKOUT_MAX_CHARS.external_id)(w.external_id)) return { ok: false, error: "invalid_external_id" };
    const [lo, hi] = HR_LIMITS.bucket_sec;
    if (!Number.isInteger(w.bucket_sec) || w.bucket_sec < lo || w.bucket_sec > hi) return { ok: false, error: "invalid_bucket_sec" };
    const [min, max] = HR_LIMITS.bpm;
    const okBpm = Array.isArray(w.bpm) && w.bpm.length >= 1 && w.bpm.length <= HR_LIMITS.buckets
      && w.bpm.every((v) => v === null || (Number.isInteger(v) && v >= min && v <= max)) && w.bpm.some((v) => v !== null);
    if (!okBpm) return { ok: false, error: "invalid_bpm" };
    value.push({ external_id: w.external_id, bucket_sec: w.bucket_sec, bpm: w.bpm });
  }
  return { ok: true, value };
}

export const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"];
export const MAX_MEAL_ITEMS = 20;
export const MEAL_ROWS_PER_DAY = 200;
export const MAX_FOOD_NAME_CHARS = 60;
const isHttpsUrl = (v) => {
  if (typeof v !== "string" || v.length > 500) return false;
  try { return new URL(v).protocol === "https:"; } catch { return false; }
};

// log_meal input. date: the user's local date (default today in Seoul, not in the future). Each item is either
// a DB food ({name, amount, unit?, food_code}: the server computes the values) or a web-sourced food
// ({name, amount, unit?, kcal, protein_g?, carbs_g?, fat_g?, source_url}: values for `amount`). All or nothing.
export function validateMeal(args, now = new Date()) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return { ok: false, error: "invalid_json" };
  if (!MEAL_TYPES.includes(args.meal_type)) return { ok: false, error: "invalid_meal_type" };
  const today = seoulDate(now);
  const date = args.date ?? today;
  if (!isRealDate(date) || date > today) return { ok: false, error: "invalid_date" };
  if (!Array.isArray(args.items) || args.items.length < 1 || args.items.length > MAX_MEAL_ITEMS) return { ok: false, error: "invalid_items" };
  const items = [];
  for (const it of args.items) {
    if (it === null || typeof it !== "object" || Array.isArray(it)) return { ok: false, error: "invalid_items" };
    const name = typeof it.name === "string" ? it.name.trim() : "";
    if (name.length < 1 || [...name].length > MAX_FOOD_NAME_CHARS || /[\u0000-\u001f\u007f]/.test(name)) return { ok: false, error: "invalid_name" };
    if (!(typeof it.amount === "number" && Number.isFinite(it.amount) && it.amount > 0 && it.amount <= 5000)) return { ok: false, error: "invalid_amount" };
    // null counts as omitted, as clients may fill optional fields with null.
    if (it.unit != null && it.unit !== "g" && it.unit !== "ml") return { ok: false, error: "invalid_unit" };
    if (it.food_code != null) {
      if (!str(40)(it.food_code)) return { ok: false, error: "invalid_food_code" };
      items.push({ name, amount: it.amount, unit: it.unit ?? undefined, food_code: it.food_code, source: "food_db" });
      continue;
    }
    if (!num(0, 10000)(it.kcal)) return { ok: false, error: "invalid_kcal" };
    for (const k of ["protein_g", "carbs_g", "fat_g"]) if (it[k] != null && !num(0, 1000)(it[k])) return { ok: false, error: `invalid_${k}` };
    if (!isHttpsUrl(it.source_url)) return { ok: false, error: "invalid_source_url" };
    items.push({ name, amount: it.amount, unit: it.unit ?? "g", kcal: it.kcal, protein_g: it.protein_g ?? null, carbs_g: it.carbs_g ?? null,
      fat_g: it.fat_g ?? null, source: "web", source_url: it.source_url });
  }
  return { ok: true, value: { date, meal_type: args.meal_type, items } };
}

// get_meal_log input: the last `days` local dates including today (1..90, default 7), or from/to (inclusive, wins).
export function validateMealQuery(args, now = new Date()) {
  const { days = 7, from, to } = args ?? {};
  if (!intIn(1, 90)(days)) return { ok: false, error: "invalid_days" };
  if (from !== undefined && !isRealDate(from)) return { ok: false, error: "invalid_from" };
  if (to !== undefined && !isRealDate(to)) return { ok: false, error: "invalid_to" };
  if (from && to && from > to) return { ok: false, error: "invalid_range" };
  const today = seoulDate(now);
  if (from !== undefined || to !== undefined) return { ok: true, value: { from: from ?? "0000-01-01", to: to ?? today } };
  return { ok: true, value: { from: seoulDate(new Date(now.getTime() - (days - 1) * 86400000)), to: today } };
}

// --- #64 workouts sent to the watch ---
// Device-neutral structure that maps onto Apple WorkoutKit's CustomWorkout (warmup, repeated blocks of work /
// recovery steps, cooldown; each step has a goal and an optional target alert). Garmin's Training API and Health
// Connect training plans have the same shape, so later targets only add a converter.
export const WATCH_TARGETS = ["apple_watch"]; // garmin (#60) and galaxy_watch come later
export const WATCH_SPORTS = ["running", "cycling", "walking", "hiking", "rowing", "elliptical", "hiit", "strength_training"];
export const WATCH_LIMITS = { title: 40, blocks: 10, steps: 10, repeat: 50, days_ahead: 60, list: 50 };
export const WATCH_WORKOUTS_PER_DAY = 20;
export const WATCH_ACK_ERROR_MAX = 100; // app/src/watch.js ERROR_CODE_MAX must not exceed this (test/app-watch.test.js)
// Inclusive [min, max]; the send_workout_to_watch inputSchema is built from these too (tools.js).
export const WATCH_RANGES = { seconds: [1, 86400], meters: [1, 500000], pace: [60, 1800], bpm: [30, 230], zone: [1, 5], watts: [1, 2000], rpm: [1, 300] };
const W = WATCH_RANGES;
export const validateWatchTarget = (v) => (WATCH_TARGETS.includes(v) ? { ok: true, value: v } : { ok: false, error: "invalid_target" });
const isTitle = (v) => typeof v === "string" && v.trim().length >= 1 && [...v.trim()].length <= WATCH_LIMITS.title && !/[\u0000-\u001f\u007f]/.test(v);
const range = (a, lo, hi, min, max, int = false) =>
  (int ? Number.isInteger : Number.isFinite)(a[lo]) && (int ? Number.isInteger : Number.isFinite)(a[hi]) && a[lo] >= min && a[hi] <= max && a[lo] <= a[hi];
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function watchGoal(g) {
  if (g == null || g?.type === "open") return { type: "open" };
  if (g?.type === "time" && num(...W.seconds)(g.seconds)) return { type: "time", seconds: g.seconds };
  if (g?.type === "distance" && num(...W.meters)(g.meters)) return { type: "distance", meters: g.meters };
  return null;
}
// Pace is seconds per km (60..1800 = 1:00 to 30:00 /km). min is the faster end. Ranges are inclusive.
function watchAlert(a) {
  switch (a?.type) {
    case "pace": return range(a, "min_sec_per_km", "max_sec_per_km", ...W.pace) ? { type: "pace", min_sec_per_km: a.min_sec_per_km, max_sec_per_km: a.max_sec_per_km } : null;
    case "heart_rate": return range(a, "min_bpm", "max_bpm", ...W.bpm, true) ? { type: "heart_rate", min_bpm: a.min_bpm, max_bpm: a.max_bpm } : null;
    case "heart_rate_zone": return intIn(...W.zone)(a.zone) ? { type: "heart_rate_zone", zone: a.zone } : null;
    case "power": return range(a, "min_watts", "max_watts", ...W.watts, true) ? { type: "power", min_watts: a.min_watts, max_watts: a.max_watts } : null;
    case "cadence": return range(a, "min_rpm", "max_rpm", ...W.rpm, true) ? { type: "cadence", min_rpm: a.min_rpm, max_rpm: a.max_rpm } : null;
    default: return null;
  }
}
function watchStep(s, withPurpose) {
  const out = {};
  if (withPurpose) {
    if (s.purpose !== "work" && s.purpose !== "recovery") return { error: "invalid_purpose" };
    out.purpose = s.purpose;
  }
  out.goal = watchGoal(s.goal);
  if (!out.goal) return { error: "invalid_goal" };
  if (s.alert != null) {
    out.alert = watchAlert(s.alert);
    if (!out.alert) return { error: "invalid_alert" };
  }
  return { value: out };
}

// send_workout_to_watch input. null counts as omitted for optional fields (models send it). date: the user's local date to do it (yesterday in Seoul .. 60 days ahead; one day of
// slack for users west of Korea); time optional "HH:MM" local. Unknown keys are dropped. All or nothing.
export function validateWatchWorkout(args, now = new Date()) {
  if (!plain(args)) return { ok: false, error: "invalid_json" };
  const t = validateWatchTarget(args.target ?? "apple_watch");
  if (!t.ok) return t;
  const target = t.value;
  if (!WATCH_SPORTS.includes(args.sport)) return { ok: false, error: "invalid_sport" };
  const location = args.location ?? "outdoor";
  if (location !== "outdoor" && location !== "indoor") return { ok: false, error: "invalid_location" };
  if (!isTitle(args.title)) return { ok: false, error: "invalid_title" };
  const first = seoulYesterday(now);
  const last = seoulDate(new Date(now.getTime() + WATCH_LIMITS.days_ahead * 86400000));
  if (!isRealDate(args.date) || args.date < first || args.date > last) return { ok: false, error: "invalid_date" };
  if (args.time != null && !(typeof args.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(args.time))) return { ok: false, error: "invalid_time" };
  const value = { target, sport: args.sport, location, title: args.title.trim(), date: args.date };
  if (args.time != null) value.time = args.time;
  if (args.warmup != null) {
    if (!plain(args.warmup)) return { ok: false, error: "invalid_warmup" };
    const s = watchStep(args.warmup, false);
    if (s.error) return { ok: false, error: s.error };
    value.warmup = s.value;
  }
  if (!Array.isArray(args.blocks) || args.blocks.length < 1 || args.blocks.length > WATCH_LIMITS.blocks) return { ok: false, error: "invalid_blocks" };
  value.blocks = [];
  for (const b of args.blocks) {
    if (!plain(b)) return { ok: false, error: "invalid_blocks" };
    const repeat = b.repeat ?? 1;
    if (!intIn(1, WATCH_LIMITS.repeat)(repeat)) return { ok: false, error: "invalid_repeat" };
    if (!Array.isArray(b.steps) || b.steps.length < 1 || b.steps.length > WATCH_LIMITS.steps) return { ok: false, error: "invalid_steps" };
    const steps = [];
    for (const st of b.steps) {
      if (!plain(st)) return { ok: false, error: "invalid_steps" };
      const s = watchStep(st, true);
      if (s.error) return { ok: false, error: s.error };
      steps.push(s.value);
    }
    value.blocks.push({ repeat, steps });
  }
  if (args.cooldown != null) {
    if (!plain(args.cooldown)) return { ok: false, error: "invalid_cooldown" };
    const s = watchStep(args.cooldown, false);
    if (s.error) return { ok: false, error: s.error };
    value.cooldown = s.value;
  }
  return { ok: true, value };
}

// get_watch_workouts input: how many, newest first (1..50, default 20).
export function validateWatchQuery(args) {
  const limit = args?.limit ?? 20;
  return intIn(1, WATCH_LIMITS.list)(limit) ? { ok: true, value: { limit } } : { ok: false, error: "invalid_limit" };
}

// POST /ingest/watch-workouts/ack body: {results?: [{id, ok, error?}], canceled?: [id]}, at least one, each 1..50.
// error: a short code from the app. canceled: ids the app removed from the watch after cancel_watch_workout.
export function validateWatchAck(body) {
  if (!plain(body)) return { ok: false, error: "invalid_json" };
  if (body.results === undefined && body.canceled === undefined) return { ok: false, error: "invalid_results" };
  const results = [];
  if (body.results !== undefined) {
    if (!Array.isArray(body.results) || body.results.length < 1 || body.results.length > WATCH_LIMITS.list) return { ok: false, error: "invalid_results" };
    for (const r of body.results) {
      if (!plain(r) || !Number.isSafeInteger(r.id) || r.id < 1) return { ok: false, error: "invalid_id" };
      if (typeof r.ok !== "boolean") return { ok: false, error: "invalid_ok" };
      if (r.error !== undefined && !(str(WATCH_ACK_ERROR_MAX)(r.error) && !/[\u0000-\u001f\u007f]/.test(r.error))) return { ok: false, error: "invalid_error" };
      results.push({ id: r.id, ok: r.ok, error: r.ok ? null : (r.error ?? "unknown") });
    }
  }
  const canceled = body.canceled ?? [];
  if (!Array.isArray(canceled) || (body.canceled !== undefined && canceled.length < 1) || canceled.length > WATCH_LIMITS.list
    || !canceled.every((id) => Number.isSafeInteger(id) && id > 0)) return { ok: false, error: "invalid_canceled" };
  return { ok: true, value: { results, canceled } };
}
