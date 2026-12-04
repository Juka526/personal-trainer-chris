import { validateIngest, MAX_INGEST_CHARS, validateWatchAck, validateWatchTarget, WATCH_LIMITS, seoulDate } from "./lib/validate.js";
import { sha256Hex } from "./lib/token.js";
import { touchActive } from "./lib/account.js";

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
     type = excluded.type, start_at = excluded.start_at, end_at = excluded.end_at, distance_km = excluded.distance_km,
     energy_kcal = excluded.energy_kcal, source_app = excluded.source_app, received_at = excluded.received_at`;

// The ingest token (Authorization: Bearer) -> {user_id}, or null. Counts as activity for retention.
async function authUser(request, env) {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT user_id FROM ingest_tokens WHERE token_hash = ? AND revoked_at IS NULL",
  ).bind(await sha256Hex(token)).first();
  if (row) await touchActive(env.DB, row.user_id);
  return row;
}

export async function handleIngest(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const row = await authUser(request, env);
  if (!row) return json({ error: "unauthorized" }, 401);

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
  const row = await authUser(request, env);
  if (!row) return json({ error: "unauthorized" }, 401);
  const t = validateWatchTarget(new URL(request.url).searchParams.get("target"));
  if (!t.ok) return json({ error: t.error }, 400);
  const since = seoulDate(new Date(Date.now() - 86400000));
  const pending = await env.DB.prepare(
    `SELECT id, workout FROM watch_workouts WHERE user_id = ? AND target = ? AND status = 'pending' AND date >= ?
     ORDER BY date, id LIMIT ?`,
  ).bind(row.user_id, t.value, since, WATCH_LIMITS.list).all();
  const canceling = await env.DB.prepare("SELECT id FROM watch_workouts WHERE user_id = ? AND target = ? AND status = 'canceling' ORDER BY id LIMIT ?")
    .bind(row.user_id, t.value, WATCH_LIMITS.list).all();
  return json({ workouts: pending.results.map((r) => ({ id: r.id, ...JSON.parse(r.workout) })), cancel: canceling.results.map((r) => r.id) });
}

// POST /ingest/watch-workouts/ack (#64): the app reports which pending workouts it scheduled or failed to, and which
// canceled ones it removed from the watch. Only this user's rows in the expected state change, so a repeated or
// foreign id is a no-op. A workout scheduled after it was canceled from chat goes back to canceling (removed next run).
export async function handleWatchAck(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const row = await authUser(request, env);
  if (!row) return json({ error: "unauthorized" }, 401);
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
  const raced = env.DB.prepare("UPDATE watch_workouts SET status = 'canceling', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'canceled'");
  const removed = env.DB.prepare("UPDATE watch_workouts SET status = 'canceled', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'canceling'");
  const stmts = [
    ...v.value.results.map((r) => update.bind(r.ok ? "scheduled" : "failed", r.error, now, r.id, u)),
    ...v.value.results.filter((r) => r.ok).map((r) => raced.bind(now, r.id, u)),
    ...v.value.canceled.map((id) => removed.bind(now, id, u)),
  ];
  const res = await env.DB.batch(stmts);
  const n = v.value.results.length;
  // updated counts results and canceled rows; the raced re-marks are bookkeeping, not counted.
  const changed = (rs) => rs.reduce((a, r) => a + (r.meta?.changes ?? 0), 0);
  return json({ ok: true, updated: changed(res.slice(0, n)) + changed(res.slice(n + v.value.results.filter((r) => r.ok).length)) });
}
