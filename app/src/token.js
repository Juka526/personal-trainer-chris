// Pure: tidy a pasted ingest token. Chat apps add "Bearer " (copied from the Shortcut header), line breaks,
// no-break spaces or zero-width characters, and the server then answers 401. Tokens never contain whitespace.
export const cleanToken = (pasted) =>
  String(pasted).replace(/[\s​-‍⁠﻿]+/g, " ").trim().replace(/^bearer /i, "").replace(/ /g, "");

// Length and both ends, to compare with the Shortcut's token by eye without showing it.
export const tokenHint = (t) => (t.length >= 12 ? `${t.length}자 · ${t.slice(0, 4)}…${t.slice(-4)}` : `${t.length}자`);
