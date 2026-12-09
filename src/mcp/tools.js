import { validateBody, validateId, validateProfile, validateInquiry, validateHistoryQuery, validateFeatureArgs, INQUIRY_CATEGORIES, HISTORY_GROUPS, validatePlan, validatePlanQuery, PLAN_KINDS, MAX_PLAN_CHARS, MAX_PLAN_HISTORY, PLANS_PER_DAY, validateFoodQuery, MAX_FOOD_QUERY, MAX_FOOD_RESULTS, validateMeal, validateMealQuery, seoulDate, MEAL_TYPES, MAX_MEAL_ITEMS, MEAL_ROWS_PER_DAY, MAX_FOOD_NAME_CHARS, validateSets, validateSetQuery, validateSetDelete, validateCoachQuery, validateRoutine, MAX_ROUTINE_DAYS, MAX_ROUTINE_EXERCISES, MAX_ROUTINE_NAME, MAX_ROUTINE_DAY_NAME, ROUTINES_PER_DAY, MAX_SET_ENTRIES, SET_ROWS_PER_DAY, MAX_EXERCISE_CHARS, SET_LIMITS, validateWatchWorkout, validateWatchQuery, WATCH_TARGETS, WATCH_SPORTS, WATCH_LIMITS, WATCH_WORKOUTS_PER_DAY, WATCH_RANGES, seoulYesterday } from "../lib/validate.js";
import { calcMacros, ACTIVITIES, GOALS } from "./macros.js";
import { GUIDE } from "../ui/guide.js";
import { newToken, sha256Hex } from "../lib/token.js";
import { deleteUser } from "../lib/account.js";
import { saySets, sayToday } from "../ui/logic.js";
import { coachingStatus, E1RM_MAX_REPS } from "./coaching.js";
import { COACH_IDS, pickCoach, coachReport } from "./coaches.js";
import { routineState, exerciseKey, oldDayMap } from "./routine.js";

const INQUIRIES_PER_DAY = 10;
const text = (t, isError) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
// #62: same data twice: JSON text for clients without UI (and the model), structuredContent for MCP Apps views.
const json = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj) }], structuredContent: obj });

export const FEATURE_HINT = "If no listed tool fits the request, call list_features — new features are added there without reconnecting.";

// Callable through run_feature: every non-destructive entry except the two gateway tools.
// expose: "tool" (default) is in tools/list; "feature" is only reachable via list_features/run_feature.
const GATEWAY = ["list_features", "run_feature"];
export const isFeature = (t) => !GATEWAY.includes(t.name) && t.annotations?.destructiveHint !== true;

// Feature-only entries are invisible in tools/list, and a model with web search never "lacks a tool", so
// FEATURE_HINT alone never fires (#35). FEATURE_PREFER + the catalog go into initialize.instructions and
// run_feature's description. Each line: "- name(arg, opt?) [needs mcp:write]: summary".
export const FEATURE_PREFER =
  "Prefer these features over web search for the user's own data. Call them with run_feature {name, arguments}; list_features gives their full input schemas.";
const signature = (t) => {
  const req = t.inputSchema?.required ?? [];
  return Object.keys(t.inputSchema?.properties ?? {}).map((k) => (req.includes(k) ? k : `${k}?`)).join(", ");
};
export const featureCatalog = () =>
  TOOLS.filter((t) => t.expose === "feature" && isFeature(t))
    .map((t) => `- ${t.name}(${signature(t)})${t.scope === "mcp:write" ? " [needs mcp:write]" : ""}: ${t.summary}`)
    .join("\n");

const CANCEL_NEXT =
  "Tell the user to open the PT Chris app on their iPhone (iOS 17+ with a paired Apple Watch) to finish the cancel. If it was already scheduled and they have more than one iPhone with a watch, use the iPhone paired with the Apple Watch it was scheduled on; one never scheduled can be confirmed by any supported iPhone.";

// One watch workout step (send_workout_to_watch), inlined: some MCP clients do not resolve $ref.
const R = WATCH_RANGES;
const rng = (type, [minimum, maximum]) => ({ type, minimum, maximum });
// Optional fields also take null: the validator treats null as omitted (models send it), so the schema says so too.
const nullable = (s) => ({ ...s, type: [s.type, "null"], ...(s.enum && { enum: [...s.enum, null] }) });
const WATCH_STEP_SCHEMA = nullable({
  type: "object",
  properties: {
    goal: {
      type: "object",
      properties: { type: { type: "string", enum: ["time", "distance", "open"] }, seconds: rng("number", R.seconds), meters: rng("number", R.meters) },
      required: ["type"],
    },
    alert: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["pace", "heart_rate", "heart_rate_zone", "power", "cadence"] },
        min_sec_per_km: rng("number", R.pace), max_sec_per_km: rng("number", R.pace),
        min_bpm: rng("integer", R.bpm), max_bpm: rng("integer", R.bpm),
        zone: rng("integer", R.zone),
        min_watts: rng("integer", R.watts), max_watts: rng("integer", R.watts),
        min_rpm: rng("integer", R.rpm), max_rpm: rng("integer", R.rpm),
      },
      required: ["type"],
    },
  },
});
WATCH_STEP_SCHEMA.properties.goal = nullable(WATCH_STEP_SCHEMA.properties.goal);
WATCH_STEP_SCHEMA.properties.alert = nullable(WATCH_STEP_SCHEMA.properties.alert);

const PROFILE_FIELDS = ["sex", "birth_year", "height_cm"];
const LAST_SET_ROWS = 200; // get_today's last_sets.entries: one day's rows, capped (old dates can keep growing)
const MAX_ROWS = 1000;

const round2 = (x) => Math.round(x * 100) / 100;
const avg = (xs) => round2(xs.reduce((s, x) => s + x, 0) / xs.length);
// [[key, count]] by count desc, then key.
const countBy = (rows, key) => {
  const m = new Map();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || String(a[0] ?? "").localeCompare(String(b[0] ?? "")));
};
const PERIOD = {
  year: (d) => d.slice(0, 4),
  month: (d) => d.slice(0, 7),
  week: (d) => { // Monday of that week
    const t = new Date(d + "T00:00:00Z");
    return new Date(t - ((t.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
  },
};

// One summary per (period, device); rows arrive sorted by date, measured_at, id. Devices never mix.
function summarize(rows, group) {
  const groups = new Map();
  for (const r of rows) {
    const k = JSON.stringify([PERIOD[group](r.date), r.device]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups].map(([k, rs]) => {
    const [period, device] = JSON.parse(k);
    const w = rs.filter((r) => r.weight_kg != null);
    const ws = w.map((r) => r.weight_kg);
    const g = {
      period, device, count: rs.length, weight_count: w.length,
      avg_weight_kg: ws.length ? avg(ws) : null,
      min_weight_kg: ws.length ? Math.min(...ws) : null,
      max_weight_kg: ws.length ? Math.max(...ws) : null,
      first: w.length ? { date: w[0].date, weight_kg: w[0].weight_kg } : null,
      last: w.length ? { date: w.at(-1).date, weight_kg: w.at(-1).weight_kg } : null,
    };
    for (const m of ["body_fat_pct", "body_fat_kg", "skeletal_muscle_kg"]) {
      const xs = rs.map((r) => r[m]).filter((x) => x != null);
      if (xs.length) g[`avg_${m}`] = avg(xs);
    }
    return g;
  }).sort((a, b) => a.period.localeCompare(b.period) || String(a.device ?? "").localeCompare(String(b.device ?? "")));
}

// Stored profile + age (current year - birth year) + latest weight. Weight comes from whichever is newer:
// body_measurements (typed or read from a screenshot in chat) or health_daily (Apple Health / Health Connect
// sync, dated by weight_date when the sync sent one; dates past tomorrow are ignored). Same date: body_measurements wins, the user confirmed it (#52).
async function loadProfile(db, userId) {
  const p = await db.prepare("SELECT sex, birth_year, height_cm, activity, goal FROM profiles WHERE user_id = ?").bind(userId).first();
  const m = await db.prepare(
    `SELECT weight_kg, date FROM body_measurements WHERE user_id = ? AND weight_kg IS NOT NULL
     ORDER BY date DESC, measured_at DESC, id DESC LIMIT 1`,
  ).bind(userId).first();
  const h = await db.prepare(
    `SELECT weight_kg, COALESCE(weight_date, date) AS date FROM health_daily WHERE user_id = ? AND weight_kg IS NOT NULL
       AND COALESCE(weight_date, date) <= date('now', '+1 day')
     ORDER BY COALESCE(weight_date, date) DESC, date DESC LIMIT 1`,
  ).bind(userId).first();
  const w = h && (!m || h.date > m.date) ? { ...h, source: "health_sync" } : m ? { ...m, source: "body_measurement" } : null;
  const sex = p?.sex ?? null, birth_year = p?.birth_year ?? null, height_cm = p?.height_cm ?? null;
  return {
    sex, birth_year, height_cm, activity: p?.activity ?? null, goal: p?.goal ?? null,
    age: birth_year === null ? null : new Date().getUTCFullYear() - birth_year,
    weight_kg: w?.weight_kg ?? null, weight_date: w?.date ?? null, weight_source: w?.source ?? null,
    missing: PROFILE_FIELDS.filter((k) => p?.[k] == null),
  };
}

// calc_macros input: given values win, the rest come from the profile (activity/goal too, #53) and latest weight.
const BODY = ["sex", "age", "height_cm", "weight_kg"];
const MACRO_FIELDS = [...BODY, "activity", "goal"];
async function macroInput(db, userId, args = {}) {
  const input = { ...args }, used = {};
  if (MACRO_FIELDS.some((k) => input[k] == null)) {
    const p = await loadProfile(db, userId);
    const from = { sex: "profile", age: `profile (birth_year ${p.birth_year})`, height_cm: "profile", weight_kg: `${p.weight_source} ${p.weight_date}`,
      activity: "profile", goal: "profile" };
    for (const k of MACRO_FIELDS) {
      if (input[k] != null || p[k] == null) continue;
      input[k] = p[k];
      used[k] = from[k];
    }
  }
  return { input, used, missing: MACRO_FIELDS.filter((k) => input[k] == null) };
}

const MACROS = ["kcal", "protein_g", "carbs_g", "fat_g"];
const round1 = (x) => Math.round(x * 10) / 10;
const sumMacros = (rows) => Object.fromEntries(MACROS.map((k) => [k, round1(rows.reduce((t, r) => t + (r[k] ?? 0), 0))]));

// A date's meal totals against the saved target: {total, count, target, remaining} or {total, count, missing_target}.
async function mealStatus(db, userId, date) {
  const { results } = await db.prepare("SELECT kcal, protein_g, carbs_g, fat_g FROM meal_logs WHERE user_id = ? AND date = ?").bind(userId, date).all();
  const total = sumMacros(results);
  const m = await macroInput(db, userId);
  if (m.missing.length) return { total, count: results.length, missing_target: m.missing };
  let t;
  try { t = calcMacros(m.input); } catch (e) { return { total, count: results.length, missing_target: [e.message] }; }
  const target = { kcal: t.kcal, protein_g: t.protein_g, carbs_g: t.carbs_g, fat_g: t.fat_g };
  return { total, count: results.length, target, remaining: Object.fromEntries(MACROS.map((k) => [k, round1(target[k] - total[k])])) };
}

// #98: the current routine with the day that is up and each day prefilled from the newest sets; null when none saved.
const ROUTINE_LOOKBACK_DAYS = 180;
async function loadRoutine(db, userId, today) {
  const cur = await db.prepare("SELECT id, content, created_at FROM routines WHERE user_id = ? ORDER BY id DESC LIMIT 1").bind(userId).first();
  if (!cur) return null;
  const routine = JSON.parse(cur.content);
  const from = new Date(Date.parse(today + "T00:00:00Z") - ROUTINE_LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10);
  // the newest rows, oldest first
  const { results: rows } = await db.prepare(
    `SELECT date, exercise, weight_kg, reps, sets, routine_id, routine_day FROM (SELECT * FROM strength_sets
     WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC, id DESC LIMIT ?) ORDER BY date, id`,
  ).bind(userId, from, today, MAX_ROWS).all();
  // Prefill: each routine exercise's rows from the last date it was done, with no window, so an exercise done long ago
  // isn't shown as new. The newest date per stored name comes from SQL; names are compared in JS with exerciseKey
  // (SQL LOWER/REPLACE would miss non-ASCII case and other whitespace), then those dates' rows are read.
  const keys = new Set(routine.days.flatMap((d) => d.exercises.map((e) => exerciseKey(e.exercise))));
  const { results: names } = await db.prepare("SELECT exercise, MAX(date) AS d FROM strength_sets WHERE user_id = ? AND date <= ? GROUP BY exercise LIMIT ?")
    .bind(userId, today, MAX_ROWS).all();
  // ...and the newest before today, so a half-saved exercise today still shows the rest of last time's sets
  const { results: before } = await db.prepare("SELECT exercise, MAX(date) AS d FROM strength_sets WHERE user_id = ? AND date < ? GROUP BY exercise LIMIT ?")
    .bind(userId, today, MAX_ROWS).all();
  const newest = new Map(), prev = new Map();
  for (const n of names) { const k = exerciseKey(n.exercise); if (keys.has(k) && !(newest.get(k) >= n.d)) newest.set(k, n.d); }
  for (const n of before) { const k = exerciseKey(n.exercise); if (keys.has(k) && !(prev.get(k) >= n.d)) prev.set(k, n.d); }
  const pairs = [...names.filter((n) => newest.get(exerciseKey(n.exercise)) === n.d),
    ...before.filter((n) => newest.get(exerciseKey(n.exercise)) === today && prev.get(exerciseKey(n.exercise)) === n.d)].map((n) => [n.exercise, n.d]);
  const { results: lastRows } = pairs.length ? await db.prepare(
    `SELECT s.date, s.exercise, s.weight_kg, s.reps, s.sets FROM strength_sets s
     JOIN json_each(?2) j ON s.exercise = json_extract(j.value, '$[0]') AND s.date = json_extract(j.value, '$[1]')
     WHERE s.user_id = ?1 ORDER BY s.date DESC, s.id DESC LIMIT ?3`,
  ).bind(userId, JSON.stringify(pairs), MAX_ROWS).all() : { results: [] };
  lastRows.reverse(); // newest kept under the cap, then oldest first
  // Tags from earlier versions of the routine count when that version's day has the same name and exercises.
  const tagged = [...new Set(rows.map((r) => r.routine_id).filter((id) => id != null && id !== cur.id))];
  const { results: olds } = tagged.length ? await db.prepare("SELECT id, content FROM routines WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))")
    .bind(userId, JSON.stringify(tagged)).all() : { results: [] };
  const dayOf = oldDayMap(routine, cur.id, olds.map((o) => ({ id: o.id, days: JSON.parse(o.content).days })));
  return { id: cur.id, name: routine.name, created_at: cur.created_at, ...routineState(routine, rows, today, { routineId: cur.id, lastRows, dayOf }) };
}

// Weights on the local dates from..to, one per date: chat measurement wins over a synced one on the same date.
// The upper bound keeps an already stored mistaken-year row out of the trend (review #72).
async function weightPoints(db, userId, from, to) {
  const { results: bm } = await db.prepare(
    `SELECT date, weight_kg FROM body_measurements WHERE user_id = ? AND weight_kg IS NOT NULL AND date >= ? AND date <= ?
     ORDER BY date, measured_at, id`,
  ).bind(userId, from, to).all();
  const { results: hd } = await db.prepare(
    `SELECT COALESCE(weight_date, date) AS date, weight_kg FROM health_daily WHERE user_id = ? AND weight_kg IS NOT NULL
     AND COALESCE(weight_date, date) >= ? AND COALESCE(weight_date, date) <= ? ORDER BY date`,
  ).bind(userId, from, to).all();
  const by = new Map();
  for (const r of hd) by.set(r.date, { date: r.date, weight_kg: r.weight_kg, source: "health_sync" });
  for (const r of bm) by.set(r.date, { date: r.date, weight_kg: r.weight_kg, source: "body_measurement" }); // last of the day
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export const TOOLS = [
  {
    name: "log_body_measurement",
    scope: "mcp:write",
    description:
      "Save one body measurement for the user (weight, skeletal muscle mass, body fat). Values may come from what the user typed or from a screenshot of an InBody result or another app. Read the values carefully and confirm them with the user before calling. Units: kg and percent (convert lb to kg first). At least one metric is required. date is the measurement date, YYYY-MM-DD; ask the user if unsure.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "Measurement date YYYY-MM-DD" },
        measured_at: { type: "string", description: "Optional ISO time of day, for multiple measurements in one day" },
        weight_kg: { type: "number" },
        skeletal_muscle_kg: { type: "number" },
        body_fat_pct: { type: "number" },
        body_fat_kg: { type: "number" },
        source: { type: "string", enum: ["chat_text", "chat_screenshot"], description: "chat_screenshot if read from an image" },
        device: { type: "string", description: "e.g. 'InBody 770' or 'home scale'. Different devices are not directly comparable." },
      },
      required: ["date"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateBody(args);
      if (!v.ok) return text(v.error, true);
      const d = v.value;
      await env.DB.prepare(
        `INSERT INTO body_measurements (user_id, date, measured_at, weight_kg, skeletal_muscle_kg, body_fat_pct, body_fat_kg, source, device, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(userId, d.date, d.measured_at ?? null, d.weight_kg ?? null, d.skeletal_muscle_kg ?? null,
             d.body_fat_pct ?? null, d.body_fat_kg ?? null, d.source, d.device ?? null, new Date().toISOString()).run();
      return text(`saved ${d.date}`);
    },
  },
  {
    name: "get_body_history",
    ui: "weight",
    scope: "mcp:read",
    description:
      "The user's saved body measurements, oldest first. Range: last `days` (default 30, max 3650), or `from`/`to` (YYYY-MM-DD, inclusive; win over days), or `all: true`. `device` keeps one device/app only. For long-term trends start with `group: \"month\"` or `\"year\"`: per period and device you get count, avg/min/max/first/last weight (and avg body fat / muscle where recorded). The response also lists the applied from/to, total rows and the devices with counts. Values from different devices are not directly comparable: compare within one device. More than 1000 rows without group is too_many_rows.",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: 3650 },
        from: { type: "string", description: "YYYY-MM-DD" },
        to: { type: "string", description: "YYYY-MM-DD" },
        all: { type: "boolean", description: "Whole history" },
        device: { type: "string", description: "Only this device/app, as listed in `devices`" },
        group: { type: "string", enum: HISTORY_GROUPS, description: "Summarize per week (Monday date), month or year, per device" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateHistoryQuery(args);
      if (!v.ok) return text(v.error, true);
      const q = v.value;
      // ponytail: loads every row in range and groups in JS; fine for per-user body logs, push GROUP BY into SQL if users reach ~100k rows
      const { results } = await env.DB.prepare(
        `SELECT id, date, measured_at, weight_kg, skeletal_muscle_kg, body_fat_pct, body_fat_kg, source, device
         FROM body_measurements WHERE user_id = ?1 AND (?2 IS NULL OR date >= ?2) AND (?3 IS NULL OR date <= ?3) AND (?4 IS NULL OR device = ?4)
         ORDER BY date, measured_at, id`,
      ).bind(userId, q.from, q.to, q.device).all();
      if (q.group === "none" && results.length > MAX_ROWS)
        return text(`too_many_rows: ${results.length} rows (max ${MAX_ROWS}). Use group (week/month/year) or a narrower from/to.`, true);
      const meta = {
        from: q.from ?? results[0]?.date ?? null,
        to: q.to ?? results.at(-1)?.date ?? null,
        total: results.length,
        devices: countBy(results, (r) => r.device).map(([device, count]) => ({ device, count })),
      };
      return json(q.group === "none" ? { ...meta, rows: results } : { ...meta, group: q.group, groups: summarize(results, q.group) });
    },
  },
  {
    name: "delete_body_measurement",
    healthFree: true, // open without the health-data consent (deletion and the ways out never need it)
    scope: "mcp:write",
    description: "Delete ONE body measurement by id (get it from get_body_history). Confirm the date and values with the user before calling. Cannot be undone.",
    inputSchema: { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateId(args.id);
      if (!v.ok) return text(v.error, true);
      const r = await env.DB.prepare("DELETE FROM body_measurements WHERE id = ? AND user_id = ?").bind(v.value, userId).run();
      // Same answer for missing and someone else's id, so existence doesn't leak.
      return r.meta.changes ? text(`deleted ${v.value}`) : text("not_found", true);
    },
  },
  {
    name: "link_health",
    scope: "mcp:write",
    description:
      "Issue a new ingest token for the PT Chris Android app (Health Connect, including Samsung Health) or an iPhone Shortcut (Apple Health), which send steps, sleep, weight and workouts to this server. Any previous token for this user stops working, on every device. The token is shown only once; follow the instructions field in the response. Tell the user to keep it private.",
    inputSchema: { type: "object", properties: {} },
    // Revoking the old token is part of reissuing, not a destructive action.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(_args, { env, userId, origin }) {
      const token = newToken();
      const now = new Date().toISOString();
      await env.DB.prepare("UPDATE ingest_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, userId).run();
      await env.DB.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, ?, ?)").bind(await sha256Hex(token), userId, now).run();
      return text(JSON.stringify({
        token,
        // In the response, not only the tool description: clients may keep an old tools/list (#47 review).
        instructions:
          "Ask which the user uses. Android phone: give the token with app_steps only. iPhone with the PT Chris app already installed (a development build): give the token with app_steps too. Other iPhone: give the token with shortcut_steps together with endpoint, method and headers (the PT Chris iPhone app is not released yet, #21). Then give devices_note.",
        app_steps: [
          'If the app already has a token, tap "이 기기에서 토큰 지우기" first (the paste box shows only with no token).',
          'Open the PT Chris app, paste the whole token, and tap "저장".',
          "Android: if Health Connect is missing or outdated, install or update it from the Play Store.",
          "Android with Samsung Health: in Samsung Health > Settings > Health Connect, turn sync on, so Samsung Health data reaches the app.",
          'Tap "지금 동기화" and allow the health permissions it asks for.',
        ],
        devices_note: "One account has one token. Every device that sends data (the app on each phone, an iPhone Shortcut) must use this same token; any previous token stopped working just now.",
        endpoint: `${origin}/ingest/health`,
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body_example: { date: "YYYY-MM-DD", steps: 8000, sleep_hours: 7.2, weight_kg: 72.5, weight_date: "YYYY-MM-DD" },
        // Backfill: send many days as {days: [...]} (max 100) and/or workouts (max 100) in one request; all or nothing.
        days_example: { days: [{ date: "YYYY-MM-DD", steps: 8000 }, { date: "YYYY-MM-DD", sleep_hours: 6.5 }] },
        // Workouts may be sent without date. Same external_id again updates that workout.
        workouts_example: { workouts: [{ external_id: "source record id", type: "running", start_at: "ISO time", end_at: "ISO time", distance_km: 5.2, energy_kcal: 320, source_app: "Nike Run Club" }] },
        shortcut_steps: [
          "Shortcuts app > Automation > new Personal Automation > App (e.g. KakaoTalk) is Opened > Run Immediately. Not a time of day: iOS protects Health data while the phone is locked, so a timed run can fail.",
          "Find Health Samples: Steps, start date is yesterday; then Calculate Statistics > Sum.",
          "Find Health Samples: Sleep Analysis for last night; sum the asleep durations in hours.",
          "Find Health Samples: Weight, sort latest first, limit 1 (optional). If you send weight_kg, always send its date as weight_date: without it an old sample counts as the row date and can override a newer weight logged in chat.",
          "Format Date: yesterday as yyyy-MM-dd for date.",
          "Get Contents of URL: the endpoint above, Method POST, Headers Authorization and Content-Type as above, Request Body JSON with date and any of steps, sleep_hours, weight_kg, weight_date.",
          "At least one metric is required. Sending the same date again updates that day.",
        ],
      }));
    },
  },
  {
    name: "get_health_history",
    scope: "mcp:read",
    description: "List the user's daily health records sent by the PT Chris app (Health Connect / Apple Health) or an iPhone Shortcut (steps, sleep hours, weight) for the last N days (default 30, max 365), oldest first. Empty if nothing has been sent; suggest link_health.",
    inputSchema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 365 } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const days = Number.isInteger(args.days) && args.days >= 1 && args.days <= 365 ? args.days : 30;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      const { results } = await env.DB.prepare(
        `SELECT date, steps, sleep_hours, weight_kg, weight_date
         FROM health_daily WHERE user_id = ? AND date >= ? ORDER BY date`,
      ).bind(userId, since).all();
      return text(JSON.stringify(results));
    },
  },
  {
    name: "get_workout_history",
    scope: "mcp:read",
    expose: "feature",
    summary: "the user's workouts (runs, rides, gym) synced from Apple Health / Health Connect",
    description:
      "List the user's workouts sent from Apple Health / Health Connect (type, start/end, duration_min, distance_km, energy_kcal, source_app such as 'Nike Run Club' or 'Garmin Connect') that started in the last N days (default 30, max 365), oldest first. start_at/end_at are UTC; convert to the user's local time before naming a day. Empty if nothing has been sent; suggest link_health.",
    inputSchema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 365 } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const days = Number.isInteger(args.days) && args.days >= 1 && args.days <= 365 ? args.days : 30;
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const { results } = await env.DB.prepare(
        `SELECT type, start_at, end_at, CAST(ROUND((julianday(end_at) - julianday(start_at)) * 1440) AS INTEGER) AS duration_min,
                distance_km, energy_kcal, source_app
         FROM workouts WHERE user_id = ? AND start_at >= ? ORDER BY start_at`,
      ).bind(userId, since).all();
      return text(JSON.stringify(results));
    },
  },
  {
    name: "get_profile",
    scope: "mcp:read",
    description:
      "Get the user's saved profile (sex, birth_year, height_cm), `target` (daily kcal and macros from calc_macros once every input is known, else null), age (current year - birth_year), latest weight with its date and `weight_source` (body_measurement = logged in chat, health_sync = Apple Health / Health Connect; the newer one wins), saved `activity` and `goal` (used for daily targets), and `missing` profile fields. Call this first in every pt-chris conversation. In clients that show its card, the user fills empty fields there, so point them to the card instead of asking field by field; otherwise, if anything is in `missing`, ask the user for it and save it with set_profile before giving plans or macros. " + FEATURE_HINT,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    ui: "profile",
    async run(_args, { env, userId }) {
      const p = await loadProfile(env.DB, userId);
      // #73: the card shows the daily target from the same calcMacros as calc_macros, once every input is known
      let target = null;
      try { target = calcMacros({ sex: p.sex, age: p.age, height_cm: p.height_cm, weight_kg: p.weight_kg, activity: p.activity, goal: p.goal }); } catch {}
      return json({ ...p, target });
    },
  },
  {
    name: "set_profile",
    scope: "mcp:write",
    description:
      "Save the user's basic profile. Any subset of sex, birth_year, height_cm, activity, goal; only the given fields change. Store birth year, not age (if the user gives an age, confirm the birth year). activity and goal are the defaults for calc_macros and the daily target in log_meal / get_today; save them once the user agrees on them. Weight is not part of the profile: use log_body_measurement.",
    inputSchema: {
      type: "object",
      properties: {
        sex: { type: "string", enum: ["male", "female"] },
        birth_year: { type: "integer", description: "e.g. 2003" },
        height_cm: { type: "number", minimum: 100, maximum: 250 },
        activity: { type: "string", enum: ACTIVITIES },
        goal: { type: "string", enum: GOALS },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateProfile(args);
      if (!v.ok) return text(v.error, true);
      const d = v.value;
      await env.DB.prepare(
        `INSERT INTO profiles (user_id, sex, birth_year, height_cm, activity, goal, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET sex = COALESCE(excluded.sex, sex), birth_year = COALESCE(excluded.birth_year, birth_year),
           height_cm = COALESCE(excluded.height_cm, height_cm), activity = COALESCE(excluded.activity, activity),
           goal = COALESCE(excluded.goal, goal), updated_at = excluded.updated_at`,
      ).bind(userId, d.sex ?? null, d.birth_year ?? null, d.height_cm ?? null, d.activity ?? null, d.goal ?? null, new Date().toISOString()).run();
      return text(`saved ${Object.keys(d).join(", ")}`);
    },
  },
  {
    name: "calc_macros",
    scope: "mcp:read",
    description:
      "Estimate daily calories and macros (Mifflin-St Jeor, activity factor, goal adjustment; protein 2.2 g/kg, fat 0.8 g/kg). A rough estimate, not medical advice. Nothing is saved. Every input is optional: omitted sex, age, height_cm, activity and goal come from the saved profile (get_profile), weight_kg from the latest weight (chat measurement or health sync, whichever is newer); given ones win. `used` shows which values were filled in. On missing_<field>, ask the user, save it with set_profile (or log_body_measurement for weight), then call again.",
    inputSchema: {
      type: "object",
      properties: {
        sex: { type: "string", enum: ["male", "female"] },
        age: { type: "integer" }, height_cm: { type: "number" }, weight_kg: { type: "number" },
        activity: { type: "string", enum: ACTIVITIES },
        goal: { type: "string", enum: GOALS },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const { input, used, missing } = await macroInput(env.DB, userId, args);
      if (missing.length) return text(missing.map((k) => `missing_${k}`).join(", "), true);
      try { return text(JSON.stringify({ ...calcMacros(input), used })); } catch (e) { return text(e.message, true); }
    },
  },
  {
    name: "submit_inquiry",
    healthFree: true, // open without the health-data consent (deletion and the ways out never need it)
    scope: "mcp:write",
    description:
      "Send the user's inquiry, bug report or feature request to the service operator. Call it when the user asks to 문의/신고/건의/report. Write the message in the user's words; do not add their health data unless they asked to include it.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: INQUIRY_CATEGORIES },
        message: { type: "string", minLength: 1, maxLength: 2000 },
      },
      required: ["category", "message"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateInquiry(args);
      if (!v.ok) return text(v.error, true);
      const now = new Date();
      // ponytail: count-then-insert isn't atomic; parallel calls can slip past by a few, fine for abuse control
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM inquiries WHERE user_id = ? AND created_at > ?")
        .bind(userId, new Date(now.getTime() - 86400000).toISOString()).first();
      if (recent.n >= INQUIRIES_PER_DAY) return text("rate_limited", true);
      const created_at = now.toISOString();
      const r = await env.DB.prepare("INSERT INTO inquiries (user_id, category, message, created_at) VALUES (?, ?, ?, ?)")
        .bind(userId, v.value.category, v.value.message, created_at).run();
      return text(JSON.stringify({ id: r.meta.last_row_id, created_at }));
    },
  },
  {
    name: "save_plan",
    scope: "mcp:write",
    expose: "feature",
    summary: "save a workout or diet plan the user agreed to",
    description:
      "Save a workout or diet plan the user has AGREED to, so later chats (any client) continue from it. You write the plan; the server only stores it. Before writing one, ground it in get_profile, get_body_history, get_health_history, get_workout_history and calc_macros. Save only after the user agrees, then tell them it is saved. Each save adds a new version; the newest per kind is the current plan (older ones stay as history). Plain text or JSON, max 8000 characters.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: PLAN_KINDS },
        content: { type: "string", minLength: 1, maxLength: MAX_PLAN_CHARS, description: "The full agreed plan, self-contained (goal, schedule, targets)" },
      },
      required: ["kind", "content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validatePlan(args);
      if (!v.ok) return text(v.error, true);
      const now = new Date();
      // ponytail: count-then-insert isn't atomic; parallel calls can slip past by a few, fine for abuse control
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM plans WHERE user_id = ? AND created_at > ?")
        .bind(userId, new Date(now.getTime() - 86400000).toISOString()).first();
      if (recent.n >= PLANS_PER_DAY) return text("rate_limited", true);
      const created_at = now.toISOString();
      const r = await env.DB.prepare("INSERT INTO plans (user_id, kind, content, created_at) VALUES (?, ?, ?, ?)")
        .bind(userId, v.value.kind, v.value.content, created_at).run();
      return text(JSON.stringify({ id: r.meta.last_row_id, kind: v.value.kind, created_at }));
    },
  },
  {
    name: "get_current_plan",
    scope: "mcp:read",
    expose: "feature",
    summary: "the user's current saved workout / diet plan",
    description:
      "Get the user's current (newest saved) workout and/or diet plan with its date, or null if none. Call it when the user asks about their plan or before adjusting it, and continue from it instead of starting over. history: n also returns up to n older versions (newest first) to compare what changed.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: PLAN_KINDS, description: "Omit for both" },
        history: { type: "integer", minimum: 0, maximum: MAX_PLAN_HISTORY },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validatePlanQuery(args);
      if (!v.ok) return text(v.error, true);
      const out = {};
      for (const kind of v.value.kinds) {
        const { results } = await env.DB.prepare(
          "SELECT id, content, created_at FROM plans WHERE user_id = ? AND kind = ? ORDER BY id DESC LIMIT ?",
        ).bind(userId, kind, v.value.history + 1).all();
        const [cur, ...previous] = results;
        out[kind] = cur ? { ...cur, ...(v.value.history ? { previous } : {}) } : null;
      }
      return text(JSON.stringify(out));
    },
  },
  {
    name: "search_food",
    scope: "mcp:read",
    // A direct tool, not a feature (#38): Claude chooses tools by their listed name/description, and as a feature
    // it lost to web search unless the user named this connector. The one non-destructive tool added after #24.
    description:
      "Use this instead of web search for calories (kcal) or nutrients of any Korean food or dish (김치찌개, 제육볶음, 비빔밥, school meals, franchise menus): it returns official values with their source. Look up Korean dishes (home, restaurant, school meal, franchise menu) in the national food nutrition DB (MFDS 식품영양성분 DB, via data.go.kr). Returns kcal, protein, fat and carbs per 100 g/ml and per one serving, with origin (e.g. 가정식, 외식), brand for franchise items, and source/version. Use it whenever the user asks about the calories or nutrients of a food, and answer with these numbers and the source. Query in Korean; all words must match the name or brand (e.g. '김치찌개', '돼지고기 김치찌개'). Several rows may share a name with different origins; pick the one that fits or show the range. Rows whose origin says '재료량 기반 산출' (school/company meals and some restaurant dishes) are computed from recipe ingredient amounts and published per 100 ml even for solid food such as rice; they are listed after lab-analyzed rows, so prefer the analyzed values and call computed ones approximate. If the food is not in the DB, tell the user any number you give is an estimate. To record what the user ate, pass the row's food_code and the eaten amount to log_meal.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: MAX_FOOD_QUERY },
        limit: { type: "integer", minimum: 1, maximum: MAX_FOOD_RESULTS, description: "Default 10" },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env }) {
      const v = validateFoodQuery(args);
      if (!v.ok) return text(v.error, true);
      const { query, words, limit } = v.value;
      const like = (w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      // ponytail: LIKE full scan over ~20k rows; switch to FTS5 if it gets slow or results get weak.
      const { results } = await env.DB.prepare(
        `SELECT code, name, origin, brand, unit, kcal, protein_g, fat_g, carbs_g, serving, source, source_version FROM foods
         WHERE ${words.map(() => "(name || ' ' || IFNULL(brand, '')) LIKE ? ESCAPE '\\'").join(" AND ")}
         ORDER BY name = ? DESC, origin LIKE '%재료량%' ASC, length(name), code LIMIT ?`,
      ).bind(...words.map(like), query, limit).all();
      const per = (f, k) => (f[k] === null ? null : Math.round((f[k] * f.serving) / 10) / 10);
      const out = results.map((f) => ({
        food_code: f.code,
        name: f.name,
        origin: f.origin,
        ...(f.brand ? { brand: f.brand } : {}),
        per_100: { unit: f.unit, kcal: f.kcal, protein_g: f.protein_g, fat_g: f.fat_g, carbs_g: f.carbs_g },
        serving: f.serving === null ? null
          : { amount: `${f.serving}${f.unit}`, kcal: per(f, "kcal"), protein_g: per(f, "protein_g"), fat_g: per(f, "fat_g"), carbs_g: per(f, "carbs_g") },
        source: f.source,
        source_version: f.source_version,
      }));
      return text(JSON.stringify({
        dataset: "식품의약품안전처 전국통합식품영양성분정보(음식)표준데이터 (공공데이터포털)",
        results: out,
        ...(out.length ? {} : { note: "Not in the DB. If you give numbers anyway, tell the user they are an estimate." }),
      }));
    },
  },
  {
    name: "log_meal",
    ui: "meal",
    scope: "mcp:write",
    // A direct tool, not a feature (#53, user decision): the most frequent action, chosen by its listed name.
    description:
      "Save what the user ate, e.g. '점심에 제육볶음 1인분 먹었어'. For Korean food call search_food first and pass its food_code with the amount in g or ml (one serving = search_food's serving.amount): the server computes kcal and macros from the official DB and ignores numbers you send. Only if the food is not in the DB, find its nutrition on the web and pass kcal (and protein_g, carbs_g, fat_g if known) for the eaten amount, with source_url (https) of the page you used; never invent numbers. If the amount or values are unclear, ask the user. date is the user's local date (default today in Korea). Each call adds rows: do not resend after a success. Returns what was saved with each item's source, the meal and day totals, and the remaining calories and macros against the saved target (or missing_target: ask for those values and save them with set_profile, or log_body_measurement for weight_kg).",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD, the user's local date; default today" },
        meal_type: { type: "string", enum: MEAL_TYPES },
        items: {
          type: "array", minItems: 1, maxItems: MAX_MEAL_ITEMS,
          items: {
            type: "object",
            properties: {
              name: { type: "string", maxLength: MAX_FOOD_NAME_CHARS, description: "As the user says it" },
              amount: { type: "number", exclusiveMinimum: 0, maximum: 5000, description: "Eaten amount in g or ml" },
              unit: { type: "string", enum: ["g", "ml"], description: "DB foods: must match the food's unit (default: the food's). Web foods: default g" },
              food_code: { type: "string", description: "From search_food. Omit only for foods not in the DB" },
              kcal: { type: "number", minimum: 0, maximum: 10000, description: "Web foods only: for the eaten amount" },
              protein_g: { type: "number", minimum: 0, maximum: 1000 },
              carbs_g: { type: "number", minimum: 0, maximum: 1000 },
              fat_g: { type: "number", minimum: 0, maximum: 1000 },
              source_url: { type: "string", description: "Web foods only: the https page the values came from" },
            },
            required: ["name", "amount"],
          },
        },
      },
      required: ["meal_type", "items"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateMeal(args);
      if (!v.ok) return text(v.error, true);
      const { date, meal_type, items } = v.value;
      const codes = [...new Set(items.filter((i) => i.food_code).map((i) => i.food_code))];
      const foods = new Map();
      if (codes.length) {
        const { results } = await env.DB.prepare(
          `SELECT code, unit, kcal, protein_g, carbs_g, fat_g, source, source_version FROM foods WHERE code IN (${codes.map(() => "?").join(", ")})`,
        ).bind(...codes).all();
        for (const f of results) foods.set(f.code, f);
      }
      const rows = [];
      for (const it of items) {
        if (it.source === "web") { rows.push(it); continue; }
        const f = foods.get(it.food_code);
        if (!f) return text("invalid_food_code: not in the DB. Use a code from search_food, or web values with source_url.", true);
        if (it.unit !== undefined && it.unit !== f.unit) return text(`invalid_unit: ${it.name} is measured in ${f.unit}`, true);
        const per = (k) => (f[k] === null ? null : round1((f[k] * it.amount) / 100));
        rows.push({ name: it.name, amount: it.amount, unit: f.unit, food_code: f.code, kcal: per("kcal"), protein_g: per("protein_g"),
          carbs_g: per("carbs_g"), fat_g: per("fat_g"), source: "food_db", source_name: `${f.source} ${f.source_version}` });
      }
      const now = new Date();
      // ponytail: count-then-insert isn't atomic; parallel calls can slip past by a few, fine for abuse control
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM meal_logs WHERE user_id = ? AND created_at > ?")
        .bind(userId, new Date(now.getTime() - 86400000).toISOString()).first();
      if (recent.n + rows.length > MEAL_ROWS_PER_DAY) return text("rate_limited", true);
      const insert = env.DB.prepare(
        `INSERT INTO meal_logs (user_id, date, meal_type, food_name, food_code, amount, unit, kcal, protein_g, carbs_g, fat_g, source, source_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      await env.DB.batch(rows.map((r) => insert.bind(userId, date, meal_type, r.name, r.food_code ?? null, r.amount, r.unit, r.kcal,
        r.protein_g, r.carbs_g, r.fat_g, r.source, r.source_url ?? null, now.toISOString())));
      const saved = rows.map(({ food_code, ...r }) => r);
      const { total, count, ...status } = await mealStatus(env.DB, userId, date);
      return json({ date, meal_type, saved, meal_total: sumMacros(rows), day_total: total, meals_logged_on_date: count, ...status });
    },
  },
  {
    name: "get_meal_log",
    scope: "mcp:read",
    expose: "feature",
    summary: "the user's logged meals by date, with daily totals and each item's source",
    description:
      "List meals the user logged with log_meal, by local date (oldest first): each day's total kcal / protein / carbs / fat and its items (meal_type, name, amount, values, source: food_db with source_name, or web with source_url). Range: the last `days` dates including today (default 7, max 90), or from/to (inclusive). Use it for questions about past eating or to compare days.",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: 90 },
        from: { type: "string", description: "YYYY-MM-DD" },
        to: { type: "string", description: "YYYY-MM-DD" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateMealQuery(args);
      if (!v.ok) return text(v.error, true);
      const { results } = await env.DB.prepare(
        `SELECT m.date, m.meal_type, m.food_name AS name, m.amount, m.unit, m.kcal, m.protein_g, m.carbs_g, m.fat_g, m.source, m.source_url,
                f.source AS db_source, f.source_version
         FROM meal_logs m LEFT JOIN foods f ON f.code = m.food_code
         WHERE m.user_id = ? AND m.date >= ? AND m.date <= ? ORDER BY m.date, m.id LIMIT ?`,
      ).bind(userId, v.value.from, v.value.to, MAX_ROWS + 1).all();
      if (results.length > MAX_ROWS) return text(`too_many_rows: more than ${MAX_ROWS} rows. Use a smaller range.`, true);
      const days = new Map();
      for (const { db_source, source_version, source_url, date, ...r } of results) {
        const item = { ...r, ...(r.source === "web" ? { source_url } : { source_name: db_source ? `${db_source} ${source_version}` : "food_db" }) };
        if (!days.has(date)) days.set(date, []);
        days.get(date).push(item);
      }
      return text(JSON.stringify({ from: v.value.from, to: v.value.to,
        days: [...days].map(([date, items]) => ({ date, total: sumMacros(items), items })) }));
    },
  },
  {
    name: "save_routine",
    scope: "mcp:write",
    expose: "feature",
    summary: "save the user's own workout routine (days of exercises) for the self-trainer",
    description:
      "Self-trainer (#98): save the routine the user already follows, e.g. '월 가슴·삼두, 수 하체, 금 등·이두'. Turn what they say into days in their order, each with exercises {exercise, sets, reps, weight_kg (0 or omitted = bodyweight)}; use exercise names already in get_set_history so last time's numbers carry over. Write their routine, not a new program, and confirm it back before saving. Each save adds a version; the newest is current. The workout card (get_today) then starts the day that is up, prefilled from last time.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: MAX_ROUTINE_NAME, description: "e.g. 3분할" },
        days: {
          type: "array", minItems: 1, maxItems: MAX_ROUTINE_DAYS, description: "In the order the user rotates through them",
          items: {
            type: "object",
            properties: {
              name: { type: "string", maxLength: MAX_ROUTINE_DAY_NAME, description: "e.g. A 가슴·삼두" },
              exercises: {
                type: "array", minItems: 1, maxItems: MAX_ROUTINE_EXERCISES,
                items: {
                  type: "object",
                  properties: {
                    exercise: { type: "string", maxLength: MAX_EXERCISE_CHARS },
                    sets: { type: "integer", minimum: SET_LIMITS.sets[0], maximum: SET_LIMITS.sets[1] },
                    reps: { type: "integer", minimum: SET_LIMITS.reps[0], maximum: SET_LIMITS.reps[1] },
                    weight_kg: { type: "number", minimum: SET_LIMITS.weight_kg[0], maximum: SET_LIMITS.weight_kg[1], description: "Starting weight; omit for bodyweight" },
                  },
                  required: ["exercise", "sets", "reps"],
                },
              },
            },
            required: ["name", "exercises"],
          },
        },
      },
      required: ["days"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateRoutine(args);
      if (!v.ok) return text(v.error, true);
      const now = new Date();
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM routines WHERE user_id = ? AND created_at > ?")
        .bind(userId, new Date(now.getTime() - 86400000).toISOString()).first();
      if (recent.n >= ROUTINES_PER_DAY) return text("rate_limited", true);
      const created_at = now.toISOString();
      const r = await env.DB.prepare("INSERT INTO routines (user_id, content, created_at) VALUES (?, ?, ?)")
        .bind(userId, JSON.stringify(v.value), created_at).run();
      return text(JSON.stringify({ id: r.meta.last_row_id, name: v.value.name, days: v.value.days.length, created_at }));
    },
  },
  {
    name: "get_routine",
    scope: "mcp:read",
    expose: "feature",
    summary: "the user's own routine, the day that is up next, and each day prefilled from last time",
    description:
      "Self-trainer (#98): the user's current routine or null. today.index is the day that is up (the one after the newest session that matches a day; done_today when today's sets already match it), and each day's entries are what they did the last time for each exercise (target: true = never done, the routine's own numbers). today.uncertain: two days share the same exercises and the last session wasn't saved from the card, so ask which day they did. Use it to answer '오늘 뭐 할 차례야?' and to continue their routine as it is.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(_args, { env, userId }) {
      return text(JSON.stringify(await loadRoutine(env.DB, userId, seoulDate(new Date()))));
    },
  },
  {
    name: "get_today",
    ui: "today",
    scope: "mcp:read",
    // A direct tool (#53, user decision): answers "오늘 뭐 해?" in one call.
    description:
      "Everything for today in one call, for '오늘 뭐 해?', '오늘 얼마나 먹었어?' or a daily check-in: today's local date (Korea), the current workout and diet plans, today's meals total vs the saved target and what remains (or missing_target), today's synced steps, the latest weight and the last 7 days of weights with the change, the last synced workout, the last logged strength sets, and the user's own routine if saved (routine.today.index = the day that is up, each day's entries prefilled from last time; self-trainer, #98: follow it, don't rewrite it). The plan is free text: decide today's session (e.g. A/B/C) from it and the last workout / sets dates. Prefer this over calling the separate history tools one by one.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(_args, { env, userId }) {
      const db = env.DB, now = new Date();
      const date = seoulDate(now);
      const plans = {};
      for (const kind of PLAN_KINDS) {
        plans[kind] = await db.prepare("SELECT content, created_at FROM plans WHERE user_id = ? AND kind = ? ORDER BY id DESC LIMIT 1").bind(userId, kind).first();
      }
      const meals = await mealStatus(db, userId, date);
      const steps = (await db.prepare("SELECT steps FROM health_daily WHERE user_id = ? AND date = ?").bind(userId, date).first())?.steps ?? null;
      const p = await loadProfile(db, userId);
      const points = await weightPoints(db, userId, seoulDate(new Date(now.getTime() - 6 * 86400000)), date);
      const weight = {
        latest: p.weight_kg === null ? null : { weight_kg: p.weight_kg, date: p.weight_date, source: p.weight_source },
        last_7_days: points,
        ...(points.length >= 2 ? { change_kg: round1(points.at(-1).weight_kg - points[0].weight_kg) } : {}),
      };
      const last_workout = await db.prepare(
        `SELECT type, start_at, end_at, CAST(ROUND((julianday(end_at) - julianday(start_at)) * 1440) AS INTEGER) AS duration_min,
                distance_km, energy_kcal, source_app FROM workouts WHERE user_id = ? ORDER BY start_at DESC LIMIT 1`,
      ).bind(userId).first();
      const lastSetDate = (await db.prepare("SELECT MAX(date) AS d FROM strength_sets WHERE user_id = ?").bind(userId).first())?.d ?? null;
      let last_sets = null;
      if (lastSetDate) {
        const { results } = await db.prepare("SELECT exercise, weight_kg, reps, sets FROM strength_sets WHERE user_id = ? AND date = ? ORDER BY id LIMIT ?")
          .bind(userId, lastSetDate, LAST_SET_ROWS).all();
        // entries: that session's rows in order, which prefill the workout card's set table (#62)
        last_sets = { date: lastSetDate, exercises: [...new Set(results.map((r) => r.exercise))], entries: results.map((r) => ({ ...r })) };
      }
      const routine = await loadRoutine(db, userId, date);
      const out = { date, plans, meals, steps, weight, last_workout, last_sets, routine };
      return json({ ...out, say: sayToday(out) });
    },
  },
  {
    name: "log_sets",
    scope: "mcp:write",
    expose: "feature",
    summary: "save strength sets the user did, from chat; entries: [{exercise, weight_kg, reps, sets?}]",
    description:
      "Save strength training the user reports in chat, e.g. '오늘 벤치 60kg 10회 3세트, 스쿼트 80kg 5회'. One entry = one exercise at one weight and rep count, done `sets` times (default 1); use separate entries when weight or reps change between sets. weight_kg 0 = bodyweight. date is the user's local date (YYYY-MM-DD, not in the future). Reuse an exercise name already in get_set_history ('벤치프레스' rather than a new spelling) so progress stays in one series. Each call adds rows, so do not resend after a success; to correct a mistake, delete_sets that exercise and date, then log it again. Confirm back what you saved. Kept separate from synced workouts (get_workout_history); show them together by date.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD, the user's local date" },
        entries: {
          type: "array", minItems: 1, maxItems: MAX_SET_ENTRIES,
          items: {
            type: "object",
            properties: {
              exercise: { type: "string", maxLength: MAX_EXERCISE_CHARS, description: "As the user says it, e.g. 벤치프레스" },
              weight_kg: { type: "number", minimum: SET_LIMITS.weight_kg[0], maximum: SET_LIMITS.weight_kg[1] },
              reps: { type: "integer", minimum: SET_LIMITS.reps[0], maximum: SET_LIMITS.reps[1] },
              sets: { type: "integer", minimum: SET_LIMITS.sets[0], maximum: SET_LIMITS.sets[1], description: "Default 1" },
            },
            required: ["exercise", "weight_kg", "reps"],
          },
        },
        routine: {
          type: "object", description: "Only from the workout card: the routine id and 0-based day it followed (#98). Omit in chat.",
          properties: { id: { type: "integer", minimum: 1 }, day: { type: "integer", minimum: 0, maximum: MAX_ROUTINE_DAYS - 1 } },
          required: ["id", "day"],
        },
      },
      required: ["date", "entries"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateSets(args);
      if (!v.ok) return text(v.error, true);
      const now = new Date();
      // ponytail: count-then-insert isn't atomic; parallel calls can slip past by a few, fine for abuse control
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM strength_sets WHERE user_id = ? AND created_at > ?")
        .bind(userId, new Date(now.getTime() - 86400000).toISOString()).first();
      if (recent.n + v.value.entries.length > SET_ROWS_PER_DAY) return text("rate_limited", true);
      const insert = env.DB.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at, routine_id, routine_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
      const rt = v.value.routine ?? { id: null, day: null };
      await env.DB.batch(v.value.entries.map((e) => insert.bind(userId, v.value.date, e.exercise, e.weight_kg, e.reps, e.sets, now.toISOString(), rt.id, rt.day)));
      return json({ saved: v.value.entries.length, date: v.value.date, say: saySets(v.value.entries) });
    },
  },
  {
    name: "get_set_history",
    scope: "mcp:read",
    expose: "feature",
    summary: "the user's logged strength sets, to track progress and suggest the next load",
    description:
      "List the user's logged strength sets from the last N dates including today (UTC date; default 30, max 365), oldest first: date, exercise, weight_kg, reps, sets and volume_kg (weight x reps x sets, 0 for bodyweight, so compare reps there). exercise filters by part of the name ('벤치' matches '벤치프레스'). More than 1000 rows is too_many_rows: narrow days or exercise. Use it before suggesting the next weight or reps (progressive overload), and pair it with get_workout_history by date.",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: 365 },
        exercise: { type: "string", maxLength: MAX_EXERCISE_CHARS },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateSetQuery(args);
      if (!v.ok) return text(v.error, true);
      const since = new Date(Date.now() - (v.value.days - 1) * 86400000).toISOString().slice(0, 10);
      const like = v.value.exercise === undefined ? "%" : `%${v.value.exercise.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const { results } = await env.DB.prepare(
        `SELECT date, exercise, weight_kg, reps, sets, ROUND(weight_kg * reps * sets, 1) AS volume_kg FROM strength_sets
         WHERE user_id = ? AND date >= ? AND exercise LIKE ? ESCAPE '\\' ORDER BY date, id LIMIT ?`,
      ).bind(userId, since, like, MAX_ROWS + 1).all();
      if (results.length > MAX_ROWS) return text(`too_many_rows: more than ${MAX_ROWS} rows. Use a smaller days or an exercise filter.`, true);
      return text(JSON.stringify(results));
    },
  },
  {
    name: "get_coaching_status",
    ui: "coach",
    scope: "mcp:read",
    // A direct tool, not a feature (#93, user decision): the coach card is MCP Apps UI, and only tools/list entries
    // carry _meta.ui; a feature answered through run_feature would show no card.
    description:
      "The user's coach, for '요즘 내 운동 어때?', '코치 불러줘', '이번 주 더 해도 돼?', '정체기야?' or before changing a plan. The saved goal picks the coach (cut = 감량 코치, maintain = 건강·체력 코치, bulk = 근성장 코치; no goal = 건강·체력 코치 and a goal_missing signal); a user with a saved routine gets self = 셀프 트레이너 (#98), who follows their routine (get_routine) instead of changing it; pass `coach` only when the user asks for a different one. Computed from the user's own data: load (workout minutes last 7 days vs weekly average of 28 days = acwr, flag low/ok/high/spike/no_data), strength (best estimated 1RM per exercise, last 14 days vs the 14 before; best reps for bodyweight), recovery (days since last session, active days, 7-day sleep if synced), body (14-day weight change, weekly rate as % of body weight), nutrition (average of the logged days among the last 7 finished days, today excluded, vs target); load needs 28 days of workout history, weight signals need weights at least 7 days apart. `signals` are already ranked by this coach, each with a Korean message and level (warn/good/info): base advice on them in that order, do not contradict them, and say which data is missing instead of guessing. Speak as the coach: follow `coach.brief`, start from its mission. Pass on the disclaimer when giving training or diet changes.",
    inputSchema: {
      type: "object",
      properties: { coach: { type: "string", enum: COACH_IDS, description: "Only when the user asks for a coach other than their goal's" } },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateCoachQuery(args);
      if (!v.ok) return text(v.error, true);
      const db = env.DB, now = new Date(), today = seoulDate(now);
      const from = seoulDate(new Date(now.getTime() - 27 * 86400000));
      // Workouts are UTC instants; the user's local date is UTC+9 (seoulDate).
      const { results: workouts } = await db.prepare(
        `SELECT type, date(start_at, '+9 hours') AS date, CAST(ROUND((julianday(end_at) - julianday(start_at)) * 1440) AS INTEGER) AS duration_min
         FROM workouts WHERE user_id = ? AND date(start_at, '+9 hours') >= ? ORDER BY start_at`,
      ).bind(userId, from).all();
      const { results: sets } = await db.prepare(
        // Aggregated per date and exercise in SQL (best e1RM with the same 12-rep cap as e1rm(), best bodyweight reps,
        // volume), so no row cap can cut the comparison window: at most 28 days x the day's distinct exercises.
        `SELECT date, exercise,
           MAX(CASE WHEN weight_kg > 0 THEN CASE WHEN reps = 1 THEN weight_kg ELSE weight_kg * (1 + MIN(reps, ?3) / 30.0) END END) AS best_e1rm,
           MAX(CASE WHEN weight_kg = 0 THEN reps END) AS best_reps, SUM(weight_kg * reps * sets) AS volume_kg
         FROM strength_sets WHERE user_id = ?1 AND date >= ?2 AND date <= ?4 GROUP BY date, exercise`,
      ).bind(userId, from, E1RM_MAX_REPS, today).all();
      // The last session may be older than the window: needed for days_since_last_session.
      const last = await db.prepare(
        `SELECT MAX(d) AS d FROM (SELECT MAX(date(start_at, '+9 hours')) AS d FROM workouts WHERE user_id = ?1 AND date(start_at, '+9 hours') <= ?2
         UNION ALL SELECT MAX(date) FROM strength_sets WHERE user_id = ?1 AND date <= ?2)`,
      ).bind(userId, today).first();
      // The oldest workout tells whether there are 28 days of history for the load ratio.
      const first = await db.prepare("SELECT MIN(date(start_at, '+9 hours')) AS d FROM workouts WHERE user_id = ? AND date(start_at, '+9 hours') <= ?")
        .bind(userId, today).first();
      const { results: sleep } = await db.prepare("SELECT date, sleep_hours FROM health_daily WHERE user_id = ? AND date >= ? AND sleep_hours IS NOT NULL")
        .bind(userId, from).all();
      const { results: meals } = await db.prepare(
        // protein only when every meal of the day has it; otherwise unknown (null), not a low total
        "SELECT date, SUM(kcal) AS kcal, CASE WHEN COUNT(protein_g) = COUNT(*) THEN SUM(protein_g) END AS protein_g FROM meal_logs WHERE user_id = ? AND date >= ? GROUP BY date",
      ).bind(userId, from).all();
      const weights = await weightPoints(db, userId, from, today);
      const saved = (await db.prepare("SELECT goal FROM profiles WHERE user_id = ?").bind(userId).first())?.goal ?? null;
      const hasRoutine = !!(await db.prepare("SELECT 1 AS x FROM routines WHERE user_id = ? LIMIT 1").bind(userId).first());
      const coach = pickCoach(saved, v.value.coach, hasRoutine);
      // A requested goal coach judges by its own goal: weight direction and the calorie target follow it.
      const goal = coach.chosen_by === "request" && GOALS.includes(coach.id) ? coach.id : coach.saved_goal;
      // The target needs a goal: the coach's, else maintain (no saved goal), so a missing goal never hides it.
      const m = await macroInput(db, userId, { goal: goal ?? "maintain" });
      let target = null;
      if (!m.missing.length) try { target = calcMacros(m.input); } catch {}
      const status = coachingStatus({ today, workouts, sets, sleep, weights, meals, goal, target,
        last_session_date: last?.d ?? null, first_workout_date: first?.d ?? null });
      return json(coachReport(status, coach));
    },
  },
  {
    name: "send_workout_to_watch",
    scope: "mcp:write",
    expose: "feature",
    summary: "send a structured workout (intervals, distance/time goals, pace/HR targets) to the user's Apple Watch",
    description:
      "Queue a structured workout for the user's watch (#64). Now: Apple Watch only (iPhone iOS 17+, watchOS 10+; pace and power targets need iOS 17.4+, otherwise the workout fails with ios_too_old). The PT Chris iPhone app picks it up the next time the user opens it and schedules it with Apple WorkoutKit; it then shows in the Watch Workout app under PT Chris on that date. Garmin and Galaxy Watch are not supported yet; say so rather than sending. " +
      "Confirm the plan with the user first (sport, date, steps, targets). Structure: optional warmup, 1-10 blocks each repeated `repeat` times (default 1) with 1-10 steps (purpose work|recovery), optional cooldown. " +
      "Each step: goal {type:'time', seconds} | {type:'distance', meters} | {type:'open'} (default open) and optional alert: pace {min_sec_per_km (faster end), max_sec_per_km}, heart_rate {min_bpm, max_bpm}, heart_rate_zone {zone 1-5}, power {min_watts, max_watts} or cadence {min_rpm, max_rpm}. " +
      "date is the user's local date, from yesterday to 60 days ahead in Korea time (yesterday allows for users west of Korea; a date already past on the phone is scheduled for today), time optional HH:MM. Each call queues one more workout, so do not resend after a success; to change one, cancel_watch_workout it and send the corrected workout. " +
      "If app_linked is false in the response, the user has no app token yet: walk them through link_health and the app first. Check delivery later with get_watch_workouts (pending -> scheduled or failed with an error code).",
    inputSchema: {
      type: "object",
      properties: {
        target: nullable({ type: "string", enum: WATCH_TARGETS, description: "Default apple_watch" }),
        sport: { type: "string", enum: WATCH_SPORTS },
        location: nullable({ type: "string", enum: ["outdoor", "indoor"], description: "Default outdoor; indoor for treadmill / indoor bike" }),
        title: { type: "string", maxLength: WATCH_LIMITS.title, description: "Shown on the watch, e.g. 400m 인터벌 5회" },
        date: { type: "string", description: "YYYY-MM-DD, the user's local date" },
        time: nullable({ type: "string", description: "HH:MM local, optional" }),
        warmup: WATCH_STEP_SCHEMA,
        blocks: {
          type: "array", minItems: 1, maxItems: WATCH_LIMITS.blocks,
          items: {
            type: "object",
            properties: {
              repeat: nullable({ type: "integer", minimum: 1, maximum: WATCH_LIMITS.repeat }),
              steps: {
                type: "array", minItems: 1, maxItems: WATCH_LIMITS.steps,
                items: { ...WATCH_STEP_SCHEMA, type: "object", properties: { purpose: { type: "string", enum: ["work", "recovery"] }, ...WATCH_STEP_SCHEMA.properties }, required: ["purpose"] },
              },
            },
            required: ["steps"],
          },
        },
        cooldown: WATCH_STEP_SCHEMA,
      },
      required: ["sport", "title", "date", "blocks"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateWatchWorkout(args);
      if (!v.ok) return text(v.error, true);
      const now = new Date();
      // ponytail: count-then-insert isn't atomic; parallel calls can slip past by a few, fine for abuse control
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM watch_workouts WHERE user_id = ? AND created_at > ?")
        .bind(userId, new Date(now.getTime() - 86400000).toISOString()).first();
      if (recent.n >= WATCH_WORKOUTS_PER_DAY) return text("rate_limited", true);
      const w = v.value;
      const r = await env.DB.prepare("INSERT INTO watch_workouts (user_id, target, date, title, workout, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(userId, w.target, w.date, w.title, JSON.stringify(w), now.toISOString()).run();
      const linked = await env.DB.prepare("SELECT 1 AS x FROM ingest_tokens WHERE user_id = ? AND revoked_at IS NULL LIMIT 1").bind(userId).first();
      return text(JSON.stringify({
        id: r.meta.last_row_id, status: "pending", target: w.target, date: w.date, title: w.title, app_linked: !!linked,
        next: "Tell the user to open the PT Chris app on their iPhone (iOS 17+) and allow workout scheduling; the workout then appears in the Apple Watch Workout app under PT Chris.",
      }));
    },
  },
  {
    name: "get_watch_workouts",
    scope: "mcp:read",
    expose: "feature",
    summary: "workouts sent to the user's watch and whether each reached it (pending / scheduled / failed / expired)",
    description:
      "List workouts sent with send_workout_to_watch, newest first (limit 1-50, default 20): id, target, date, title, status and error. pending = the PT Chris app has not picked it up yet (ask the user to open the app; it also stays pending while the watch's schedule is full of upcoming workouts; past PT Chris workouts are cleared from the watch automatically to make room); scheduled = it was put on the watch (a past-dated one may since have been cleared from a full watch to make room); failed = the app could not schedule it, with an error code such as unsupported_sport, unsupported_goal, unsupported_alert, ios_too_old or invalid_plan; expired = its date passed while still pending (usually the app never picked it up, but rarely it is on the watch with its report lost: ask the user to check the watch before sending it again with a new date); canceling / canceled = cancel_watch_workout was called (canceling: finished the next time the app opens on a supported iPhone; one already scheduled is removed by the iPhone paired with the Apple Watch it was scheduled on).",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: WATCH_LIMITS.list } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateWatchQuery(args);
      if (!v.ok) return text(v.error, true);
      const { results } = await env.DB.prepare(
        `SELECT id, target, date, title, CASE WHEN status = 'pending' AND date < ? THEN 'expired' ELSE status END AS status, error, created_at
         FROM watch_workouts WHERE user_id = ? ORDER BY id DESC LIMIT ?`,
      ).bind(seoulYesterday(), userId, v.value.limit).all();
      return text(JSON.stringify(results));
    },
  },
  {
    name: "cancel_watch_workout",
    healthFree: true, // open without the health-data consent (deletion and the ways out never need it)
    scope: "mcp:write",
    description:
      "Cancel ONE workout sent with send_workout_to_watch (id from get_watch_workouts or the send response). Pending, expired or scheduled workouts become canceling: they are no longer sent, and the next time the user opens the PT Chris app on a supported iPhone (iOS 17+ with a paired Apple Watch) it removes them from that watch, or confirms they are not there, and they become canceled. Usually that is the user's one iPhone. A workout that was never scheduled can be confirmed by any supported iPhone; one already scheduled should be handled on the iPhone paired with the Apple Watch the workout was scheduled on (matters only if the user has two iPhones with watches). If the app is opened only on unsupported iPhones, it stays canceling. failed, canceling or canceled workouts are not_cancelable. To change a workout, cancel it and send the corrected one. Confirm the title and date with the user before calling. Cannot be undone.",
    inputSchema: { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateId(args?.id);
      if (!v.ok) return text(v.error, true);
      const row = await env.DB.prepare("SELECT status, date FROM watch_workouts WHERE id = ? AND user_id = ?").bind(v.value, userId).first();
      if (!row) return text("not_found: no workout with that id. Check get_watch_workouts.", true);
      // Pending goes through the app too: it may already be on the watch with its ack lost (review of e8ea9c3).
      // The app removes it, or confirms it isn't there, then acks canceled.
      const next = row.status === "pending" || row.status === "scheduled" ? "canceling" : null;
      if (!next) return text(`not_cancelable: the workout is ${row.status}.`, true);
      // Guarded on the status just read, so an app ack landing in between can't be overwritten.
      const r = await env.DB.prepare("UPDATE watch_workouts SET status = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = ?")
        .bind(next, new Date().toISOString(), v.value, userId, row.status).run();
      if (!r.meta.changes) return text("conflict: the workout changed just now. Check get_watch_workouts and try again.", true);
      // In the response too: clients may still hold an older description (review of e57ea34).
      return text(JSON.stringify({ id: v.value, status: next, next: CANCEL_NEXT }));
    },
  },
  {
    name: "delete_sets",
    healthFree: true, // open without the health-data consent (deletion and the ways out never need it)
    scope: "mcp:write",
    description:
      "Delete ALL logged strength sets of ONE exercise on ONE date (the exercise name must match get_set_history exactly). To correct a log, delete then call log_sets again with every set of that exercise for that date. Confirm the date, exercise and the rows that will go with the user before calling. Cannot be undone.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD as shown in get_set_history" },
        exercise: { type: "string", maxLength: MAX_EXERCISE_CHARS, description: "Exact name from get_set_history" },
      },
      required: ["date", "exercise"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      const v = validateSetDelete(args);
      if (!v.ok) return text(v.error, true);
      const r = await env.DB.prepare("DELETE FROM strength_sets WHERE user_id = ? AND date = ? AND exercise = ?").bind(userId, v.value.date, v.value.exercise).run();
      if (!r.meta.changes) return text("not_found: no sets with that exact exercise name on that date. Check get_set_history.", true);
      return text(JSON.stringify({ deleted: r.meta.changes, date: v.value.date, exercise: v.value.exercise }));
    },
  },
  {
    name: "list_features",
    healthFree: true, // open without the health-data consent (deletion and the ways out never need it)
    scope: "mcp:read",
    description: "List every feature run_feature can run (name, description, inputSchema, scope, readOnly). Also call it when the user asks what pt-chris can do or how to use it: clients with UI show a guide card whose buttons send example requests. " + FEATURE_HINT,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    ui: "guide",
    async run() {
      const features = TOOLS.filter(isFeature).map((t) => ({
        name: t.name, description: t.description, inputSchema: t.inputSchema, scope: t.scope, readOnly: t.annotations?.readOnlyHint === true,
      }));
      // #80: the text stays the feature array the model reads; the guide card gets it plus the user-facing guide
      return { ...text(JSON.stringify(features)), structuredContent: { features, guide: GUIDE } };
    },
  },
  {
    name: "run_feature",
    scope: "mcp:read", // the target feature's own scope is checked below
    get description() {
      return `Runs one of these features. ${FEATURE_PREFER}\n${featureCatalog()}`;
    },
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, arguments: { type: "object", description: "Input matching the feature's inputSchema" } },
      required: ["name"],
    },
    // Not read-only: it can run write features. Not destructive: destructive ones are refused.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, ctx) {
      const f = TOOLS.find((t) => t.name === args.name && !GATEWAY.includes(t.name));
      if (!f) return text("unknown_feature", true);
      if (!isFeature(f)) return text("destructive_feature_requires_dedicated_tool", true);
      if (!ctx.scopes.includes(f.scope)) return text("insufficient_scope", true);
      const v = validateFeatureArgs(args.arguments);
      if (!v.ok) return text(v.error, true);
      return f.run(v.value, ctx);
    },
  },
  {
    name: "delete_my_data",
    healthFree: true, // open without the health-data consent (deletion and the ways out never need it)
    scope: "mcp:write",
    description: "Permanently delete ALL of this user's saved data (measurements, health records, workouts, plans, strength sets, meals, inquiries, usage records, tokens, account) and sign out every connected app. Cannot be undone. Only call after the user clearly asks for it, with confirm=true.",
    inputSchema: { type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(args, { env, userId }) {
      if (args.confirm !== true) return text("confirm_required", true);
      await deleteUser(env.DB, env.OAUTH_PROVIDER, userId);
      return text("deleted");
    },
  },
];
