import { test } from "node:test";
import assert from "node:assert/strict";
import { parseToken, tokenHint } from "../app/src/token.js";
import { newToken } from "../src/lib/token.js";

// #45: a token pasted from a chat app arrived with extra characters and the server said 401.
// Ingest tokens are 48 lowercase hex characters (src/lib/token.js newToken); the app finds that whole run.
// Invisible characters are written as \u escapes on purpose, so an editor can't silently drop them.
const T = "0123456789abcdef0123456789abcdef0123456789abcdef";
const U = "fedcba9876543210fedcba9876543210fedcba9876543210";
const ok = (pasted) => assert.deepEqual(parseToken(pasted), { token: T }, JSON.stringify(pasted));

test("finds the whole 48-hex token in what chat apps paste around it", () => {
  for (const p of [
    T, `  ${T}\n`, `Bearer ${T}`, `bearer\t${T}`, T.toUpperCase(),
    `"Authorization": "Bearer ${T}"`, `Authorization: Bearer ${T}`, `Bearer: ${T}`, `"${T}"`,
    `Authorization: Bearer ${T}\nContent-Type: application/json`, // the two header lines copied together
    `${T}\nAdd it to the app`, `code ${T}`, `${T}\n\n2026-12-04`, `토큰: ${T}\n1. 앱을 여세요`,
    `Bear\u200ber ${T}`, // zero-width inside the prefix word
    `\u200b${T.slice(0, 10)}\u200d${T.slice(10)}\ufeff`, // zero-width characters inside the token
    `\u200e${T.slice(0, 16)}\u00ad${T.slice(16, 30)}\u202a${T.slice(30)}\u2069`, // LRM, soft hyphen, bidi controls
    `${T} ... ${T}`, // the same token twice is fine
  ]) ok(p);
});

test("a token broken across lines is not guessed back together (it could join the wrong text)", () => {
  const w = (t) => `${t.slice(0, 24)}\n${t.slice(24)}`;
  for (const p of [w(T), `Authorization: Bearer ${w(T)}\nContent-Type: application/json`, `code\n${w(T)}`, `Bearer ${T.slice(0, 40)}\n12345678`]) {
    assert.deepEqual(parseToken(p), { error: "none" }, JSON.stringify(p));
  }
});

test("no whole token is 'none'; two different tokens is 'multiple' (one may be revoked)", () => {
  for (const p of ["", "   ", "Bearer", `Bearer ${T.slice(0, 40)}`, "\u200b\u200b"]) assert.deepEqual(parseToken(p), { error: "none" }, JSON.stringify(p));
  assert.deepEqual(parseToken(`이전 토큰: ${U}\n새 토큰: ${T}`), { error: "multiple" });
});

test("the server's tokens parse to themselves (the length here mirrors newToken)", () => {
  for (let i = 0; i < 5; i++) {
    const t = newToken();
    assert.deepEqual(parseToken(t), { token: t });
  }
});

test("tokenHint shows length and the ends so it can be compared by eye, never the whole token", () => {
  assert.equal(tokenHint(T), "48자 · 0123…cdef");
});
