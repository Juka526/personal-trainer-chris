-- Heart rate during a synced workout (#125 stage 2): the app averages the platform's samples into buckets of
-- bucket_sec seconds from the workout's start (at most 600). bpm is a JSON array of integers or null (no sample).
-- Only workout time is stored, never all-day heart rate. Goes with its workout.
CREATE TABLE workout_heart_rate (
  user_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  bucket_sec INTEGER NOT NULL,
  bpm TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (user_id, external_id),
  FOREIGN KEY (user_id, external_id) REFERENCES workouts (user_id, external_id) ON DELETE CASCADE
);
