import { validateIngest, MAX_INGEST_CHARS, validateWatchAck, validateWatchTarget, WATCH_LIMITS, seoulYesterday, seoulDate, validateHistoryDays, validateWorkoutHr, validateHrId } from "./lib/validate.js";
import { sha256Hex } from "./lib/token.js";
import { touchActive } from "./lib/account.js";
import { hrMaxFromBirthYear, hrStats } from "./lib/heart.js";
import { healthConsentExists, heartRateConsentExists } from "./auth/consents.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

const UPSERT_DAY =
  `INSERT INTO health_daily (user_id, date, weight_date, weight_kg, steps, sleep_hours, received_at)
   VALUES (?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT (user_id, date) DO UPDATE SET
     weight_date = COALESCE(excluded.weight_date, weight_date),
     weight_kg = COALESCE(excluded.weight_kg, weight_kg),
     steps = COALESCE(excluded.steps, steps),
     sleep_hours = COALESCE(excluded.sleep_hours, sleep_hours),
     received_at = excluded.received_at`;
const UPSERT_WORKOUT =
  `INSERT INTO workouts (user_id, external_id, type, start_at, end_at, distance_km, energy_kcal, source_app, received_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT (user_id, external_id) DO UPDATE SET
     type = excluded.type, start_at = excluded.start_at, end_at = excluded.end_at,
     -- a resend whose totals failed to read this time keeps the saved ones (#91, #114 automatic resends)
     distance_km = COALESCE(excluded.distance_km, distance_km), energy_kcal = COALESCE(excluded.energy_kcal, energy_kcal),
     source_app = excluded.source_app, received_at = excluded.received_at`;

// The ingest token (Authorization: Bearer) -> {row} with row.user_id, or {response} to send back: 401 for a missing
// or revoked token, 403 health_consent_required for an account without the separate health-data consent (it has to
// reconnect the connector first). Only an allowed request counts as activity for retention.
// needHr (#125): the heart-rate endpoints also need a consent whose text lists heart rate (403
// heart_rate_consent_required), refused before touchActive like the other refusals.
async function authUser(request, env, { needHr = false } = {}) {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const row = token ? await env.DB.prepare(
    `SELECT t.user_id, ${healthConsentExists("t.user_id")} AS health_ok, ${heartRateConsentExists("t.user_id")} AS hr_ok
     FROM ingest_tokens t WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
  ).bind(await sha256Hex(token)).first() : null;
  if (!row) return { response: json({ error: "unauthorized" }, 401) };
  if (!row.health_ok) return { response: json({ error: "health_consent_required" }, 403) };
  if (needHr && !row.hr_ok) return { response: json({ error: "heart_rate_consent_required" }, 403) };
  await touchActive(env.DB, row.user_id);
  return { row };
}

export async function handleIngest(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const { row, response } = await authUser(request, env);
  if (response) return response;

  const text = await request.text();
  if (text.length > MAX_INGEST_CHARS) return json({ error: "payload_too_large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: "invalid_json" }, 400); }

  // Everything is validated first, then written in one D1 batch: one transaction (all or nothing),
  // and it counts as a single query against the per-request query limit.
  const v = validateIngest(body);
  if (!v.ok) return json({ error: v.error }, 400);
  const now = new Date().toISOString();
  const u = row.user_id;
  await env.DB.batch([
    ...v.value.days.map((d) => env.DB.prepare(UPSERT_DAY)
      .bind(u, d.date, d.weight_date ?? null, d.weight_kg ?? null, d.steps ?? null, d.sleep_hours ?? null, now)),
    ...v.value.workouts.map((w) => env.DB.prepare(UPSERT_WORKOUT)
      .bind(u, w.external_id, w.type, w.start_at, w.end_at, w.distance_km ?? null, w.energy_kcal ?? null, w.source_app ?? null, now)),
  ]);
  return json({ ok: true, days: v.value.days.length, workouts: v.value.workouts.length });
}

// GET /ingest/watch-workouts?target=apple_watch (#64): this user's pending workouts for that watch, oldest date
// first, each as the validated workout plus its id (dates before yesterday in Seoul are stale and left out), and
// `cancel`: ids canceled from chat that are on the watch, for the app to remove there.
export async function handleWatchWorkouts(request, env) {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const { row, response } = await authUser(request, env);
  if (response) return response;
  const t = validateWatchTarget(new URL(request.url).searchParams.get("target"));
  if (!t.ok) return json({ error: t.error }, 400);
  const since = seoulYesterday();
  const pending = await env.DB.prepare(
    `SELECT id, workout FROM watch_workouts WHERE user_id = ? AND target = ? AND status = 'pending' AND date >= ?
     ORDER BY date, id LIMIT ?`,
  ).bind(row.user_id, t.value, since, WATCH_LIMITS.list).all();
  const canceling = await env.DB.prepare("SELECT id FROM watch_workouts WHERE user_id = ? AND target = ? AND status = 'canceling' ORDER BY id LIMIT ?")
    .bind(row.user_id, t.value, WATCH_LIMITS.list).all();
  return json({ workouts: pending.results.map((r) => ({ id: r.id, ...JSON.parse(r.workout) })), cancel: canceling.results.map((r) => r.id) });
}

// POST /ingest/watch-workouts/ack (#64): the app reports which pending workouts it scheduled or failed to, and which
// canceling ones are now off the watch. Only this user's rows in the expected state change, so a repeated, late
// or foreign id is a no-op (a late ok for a workout canceled meanwhile leaves it canceling: removed next run).
export async function handleWatchAck(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const { row, response } = await authUser(request, env);
  if (response) return response;
  const text = await request.text();
  if (text.length > MAX_INGEST_CHARS) return json({ error: "payload_too_large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: "invalid_json" }, 400); }
  const v = validateWatchAck(body);
  if (!v.ok) return json({ error: v.error }, 400);
  const now = new Date().toISOString();
  const u = row.user_id;
  const update = env.DB.prepare(
    "UPDATE watch_workouts SET status = ?, error = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
  );
  const removed = env.DB.prepare("UPDATE watch_workouts SET status = 'canceled', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'canceling'");
  const res = await env.DB.batch([
    ...v.value.results.map((r) => update.bind(r.ok ? "scheduled" : "failed", r.error, now, r.id, u)),
    ...v.value.canceled.map((id) => removed.bind(now, id, u)),
  ]);
  return json({ ok: true, updated: res.reduce((n, r) => n + (r.meta?.changes ?? 0), 0) });
}

// GET /ingest/workouts?days=N (#125): the app's 기록 screen. This user's synced workouts that started in the last N
// days (newest first) and the strength sets logged from chat on those dates. Read-only; the app merges overlapping
// records from different apps itself (app/src/history.js, #56 rule).
const FEED_LIMITS = { workouts: 500, sets: 1000 };
export async function handleWorkoutHistory(request, env) {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const { row, response } = await authUser(request, env);
  if (response) return response;
  const d = validateHistoryDays(new URL(request.url).searchParams.get("days"));
  if (!d.ok) return json({ error: d.error }, 400);
  const since = new Date(Date.now() - d.value * 86400000);
  const workouts = await env.DB.prepare(
    `SELECT w.external_id AS id, w.type, w.start_at, w.end_at, w.distance_km, w.energy_kcal, w.source_app, h.bucket_sec, h.bpm
     FROM workouts w LEFT JOIN workout_heart_rate h ON h.user_id = w.user_id AND h.external_id = w.external_id
     WHERE w.user_id = ? AND w.start_at >= ? ORDER BY w.start_at DESC LIMIT ?`,
  ).bind(row.user_id, since.toISOString(), FEED_LIMITS.workouts).all();
  // #125 stage 2: zones by % of max HR estimated from the profile's birth year; no birth year, no zones.
  const profile = await env.DB.prepare("SELECT birth_year FROM profiles WHERE user_id = ?").bind(row.user_id).first();
  const hrMax = hrMaxFromBirthYear(profile?.birth_year ?? null);
  const sets = await env.DB.prepare(
    `SELECT date, exercise, weight_kg, reps, sets FROM strength_sets WHERE user_id = ? AND date >= ?
     ORDER BY date DESC, id LIMIT ?`,
  ).bind(row.user_id, seoulDate(since), FEED_LIMITS.sets).all();
  // hr_consent false: consented before heart rate was in the text, so none is shown (or accepted) until reconnecting.
  const hrOk = !!row.hr_ok;
  return json({
    hr_consent: hrOk,
    hr_max: hrMax ? { bpm: hrMax, basis: "age" } : null,
    workouts: workouts.results.map(({ bucket_sec, bpm, ...w }) => ({ ...w, hr: hrOk && bpm ? hrStats(JSON.parse(bpm), bucket_sec, hrMax) : null })),
    sets: sets.results,
  });
}

// /ingest/workout-hr (#125 stage 2). POST {workouts: [{external_id, bucket_sec, bpm}]}: heart rate during workouts
// already synced through /ingest/health; ones the server doesn't have (yet) are skipped, and `saved` lists the rest so
// the app resends only those. GET ?id=: one workout's buckets for the detail graph.
const UPSERT_HR =
  `INSERT INTO workout_heart_rate (user_id, external_id, bucket_sec, bpm, received_at)
   SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workouts WHERE user_id = ? AND external_id = ?)
   ON CONFLICT (user_id, external_id) DO UPDATE SET bucket_sec = excluded.bucket_sec, bpm = excluded.bpm, received_at = excluded.received_at`;
export async function handleWorkoutHr(request, env) {
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const { row, response } = await authUser(request, env, { needHr: true });
  if (response) return response;
  const u = row.user_id;
  if (request.method === "GET") {
    const v = validateHrId(new URL(request.url).searchParams.get("id"));
    if (!v.ok) return json({ error: v.error }, 400);
    const id = v.value;
    const r = await env.DB.prepare(
      `SELECT w.external_id AS id, w.start_at, h.bucket_sec, h.bpm FROM workout_heart_rate h
       JOIN workouts w ON w.user_id = h.user_id AND w.external_id = h.external_id WHERE h.user_id = ? AND h.external_id = ?`,
    ).bind(u, id).first();
    if (!r) return json({ error: "not_found" }, 404);
    return json({ ...r, bpm: JSON.parse(r.bpm) });
  }
  const text = await request.text();
  if (text.length > MAX_INGEST_CHARS) return json({ error: "payload_too_large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: "invalid_json" }, 400); }
  const v = validateWorkoutHr(body);
  if (!v.ok) return json({ error: v.error }, 400);
  const now = new Date().toISOString();
  const res = await env.DB.batch(v.value.map((w) =>
    env.DB.prepare(UPSERT_HR).bind(u, w.external_id, w.bucket_sec, JSON.stringify(w.bpm), now, u, w.external_id)));
  return json({ ok: true, saved: v.value.filter((_, i) => (res[i].meta?.changes ?? 0) > 0).map((w) => w.external_id) });
}
