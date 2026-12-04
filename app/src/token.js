// Pure: pull the ingest token out of whatever was pasted. Tokens are always 48 lowercase hex characters
// (src/lib/token.js newToken), but chat apps add "Bearer ", JSON quotes, line breaks inside the token, or
// invisible format characters (zero-width, LRM/RLM, soft hyphen, bidi controls), and the server then answers 401.
// So: drop whitespace and format characters (\p{Cf}), then keep the one hex run that is exactly 48 long.
const TOKEN_HEX_LENGTH = 48;

export function cleanToken(pasted) {
  const runs = String(pasted).toLowerCase().replace(/[\s\p{Cf}]+/gu, "").match(/[0-9a-f]+/g) ?? [];
  return runs.find((r) => r.length === TOKEN_HEX_LENGTH) ?? "";
}

// Length and both ends, to compare with the Shortcut's token by eye without showing the whole token.
export const tokenHint = (t) => `${t.length}자 · ${t.slice(0, 4)}…${t.slice(-4)}`;
