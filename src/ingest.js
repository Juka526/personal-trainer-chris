import { validateHealth } from "./lib/validate.js";
import { sha256Hex } from "./lib/token.js";
import { touchActive } from "./lib/account.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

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
  if (text.length > 4096) return json({ error: "payload_too_large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: "invalid_json" }, 400); }

  const v = validateHealth(body);
  if (!v.ok) return json({ error: v.error }, 400);
  const d = v.value;

  await env.DB.prepare(
    `INSERT INTO health_daily (user_id, date, weight_date, weight_kg, steps, sleep_hours, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, date) DO UPDATE SET
       weight_date = COALESCE(excluded.weight_date, weight_date),
       weight_kg = COALESCE(excluded.weight_kg, weight_kg),
       steps = COALESCE(excluded.steps, steps),
       sleep_hours = COALESCE(excluded.sleep_hours, sleep_hours),
       received_at = excluded.received_at`,
  ).bind(row.user_id, d.date, d.weight_date ?? null, d.weight_kg ?? null, d.steps ?? null,
         d.sleep_hours ?? null, new Date().toISOString()).run();

  return json({ ok: true });
}
