import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { MAX_PLAN_CHARS, PLANS_PER_DAY } from "../src/lib/validate.js";
import { d1 } from "./d1.js";

const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ALL = ["mcp:read", "mcp:write"];
const mcp = async (db, method, params, userId = "u1", scopes = ALL) =>
  (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;
const feature = (db, name, args, userId, scopes) => mcp(db, "tools/call", { name: "run_feature", arguments: { name, arguments: args } }, userId, scopes);
const save = (db, kind, content, userId = "u1") => feature(db, "save_plan", { kind, content }, userId);
const current = async (db, args = {}, userId = "u1") => JSON.parse((await feature(db, "get_current_plan", args, userId, ["mcp:read"])).content[0].text);
const errText = (r) => { assert.equal(r.isError, true, r.content[0].text); return r.content[0].text; };

function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  return db;
}

test("save_plan -> get_current_plan round trip", async () => {
  const db = setup();
  const r = await save(db, "workout", "월: 하체 / 수: 상체 / 금: 전신");
  assert.equal(r.isError, undefined, r.content[0].text);
  const c = await current(db);
  assert.equal(c.workout.content, "월: 하체 / 수: 상체 / 금: 전신");
  assert.ok(c.workout.created_at);
  assert.equal(c.diet, null);
});

test("the newest plan of each kind is current; older ones are kept as history", async () => {
  const db = setup();
  await save(db, "workout", "A");
  await save(db, "diet", "X");
  await save(db, "workout", "B");
  const c = await current(db);
  assert.equal(c.workout.content, "B");
  assert.equal(c.diet.content, "X");
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM plans").get().n, 3);
  const h = await current(db, { kind: "workout", history: 5 });
  assert.equal(h.workout.content, "B");
  assert.deepEqual(h.workout.previous.map((p) => p.content), ["A"]);
  assert.ok(!("diet" in h));
});

test("plans are per user", async () => {
  const db = setup();
  await save(db, "workout", "mine", "u1");
  await save(db, "workout", "theirs", "u2");
  assert.equal((await current(db, {}, "u1")).workout.content, "mine");
  assert.equal((await current(db, {}, "u2")).workout.content, "theirs");
});

test("validation: kind, empty and too-long content", async () => {
  const db = setup();
  assert.match(errText(await save(db, "sleep", "x")), /invalid_kind/);
  assert.match(errText(await save(db, "workout", "   ")), /invalid_content/);
  assert.match(errText(await save(db, "workout", "가".repeat(MAX_PLAN_CHARS + 1))), /invalid_content/);
  assert.equal((await save(db, "workout", "가".repeat(MAX_PLAN_CHARS))).isError, undefined);
  assert.match(errText(await feature(db, "get_current_plan", { kind: "sleep" }, "u1", ["mcp:read"])), /invalid_kind/);
});

test("save_plan needs mcp:write", async () => {
  const db = setup();
  assert.match(errText(await feature(db, "save_plan", { kind: "diet", content: "x" }, "u1", ["mcp:read"])), /insufficient_scope/);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM plans").get().n, 0);
});

test(`at most ${PLANS_PER_DAY} saves per day`, async () => {
  const db = setup();
  for (let i = 0; i < PLANS_PER_DAY; i++) assert.equal((await save(db, "diet", `v${i}`)).isError, undefined);
  assert.match(errText(await save(db, "diet", "one more")), /rate_limited/);
});

test("both are features: in list_features, not in tools/list; annotations honest", async () => {
  const db = setup();
  const tools = (await mcp(db, "tools/list", {})).tools.map((t) => t.name);
  assert.ok(!tools.includes("save_plan") && !tools.includes("get_current_plan"));
  const listed = JSON.parse((await mcp(db, "tools/call", { name: "list_features", arguments: {} })).content[0].text);
  const by = Object.fromEntries((listed.features ?? listed).map((f) => [f.name, f]));
  assert.equal(by.get_current_plan.readOnly, true);
  assert.equal(by.save_plan.readOnly, false);
});
