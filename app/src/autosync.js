// Pure: when and how far the automatic sync runs (#114). No React Native imports, so node:test runs it
// (test/app-autosync.test.js). sync-run.js does the I/O.
// Triggers: "manual" (the button, may show permission screens), "observer" (iOS HealthKit woke the app),
// "periodic" (expo-background-task, both platforms).
import { localDate } from "./payload.js";

const DAY_MS = 86400000;
const FIRST_DAYS = 7; // never synced: the same window as the manual sync always used
const MIN_DAYS = 2; // last night's sleep and yesterday's final step count can still change
const MAX_DAYS = 30; // Health Connect's default history, and one request's size
export const PERIODIC_GAP_MS = 10 * 60000;
export const CODES = ["ok", "empty", "unauthorized", "rejected", "network", "locked", "no_permission", "error"];

// Local dates from the last success to today, plus one, within MIN_DAYS..MAX_DAYS.
export function syncDays(lastOkAt, now) {
  if (!Number.isFinite(lastOkAt) || lastOkAt > now) return FIRST_DAYS;
  const gap = Math.round((Date.parse(localDate(now)) - Date.parse(localDate(lastOkAt))) / DAY_MS);
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, gap + 1));
}

// The button keeps reading at least the window it always showed ("최근 7일"); automatic runs read only what changed.
export const windowDays = (trigger, lastOkAt, now) =>
  trigger === "manual" ? Math.max(FIRST_DAYS, syncDays(lastOkAt, now)) : syncDays(lastOkAt, now);

// {action: "run" | "wait" | "rerun" | "skip", reason?}. "wait": share the run in flight (the button shows its
// result). "rerun": run once more after it, since samples saved during a run may have missed its read.
export function decide({ trigger, running, hasToken, state = {}, now }) {
  if (running) {
    if (trigger === "manual") return { action: "wait" };
    if (trigger === "observer") return { action: "rerun" };
    return { action: "skip", reason: "running" };
  }
  if (trigger === "manual") return { action: "run" };
  if (!hasToken) return { action: "skip", reason: "no_token" };
  // A rejected token fails every time; only the user can fix it (new token or a manual run).
  if (state.lastCode === "unauthorized") return { action: "skip", reason: "unauthorized" };
  if (trigger === "periodic" && ["ok", "empty"].includes(state.lastCode) && now - state.lastOkAt < PERIODIC_GAP_MS) {
    return { action: "skip", reason: "recent" };
  }
  return { action: "run" };
}

const LOCKED = /errSecInteractionNotAllowed|interaction is not allowed|Protected health data is inaccessible/i;
const NO_PERMISSION = /SecurityException|permission/i;

// One run's outcome -> a code. {status} from the server, {empty: true} when there was nothing to send, {error}.
export function classify({ status, empty, error }) {
  if (error) {
    if (error.code === "no_permission") return "no_permission";
    const msg = String(error.message ?? error);
    if (LOCKED.test(msg)) return "locked";
    if (error.name === "AbortError" || error instanceof TypeError) return "network";
    if (NO_PERMISSION.test(msg)) return "no_permission";
    return "error";
  }
  if (empty) return "empty";
  if (status >= 200 && status < 300) return "ok";
  if (status === 401) return "unauthorized";
  if (status >= 500) return "network";
  return "rejected";
}

export function nextState(prev, code, now) {
  if (code === "locked") return prev; // nothing about the sync changed; the next unlocked trigger retries
  if (code === "ok" || code === "empty") return { lastOkAt: now, lastAttemptAt: now, lastCode: code, failures: 0 };
  return {
    ...(prev.lastOkAt !== undefined ? { lastOkAt: prev.lastOkAt } : {}),
    lastAttemptAt: now, lastCode: code, failures: (prev.failures ?? 0) + 1,
  };
}

// The stored JSON -> a state with only known, well-formed fields.
export function parseState(raw) {
  let v;
  try { v = JSON.parse(raw); } catch { return {}; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out = {};
  for (const k of ["lastOkAt", "lastAttemptAt"]) if (Number.isFinite(v[k])) out[k] = v[k];
  if (CODES.includes(v.lastCode)) out.lastCode = v.lastCode;
  if (Number.isInteger(v.failures) && v.failures >= 0) out.failures = v.failures;
  return out;
}

const ago = (ms) => {
  if (ms < 60000) return "방금";
  if (ms < 3600000) return `${Math.floor(ms / 60000)}분 전`;
  if (ms < DAY_MS) return `${Math.floor(ms / 3600000)}시간 전`;
  return `${Math.floor(ms / DAY_MS)}일 전`;
};
const STOPPED = { unauthorized: "토큰이 맞지 않습니다", no_permission: "읽기 권한이 없습니다" };
const RETRYING = { network: "연결 실패", rejected: "서버가 거절", error: "오류" };

export function statusLine(state, now, { enabled }) {
  if (!enabled) return "자동 동기화: 꺼짐 · \"지금 동기화\"를 한 번 눌러 주세요";
  if (STOPPED[state.lastCode]) return `자동 동기화: 멈춤 · ${STOPPED[state.lastCode]}`;
  if (!Number.isFinite(state.lastOkAt)) return "자동 동기화: 켜짐 · 아직 보낸 적 없음";
  const retry = RETRYING[state.lastCode] ? ` (최근 시도: ${RETRYING[state.lastCode]}, 다시 시도합니다)` : "";
  return `자동 동기화: 켜짐 · 마지막 성공 ${ago(now - state.lastOkAt)}${retry}`;
}
