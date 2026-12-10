// Public site (#61): service page, privacy policy, terms, data deletion, contact. Served by the Worker.
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { sitePage, SITE_PATHS } from "../src/site/pages.js";
import { SITE } from "../src/site/operator.js";
import { LINKS } from "../app/src/links.js";
import { consentPage } from "../src/auth/consent-page.js";

const get = (path, method = "GET") => sitePage(new Request(`https://example.dev${path}`, { method }));
const text = async (path) => (await get(path)).text();

test("each public page is a Korean HTML page with its own title", async () => {
  assert.deepEqual(SITE_PATHS, ["/", "/privacy", "/terms", "/delete", "/contact"]);
  for (const path of SITE_PATHS) {
    const r = get(path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get("content-type"), /^text\/html; charset=utf-8/);
    const html = await r.text();
    assert.match(html, /^<!doctype html>\n<html lang="ko">/, path);
    assert.match(html, /<title>[^<]+ \| PT Chris<\/title>|<title>PT Chris<\/title>/, path);
  }
});

test("titles differ per page", async () => {
  const titles = await Promise.all(SITE_PATHS.map(async (p) => (await text(p)).match(/<title>(.*?)<\/title>/)[1]));
  assert.equal(new Set(titles).size, SITE_PATHS.length);
});

test("HEAD works, other methods and other paths are left to the existing routes", async () => {
  assert.equal(get("/privacy", "HEAD").status, 200);
  assert.equal(get("/privacy", "POST"), null);
  for (const p of ["/mcp", "/authorize", "/callback", "/ingest/health", "/oauth/token", "/privacy/x", "/unknown", "/mcp/"]) {
    assert.equal(get(p), null, p);
  }
});

test("every link the app shows is served here", () => {
  for (const l of Object.values(LINKS)) assert.equal(get(new URL(l.url).pathname).status, 200, l.url);
});

test("every page links to the others in the footer and names the operator", async () => {
  for (const path of SITE_PATHS) {
    const html = await text(path);
    for (const p of ["/privacy", "/terms", "/delete", "/contact"]) assert.ok(html.includes(`href="${p}"`), `${path} -> ${p}`);
    assert.ok(html.includes(SITE.operator), path);
  }
});

test("pages are static: no scripts, no third-party requests, strict CSP", async () => {
  for (const path of SITE_PATHS) {
    const r = get(path);
    assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
    const html = await r.text();
    assert.doesNotMatch(html, /<script/i, path);
    assert.doesNotMatch(html, /src="https?:/i, path);
  }
});

test("privacy policy covers the items PIPA art. 30 and the 2026 guideline expect", async () => {
  const html = await text("/privacy");
  for (const must of [
    "처리 목적", "처리하는 개인정보 항목", "민감정보", "보유", "파기", "제3자 제공", "처리 위탁", "국외 이전",
    "Cloudflare", "정보주체의 권리", "안전성 확보", "만 14세", "생성형 AI", "학습", "개인정보 보호책임자",
    "권익침해", "시행일", "쿠키",
  ]) assert.ok(html.includes(must), must);
  // what the service stores, kept in step with the consent text
  for (const item of ["성별", "출생연도", "키", "체중", "걸음", "수면", "운동", "식사", "세트", "플랜", "루틴", "워치", "문의", "기능 사용 기록"]) {
    assert.ok(html.includes(item), item);
  }
  assert.match(html, /대화 (원문|내용)[^.]*저장하지 않/);
  assert.match(html, /12개월/);
  assert.match(html, /30일/); // D1 Time Travel backup window (Workers Paid)
});

test("terms state the age limit, not-medical-advice, and no selling in chat", async () => {
  const html = await text("/terms");
  assert.ok(html.includes("만 14세 이상"));
  assert.match(html, /의료 (조언|행위)/);
  assert.match(html, /채팅[^.]*(판매|구독|업그레이드)/);
});

test("deletion page explains every way to delete and what goes", async () => {
  const html = await text("/delete");
  for (const must of ["내 데이터 삭제해줘", "delete_my_data", "12개월", "토큰 지우기", "문의", "30일"]) assert.ok(html.includes(must), must);
});

test("service page: how to connect, example prompts, and the medical disclaimer", async () => {
  const html = await text("/");
  assert.ok(html.includes("/mcp"));
  assert.ok((html.match(/<li class="prompt">/g) ?? []).length >= 3);
  assert.match(html, /의료 (조언|기기)/);
});

test("operator details: unknown values are shown as pending, never invented", async () => {
  const html = await text("/contact");
  assert.ok(html.includes(SITE.operator));
  if (!SITE.privacyOfficer) assert.ok(html.includes("지정 예정"));
  if (SITE.email) assert.ok(html.includes(`mailto:${SITE.email}`));
});

test("operator details are filled before the pages go public", { todo: !SITE.privacyOfficer || !SITE.email }, () => {
  assert.ok(SITE.privacyOfficer && SITE.email);
});

test("consent screen lists routines and watch workouts too, and links the policy and terms", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /루틴/);
  assert.match(html, /워치/);
  assert.ok(html.includes('href="/privacy"') && html.includes('href="/terms"'));
});

// Review of abfa9a5: separate sensitive-data consent, age + terms on the consent screen
import { consentAccepted, consentRows, CONSENT_KINDS } from "../src/auth/consent-page.js";

test("consent screen: age + terms and health data are two separate required checkboxes", () => {
  const html = consentPage({ scope: ["mcp:read"], clientName: "c", redirectHost: "h" }, "hd");
  assert.match(html, /name="terms" value="yes"[^>]*>[^<]*만 14세 이상[^<]*이용약관/);
  assert.match(html, /name="health" value="yes"[^>]*>[^<]*건강정보\(민감정보/);
  assert.doesNotMatch(html, /name="agree"/);
});

test("consent is accepted only with approve and both boxes", () => {
  const f = (o) => { const d = new FormData(); for (const [k, v] of Object.entries(o)) d.append(k, v); return d; };
  assert.equal(consentAccepted(f({ decision: "approve", terms: "yes", health: "yes" })), true);
  assert.equal(consentAccepted(f({ decision: "approve", terms: "yes" })), false);
  assert.equal(consentAccepted(f({ decision: "approve", health: "yes" })), false);
  assert.equal(consentAccepted(f({ decision: "deny", terms: "yes", health: "yes" })), false);
  assert.equal(consentAccepted(f({ decision: "approve", agree: "yes" })), false); // the old single box no longer counts
});

test("each consent is recorded as its own row with the version and time", () => {
  assert.deepEqual(CONSENT_KINDS, ["service_terms", "sensitive_health"]);
  const rows = consentRows("u1", "2026-12-10T00:00:00.000Z");
  assert.deepEqual(rows.map((r) => r.kind), CONSENT_KINDS);
  for (const r of rows) assert.deepEqual({ user_id: r.user_id, given_at: r.given_at }, { user_id: "u1", given_at: "2026-12-10T00:00:00.000Z" });
  assert.ok(rows.every((r) => r.version === rows[0].version && r.version));
});

test("privacy policy describes the consent the code actually takes", async () => {
  const html = await text("/privacy");
  assert.match(html, /건강정보[^.]*별도[^.]*체크/);
  assert.ok(html.includes("만 14세 이상"));
});

test("cookies: the short-lived sign-in cookies are disclosed with purpose and what refusing does", async () => {
  const html = await text("/privacy");
  assert.match(html, /보안 쿠키/);
  assert.match(html, /거부하면[^.]*로그인/);
});

test("every user table in migrations is named in the policy (new tables fail here until the policy says what they hold)", async () => {
  const html = await text("/privacy");
  const sql = readdirSync(new URL("../migrations/", import.meta.url)).map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8")).join("\n");
  const tables = [...sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/g)].map((m) => m[1]);
  // table -> words the policy must contain for it; tables without user data are listed with null
  const POLICY = {
    users: ["로그인 식별값"], consents: ["동의 기록"], health_daily: ["걸음 수", "수면 시간", "체중"], body_measurements: ["체성분", "측정 기기"],
    ingest_tokens: ["연결 토큰"], profiles: ["출생연도"], inquiries: ["문의"], workouts: ["운동 기록"], plans: ["플랜"],
    foods: null, strength_sets: ["세트"], usage_events: ["기능 사용 기록"], meal_logs: ["식사"], watch_workouts: ["워치로 보낸 운동"], routines: ["루틴"], workout_heart_rate: ["운동 중 심박수"],
  };
  for (const t of tables) {
    assert.ok(t in POLICY, `migrations add table ${t}: say in /privacy what it holds, then list it here`);
    for (const w of POLICY[t] ?? []) assert.ok(html.includes(w), `${t}: ${w}`);
  }
});

test("a trailing slash serves the same page", () => {
  assert.equal(get("/privacy/").status, 200);
  assert.equal(get("/delete/").status, 200);
  assert.equal(get("/privacy//"), null);
});

test("operator fields that are null show as pending everywhere, never 'null'", async () => {
  for (const path of SITE_PATHS) assert.doesNotMatch(await text(path), /\bnull\b/, path);
});
