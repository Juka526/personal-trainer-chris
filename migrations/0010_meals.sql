-- #53: meals logged from chat, and the daily target inputs kept with the profile.
-- Saved targets: calc_macros / log_meal / get_today use them when the call does not give activity or goal.
ALTER TABLE profiles ADD COLUMN activity TEXT;
ALTER TABLE profiles ADD COLUMN goal TEXT;

-- One row = one food in one meal. Values are for `amount` (not per 100). source 'food_db' = computed by the server
-- from foods (food_code); 'web' = values the model found on the web, with the page in source_url.
CREATE TABLE meal_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, -- the user's local (Asia/Seoul) date
  meal_type TEXT NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack')),
  food_name TEXT NOT NULL,
  food_code TEXT,
  amount REAL NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml')),
  kcal REAL NOT NULL,
  protein_g REAL,
  carbs_g REAL,
  fat_g REAL,
  source TEXT NOT NULL CHECK (source IN ('food_db', 'web')),
  source_url TEXT,
  created_at TEXT NOT NULL,
  CHECK ((source = 'food_db' AND food_code IS NOT NULL) OR (source = 'web' AND source_url IS NOT NULL))
);
CREATE INDEX idx_meal_logs_user_date ON meal_logs (user_id, date);
