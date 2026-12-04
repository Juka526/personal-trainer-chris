import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanToken, tokenHint } from "../app/src/token.js";

// #45: a token pasted from a chat app arrived with extra characters and the server said 401.
// Ingest tokens are always 48 lowercase hex characters (src/lib/token.js newToken), so the app extracts that run
// instead of guessing which characters to strip.
const T = "0123456789abcdef0123456789abcdef0123456789abcdef";

test("cleanToken finds the 48-hex token in whatever was pasted around it", () => {
  for (const pasted of [
    T, `  ${T}\n`, `Bearer ${T}`, `bearer\t${T}`, T.toUpperCase(),
    `"Authorization": "Bearer ${T}"`, `Authorization: Bearer ${T}`, `Bearer: ${T}`, `"${T}"`,
    `Bear​er ${T}`, // zero-width inside the prefix word
    `${T.slice(0, 20)}\n${T.slice(20)}`, // wrapped mid-token
    `​${T.slice(0, 10)}‍${T.slice(10)}﻿`, // zero-width characters
    `${T.slice(0, 24)} ${T.slice(24)}`, // no-break space
    `‎${T.slice(0, 16)}­${T.slice(16, 30)}‪${T.slice(30)}⁩`, // LRM, soft hyphen, bidi controls
  ]) assert.equal(cleanToken(pasted), T, JSON.stringify(pasted));
});

test("cleanToken returns empty when there is no whole token (cut short, or only the prefix)", () => {
  for (const pasted of ["", "   ", "Bearer", `Bearer ${T.slice(0, 40)}`, "​​"]) assert.equal(cleanToken(pasted), "", JSON.stringify(pasted));
});

test("tokenHint shows length and the ends so it can be compared by eye, never the whole token", () => {
  assert.equal(tokenHint(T), "48자 · 0123…cdef");
});
