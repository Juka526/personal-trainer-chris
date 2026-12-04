// Pure: find the ingest token in whatever was pasted. Tokens are 48 lowercase hex characters (src/lib/token.js
// newToken; test/app-token.test.js checks the two agree). Chat apps add "Bearer ", JSON quotes, neighbouring lines,
// line breaks inside the token, or invisible format characters, and the server then answers 401.
const TOKEN_RUN = /(?<![0-9a-f])[0-9a-f]{48}(?![0-9a-f])/g;
const distinct = (s) => [...new Set(s.match(TOKEN_RUN) ?? [])];

// {token} or {error: "none" | "multiple"}. Format characters (\p{Cf}: zero-width, LRM/RLM, soft hyphen, bidi)
// go first; then a whole run is looked for with spaces kept, so a neighbouring word or line can't stick to it.
// A token broken across lines is not joined back: joining can't tell token pieces from nearby hex-looking text and
// would save a wrong token. Two different tokens are refused: one of them may be an older, revoked token.
export function parseToken(pasted) {
  const found = distinct(String(pasted).toLowerCase().replace(/\p{Cf}/gu, ""));
  if (found.length === 1) return { token: found[0] };
  return { error: found.length ? "multiple" : "none" };
}

// Length and both ends, to compare with the Shortcut's token by eye without showing the whole token.
export const tokenHint = (t) => `${t.length}자 · ${t.slice(0, 4)}…${t.slice(-4)}`;
