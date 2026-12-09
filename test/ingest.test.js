import { test } from "node:test";
import assert from "node:assert/strict";
import { handleIngest } from "../src/ingest.js";
import { sha256Hex } from "../src/lib/token.js";
import { MAX_INGEST_CHARS } from "../src/lib/validate.js";

// Minimal fake of the D1 calls the handler uses.
function fakeDb(tokens) {
  const saved = [];
  return {
    saved,
    batch: async (stmts) => Promise.all(stmts.map((st) => st.run())),
    prepare(sql) {
      return {
        bind: (...a) => ({
          first: async () => (sql.includes("ingest_tokens") ? tokens[a[0]] ?? null : null),
          run: async () => { saved.push({ sql, a }); return {}; },
        }),
      };
    },
  };
}
const mk = async (headers, body, raw) => {
  const hash = await sha256Hex("good-token");
  const db = fakeDb({ [hash]: { user_id: "u1", health_ok: 1 } });
  const req = new Request("https://x/ingest/health", { method: "POST", headers, body: raw ?? JSON.stringify(body) });
  const res = await handleIngest(req, { DB: db });
  return { res, db, json: await res.json() };
};
const auth = { Authorization: "Bearer good-token", "content-type": "application/json" };

test("200 and saved", async () => {
  const { res, db } = await mk(auth, { date: "2026-12-01", weight_kg: 83 });
  assert.equal(res.status, 200);
  const saved = db.saved.filter((c) => c.sql.includes("health_daily"));
  assert.equal(saved.length, 1);
  assert.ok(saved[0].a.includes("u1"));
});
test("401 without or with wrong token", async () => {
  assert.equal((await mk({}, { date: "2026-12-01", weight_kg: 83 })).res.status, 401);
  assert.equal((await mk({ Authorization: "Bearer nope" }, { date: "2026-12-01", weight_kg: 83 })).res.status, 401);
});
test("token whitespace is trimmed", async () => {
  const { res } = await mk({ Authorization: "Bearer  good-token \n" }, { date: "2026-12-01", weight_kg: 83 });
  assert.equal(res.status, 200);
});
test("400 names", async () => {
  assert.equal((await mk(auth, { date: "2026-12-01" })).json.error, "no_metrics");
  assert.equal((await mk(auth, null, "{broken")).json.error, "invalid_json");
  assert.equal((await mk(auth, { weight_kg: 83 })).json.error, "date_required");
});
test("413 when body too large", async () => {
  const { res } = await mk(auth, null, JSON.stringify({ date: "2026-12-01", weight_kg: 83, pad: "x".repeat(MAX_INGEST_CHARS) }));
  assert.equal(res.status, 413);
});
test("405 on GET", async () => {
  const res = await handleIngest(new Request("https://x/ingest/health"), { DB: fakeDb({}) });
  assert.equal(res.status, 405);
});
