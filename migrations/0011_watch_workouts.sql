-- Structured workouts sent from chat to the user's watch (#64). The app on the phone fetches pending rows,
-- schedules them on the watch (Apple Watch: WorkoutKit) and reports back scheduled / failed.
-- workout is the validated JSON (validateWatchWorkout). target lists the later ones too so no table rebuild is needed.
CREATE TABLE watch_workouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target TEXT NOT NULL CHECK (target IN ('apple_watch', 'garmin', 'galaxy_watch')),
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  workout TEXT NOT NULL,
  -- canceling: canceled from chat while on the watch; the app removes it there and acks, then canceled.
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scheduled', 'failed', 'canceling', 'canceled')),
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX idx_watch_workouts_user_status ON watch_workouts (user_id, status, date);
