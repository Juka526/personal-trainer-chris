import { validateIngest, MAX_INGEST_CHARS, validateWatchAck, validateWatchTarget, WATCH_LIMITS, seoulYesterday } from "./lib/validate.js";
import { sha256Hex } from "./lib/token.js";
import { touchActive } from "./lib/account.js";
import { healthConsentExists } from "./auth/consents.js";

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
async function authUser(request, env) {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const row = token ? await env.DB.prepare(
    `SELECT t.user_id, ${healthConsentExists("t.user_id")} AS health_ok
     FROM ingest_tokens t WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
  ).bind(await sha256Hex(token)).first() : null;
  if (!row) return { response: json({ error: "unauthorized" }, 401) };
  if (!row.health_ok) return { response: json({ error: "health_consent_required" }, 403) };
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
