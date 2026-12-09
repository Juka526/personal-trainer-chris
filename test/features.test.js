import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { TOOLS } from "../src/mcp/tools.js";
import { d1 } from "./d1.js";

const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ALL = ["mcp:read", "mcp:write"];
const mcp = async (db, method, params, scopes = ALL) => (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId: "u1", scopes, healthConsent: true })).json()).result;
const call = (db, name, args, scopes) => mcp(db, "tools/call", { name, arguments: args }, scopes);
const run = (db, name, args, scopes) => call(db, "run_feature", { name, arguments: args }, scopes);
const isErr = (r, re) => { assert.equal(r.isError, true, r.content[0].text); assert.match(r.content[0].text, re); };

// A feature-only entry, as future features will be added. Registered for this file's tests only.
const ECHO = {
  name: "test_echo_feature", expose: "feature", scope: "mcp:read",
  description: "test only", inputSchema: { type: "object", properties: { x: { type: "string" } } },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async run(args) { return { content: [{ type: "text", text: `echo ${args.x}` }] }; },
};
const withEcho = async (fn) => {
  TOOLS.push(ECHO);
  try { await fn(); } finally { TOOLS.splice(TOOLS.indexOf(ECHO), 1); }
};

function setup() {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's-u1', 'x')").run();
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES ('u1', '2024-01-01', 80, 'chat_text', 'x')").run();
  return db;
}
const rows = (db) => db.s.prepare("SELECT COUNT(*) AS n FROM body_measurements").get().n;

test("registry invariant: every destructive entry is expose:'tool'", () => {
  for (const t of TOOLS) {
    assert.ok(["tool", "feature", undefined].includes(t.expose), t.name);
    if (t.annotations?.destructiveHint === true) assert.equal(t.expose ?? "tool", "tool", t.name);
  }
});

test("tools/list: has list_features/run_feature, hides feature entries, keeps existing tools", async () => {
  await withEcho(async () => {
    const tools = (await mcp(setup(), "tools/list", {})).tools;
    const names = tools.map((t) => t.name);
    // Exact set: a new entry that forgets expose:"feature" would add a tool and force a connector reconnect (#24).
    assert.deepEqual([...names].sort(), ["calc_macros", "cancel_watch_workout", "delete_body_measurement", "delete_my_data", "delete_sets", "get_body_history",
      "get_coaching_status", "get_health_history", "get_profile", "get_today", "link_health", "list_features", "log_body_measurement", "log_meal", "run_feature", "search_food", "set_profile", "submit_inquiry"]);
    assert.ok(!names.includes(ECHO.name));
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    assert.deepEqual(by.list_features.annotations, { readOnlyHint: true, openWorldHint: false });
    assert.deepEqual(by.run_feature.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    assert.match(by.run_feature.description, /list_features/);
  });
});

test("feature entries can't be called directly", async () => {
  await withEcho(async () => isErr(await call(setup(), ECHO.name, { x: "a" }), /unknown_tool/));
});

test("list_features: no destructive ones, feature entries included, each with inputSchema/scope/readOnly", async () => {
  await withEcho(async () => {
    const r = await call(setup(), "list_features", {}, ["mcp:read"]);
    const list = JSON.parse(r.content[0].text);
    const names = list.map((f) => f.name);
    assert.ok(!names.includes("delete_my_data"));
    assert.ok(!names.includes("delete_body_measurement"));
    assert.ok(!names.includes("list_features") && !names.includes("run_feature"));
    assert.ok(names.includes(ECHO.name) && names.includes("get_body_history") && names.includes("log_body_measurement"));
    for (const f of list) {
      assert.equal(typeof f.inputSchema, "object", f.name);
      assert.match(f.scope, /^mcp:(read|write)$/, f.name);
      assert.equal(typeof f.readOnly, "boolean", f.name);
    }
    assert.equal(list.find((f) => f.name === "get_body_history").readOnly, true);
    assert.equal(list.find((f) => f.name === "log_body_measurement").readOnly, false);
  });
});

test("run_feature: read feature gives the same result as the direct call", async () => {
  const db = setup();
  const args = { all: true };
  assert.deepEqual(await run(db, "get_body_history", args, ["mcp:read"]), await call(db, "get_body_history", args, ["mcp:read"]));
  await withEcho(async () => assert.equal((await run(db, ECHO.name, { x: "hi" }, ["mcp:read"])).content[0].text, "echo hi"));
});

test("run_feature: write feature saves", async () => {
  const db = setup();
  const r = await run(db, "log_body_measurement", { date: "2024-02-01", weight_kg: 79 });
  assert.equal(r.isError, undefined, r.content[0].text);
  assert.equal(db.s.prepare("SELECT weight_kg FROM body_measurements WHERE date = '2024-02-01' AND user_id = 'u1'").get().weight_kg, 79);
});

test("run_feature: mcp:read token can't run a write feature", async () => {
  const db = setup();
  isErr(await run(db, "log_body_measurement", { date: "2024-02-01", weight_kg: 79 }, ["mcp:read"]), /insufficient_scope/);
  assert.equal(rows(db), 1);
});

test("run_feature: destructive features are refused, data stays", async () => {
  const db = setup();
  isErr(await run(db, "delete_body_measurement", { id: 1 }), /destructive_feature_requires_dedicated_tool/);
  isErr(await run(db, "delete_my_data", { confirm: true }), /destructive_feature_requires_dedicated_tool/);
  assert.equal(rows(db), 1);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
});

test("run_feature: unknown feature, itself and bad input", async () => {
  const db = setup();
  for (const name of ["nope", "run_feature", "list_features", undefined, 5]) isErr(await run(db, name, {}), /unknown_feature/);
  isErr(await call(db, "run_feature", { name: "get_body_history", arguments: [1] }), /invalid_arguments/);
  isErr(await call(db, "run_feature", { name: "get_body_history", arguments: "x" }), /invalid_arguments/);
});

test("run_feature: the feature's own validation error comes through", async () => {
  const db = setup();
  isErr(await run(db, "log_body_measurement", { date: "2024-02-01", body_fat_pct: 0 }), /invalid_body_fat_pct/);
  isErr(await run(db, "get_body_history", { days: 0 }, ["mcp:read"]), /invalid_days/);
  assert.equal(rows(db), 1);
});

test("initialize instructions point to list_features", async () => {
  const init = await mcp(setup(), "initialize", { protocolVersion: "2025-06-18" });
  assert.match(init.instructions, /list_features/);
});
