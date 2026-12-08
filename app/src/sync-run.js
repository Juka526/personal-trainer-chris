// The one sync path (#114): the button, HealthKit's observer (iOS) and the periodic task all go through runSync,
// so two never run at once. The rules (when to run, how far back, what a result means) are pure, in autosync.js.
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as BackgroundTask from "expo-background-task";
import { buildPayload } from "./payload";
import { readHealth, READ_TYPES } from "./health";
import { classify, decide, nextState, parseState, windowDays } from "./autosync";

export const ORIGIN = "https://personal-trainer-chris.capomatic.workers.dev";
const INGEST_URL = `${ORIGIN}/ingest/health`;
export const TOKEN_KEY = "ingest_token"; // Keychain / Android Keystore only; never logged
const STATE_KEY = "autosync_state"; // times and the last result code, never the token
export const TASK = "pt-chris-health-sync";
const TIMEOUT_MS = 15000; // iOS gives an observer wake 25 s; reading and sending must fit in it

export async function loadState() {
  return parseState(await SecureStore.getItemAsync(STATE_KEY).catch(() => null));
}
export const clearState = () => SecureStore.deleteItemAsync(STATE_KEY).catch(() => {});

let running = null; // the run in flight: Promise<result>
let rerun = false;
const listeners = new Set();
// The screen listens so a background run that finishes while it is open updates the status line.
export const onResult = (fn) => (listeners.add(fn), () => listeners.delete(fn));

// -> {code, message?, days?, workouts?} or {skipped: reason}. `running` is set synchronously, so two triggers that
// arrive together can't both start a run.
export function runSync(trigger) {
  if (running) {
    const d = decide({ trigger, running: true });
    if (d.action === "wait") return running;
    if (d.action === "rerun") rerun = true;
    return Promise.resolve({ skipped: "running" });
  }
  const p = (async () => {
    const [token, state] = await Promise.all([SecureStore.getItemAsync(TOKEN_KEY).catch(() => null), loadState()]);
    const d = decide({ trigger, running: false, hasToken: !!token, state, now: Date.now() });
    if (d.action !== "run") return { skipped: d.reason };
    return once(trigger, token, state);
  })();
  running = p;
  p.catch(() => {}).finally(() => {
    running = null;
    if (rerun) { rerun = false; runSync("observer"); }
  });
  return p;
}

async function once(trigger, token, state) {
  const interactive = trigger === "manual";
  let result;
  try {
    if (!token) throw Object.assign(new Error("저장된 토큰이 없습니다."), { code: "no_token" });
    const days = windowDays(trigger, state.lastOkAt, Date.now());
    const body = buildPayload(await readHealth(days, { interactive }));
    if (!body) result = { code: classify({ empty: true }), days: 0, workouts: 0, window: days };
    else {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      try {
        const r = await fetch(INGEST_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ctl.signal,
        });
        const j = await r.json().catch(() => ({}));
        result = { code: classify({ status: r.status }), status: r.status, error: j.error, days: j.days, workouts: j.workouts, window: days };
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (e) {
    if (e.code === "no_token") return { code: "no_token", message: e.message }; // the button without a token
    result = { code: classify({ error: e }), message: e.message };
  }
  // A token saved over or forgotten during the run: its outcome says nothing about the current token.
  if ((await SecureStore.getItemAsync(TOKEN_KEY).catch(() => null)) === token) {
    await SecureStore.setItemAsync(STATE_KEY, JSON.stringify(nextState(state, result.code, Date.now()))).catch(() => {});
  }
  for (const fn of listeners) fn(result);
  return result;
}

// Turned on after a successful button sync (permissions are settled by then), and again on each launch in case an
// update dropped it; both calls are harmless when already on. Off when the token is forgotten.
export async function enableAuto() {
  if (Platform.OS === "ios") {
    const { configureBackgroundTypes, UpdateFrequency } = require("@kingstinct/react-native-healthkit");
    await configureBackgroundTypes(READ_TYPES, UpdateFrequency.immediate);
  }
  if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available) return false;
  await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
  return true;
}

export async function disableAuto() {
  if (Platform.OS === "ios") {
    const { clearBackgroundTypes } = require("@kingstinct/react-native-healthkit");
    await clearBackgroundTypes().catch(() => {});
  }
  const TaskManager = require("expo-task-manager");
  if (await TaskManager.isTaskRegisteredAsync(TASK)) await BackgroundTask.unregisterTaskAsync(TASK).catch(() => {});
  await clearState();
}

// Whether automatic sync is on: the periodic task is registered (iOS also configures HealthKit at the same time).
export async function autoEnabled() {
  const TaskManager = require("expo-task-manager");
  return TaskManager.isTaskRegisteredAsync(TASK).catch(() => false);
}
