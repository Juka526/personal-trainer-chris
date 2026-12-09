// Account lifecycle: activity tracking, full deletion, and the daily retention job.
// `oauth` is the library's OAuthHelpers (env.OAUTH_PROVIDER in a request, getOAuthApi(env) in cron).

export const INACTIVE_MONTHS = 12;
const REVOKED_TOKEN_DAYS = 30;
const USERS_PER_RUN = 20; // ponytail: ~15 KV/D1 calls per user keeps a run far under the 1000 subrequest cap; backlog drains over days
const PURGE_CURSOR_KEY = "cron:purge_cursor";

// At most one write per user per UTC day: the row is only touched when its stored day is older.
export async function touchActive(db, userId, now = new Date()) {
  await db.prepare("UPDATE users SET last_active_at = ? WHERE id = ? AND (last_active_at IS NULL OR last_active_at < ?)")
    .bind(now.toISOString(), userId, now.toISOString().slice(0, 10)).run();
}

// Shared by delete_my_data and the retention job. Grants go first so no token outlives the data.
export async function deleteUser(db, oauth, userId) {
  const ids = [];
  let cursor;
  do { // collect every page before revoking, so deletions can't shift the listing under us
    const page = await oauth.listUserGrants(userId, cursor ? { cursor } : undefined);
    ids.push(...page.items.map((g) => g.id));
    cursor = page.cursor;
  } while (cursor);
  for (const id of ids) await oauth.revokeGrant(id, userId);
  for (const sql of [
    "DELETE FROM body_measurements WHERE user_id = ?",
    "DELETE FROM health_daily WHERE user_id = ?",
    "DELETE FROM workout_heart_rate WHERE user_id = ?",
    "DELETE FROM workouts WHERE user_id = ?",
    "DELETE FROM plans WHERE user_id = ?",
    "DELETE FROM strength_sets WHERE user_id = ?",
    "DELETE FROM meal_logs WHERE user_id = ?",
    "DELETE FROM routines WHERE user_id = ?",
    "DELETE FROM watch_workouts WHERE user_id = ?",
    "DELETE FROM ingest_tokens WHERE user_id = ?",
    "DELETE FROM consents WHERE user_id = ?",
    "DELETE FROM profiles WHERE user_id = ?",
    "DELETE FROM inquiries WHERE user_id = ?",
    "DELETE FROM usage_events WHERE user_id = ?",
    "DELETE FROM users WHERE id = ?",
  ]) await db.prepare(sql).bind(userId).run();
}

export async function runRetention(env, oauth, now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - INACTIVE_MONTHS);
  const { results } = await env.DB.prepare("SELECT id FROM users WHERE last_active_at < ? LIMIT ?")
    .bind(cutoff.toISOString(), USERS_PER_RUN).all();
  for (const { id } of results) await deleteUser(env.DB, oauth, id);

  const tokenCutoff = new Date(now.getTime() - REVOKED_TOKEN_DAYS * 86400000).toISOString();
  const t = await env.DB.prepare("DELETE FROM ingest_tokens WHERE revoked_at < ?").bind(tokenCutoff).run();

  const purge = await oauth.purgeExpiredData({ cursor: (await env.OAUTH_KV.get(PURGE_CURSOR_KEY)) ?? undefined });
  if (purge.cursor) await env.OAUTH_KV.put(PURGE_CURSOR_KEY, purge.cursor);
  else await env.OAUTH_KV.delete(PURGE_CURSOR_KEY);

  return { deletedUsers: results.length, deletedTokens: t.meta.changes, purge };
}
