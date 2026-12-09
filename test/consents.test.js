import { test } from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./d1.js";
import { handleIngest } from "../src/ingest.js";
import { sha256Hex } from "../src/lib/token.js";
import { consentPage, TERMS_VERSION } from "../src/auth/consent-page.js";
import { recordConsents, hasHealthConsent, mcpConsentGate } from "../src/auth/consents.js";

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

test("/mcp: a grant without the health consent gets a 401 that makes the client sign in again", async () => {
  const db = d1(); user(db);
  const res = await mcpConsentGate(db, { userId: "u1" });
  assert.equal(res.status, 401);
  assert.match(res.headers.get("www-authenticate"), /error="invalid_token"/);
  assert.match((await res.json()).error, /health_consent_required/);
  await recordConsents(db, "u1", "now");
  assert.equal(await mcpConsentGate(db, { userId: "u1" }), null);
});

test("/mcp: grants made after the consent carry it and skip the lookup", async () => {
  const db = { prepare: () => { throw new Error("no query expected"); } };
  assert.equal(await mcpConsentGate(db, { userId: "u1", health: TERMS_VERSION }), null);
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
