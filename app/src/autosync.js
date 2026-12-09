// Pure: when and how far the automatic sync runs (#114). No React Native imports, so node:test runs it
// (test/app-autosync.test.js). sync-run.js does the I/O.
// Triggers: "manual" (the button, may show permission screens), "observer" (iOS HealthKit woke the app),
// "periodic" (expo-background-task, both platforms).

const DAY_MS = 86400000;
export const SYNC_DAYS = 7; // every trigger re-reads the same 7 days; the server's upserts make resending safe
export const PERIODIC_GAP_MS = 10 * 60000;
// An automatic run is given up after its trigger's limit (a read or send that never settles would block every later
// run). observer: iOS gives a HealthKit wake about 25 s, and the fetch alone is limited to 15 s. periodic: WorkManager
// and BGTask give minutes, and a slow Health Connect read plus send must not be cut off at 20 s. Not the button: it
// may wait on a permission screen. A JS timer may not fire while Android keeps the app in the background (unverified
// on a device); then the limit does nothing and a stuck run behaves as before.
export const RUN_LIMITS_MS = { observer: 20000, periodic: 120000 };
export const CODES = ["ok", "empty", "unauthorized", "no_consent", "rejected", "network", "locked", "no_permission", "error"];

// On = a token is saved and a sync has succeeded with it (permissions were settled by that button press).
export const autoOn = (hasToken, state) => !!hasToken && Number.isFinite(state.lastOkAt);

// Whether a trigger runs now: {action: "run"} or {action: "skip", reason}. Reasons: "locked" (the token or state
// couldn't be read: a locked iPhone), "no_token", "off" (never succeeded), "unauthorized" (stopped after a 401
// until the user fixes the token), "recent" (periodic task, last success < 10 min ago; a success stamped in the
// future, from a clock since set back, doesn't count).
export function decide({ trigger, hasToken, state, now, locked = false }) {
  if (locked) return { action: "skip", reason: "locked" };
  if (trigger === "manual") return { action: "run" };
  if (!hasToken) return { action: "skip", reason: "no_token" };
  if (!autoOn(hasToken, state)) return { action: "skip", reason: "off" };
  if (state.lastCode === "unauthorized") return { action: "skip", reason: "unauthorized" };
  // 403 health_consent_required: only reconnecting the connector fixes it, so retrying would only hit the server
  if (state.lastCode === "no_consent") return { action: "skip", reason: "no_consent" };
  const sinceOk = now - state.lastOkAt;
  if (trigger === "periodic" && sinceOk >= 0 && sinceOk < PERIODIC_GAP_MS) return { action: "skip", reason: "recent" };
  return { action: "run" };
}

// Turning on background delivery re-registers HealthKit's observers, which fire once at once, right after the button
// sent the same 7 days. Checked when the fire ARRIVES (runSync, before the runner), not when its run starts: an
// observer queued during the button's run stands for a sample saved meanwhile and must still run.
export const QUIET_MS = 10000;
// quietUntil more than QUIET_MS ahead means the clock was set back since it was set: not quiet.
export const isQuiet = (trigger, now, quietUntil) => trigger === "observer" && now < quietUntil && quietUntil - now <= QUIET_MS;

// One run at a time (like watchRunner in watch.js). During a run: "observer" queues one more automatic run (samples
// saved meanwhile may have missed its read), "manual" queues its own interactive run (it may need a permission
// screen the automatic run couldn't show) and gets that run's result, "periodic" is dropped. At most one run is
// queued; a manual press upgrades a queued automatic one. doRun(trigger, isCurrent): isCurrent() turns false once
// reset() (token saved or forgotten) is called, so a run never records a result for a token that is gone.
// An automatic run not settled within its limit resolves {code: "error", message: "시간 초과"}, stops being current
// (its late result isn't recorded), frees the runner and calls onTimeout(trigger, isCurrentToken) (unless reset()
// came first) so the caller can record the failed attempt. A send already under way is not aborted.
export function createRunner(doRun, { limits = RUN_LIMITS_MS, onTimeout } = {}) {
  let gen = 0, current = null, queued = null;
  const start = (trigger) => {
    const g = gen;
    let timedOut = false, timer;
    const work = Promise.resolve().then(() => doRun(trigger, () => g === gen && !timedOut));
    const limit = limits[trigger];
    const p = !limit ? work : Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          if (g === gen) Promise.resolve().then(() => onTimeout?.(trigger, () => g === gen)).catch(() => {});
          resolve({ code: "error", message: "시간 초과" });
        }, limit);
      }),
    ]).finally(() => clearTimeout(timer));
    current = p;
    p.catch(() => {}).finally(() => {
      current = null;
      if (queued) {
        const q = queued;
        queued = null;
        start(q.trigger).then(q.resolve, q.reject);
      }
    });
    return p;
  };
  const run = (trigger) => {
    if (!current) return start(trigger);
    if (trigger === "periodic") return Promise.resolve({ skipped: "running" });
    if (!queued) {
      let resolve, reject;
      const p = new Promise((a, b) => { resolve = a; reject = b; });
      queued = { trigger, p, resolve, reject };
    } else if (trigger === "manual") queued.trigger = "manual";
    return trigger === "manual" ? queued.p : Promise.resolve({ skipped: "queued" });
  };
  return { run, reset: () => { gen += 1; }, running: () => !!current };
}

const LOCKED = /errSecInteractionNotAllowed|interaction is not allowed|Protected health data is inaccessible/i;
const NO_PERMISSION = /SecurityException|permission/i;

// One run's outcome -> a code. {status} from the server, {empty: true} when there was nothing to send, {error}.
// fetchFailed: the error came from fetch itself (expo/fetch throws FetchError "fetch failed: …" for offline, DNS and
// abort alike), which is always the network; a TypeError anywhere else is a code bug and stays "error".
// serverError: the server's `error` field, for answers that need the user (403 health_consent_required).
export function classify({ status, empty, error, fetchFailed = false, serverError }) {
  if (error) {
    if (fetchFailed) return "network";
    if (CODES.includes(error.code)) return error.code;
    if (error.code === "unavailable") return "error";
    const msg = String(error.message ?? error);
    if (LOCKED.test(msg)) return "locked";
    if (error.name === "AbortError") return "network";
    if (NO_PERMISSION.test(msg)) return "no_permission";
    return "error";
  }
  if (empty) return "empty";
  if (status >= 200 && status < 300) return "ok";
  if (status === 401) return "unauthorized";
  if (status === 403 && serverError === "health_consent_required") return "no_consent";
  if (status >= 500) return "network";
  return "rejected";
}

// noBackground: the button's run read fine but Android's background read permission is missing, so automatic runs
// can't work; kept until a success without it.
export function nextState(prev, code, now, { noBackground = false } = {}) {
  if (code === "locked") return prev; // nothing about the sync changed; the next unlocked trigger retries
  if (code === "ok" || code === "empty") {
    return { lastOkAt: now, lastAttemptAt: now, lastCode: code, ...(noBackground ? { noBackground: true } : {}) };
  }
  return {
    ...(prev.lastOkAt !== undefined ? { lastOkAt: prev.lastOkAt } : {}),
    lastAttemptAt: now, lastCode: code, ...(prev.noBackground ? { noBackground: true } : {}),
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
  if (v.noBackground === true) out.noBackground = true;
  return out;
}

const ago = (ms) => {
  if (ms < 60000) return "방금";
  if (ms < 3600000) return `${Math.floor(ms / 60000)}분 전`;
  if (ms < DAY_MS) return `${Math.floor(ms / 3600000)}시간 전`;
  return `${Math.floor(ms / DAY_MS)}일 전`;
};
const STOPPED = { unauthorized: "토큰이 맞지 않습니다", no_consent: "건강정보 동의가 필요합니다(Claude에서 커넥터 다시 연결)", no_permission: "읽기 권한이 없습니다" };
const FAILED = { network: "연결 실패", rejected: "서버 거절", error: "오류" };

// 꺼짐: autoOn is false. 멈춤: a 401, a 403 health_consent_required or a missing permission (only the user can fix it). 켜짐: with the time since the
// last success, and the last attempt's failure if there was one (retried on the next trigger). `locked` never shows.
// failed: turning auto sync on failed (the reason, shown as stopped). A stopped line still says when the last success
// was. noBackground comes before the last code: the periodic run then fails with no_permission, but the button works,
// so the background permission is the one to fix.
export function statusLine(state, now, { on, failed: setupFailed }) {
  if (!on) return "자동 동기화: 꺼짐 · \"지금 동기화\"를 한 번 눌러 주세요";
  const since = `마지막 성공 ${ago(now - state.lastOkAt)}`;
  const reason = setupFailed || (state.noBackground ? "백그라운드 읽기 권한이 없습니다" : STOPPED[state.lastCode]);
  if (reason) return `자동 동기화: 멈춤 · ${reason} · ${since}`;
  const failed = FAILED[state.lastCode] ? ` (마지막 시도 실패: ${FAILED[state.lastCode]}, 다시 시도합니다)` : "";
  return `자동 동기화: 켜짐 · ${since}${failed}`;
}
