import { test } from "node:test";
import assert from "node:assert/strict";
import { calcMacros } from "../src/mcp/macros.js";
import { handleMcp } from "../src/mcp/server.js";

test("calcMacros: male 30y 180cm 80kg moderate cut", () => {
  const r = calcMacros({ sex: "male", age: 30, height_cm: 180, weight_kg: 80, activity: "moderate", goal: "cut" });
  assert.equal(r.bmr, 1780);
  assert.equal(r.tdee, 2759);
  assert.equal(r.kcal, 2207);
  assert.equal(r.protein_g, 176);
  assert.equal(r.fat_g, 64);
  assert.equal(r.carbs_g, 232);
});
test("calcMacros: rejects bad input", () => {
  assert.throws(() => calcMacros({ sex: "x", age: 30, height_cm: 180, weight_kg: 80, activity: "moderate", goal: "cut" }));
  assert.throws(() => calcMacros({ sex: "male", age: 5, height_cm: 180, weight_kg: 80, activity: "moderate", goal: "cut" }));
});

// Records data queries; usage_events inserts (#52, test/usage.test.js) happen on every call and are left out.
function fakeDb(rows = []) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind: (...a) => ({
        run: async () => { if (!sql.includes("usage_events")) calls.push({ sql, a }); return {}; },
        all: async () => { calls.push({ sql, a }); return { results: rows }; },
      }) };
    },
  };
}
const rpc = (method, params, id = 1) =>
  new Request("https://x/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
const ctx = (db, scopes = ["mcp:read", "mcp:write"]) => ({ env: { DB: db }, userId: "u1", scopes, healthConsent: true });
const call = async (name, args, c) => (await (await handleMcp(rpc("tools/call", { name, arguments: args }), c)).json()).result;

test("initialize and tools/list with honest annotations", async () => {
  const init = await (await handleMcp(rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }), ctx(fakeDb()))).json();
  assert.equal(init.result.serverInfo.name, "personal-trainer-chris");
  assert.match(init.result.instructions, /get_profile/);
  assert.match(init.result.instructions, /set_profile/);
  const list = await (await handleMcp(rpc("tools/list", {}), ctx(fakeDb()))).json();
  const by = Object.fromEntries(list.result.tools.map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(by).sort(), ["calc_macros", "cancel_watch_workout", "delete_body_measurement", "delete_my_data", "delete_sets", "get_body_history", "get_coaching_status", "get_health_history", "get_profile", "get_today", "link_health", "list_features", "log_body_measurement", "log_meal", "run_feature", "search_food", "set_profile", "submit_inquiry"]);
  assert.equal(by.get_profile.annotations.readOnlyHint, true);
  assert.equal(by.set_profile.annotations.readOnlyHint, false);
  assert.equal(by.set_profile.annotations.destructiveHint, false);
  assert.equal(by.set_profile.annotations.idempotentHint, true);
  assert.match(by.get_profile.description, /set_profile/);
  assert.match(by.calc_macros.description, /get_profile|profile/);
  assert.deepEqual(by.submit_inquiry.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  assert.deepEqual(by.submit_inquiry.inputSchema.properties.category.enum, ["bug", "feature", "question", "other"]);
  assert.equal(by.get_body_history.annotations.readOnlyHint, true);
  assert.equal(by.calc_macros.annotations.readOnlyHint, true);
  assert.equal(by.log_body_measurement.annotations.readOnlyHint, false);
  assert.equal(by.delete_my_data.annotations.destructiveHint, true);
  assert.equal(by.delete_body_measurement.annotations.destructiveHint, true);
  assert.equal(by.delete_body_measurement.annotations.readOnlyHint, false);
});
test("notification gets 202, GET gets 405", async () => {
  const n = await handleMcp(new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), ctx(fakeDb()));
  assert.equal(n.status, 202);
  assert.equal((await handleMcp(new Request("https://x/mcp"), ctx(fakeDb()))).status, 405);
});
test("log_body_measurement saves for this user only", async () => {
  const db = fakeDb();
  const r = await call("log_body_measurement", { date: "2026-12-01", skeletal_muscle_kg: 35.2, body_fat_pct: 14, device: "InBody 770" }, ctx(db));
  assert.equal(r.isError, undefined);
  assert.equal(db.calls.length, 1);
  assert.ok(db.calls[0].a.includes("u1"));
});
test("log_body_measurement: invalid input is a tool error, nothing saved", async () => {
  const db = fakeDb();
  const r = await call("log_body_measurement", { date: "2026-12-01", body_fat_pct: 0 }, ctx(db));
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /invalid_body_fat_pct/);
  assert.equal(db.calls.length, 0);
});
test("write tools need mcp:write scope", async () => {
  const db = fakeDb();
  const r = await call("log_body_measurement", { date: "2026-12-01", weight_kg: 83 }, ctx(db, ["mcp:read"]));
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /insufficient_scope/);
  assert.equal(db.calls.length, 0);
});
test("get_body_history queries this user", async () => {
  const db = fakeDb([{ date: "2026-12-01", weight_kg: 83 }]);
  const r = await call("get_body_history", { days: 30 }, ctx(db, ["mcp:read"]));
  assert.ok(db.calls[0].a.includes("u1"));
  assert.match(r.content[0].text, /83/);
});
test("delete_my_data requires confirm=true", async () => {
  const db = fakeDb();
  assert.equal((await call("delete_my_data", {}, ctx(db))).isError, true);
  assert.equal(db.calls.length, 0);
  const c = ctx(db);
  c.env.OAUTH_PROVIDER = { listUserGrants: async () => ({ items: [] }), revokeGrant: async () => {} };
  await call("delete_my_data", { confirm: true }, c);
  assert.ok(db.calls.length >= 3);
  assert.ok(db.calls.every((c) => c.a.includes("u1")));
});
// In-memory body_measurements: SELECT returns only the listed columns for user_id, DELETE by id AND user_id.
function memDb(rows) {
  return {
    rows,
    prepare(sql) {
      const cols = (sql.match(/SELECT([\s\S]*?)FROM/)?.[1] ?? "").split(",").map((c) => c.trim());
      return { bind: (...a) => ({
        all: async () => ({ results: rows.filter((r) => r.user_id === a[0]).map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]))) }),
        run: async () => {
          const before = rows.length;
          rows.splice(0, rows.length, ...rows.filter((r) => !(r.id === a[0] && r.user_id === a[1])));
          return { meta: { changes: before - rows.length } };
        },
      }) };
    },
  };
}
const seed = () => memDb([
  { id: 1, user_id: "u1", date: "2099-01-01", weight_kg: 83 },
  { id: 2, user_id: "u2", date: "2099-01-01", weight_kg: 70 },
]);

test("get_body_history includes id", async () => {
  const r = await call("get_body_history", {}, ctx(seed(), ["mcp:read"]));
  assert.equal(JSON.parse(r.content[0].text).rows[0].id, 1);
});
test("delete_body_measurement deletes my row, gone from history", async () => {
  const db = seed();
  const r = await call("delete_body_measurement", { id: 1 }, ctx(db));
  assert.equal(r.isError, undefined);
  const h = await call("get_body_history", {}, ctx(db));
  assert.deepEqual(JSON.parse(h.content[0].text).rows, []);
});
test("delete_body_measurement: other user's id and missing id are not_found", async () => {
  const db = seed();
  for (const id of [2, 999]) {
    const r = await call("delete_body_measurement", { id }, ctx(db));
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /not_found/);
  }
  assert.equal(db.rows.length, 2);
});
test("delete_body_measurement: bad id is invalid_id, nothing deleted", async () => {
  const db = seed();
  for (const id of [0, -1, "1", 1.5, undefined]) {
    const r = await call("delete_body_measurement", { id }, ctx(db));
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /invalid_id/);
  }
  assert.equal(db.rows.length, 2);
});
test("delete_body_measurement needs mcp:write", async () => {
  const db = seed();
  const r = await call("delete_body_measurement", { id: 1 }, ctx(db, ["mcp:read"]));
  assert.match(r.content[0].text, /insufficient_scope/);
  assert.equal(db.rows.length, 2);
});
test("unknown tool and method are errors", async () => {
  assert.equal((await call("nope", {}, ctx(fakeDb()))).isError, true);
  const m = await (await handleMcp(rpc("bogus", {}), ctx(fakeDb()))).json();
  assert.equal(m.error.code, -32601);
});
