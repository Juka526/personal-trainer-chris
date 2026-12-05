-- The user's own workout routine for the self-trainer (#98): JSON {name, days: [{name, exercises: [...]}]}, checked
-- by validateRoutine. History is kept; the newest row is the current routine.
CREATE TABLE routines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_routines_user ON routines (user_id, id);
