import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { d1 } from "./d1.js";

const rpc = (body) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) });
const submit = async (db, userId, args, scopes = ["mcp:read", "mcp:write"]) =>
  (await (await handleMcp(rpc({ method: "tools/call", params: { name: "submit_inquiry", arguments: args } }), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;

function withUsers(...ids) {
  const db = d1();
  for (const id of ids) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `sub-${id}`);
  return db;
}
const rows = (db) => db.s.prepare("SELECT * FROM inquiries ORDER BY id").all();
const seedInquiries = (db, userId, n, at) => {
  for (let i = 0; i < n; i++) db.s.prepare("INSERT INTO inquiries (user_id, category, message, created_at) VALUES (?, 'bug', 'm', ?)").run(userId, at);
};

test("submit_inquiry saves for the signed-in user and returns id and time", async () => {
  const db = withUsers("u1");
  const r = await submit(db, "u1", { category: "bug", message: "  앱이 느려요  " });
  assert.equal(r.isError, undefined);
  const out = JSON.parse(r.content[0].text);
  const [row] = rows(db);
  assert.equal(out.id, row.id);
  assert.equal(out.created_at, row.created_at);
  assert.equal(row.user_id, "u1");
  assert.equal(row.category, "bug");
  assert.equal(row.message, "앱이 느려요");
  assert.equal(row.status, "open");
});

test("submit_inquiry ignores a user_id in the arguments", async () => {
  const db = withUsers("u1", "u2");
  await submit(db, "u1", { category: "other", message: "hi", user_id: "u2" });
  assert.equal(rows(db)[0].user_id, "u1");
});

test("submit_inquiry: bad input is invalid_*, nothing saved", async () => {
  const db = withUsers("u1");
  const cases = [
    [{ category: "spam", message: "x" }, "invalid_category"],
    [{ message: "x" }, "invalid_category"],
    [{ category: "bug" }, "invalid_message"],
    [{ category: "bug", message: "" }, "invalid_message"],
    [{ category: "bug", message: " \n\t " }, "invalid_message"],
    [{ category: "bug", message: "가".repeat(2001) }, "invalid_message"],
    [{ category: "bug", message: 42 }, "invalid_message"],
  ];
  for (const [args, err] of cases) {
    const r = await submit(db, "u1", args);
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, err);
  }
  assert.equal(rows(db).length, 0);
  assert.equal((await submit(db, "u1", { category: "feature", message: "가".repeat(2000) })).isError, undefined);
});

test("submit_inquiry needs mcp:write", async () => {
  const db = withUsers("u1");
  const r = await submit(db, "u1", { category: "bug", message: "x" }, ["mcp:read"]);
  assert.match(r.content[0].text, /insufficient_scope/);
  assert.equal(rows(db).length, 0);
});

test("submit_inquiry: 11th inquiry in 24 hours is rate_limited; others' and older ones don't count", async () => {
  const db = withUsers("u1", "u2");
  const now = Date.now();
  seedInquiries(db, "u2", 10, new Date(now - 60000).toISOString());
  seedInquiries(db, "u1", 5, new Date(now - 25 * 3600000).toISOString());
  seedInquiries(db, "u1", 9, new Date(now - 23 * 3600000).toISOString());
  assert.equal((await submit(db, "u1", { category: "bug", message: "10th" })).isError, undefined);
  const r = await submit(db, "u1", { category: "bug", message: "11th" });
  assert.equal(r.isError, true);
  assert.equal(r.content[0].text, "rate_limited");
  assert.equal(rows(db).filter((x) => x.user_id === "u1").length, 15);
});
