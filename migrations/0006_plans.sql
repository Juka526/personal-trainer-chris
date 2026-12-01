-- Workout / diet plans the model wrote and the user agreed to (#4). History is kept; the newest row per kind is current.
CREATE TABLE plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('workout', 'diet')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_plans_user_kind ON plans (user_id, kind, id);
