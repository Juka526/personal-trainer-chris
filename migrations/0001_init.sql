CREATE TABLE users (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_sub TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (provider, provider_sub)
);
CREATE TABLE ingest_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE consents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  version TEXT NOT NULL,
  given_at TEXT NOT NULL
);
CREATE TABLE health_daily (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  weight_date TEXT,
  weight_kg REAL,
  steps REAL,
  sleep_hours REAL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);
CREATE TABLE body_measurements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  measured_at TEXT,
  weight_kg REAL,
  skeletal_muscle_kg REAL,
  body_fat_pct REAL,
  body_fat_kg REAL,
  source TEXT NOT NULL,
  device TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_body_user_date ON body_measurements (user_id, date);
