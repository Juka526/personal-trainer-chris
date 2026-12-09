import { test } from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./d1.js";
import { handleIngest, handleWatchWorkouts, handleWatchAck } from "../src/ingest.js";
import { sha256Hex } from "../src/lib/token.js";
import { consentPage, TERMS_VERSION } from "../src/auth/consent-page.js";
import { recordConsents, hasHealthConsent, grantHealthConsent, grantProps } from "../src/auth/consents.js";
import { handleMcp } from "../src/mcp/server.js";
import { INQUIRY_CATEGORIES } from "../src/lib/validate.js";
import { classify, decide, statusLine } from "../app/src/autosync.js";

// Review of 13cf930: PIPA art. 23 needs the art. 15(2) notices next to the separate health consent,
// and accounts that never gave that consent must not keep sending or reading health data.

const page = () => consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");

test("health consent shows purpose, items, retention, and the right to refuse with its consequence", () => {
  const html = page();
  const notice = html.slice(html.indexOf('id="health-notice"'), html.indexOf('name="health"'));
  assert.ok(notice.length > 0, "the notice sits right before the health checkbox");
  assert.match(notice, /목적/);
  assert.match(notice, /항목/);
  assert.match(notice, /보유[^<]*삭제[^<]*12개월/);
  assert.match(notice, /거부할 수 있[^<]*거부하면[^<]*이용할 수 없/);
  assert.match(html, /name="health"[^>]*aria-describedby="health-notice"/);
});

function user(db, id = "u1") {
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES (?, 'google', ?, 'x', 'x')").run(id, `s-${id}`);
}
const kinds = (db) => db.s.prepare("SELECT kind, version FROM consents WHERE user_id = 'u1' ORDER BY kind").all().map((r) => `${r.kind}@${r.version}`);

test("recordConsents writes both rows on the real schema, once per version (reconnects don't pile up rows)", async () => {
  const db = d1(); user(db);
  await recordConsents(db, "u1", "2026-12-10T00:00:00.000Z");
  await recordConsents(db, "u1", "2026-12-11T00:00:00.000Z");
  assert.deepEqual(kinds(db), [`sensitive_health@${TERMS_VERSION}`, `service_terms@${TERMS_VERSION}`]);
  assert.equal(db.s.prepare("SELECT given_at FROM consents WHERE kind = 'sensitive_health'").get().given_at, "2026-12-10T00:00:00.000Z");
});

test("hasHealthConsent: only a sensitive_health row counts (old sign-ups have service_terms only)", async () => {
  const db = d1(); user(db);
  db.s.prepare("INSERT INTO consents (user_id, kind, version, given_at) VALUES ('u1', 'service_terms', '2026-12-04-meals', 'x')").run();
  assert.equal(await hasHealthConsent(db, "u1"), false);
  await recordConsents(db, "u1", "now");
  assert.equal(await hasHealthConsent(db, "u1"), true);
});

// Review of 787b9f2: the gate lives at tool level, not a 401 (a refresh keeps the grant's props, so a 401 would
// repeat; and deleting one's data must never require agreeing to health-data processing first).
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const noGrants = { listUserGrants: async () => ({ items: [] }), revokeGrant: async () => {} };
const mcp = async (db, method, params, healthConsent) =>
  (await (await handleMcp(rpc(method, params), { env: { DB: db, OAUTH_PROVIDER: noGrants }, userId: "u1", scopes: ["mcp:read", "mcp:write"], healthConsent })).json());

test("grantHealthConsent: new grants carry it in props and skip the lookup; old grants are checked in D1", async () => {
  const none = { prepare: () => { throw new Error("no query expected"); } };
  assert.equal(await grantHealthConsent(none, grantProps("u1")), true);
  assert.equal(grantProps("u1").healthConsent, TERMS_VERSION);
  const db = d1(); user(db);
  assert.equal(await grantHealthConsent(db, { userId: "u1" }), false);
  await recordConsents(db, "u1", "now");
  assert.equal(await grantHealthConsent(db, { userId: "u1" }), true);
});

test("/mcp without the health consent: initialize and tools/list work, health tools answer with a reconnect notice", async () => {
  const db = d1(); user(db);
  assert.ok((await mcp(db, "initialize", {}, false)).result.serverInfo);
  assert.ok((await mcp(db, "tools/list", {}, false)).result.tools.length > 0);
  for (const [name, args] of [["get_profile", {}], ["get_today", {}], ["run_feature", { name: "get_workout_history", arguments: {} }]]) {
    const r = (await mcp(db, "tools/call", { name, arguments: args }, false)).result;
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /health_consent_required[\s\S]*다시 연결/, name);
  }
});

test("/mcp without the health consent: deleting my data, inquiries and the feature list still work", async () => {
  const db = d1(); user(db);
  const del = (await mcp(db, "tools/call", { name: "delete_my_data", arguments: { confirm: true } }, false)).result;
  assert.notEqual(del.isError, true);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
  const db2 = d1(); user(db2);
  const inq = (await mcp(db2, "tools/call", { name: "submit_inquiry", arguments: { category: INQUIRY_CATEGORIES[0], message: "탈퇴하고 싶어요" } }, false)).result;
  assert.notEqual(inq.isError, true);
  assert.notEqual((await mcp(db2, "tools/call", { name: "list_features", arguments: {} }, false)).result.isError, true);
});

test("/mcp with the health consent runs health tools as before", async () => {
  const db = d1(); user(db);
  assert.notEqual((await mcp(db, "tools/call", { name: "get_profile", arguments: {} }, true)).result.isError, true);
});

test("/ingest/health refuses health data from an account without the health consent, accepts it after", async () => {
  const db = d1(); user(db);
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, 'u1', 'x')").run(await sha256Hex("tok"));
  const post = () => handleIngest(new Request("https://x/ingest/health", { method: "POST", headers: { Authorization: "Bearer tok" }, body: JSON.stringify({ date: "2026-12-01", steps: 1 }) }), { DB: db });
  const r1 = await post();
  assert.equal(r1.status, 403);
  assert.equal((await r1.json()).error, "health_consent_required");
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM health_daily").get().n, 0);
  await recordConsents(db, "u1", "now");
  assert.equal((await post()).status, 200);
});

test("policy: accounts without the separate health consent must reconnect before health data is used (KR + EN)", async () => {
  const { sitePage } = await import("../src/site/pages.js");
  const html = await sitePage(new Request("https://x/privacy")).text();
  assert.match(html, /별도 동의 기록이 없는 계정[^.]*다시 연결/);
  assert.match(html, /without that consent[^.]*reconnect/);
  assert.doesNotMatch(html, /do not sell or share it/); // chat answers do go to the connected AI, and Cloudflare hosts the data
});

test("public pages don't present ChatGPT as a confirmed client (not yet checked on a real account)", async () => {
  const { sitePage } = await import("../src/site/pages.js");
  const home = await sitePage(new Request("https://x/")).text();
  assert.doesNotMatch(home, /Claude와 ChatGPT 채팅에 연결해/);
  assert.doesNotMatch(home, /connector for Claude and ChatGPT/);
  assert.match(home, /ChatGPT[^.]*확인 중/);
});

test("a refused ingest is not activity: accounts without the consent still age out after 12 months", async () => {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at, last_active_at) VALUES ('u1', 'google', 's', 'x', '2020-01-01T00:00:00.000Z')").run();
  db.s.prepare("INSERT INTO ingest_tokens (token_hash, user_id, created_at) VALUES (?, 'u1', 'x')").run(await sha256Hex("tok"));
  const h = { Authorization: "Bearer tok" };
  assert.equal((await handleIngest(new Request("https://x/ingest/health", { method: "POST", headers: h, body: JSON.stringify({ date: "2026-12-01", steps: 1 }) }), { DB: db })).status, 403);
  assert.equal((await handleWatchWorkouts(new Request("https://x/ingest/watch-workouts?target=apple_watch", { headers: h }), { DB: db })).status, 403);
  assert.equal((await handleWatchAck(new Request("https://x/ingest/watch-workouts/ack", { method: "POST", headers: h, body: JSON.stringify({ results: [], canceled: [] }) }), { DB: db })).status, 403);
  assert.equal(db.s.prepare("SELECT last_active_at FROM users").get().last_active_at, "2020-01-01T00:00:00.000Z");
});

test("app: a 403 health_consent_required stops automatic runs and says to reconnect; other 403s stay retryable", () => {
  assert.equal(classify({ status: 403, serverError: "health_consent_required" }), "no_consent");
  assert.equal(classify({ status: 403 }), "rejected");
  const state = { lastOkAt: 1, lastCode: "no_consent" };
  assert.deepEqual(decide({ trigger: "periodic", hasToken: true, state, now: 10 ** 12 }), { action: "skip", reason: "no_consent" });
  assert.deepEqual(decide({ trigger: "manual", hasToken: true, state, now: 10 ** 12 }), { action: "run" });
  assert.match(statusLine(state, 10 ** 12, { on: true }), /멈춤[^·]*· 건강정보 동의가 필요합니다/);
});

test("pages: deleting without the health consent is possible, and / says how to fix the consent notice", async () => {
  const { sitePage } = await import("../src/site/pages.js");
  const privacy = await sitePage(new Request("https://x/privacy")).text();
  assert.match(privacy, /삭제[^.]*동의 없이도/);
  const home = await sitePage(new Request("https://x/")).text();
  assert.match(home, /문제 해결[\s\S]*건강정보 동의가 필요[\s\S]*다시 연결/);
});

// Review of 3a37fe8 (approved, minors done in a follow-up)
import { TOOLS } from "../src/mcp/tools.js";

test("without the health consent, every deletion or cancel stays open (the policy says deletion needs no consent)", async () => {
  const free = TOOLS.filter((t) => t.healthFree).map((t) => t.name).sort();
  assert.deepEqual(free, ["cancel_watch_workout", "delete_body_measurement", "delete_my_data", "delete_sets", "list_features", "submit_inquiry"]);
  for (const t of TOOLS) if (t.annotations?.destructiveHint) assert.ok(t.healthFree, `${t.name} deletes, so it must stay open`);
  const db = d1(); user(db);
  const r = (await mcp(db, "tools/call", { name: "delete_sets", arguments: { date: "2026-12-01", exercise: "스쿼트" } }, false)).result;
  assert.doesNotMatch(r.content[0].text, /health_consent_required/);
});

test("a call refused for the missing consent is not counted as feature use", async () => {
  const db = d1(); user(db);
  await mcp(db, "tools/call", { name: "get_profile", arguments: {} }, false);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM usage_events").get().n, 0);
});

test("handleMcp needs healthConsent said outright (a forgotten option must not open the gate)", async () => {
  const db = d1(); user(db);
  const r = await (await handleMcp(rpc("tools/call", { name: "get_profile", arguments: {} }), { env: { DB: db }, userId: "u1", scopes: ["mcp:read"] })).json();
  assert.match(r.result.content[0].text, /health_consent_required/);
});

test("app: the watch check explains a 403 health_consent_required instead of a bare status", async () => {
  const { watchFailLine } = await import("../app/src/watch.js");
  assert.match(watchFailLine(403, "health_consent_required"), /건강정보 동의[\s\S]*다시 연결/);
  assert.match(watchFailLine(500, undefined), /\(500\)/);
});

test("pages: '/' and section 9 don't claim 'only' more narrowly than the policy table", async () => {
  const { sitePage } = await import("../src/site/pages.js");
  const home = await sitePage(new Request("https://x/")).text();
  assert.doesNotMatch(home, /기능 사용 기록뿐/);
  const privacy = await sitePage(new Request("https://x/privacy")).text();
  assert.doesNotMatch(privacy, /요청한 기록과 계산 결과뿐/);
  assert.match(privacy, /프로필[^.]*먼저 조회/);
});
