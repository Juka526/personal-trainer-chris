// Public site (#61): service page, privacy policy, terms, data deletion, contact. Served by the Worker.
import { test } from "node:test";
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
  for (const p of ["/mcp", "/authorize", "/callback", "/ingest/health", "/oauth/token", "/privacy/x", "/unknown"]) {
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
