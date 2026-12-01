import { validateIngest, MAX_INGEST_CHARS } from "./lib/validate.js";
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

export async function handleIngest(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "unauthorized" }, 401);
  const row = await env.DB.prepare(
    "SELECT user_id FROM ingest_tokens WHERE token_hash = ? AND revoked_at IS NULL",
  ).bind(await sha256Hex(token)).first();
  if (!row) return json({ error: "unauthorized" }, 401);
  await touchActive(env.DB, row.user_id);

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
