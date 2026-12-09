import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { d1 } from "./d1.js";

// #52: one usage_events row per tools/call, tool name only (no arguments or results).
const rpc = (body) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) });
const call = async (db, userId, name, args = {}, scopes = ["mcp:read", "mcp:write"]) =>
  (await (await handleMcp(rpc({ method: "tools/call", params: { name, arguments: args } }), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;
const events = (db, userId) => db.s.prepare("SELECT * FROM usage_events WHERE user_id = ? ORDER BY id").all(userId);

function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  return db;
}

test("usage_events: a successful call records the tool name and time only", async () => {
  const db = setup();
  await call(db, "u1", "get_profile");
  const rows = events(db, "u1");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tool_name, "get_profile");
  assert.match(rows[0].created_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["created_at", "id", "tool_name", "user_id"]);
});

test("usage_events: failed calls are recorded too (validation error, missing scope)", async () => {
  const db = setup();
  assert.equal((await call(db, "u1", "set_profile", { sex: "x" })).isError, true);
  assert.equal((await call(db, "u1", "set_profile", { sex: "male" }, ["mcp:read"])).isError, true);
  assert.deepEqual(events(db, "u1").map((r) => r.tool_name), ["set_profile", "set_profile"]);
});

test("usage_events: run_feature records the feature it ran", async () => {
  const db = setup();
  await call(db, "u1", "run_feature", { name: "get_current_plan", arguments: {} });
  await call(db, "u1", "run_feature", { name: "no_such_feature" });
  assert.deepEqual(events(db, "u1").map((r) => r.tool_name), ["get_current_plan", "run_feature"]);
});

test("usage_events: destructive names refused by run_feature are recorded as run_feature (review #54)", async () => {
  const db = setup();
  const r = await call(db, "u1", "run_feature", { name: "delete_my_data", arguments: { confirm: true } });
  assert.match(r.content[0].text, /destructive_feature_requires_dedicated_tool/);
  await call(db, "u1", "run_feature", { name: "delete_sets", arguments: { date: "2026-12-01", exercise: "b" } });
  await call(db, "u1", "run_feature", { name: "list_features" });
  assert.deepEqual(events(db, "u1").map((r) => r.tool_name), ["run_feature", "run_feature", "run_feature"]);
});

test("usage_events: unknown tools and non-call methods record nothing", async () => {
  const db = setup();
  await call(db, "u1", "no_such_tool");
  await handleMcp(rpc({ method: "tools/list" }), { env: { DB: db }, userId: "u1", scopes: ["mcp:read"], healthConsent: true });
  assert.equal(events(db, "u1").length, 0);
});

test("usage_events: rows belong to the calling user only", async () => {
  const db = setup();
  await call(db, "u1", "get_profile");
  assert.equal(events(db, "u2").length, 0);
});

test("usage_events: a failing insert does not break the tool call", async () => {
  const db = setup();
  db.s.exec("DROP TABLE usage_events");
  const r = await call(db, "u1", "get_profile");
  assert.equal(r.isError, undefined);
});

test("delete_my_data description lists usage records (review #54)", async () => {
  const r = await (await handleMcp(rpc({ method: "tools/list" }), { env: { DB: setup() }, userId: "u1", scopes: ["mcp:read"], healthConsent: true })).json();
  assert.match(r.result.tools.find((t) => t.name === "delete_my_data").description, /usage records/);
});
