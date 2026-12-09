// Pure: heart rate during synced workouts -> POST /ingest/workout-hr (#125 stage 2). No React Native imports, so
// node:test runs it (test/app-heart.test.js checks the body against the server's validateWorkoutHr).
// Only workout time is read and sent, never all-day heart rate.

// Mirrors src/lib/validate.js HR_LIMITS (the app can't import server code; the test keeps them in step).
export const HR_APP_LIMITS = { buckets: 600, bucket_max: 900, bpm: [25, 250] };
const { buckets: BUCKETS, bucket_max: BUCKET_MAX, bpm: BPM } = HR_APP_LIMITS;
export const HR_PER_RUN = { manual: 20, observer: 5, periodic: 10 }; // workouts read per run; background runs are short
const SAVED_MAX = 300;

// samples [{time, bpm}] within [start, end) -> {bucket_sec, bpm: [avg | null]} or null when none is usable.
// Buckets are 15 s, widened in 15 s steps so a long workout still fits in 600; past 900 s (over 150 h) the tail is cut.
export function bucketize(samples, start, end) {
  const t0 = Date.parse(start), dur = Math.max(1, (Date.parse(end) - t0) / 1000);
  const bucket = Math.min(BUCKET_MAX, 15 * Math.max(1, Math.ceil(dur / BUCKETS / 15)));
  const n = Math.min(BUCKETS, Math.ceil(dur / bucket));
  const sums = Array(n).fill(0), counts = Array(n).fill(0);
  for (const s of samples) {
    const i = Math.floor((Date.parse(s.time) - t0) / 1000 / bucket);
    if (i < 0 || i >= n || !(s.bpm >= BPM[0] && s.bpm <= BPM[1])) continue;
    sums[i] += s.bpm;
    counts[i]++;
  }
  if (!counts.some(Boolean)) return null;
  return { bucket_sec: bucket, bpm: sums.map((x, i) => (counts[i] ? Math.round(x / counts[i]) : null)) };
}

// The /ingest/health workouts just sent whose heart rate the server hasn't saved yet, newest first. A workout with no
// samples (no watch, or access not allowed) is tried again on later runs while it's in the 7-day sync window.
export const hrToSend = (workouts = [], saved = [], max = HR_PER_RUN.manual) =>
  workouts.filter((w) => !saved.includes(w.external_id))
    .sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at))
    .slice(0, max);

export const hrBody = (list) => ({ workouts: list.map(({ external_id, bucket_sec, bpm }) => ({ external_id, bucket_sec, bpm })) });

// Ids the server confirmed (its `saved`), newest last, capped.
export const nextSaved = (saved, ids) => [...saved.filter((x) => !ids.includes(x)), ...ids].slice(-SAVED_MAX);
export function parseSaved(raw) {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : [];
  } catch {
    return [];
  }
}
