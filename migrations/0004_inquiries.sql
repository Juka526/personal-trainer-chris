-- Inquiries sent from chat via submit_inquiry (#12). The operator reads them with wrangler d1 execute.
CREATE TABLE inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_inquiries_user_created ON inquiries (user_id, created_at);
