import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanToken, tokenHint } from "../app/src/token.js";

// #45: a token pasted from a chat app arrived with extra characters and the server said 401.
const T = "0123456789abcdef0123456789abcdef0123456789abcdef";

test("cleanToken strips a 'Bearer ' prefix, spaces, line breaks and invisible characters", () => {
  for (const pasted of [
    T, `  ${T}\n`, `Bearer ${T}`, `bearer\t${T}`,
    `${T.slice(0, 20)}\n${T.slice(20)}`, // wrapped mid-token
    `​${T.slice(0, 10)}‍${T.slice(10)}﻿`, // zero-width characters
    `${T.slice(0, 24)} ${T.slice(24)}`, // no-break space
  ]) assert.equal(cleanToken(pasted), T, JSON.stringify(pasted));
});

test("tokenHint shows length and the ends so it can be compared by eye, never the whole token", () => {
  assert.equal(tokenHint(T), "48자 · 0123…cdef");
  assert.equal(tokenHint("abc"), "3자");
});
