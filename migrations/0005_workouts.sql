-- Workouts from Apple Health / Health Connect (#16). external_id is the source record id, so resending is an upsert.
CREATE TABLE workouts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  type TEXT NOT NULL,
  start_at TEXT NOT NULL, -- UTC ISO
  end_at TEXT NOT NULL,
  distance_km REAL,
  energy_kcal REAL,
  source_app TEXT,
  received_at TEXT NOT NULL,
  PRIMARY KEY (user_id, external_id)
);
CREATE INDEX idx_workouts_user_start ON workouts (user_id, start_at);
