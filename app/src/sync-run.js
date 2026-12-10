// The one sync path (#114): the button, HealthKit's observer (iOS) and the periodic task all go through runSync,
// so two never run at once. The rules (when to run, one at a time, what a result means) are pure, in autosync.js.
//   trigger -> runSync -> runner (one at a time) -> decide -> readHealth(SYNC_DAYS, {interactive}) -> buildPayload
//   -> POST /ingest/health -> classify -> nextState (saved only while the token it ran with is still the token)
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { buildPayload } from "./payload";
import { readHealth, readHeartRate, READ_TYPES } from "./health";
import { bucketize, hrBody, hrBudgetMs, hrConsentFrom, hrSkip, hrToSend, HR_PER_RUN, isSettled, nextHrState, parseHrState } from "./heart";
import { ORIGIN } from "./links";
import { autoOn, classify, createRunner, decide, isQuiet, nextState, parseState, QUIET_MS, SYNC_DAYS } from "./autosync";

const INGEST_URL = `${ORIGIN}/ingest/health`;
const HR_URL = `${ORIGIN}/ingest/workout-hr`;
const HR_KEY = "hr_state"; // {saved, empty, noConsent}: workout ids whose heart rate is settled / had no samples (#125), not a secret
export const TOKEN_KEY = "ingest_token"; // Keychain / Android Keystore only; never logged
export const STATE_KEY = "autosync_state"; // {lastOkAt, lastAttemptAt, lastCode, noBackground?}, never the token
export const TASK = "pt-chris-health-sync";
const TIMEOUT_MS = 15000; // the send; the whole automatic run is limited by RUN_LIMITS_MS (autosync.js)
let quietUntil = 0;

// A read that throws is a locked iPhone (Keychain items are readable only after unlock): it must not look like
// "no token" or an empty state, which would turn auto off or lift a 401 stop.
async function readStored() {
  try {
    const [token, raw] = await Promise.all([SecureStore.getItemAsync(TOKEN_KEY), SecureStore.getItemAsync(STATE_KEY)]);
    return { token, state: parseState(raw) };
  } catch {
    return { locked: true, token: null, state: {} };
  }
}

export async function loadAuto() {
  const { token, state, locked } = await readStored();
  return { state, on: !locked && autoOn(!!token, state) };
}
export const clearState = () => Promise.all([STATE_KEY, HR_KEY].map((k) => SecureStore.deleteItemAsync(k).catch(() => {})));

// #125 stage 2, after the workouts themselves were accepted and that result was recorded: heart rate during the ones
// not settled on the server yet. Best effort within `budgetMs` (an automatic run is cut at its limit): any failure
// leaves them for the next run and never changes the sync result. -> how many the server saved.
async function sendHeartRate(token, workouts, trigger, isCurrent, budgetMs) {
  const deadline = Date.now() + budgetMs;
  const left = () => deadline - Date.now();
  if (left() < 4000) return 0;
  const state = parseHrState(await SecureStore.getItemAsync(HR_KEY));
  const remember = (patch) => (isCurrent() ? SecureStore.setItemAsync(HR_KEY, JSON.stringify(nextHrState(state, patch))) : null);
  const post = async (payload) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.min(TIMEOUT_MS, Math.max(0, left())));
    try {
      const r = await fetch(HR_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: ctl.signal,
      });
      return { status: r.status, j: await r.json().catch(() => ({})) };
    } finally {
      clearTimeout(timer);
    }
  };
  // Consent first, with no heart rate in the body: an account whose consent predates heart rate has nothing read or
  // sent (review of d0e0af5). Once refused, automatic runs skip even this; the button checks again.
  if (hrSkip(trigger, state)) return 0;
  const probe = await post({ workouts: [] });
  const consent = hrConsentFrom(probe.status, probe.j.error);
  if (consent !== true) {
    if (consent === false) await remember({ noConsent: true });
    return 0;
  }
  const list = [], empty = [];
  for (const w of hrToSend(workouts, state, HR_PER_RUN[trigger] ?? HR_PER_RUN.observer)) {
    if (left() < 3000) break; // keep time for the send
    // Each read races what is left, so a slow one can't push the run past its limit (review of 915fcdb).
    let timer;
    const samples = await Promise.race([
      readHeartRate(w.start_at, w.end_at),
      new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), Math.max(0, left() - 2000)); }),
    ]).finally(() => clearTimeout(timer));
    if (samples === undefined) break; // out of time: send what was read
    if (samples === null || !isCurrent()) return 0; // no read access (Android), or given up / token changed
    const b = bucketize(samples, w.start_at, w.end_at);
    if (b) list.push({ ...w, ...b });
    else empty.push(w.external_id);
  }
  let saved = [];
  if (list.length) {
    const r = await post(hrBody(list));
    if (r.status === 200) saved = r.j.saved ?? [];
  }
  const settled = list.filter((w) => saved.includes(w.external_id) && isSettled(w, w.end_at)).map((w) => w.external_id);
  await remember({ saved: settled, empty, read: list.map((w) => w.external_id), noConsent: false });
  return saved.length;
}

const listeners = new Set();
// The screen listens so a background run that finishes while it is open updates the status line.
export const onResult = (fn) => (listeners.add(fn), () => listeners.delete(fn));

async function doRun(trigger, isCurrent) {
  const startedAt = Date.now();
  const { token, state, locked } = await readStored();
  const d = decide({ trigger, hasToken: !!token, state, now: Date.now(), locked });
  if (d.action === "skip") return { skipped: d.reason };
  if (!token) return { code: "no_token", message: "저장된 토큰이 없습니다." }; // the button only
  let result, health, body;
  try {
    health = await readHealth(SYNC_DAYS, { interactive: trigger === "manual" });
    // Given up (timed out) or the token changed while reading: don't send what a newer run has superseded.
    if (!isCurrent()) return { skipped: "stale" };
    body = buildPayload(health);
    if (!body) result = { code: classify({ empty: true }) };
    else {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      try {
        let r;
        try {
          r = await fetch(INGEST_URL, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: ctl.signal,
          });
        } catch (e) {
          // expo/fetch throws FetchError ("fetch failed: …") for offline, DNS and the timeout alike
          r = null;
          result = { code: classify({ error: e, fetchFailed: true }), message: e.message };
        }
        if (r) {
          const j = await r.json().catch(() => ({}));
          result = { code: classify({ status: r.status, serverError: j.error }), status: r.status, error: j.error, days: j.days, workouts: j.workouts };
        }
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (e) {
    result = { code: classify({ error: e }), message: e.message };
  }
  // If iOS suspends the app before this line, nothing is written and the next trigger simply runs again.
  const next = nextState(state, result.code, Date.now(), { noBackground: !!health?.noBackground });
  if (isCurrent()) await SecureStore.setItemAsync(STATE_KEY, JSON.stringify(next)).catch(() => {});
  // Heart rate only after the result is recorded, and within what is left of the run's limit (review of 863d17e: a
  // slow heart-rate send must not turn a sent sync into a timeout).
  if (result.code === "ok" && body?.workouts && isCurrent()) {
    result.hr = await sendHeartRate(token, body.workouts, trigger, isCurrent, hrBudgetMs(trigger, Date.now() - startedAt)).catch(() => 0);
  }
  if (isCurrent()) for (const fn of listeners) fn(result);
  return result;
}

// A run given up on time: record the attempt (the status line shows "마지막 시도 실패"), keeping lastOkAt.
async function recordTimeout(trigger, isCurrentToken) {
  const { token, state, locked } = await readStored();
  if (locked || !token || !isCurrentToken()) return; // the token changed while reading: clearState already ran
  await SecureStore.setItemAsync(STATE_KEY, JSON.stringify(nextState(state, "error", Date.now()))).catch(() => {});
  for (const fn of listeners) fn({ code: "error", message: "시간 초과" });
}

const runner = createRunner(doRun, { onTimeout: recordTimeout });
// -> {code, status?, error?, days?, workouts?, message?} or {skipped: reason}
export const runSync = (trigger) => (isQuiet(trigger, Date.now(), quietUntil) ? Promise.resolve({ skipped: "just_synced" }) : runner.run(trigger));
// Token saved or forgotten: a run in flight no longer records its result.
export const resetRuns = () => runner.reset();

// Turned on after a successful button sync (permissions are settled by then), and at launch for a user who has it
// on; both calls are harmless when already on. Off when the token is forgotten. Throws when it can't be turned on;
// the message is shown in the status line. justSynced: the button just sent these 7 days, so the observers' first
// fire after re-registering is skipped. Not at launch: there that fire may carry changes made while the app was
// closed. (JS can't ask whether the types are already configured, and a reinstall clears them natively while the
// Keychain state says on, so launch configures every time.)
export async function enableAuto({ justSynced = false } = {}) {
  if (Platform.OS === "ios") {
    const { configureBackgroundTypes, UpdateFrequency } = require("@kingstinct/react-native-healthkit");
    if (justSynced) quietUntil = Date.now() + QUIET_MS;
    await configureBackgroundTypes(READ_TYPES, UpdateFrequency.immediate);
  }
  if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available) {
    throw new Error("이 기기에서 백그라운드 실행이 제한돼 있습니다");
  }
  await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
}

export async function disableAuto() {
  if (Platform.OS === "ios") {
    const { clearBackgroundTypes, disableAllBackgroundDelivery } = require("@kingstinct/react-native-healthkit");
    await clearBackgroundTypes().catch(() => {});
    await disableAllBackgroundDelivery().catch(() => {}); // clearBackgroundTypes leaves HealthKit's registration on
  }
  if (await TaskManager.isTaskRegisteredAsync(TASK).catch(() => false)) await BackgroundTask.unregisterTaskAsync(TASK).catch(() => {});
}
