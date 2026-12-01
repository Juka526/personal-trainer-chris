-- Profile (#11): asked once, reused by calc_macros. Birth year, not age; weight stays in body_measurements.
CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sex TEXT,
  birth_year INTEGER,
  height_cm REAL,
  updated_at TEXT NOT NULL
);
