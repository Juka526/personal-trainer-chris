process.env.TZ = "Asia/Seoul";
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoOn, classify, createRunner, decide, nextState, parseState, statusLine, PERIODIC_GAP_MS, RUN_LIMITS_MS, QUIET_MS, isQuiet } from "../app/src/autosync.js";

// #114: the app syncs without being opened (HealthKit observer on iOS, a periodic task on both platforms).
const NOW = new Date("2026-12-08T14:00:00+09:00").getTime();
const MIN = 60000;
const ON = { lastOkAt: NOW - 3600000, lastAttemptAt: NOW - 3600000, lastCode: "ok" };

test("autoOn: a saved token and a success with it", () => {
  assert.equal(autoOn(true, ON), true);
  assert.equal(autoOn(false, ON), false);
  assert.equal(autoOn(true, {}), false); // never succeeded: iOS hides denials, so an unasked user would look "ok"
  assert.equal(autoOn(true, { lastCode: "network" }), false);
});

test("decide: the button always runs; automatic runs need auto on", () => {
  const base = { now: NOW, hasToken: true };
  assert.deepEqual(decide({ ...base, trigger: "manual", state: {} }), { action: "run" });
  assert.deepEqual(decide({ ...base, trigger: "manual", state: {}, hasToken: false }), { action: "run" });
  assert.deepEqual(decide({ ...base, trigger: "observer", state: {}, hasToken: false }), { action: "skip", reason: "no_token" });
  assert.deepEqual(decide({ ...base, trigger: "observer", state: {} }), { action: "skip", reason: "off" });
  assert.deepEqual(decide({ ...base, trigger: "observer", state: ON }), { action: "run" });
});

test("decide: an unreadable token or state (locked iPhone) skips without judging either", () => {
  for (const trigger of ["manual", "observer", "periodic"]) {
    assert.deepEqual(decide({ trigger, hasToken: false, state: {}, now: NOW, locked: true }), { action: "skip", reason: "locked" });
  }
});

test("decide: after a 401 automatic runs stop until the button", () => {
  const stopped = { ...ON, lastCode: "unauthorized", lastAttemptAt: NOW - MIN };
  assert.deepEqual(decide({ trigger: "observer", hasToken: true, state: stopped, now: NOW }), { action: "skip", reason: "unauthorized" });
  assert.deepEqual(decide({ trigger: "periodic", hasToken: true, state: stopped, now: NOW }), { action: "skip", reason: "unauthorized" });
  assert.deepEqual(decide({ trigger: "manual", hasToken: true, state: stopped, now: NOW }), { action: "run" });
});

test("decide: the periodic task skips a recent success; observers never do; failures are retried", () => {
  const recent = { ...ON, lastOkAt: NOW - 5 * MIN };
  assert.deepEqual(decide({ trigger: "periodic", hasToken: true, state: recent, now: NOW }), { action: "skip", reason: "recent" });
  assert.deepEqual(decide({ trigger: "observer", hasToken: true, state: recent, now: NOW }), { action: "run" });
  assert.deepEqual(decide({ trigger: "periodic", hasToken: true, state: { ...ON, lastOkAt: NOW - PERIODIC_GAP_MS - 1 }, now: NOW }), { action: "run" });
  assert.deepEqual(decide({ trigger: "periodic", hasToken: true, state: { ...ON, lastCode: "rejected" }, now: NOW }), { action: "run" });
});

test("decide: a success stamped in the future (clock set back) doesn't hold the periodic task off", () => {
  const ahead = { ...ON, lastOkAt: NOW + 86400000 };
  assert.deepEqual(decide({ trigger: "periodic", hasToken: true, state: ahead, now: NOW }), { action: "run" });
});

test("isQuiet: right after turning on, an observer fire (re-registration, same data the button sent) is skipped on arrival", () => {
  assert.equal(isQuiet("observer", NOW + 2000, NOW + 10000), true);
  assert.equal(isQuiet("observer", NOW + 11000, NOW + 10000), false);
  assert.equal(isQuiet("manual", NOW + 2000, NOW + 10000), false);
  assert.equal(isQuiet("periodic", NOW + 2000, NOW + 10000), false);
  // a clock set back after turning on: quietUntil is then far ahead, which must not mute observers for a day
  assert.equal(isQuiet("observer", NOW, NOW + QUIET_MS + 86400000), false);
  assert.equal(isQuiet("observer", NOW, NOW + QUIET_MS), true);
});

test("quiet applies when the fire arrives: an observer queued during the button's run still runs after quietUntil is set", async () => {
  // wired like sync-run.js: runSync checks isQuiet before the runner; enableAuto sets quietUntil after the button run
  let quietUntil = 0;
  const calls = [];
  const runner = createRunner((trigger) => new Promise((resolve) => calls.push({ trigger, done: resolve })));
  const runSync = (trigger) => (isQuiet(trigger, Date.now(), quietUntil) ? Promise.resolve({ skipped: "just_synced" }) : runner.run(trigger));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const press = runSync("manual");
  await tick();
  assert.deepEqual(await runSync("observer"), { skipped: "queued" }); // a workout saved during the read
  calls[0].done({ code: "ok" });
  await press;
  quietUntil = Date.now() + 10000; // enableAuto, after the button's result
  await tick();
  assert.deepEqual(calls.map((c) => c.trigger), ["manual", "observer"]); // the queued one ran
  assert.deepEqual(await runSync("observer"), { skipped: "just_synced" }); // the re-registration's fire is skipped
});

// A doRun whose runs finish when the test says so.
function harness() {
  const calls = [];
  const runner = createRunner((trigger, isCurrent) => new Promise((resolve) => calls.push({ trigger, isCurrent, done: resolve })));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { calls, runner, tick };
}

test("runner: one run at a time; observers during a run queue one more, periodic is dropped", async () => {
  const { calls, runner, tick } = harness();
  const first = runner.run("periodic");
  await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(await runner.run("periodic"), { skipped: "running" });
  assert.deepEqual(await runner.run("observer"), { skipped: "queued" });
  assert.deepEqual(await runner.run("observer"), { skipped: "queued" }); // still one
  calls[0].done({ code: "ok" });
  assert.deepEqual(await first, { code: "ok" });
  await tick();
  assert.deepEqual(calls.map((c) => c.trigger), ["periodic", "observer"]);
  calls[1].done({ code: "ok" });
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(runner.running(), false);
});

test("runner: a press during an automatic run gets its own interactive run and its result", async () => {
  const { calls, runner, tick } = harness();
  runner.run("observer");
  await tick();
  runner.run("observer"); // queued automatic run...
  const press = runner.run("manual"); // ...upgraded to the press's run
  calls[0].done({ code: "no_permission" });
  await tick();
  assert.deepEqual(calls.map((c) => c.trigger), ["observer", "manual"]);
  calls[1].done({ code: "ok", days: 7 });
  assert.deepEqual(await press, { code: "ok", days: 7 });
});

test("runner: a run started before reset() (token saved or forgotten) is no longer current", async () => {
  const { calls, runner, tick } = harness();
  runner.run("manual");
  await tick();
  assert.equal(calls[0].isCurrent(), true);
  runner.reset();
  assert.equal(calls[0].isCurrent(), false);
  calls[0].done({ code: "ok" });
  await tick();
  runner.run("manual");
  await tick();
  assert.equal(calls[1].isCurrent(), true);
});

test("runner: a run that throws doesn't block the next", async () => {
  const runner = createRunner(async (t) => { if (t === "observer") throw new Error("boom"); return { code: "ok" }; });
  await assert.rejects(runner.run("observer"), /boom/);
  assert.deepEqual(await runner.run("manual"), { code: "ok" });
});

test("classify: server answers", () => {
  assert.equal(classify({ status: 200 }), "ok");
  assert.equal(classify({ empty: true }), "empty"); // buildPayload returned null: nothing was sent
  assert.equal(classify({ status: 401 }), "unauthorized");
  assert.equal(classify({ status: 400 }), "rejected");
  assert.equal(classify({ status: 413 }), "rejected");
  assert.equal(classify({ status: 503 }), "network");
});

test("classify: errors, by code first, then native message text", () => {
  const coded = (code) => Object.assign(new Error("문구"), { code });
  assert.equal(classify({ error: coded("no_permission") }), "no_permission");
  assert.equal(classify({ error: coded("locked") }), "locked");
  assert.equal(classify({ error: coded("unavailable") }), "error");
  // the fetch itself failed (expo/fetch throws FetchError "fetch failed: …", not TypeError): sync-run.js marks it
  assert.equal(classify({ error: Object.assign(new Error("fetch failed: The Internet connection appears to be offline."), { name: "Error" }), fetchFailed: true }), "network");
  assert.equal(classify({ error: new Error("fetch failed: Canceled"), fetchFailed: true }), "network");
  // a TypeError outside the fetch is a code bug, not the network
  assert.equal(classify({ error: new TypeError("Cannot read properties of undefined") }), "error");
  assert.equal(classify({ error: Object.assign(new Error("Aborted"), { name: "AbortError" }) }), "network");
  assert.equal(classify({ error: new Error("User interaction is not allowed. (errSecInteractionNotAllowed)") }), "locked");
  assert.equal(classify({ error: new Error("Protected health data is inaccessible") }), "locked");
  assert.equal(classify({ error: new Error("java.lang.SecurityException: Caller doesn't have android.permission.health.READ_STEPS") }), "no_permission");
  assert.equal(classify({ error: new Error("something else") }), "error");
});

test("nextState: success moves lastOkAt, failures keep it, a locked device changes nothing", () => {
  assert.deepEqual(nextState(ON, "ok", NOW), { lastOkAt: NOW, lastAttemptAt: NOW, lastCode: "ok" });
  assert.deepEqual(nextState(ON, "empty", NOW), { lastOkAt: NOW, lastAttemptAt: NOW, lastCode: "empty" });
  assert.deepEqual(nextState(ON, "network", NOW), { lastOkAt: ON.lastOkAt, lastAttemptAt: NOW, lastCode: "network" });
  assert.deepEqual(nextState(ON, "locked", NOW), ON);
  assert.equal(nextState({ ...ON, lastCode: "unauthorized" }, "locked", NOW).lastCode, "unauthorized");
  assert.deepEqual(nextState({}, "unauthorized", NOW), { lastAttemptAt: NOW, lastCode: "unauthorized" });
});

test("parseState: anything unreadable is an empty state", () => {
  assert.deepEqual(parseState(null), {});
  assert.deepEqual(parseState("not json"), {});
  assert.deepEqual(parseState("[1,2]"), {});
  assert.deepEqual(parseState("5"), {});
  assert.deepEqual(parseState(JSON.stringify({ lastOkAt: "yesterday", lastCode: "ok" })), { lastCode: "ok" });
  assert.deepEqual(parseState(JSON.stringify(ON)), ON);
  assert.deepEqual(parseState(JSON.stringify({ ...ON, lastCode: "bogus", token: "x" })), { lastOkAt: ON.lastOkAt, lastAttemptAt: ON.lastAttemptAt });
});

test("Android background permission: a button success without it records it, and auto shows stopped", () => {
  assert.deepEqual(nextState(ON, "ok", NOW, { noBackground: true }), { lastOkAt: NOW, lastAttemptAt: NOW, lastCode: "ok", noBackground: true });
  assert.deepEqual(nextState({ ...ON, noBackground: true }, "ok", NOW), { lastOkAt: NOW, lastAttemptAt: NOW, lastCode: "ok" }); // granted since
  assert.deepEqual(nextState({ ...ON, noBackground: true }, "network", NOW).noBackground, true);
  assert.deepEqual(parseState(JSON.stringify({ ...ON, noBackground: true })), { ...ON, noBackground: true });
  assert.deepEqual(parseState(JSON.stringify({ ...ON, noBackground: "yes" })), ON);
  assert.equal(statusLine({ ...ON, noBackground: true }, NOW, { on: true }), "자동 동기화: 멈춤 · 백그라운드 읽기 권한이 없습니다 · 마지막 성공 1시간 전");
  // the periodic run then fails with no_permission: still the background permission, since the button works
  assert.equal(statusLine({ ...ON, noBackground: true, lastCode: "no_permission" }, NOW, { on: true }), "자동 동기화: 멈춤 · 백그라운드 읽기 권한이 없습니다 · 마지막 성공 1시간 전");
});

test("statusLine: one line per state", () => {
  assert.equal(statusLine({}, NOW, { on: false }), "자동 동기화: 꺼짐 · \"지금 동기화\"를 한 번 눌러 주세요");
  const ok = (ms, lastCode = "ok") => statusLine({ lastOkAt: NOW - ms, lastCode }, NOW, { on: true });
  assert.equal(ok(20000), "자동 동기화: 켜짐 · 마지막 성공 방금");
  assert.equal(ok(5 * MIN), "자동 동기화: 켜짐 · 마지막 성공 5분 전");
  assert.equal(ok(3 * 3600000), "자동 동기화: 켜짐 · 마지막 성공 3시간 전");
  assert.equal(ok(2 * 86400000, "empty"), "자동 동기화: 켜짐 · 마지막 성공 2일 전");
  assert.equal(ok(2 * 86400000, "network"), "자동 동기화: 켜짐 · 마지막 성공 2일 전 (마지막 시도 실패: 연결 실패, 다시 시도합니다)");
  assert.equal(ok(MIN, "rejected"), "자동 동기화: 켜짐 · 마지막 성공 1분 전 (마지막 시도 실패: 서버 거절, 다시 시도합니다)");
  assert.equal(ok(MIN, "error"), "자동 동기화: 켜짐 · 마지막 성공 1분 전 (마지막 시도 실패: 오류, 다시 시도합니다)");
  assert.equal(ok(MIN, "unauthorized"), "자동 동기화: 멈춤 · 토큰이 맞지 않습니다 · 마지막 성공 1분 전");
  assert.equal(ok(MIN, "no_permission"), "자동 동기화: 멈춤 · 읽기 권한이 없습니다 · 마지막 성공 1분 전");
  assert.equal(statusLine(ON, NOW, { on: true, failed: "등록하지 못했습니다" }), "자동 동기화: 멈춤 · 등록하지 못했습니다 · 마지막 성공 1시간 전");
});

test("runner: an automatic run that never finishes is given up after its trigger's limit, the next one starts, onTimeout hears of it", async () => {
  const calls = [], timedOut = [], timedOutCurrent = [];
  const runner = createRunner((trigger, isCurrent) => new Promise((resolve) => calls.push({ trigger, isCurrent, done: resolve })),
    { limits: { observer: 20, periodic: 60 }, onTimeout: (t, cur) => { timedOut.push(t); timedOutCurrent.push(cur); } });
  const stuck = runner.run("observer");
  assert.deepEqual(await stuck, { code: "error", message: "시간 초과" });
  assert.deepEqual(timedOut, ["observer"]);
  assert.equal(timedOutCurrent[0](), true); // onTimeout gets a check for "the token is still the one it ran with"
  assert.equal(calls[0].isCurrent(), false); // its late result is not recorded
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(runner.running(), false);
  const next = runner.run("observer");
  await new Promise((r) => setTimeout(r, 0));
  calls[1].done({ code: "ok" });
  assert.deepEqual(await next, { code: "ok" });
  // periodic gets the longer limit: still running after the observer's 20 ms
  await new Promise((r) => setTimeout(r, 0));
  const slow = runner.run("periodic");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(runner.running(), true);
  calls[2].done({ code: "ok" });
  assert.deepEqual(await slow, { code: "ok" });
  // the limits: observer inside iOS's 25 s wake; periodic gets minutes (WorkManager, BGTask) but is still bounded
  assert.ok(RUN_LIMITS_MS.observer > 15000 && RUN_LIMITS_MS.observer <= 25000);
  assert.ok(RUN_LIMITS_MS.periodic > RUN_LIMITS_MS.observer && RUN_LIMITS_MS.periodic <= 300000);
});

test("runner: a timeout after reset() (token changed) is not reported to onTimeout", async () => {
  const timedOut = [];
  const runner = createRunner(() => new Promise(() => {}), { limits: { observer: 20 }, onTimeout: (t) => timedOut.push(t) });
  const p = runner.run("observer");
  runner.reset();
  await p;
  assert.deepEqual(timedOut, []);
});

test("runner: the button's run has no limit (it may wait on a permission screen)", async () => {
  const calls = [];
  const runner = createRunner((trigger) => new Promise((resolve) => calls.push({ trigger, done: resolve })), { limits: { observer: 5, periodic: 5 } });
  const press = runner.run("manual");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(runner.running(), true);
  calls[0].done({ code: "ok" });
  assert.deepEqual(await press, { code: "ok" });
});
