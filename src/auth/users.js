export async function upsertUser(db, provider, sub) {
  const found = await db.prepare("SELECT id FROM users WHERE provider = ? AND provider_sub = ?").bind(provider, sub).first();
  if (found) return found.id;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, provider, sub, now, now).run();
  return id;
}
