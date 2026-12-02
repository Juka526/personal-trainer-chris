-- Strength training logged from chat (#30): one row = one exercise at one weight x reps, done `sets` times.
-- Not linked to workouts (#16); the model pairs them by date.
CREATE TABLE strength_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  exercise TEXT NOT NULL,
  weight_kg REAL NOT NULL,
  reps INTEGER NOT NULL,
  sets INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_strength_sets_user_date ON strength_sets (user_id, date);
