// Pure: heart rate during synced workouts -> POST /ingest/workout-hr (#125 stage 2). No React Native imports, so
// node:test runs it (test/app-heart.test.js checks the body against the server's validateWorkoutHr).
// Only workout time is read and sent, never all-day heart rate.
import { RUN_LIMITS_MS } from "./autosync.js";

// Mirrors src/lib/validate.js HR_LIMITS (the app can't import server code; the test keeps them in step).
export const HR_APP_LIMITS = { buckets: 600, bucket_min: 15, bucket_max: 900, bpm: [25, 250] };
const { buckets: BUCKETS, bucket_min: STEP, bucket_max: BUCKET_MAX, bpm: BPM } = HR_APP_LIMITS;
export const HR_PER_RUN = { manual: 20, observer: 5, periodic: 10 }; // workouts read per run; background runs are short

// samples [{time, bpm}] within [start, end) -> {bucket_sec, bpm: [avg | null]} or null when none is usable.
// Buckets are 15 s, widened in 15 s steps so a long workout still fits in 600; past 900 s (over 150 h) the tail is cut.
export function bucketize(samples, start, end) {
  const t0 = new Date(start).getTime(), dur = Math.max(1, (new Date(end).getTime() - t0) / 1000);
  const bucket = Math.min(BUCKET_MAX, STEP * Math.max(1, Math.ceil(dur / BUCKETS / STEP)));
  const n = Math.min(BUCKETS, Math.ceil(dur / bucket));
  const sums = Array(n).fill(0), counts = Array(n).fill(0);
  for (const s of samples) {
    // HealthKit gives Date objects, Health Connect ISO strings
    const i = Math.floor((new Date(s.time).getTime() - t0) / 1000 / bucket);
    if (!Number.isFinite(i) || i < 0 || i >= n || !(s.bpm >= BPM[0] && s.bpm <= BPM[1])) continue;
    sums[i] += s.bpm;
    counts[i]++;
  }
  if (!counts.some(Boolean)) return null;
  return { bucket_sec: bucket, bpm: sums.map((x, i) => (counts[i] ? Math.round(x / counts[i]) : null)) };
}

// The /ingest/health workouts just sent whose heart rate isn't settled on the server yet, newest first. Ones that had
// no samples last time (no watch, or access not allowed) go after the rest, so they can't hold every slot of a short
// background run; they are still tried while they're in the 7-day sync window.
export function hrToSend(workouts = [], state = { saved: [], empty: [] }, max = HR_PER_RUN.manual) {
  const left = workouts.filter((w) => !state.saved.includes(w.external_id))
    .sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at));
  const tried = (w) => state.empty.includes(w.external_id);
  return [...left.filter((w) => !tried(w)), ...left.filter(tried)].slice(0, max);
}

export const hrBody = (list) => ({ workouts: list.map(({ external_id, bucket_sec, bpm }) => ({ external_id, bucket_sec, bpm })) });

// Settled = not worth reading again: most buckets have a value, or the workout ended long enough ago that the watch has
// synced. A workout read right after it ended may have only part of its samples on the phone yet; it is sent (the
// server replaces it) but read again on later runs.
const SETTLE_MS = 6 * 3600000;
export const isSettled = (b, endAt, now = Date.now()) =>
  b.bpm.filter((v) => v != null).length >= 0.8 * b.bpm.length || now - Date.parse(endAt) > SETTLE_MS;

// What to remember after a run: `saved` = ids the server stored that are settled, `empty` = ids read with no samples,
// `read` = ids that had samples this time (they leave `empty` even if not settled yet), `noConsent` = the server
// answered 403 heart_rate_consent_required (true) or took the check (false); undefined leaves it as it was.
const KEEP = 300;
export function nextHrState(state, { saved = [], empty = [], read = [], noConsent }) {
  const add = (list, ids) => [...list.filter((x) => !ids.includes(x)), ...ids].slice(-KEEP);
  const savedNext = add(state.saved, saved);
  return {
    saved: savedNext,
    empty: add(state.empty.filter((x) => !savedNext.includes(x) && !read.includes(x)), empty),
    noConsent: noConsent ?? state.noConsent,
  };
}
export function parseHrState(raw) {
  const ids = (v) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : []);
  try {
    const v = JSON.parse(raw);
    return { saved: ids(v?.saved), empty: ids(v?.empty), noConsent: v?.noConsent === true };
  } catch {
    return { saved: [], empty: [], noConsent: false };
  }
}

// Review of d0e0af5: an account whose consent predates heart rate must not have it read or sent at all. Before
// reading, the app asks the server with an empty body (403 heart_rate_consent_required = no consent, 400 = consent ok).
// Once refused, automatic runs skip even that check; the button checks again (after reconnecting the connector).
export const hrSkip = (trigger, state) => state.noConsent && trigger !== "manual";
export const hrConsentFrom = (status, error) =>
  status === 403 && error === "heart_rate_consent_required" ? false : status === 400 ? true : null; // null: unknown

// How long the heart-rate step may take in this run: automatic runs are cut at RUN_LIMITS_MS (autosync.js) and a cut
// run is recorded as a timeout, so the step stops early enough to finish inside it. A fixed minute for the button.
const HR_MARGIN_MS = 3000;
export const HR_MANUAL_MS = 60000; // the button has no run limit, but a native read that never returns mustn't hang it
export const hrBudgetMs = (trigger, elapsedMs, limits = RUN_LIMITS_MS) =>
  limits[trigger] ? limits[trigger] - elapsedMs - HR_MARGIN_MS : HR_MANUAL_MS;
