process.env.TZ = "Asia/Seoul";
import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, decide, windowDays, nextState, parseState, statusLine, syncDays, PERIODIC_GAP_MS } from "../app/src/autosync.js";

// #114: the app syncs without being opened (HealthKit observer on iOS, a periodic task on both platforms).
const at = (s) => new Date(s).getTime();
const NOW = at("2026-12-08T14:00:00+09:00");
const MIN = 60000;

test("syncDays: from the last success's local date to today, plus a day, within 2..30", () => {
  assert.equal(syncDays(undefined, NOW), 7); // never synced: the manual window
  assert.equal(syncDays(at("2026-12-08T13:50:00+09:00"), NOW), 2); // same day: still re-read yesterday
  assert.equal(syncDays(at("2026-12-05T09:00:00+09:00"), NOW), 4);
  assert.equal(syncDays(at("2026-10-01T09:00:00+09:00"), NOW), 30);
  assert.equal(syncDays(NOW + 3600000, NOW), 7); // clock moved back: don't trust the record
  // local dates, not 24h spans: 23:59 yesterday -> 00:01 today is a 1-day gap
  assert.equal(syncDays(at("2026-12-07T23:59:00+09:00"), at("2026-12-08T00:01:00+09:00")), 2);
  assert.equal(syncDays(at("2026-12-06T23:59:00+09:00"), at("2026-12-08T00:01:00+09:00")), 3);
});

test("windowDays: the button reads at least the 7 days it always did", () => {
  const ok = at("2026-12-08T13:50:00+09:00");
  assert.equal(windowDays("manual", ok, NOW), 7);
  assert.equal(windowDays("observer", ok, NOW), 2);
  assert.equal(windowDays("periodic", ok, NOW), 2);
  assert.equal(windowDays("manual", at("2026-10-01T09:00:00+09:00"), NOW), 30);
});

test("decide: one run at a time; an observer event during a run runs once more after it", () => {
  const base = { hasToken: true, state: {}, now: NOW };
  assert.deepEqual(decide({ ...base, trigger: "manual", running: true }), { action: "wait" });
  assert.deepEqual(decide({ ...base, trigger: "observer", running: true }), { action: "rerun" });
  assert.deepEqual(decide({ ...base, trigger: "periodic", running: true }), { action: "skip", reason: "running" });
  for (const trigger of ["manual", "observer", "periodic"]) assert.deepEqual(decide({ ...base, trigger, running: false }), { action: "run" });
});

test("decide: background runs need a token and stop after a 401 until a manual run", () => {
  const base = { running: false, now: NOW };
  assert.deepEqual(decide({ ...base, trigger: "periodic", hasToken: false, state: {} }), { action: "skip", reason: "no_token" });
  assert.deepEqual(decide({ ...base, trigger: "observer", hasToken: false, state: {} }), { action: "skip", reason: "no_token" });
  const stopped = { lastCode: "unauthorized", lastAttemptAt: NOW - 3600000 };
  assert.deepEqual(decide({ ...base, trigger: "observer", hasToken: true, state: stopped }), { action: "skip", reason: "unauthorized" });
  assert.deepEqual(decide({ ...base, trigger: "periodic", hasToken: true, state: stopped }), { action: "skip", reason: "unauthorized" });
  assert.deepEqual(decide({ ...base, trigger: "manual", hasToken: true, state: stopped }), { action: "run" });
});

test("decide: the periodic task skips when the last success is recent; observers never do", () => {
  const base = { running: false, hasToken: true, now: NOW };
  const recent = { lastOkAt: NOW - 5 * MIN, lastCode: "ok" };
  assert.deepEqual(decide({ ...base, trigger: "periodic", state: recent }), { action: "skip", reason: "recent" });
  assert.deepEqual(decide({ ...base, trigger: "observer", state: recent }), { action: "run" });
  assert.deepEqual(decide({ ...base, trigger: "periodic", state: { lastOkAt: NOW - PERIODIC_GAP_MS - 1 } }), { action: "run" });
  // a failure after an old success: the periodic task retries
  assert.deepEqual(decide({ ...base, trigger: "periodic", state: { lastOkAt: NOW - 5 * MIN, lastCode: "network" } }), { action: "run" });
});

test("classify: server answers", () => {
  assert.equal(classify({ status: 200 }), "ok");
  assert.equal(classify({ empty: true }), "empty");
  assert.equal(classify({ status: 401 }), "unauthorized");
  assert.equal(classify({ status: 400 }), "rejected");
  assert.equal(classify({ status: 413 }), "rejected");
  assert.equal(classify({ status: 503 }), "network");
});

test("classify: thrown errors", () => {
  assert.equal(classify({ error: new TypeError("Network request failed") }), "network");
  assert.equal(classify({ error: Object.assign(new Error("Aborted"), { name: "AbortError" }) }), "network");
  // locked iPhone: Keychain and HealthKit protected data can't be read
  assert.equal(classify({ error: new Error("User interaction is not allowed. (errSecInteractionNotAllowed)") }), "locked");
  assert.equal(classify({ error: new Error("Protected health data is inaccessible") }), "locked");
  // Health Connect without the background (or any) read permission
  assert.equal(classify({ error: new Error("java.lang.SecurityException: Caller doesn't have android.permission.health.READ_STEPS") }), "no_permission");
  assert.equal(classify({ error: Object.assign(new Error("x"), { code: "no_permission" }) }), "no_permission");
  assert.equal(classify({ error: new Error("something else") }), "error");
});

test("nextState: success moves the window, a locked device is not a failure", () => {
  const prev = { lastOkAt: NOW - 3600000, lastAttemptAt: NOW - 3600000, lastCode: "ok", failures: 0 };
  assert.deepEqual(nextState(prev, "ok", NOW), { lastOkAt: NOW, lastAttemptAt: NOW, lastCode: "ok", failures: 0 });
  assert.deepEqual(nextState(prev, "empty", NOW), { lastOkAt: NOW, lastAttemptAt: NOW, lastCode: "empty", failures: 0 });
  const net = nextState(prev, "network", NOW);
  assert.deepEqual(net, { lastOkAt: prev.lastOkAt, lastAttemptAt: NOW, lastCode: "network", failures: 1 });
  assert.equal(nextState(net, "network", NOW + MIN).failures, 2);
  // locked: nothing about the sync changed, so the last outcome stays (an earlier 401 must keep stopping runs)
  assert.deepEqual(nextState(prev, "locked", NOW), prev);
  assert.deepEqual(nextState({ ...prev, lastCode: "unauthorized" }, "locked", NOW).lastCode, "unauthorized");
  assert.deepEqual(nextState({}, "unauthorized", NOW), { lastAttemptAt: NOW, lastCode: "unauthorized", failures: 1 });
});

test("parseState: anything unreadable is an empty state", () => {
  assert.deepEqual(parseState(null), {});
  assert.deepEqual(parseState("not json"), {});
  assert.deepEqual(parseState("[1,2]"), {});
  assert.deepEqual(parseState("5"), {});
  assert.deepEqual(parseState(JSON.stringify({ lastOkAt: "yesterday", lastCode: "ok" })), { lastCode: "ok" });
  const ok = { lastOkAt: NOW, lastAttemptAt: NOW, lastCode: "ok", failures: 0 };
  assert.deepEqual(parseState(JSON.stringify(ok)), ok);
  assert.deepEqual(parseState(JSON.stringify({ ...ok, lastCode: "bogus", failures: -1, token: "x" })), { lastOkAt: NOW, lastAttemptAt: NOW });
});

test("statusLine: on, stopped, off", () => {
  assert.equal(statusLine({}, NOW, { enabled: false }), "자동 동기화: 꺼짐 · \"지금 동기화\"를 한 번 눌러 주세요");
  assert.equal(statusLine({ lastOkAt: NOW - 20000, lastCode: "ok" }, NOW, { enabled: true }), "자동 동기화: 켜짐 · 마지막 성공 방금");
  assert.equal(statusLine({ lastOkAt: NOW - 5 * MIN, lastCode: "ok" }, NOW, { enabled: true }), "자동 동기화: 켜짐 · 마지막 성공 5분 전");
  assert.equal(statusLine({ lastOkAt: NOW - 3 * 3600000, lastCode: "ok" }, NOW, { enabled: true }), "자동 동기화: 켜짐 · 마지막 성공 3시간 전");
  assert.equal(statusLine({ lastOkAt: NOW - 2 * 86400000, lastCode: "network" }, NOW, { enabled: true }),
    "자동 동기화: 켜짐 · 마지막 성공 2일 전 (최근 시도: 연결 실패, 다시 시도합니다)");
  assert.equal(statusLine({ lastCode: "unauthorized" }, NOW, { enabled: true }), "자동 동기화: 멈춤 · 토큰이 맞지 않습니다");
  assert.equal(statusLine({ lastOkAt: NOW - MIN, lastCode: "no_permission" }, NOW, { enabled: true }),
    "자동 동기화: 멈춤 · 읽기 권한이 없습니다");
  assert.equal(statusLine({}, NOW, { enabled: true }), "자동 동기화: 켜짐 · 아직 보낸 적 없음");
});
