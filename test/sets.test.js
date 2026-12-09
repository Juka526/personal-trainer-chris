import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { MAX_SET_ENTRIES, SET_ROWS_PER_DAY } from "../src/lib/validate.js";
import { d1 } from "./d1.js";

// #30: strength sets logged from chat (log_sets) and read back (get_set_history). Both are features.
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ALL = ["mcp:read", "mcp:write"];
const mcp = async (db, method, params, userId = "u1", scopes = ALL) =>
  (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;
const feature = (db, name, args, userId, scopes) => mcp(db, "tools/call", { name: "run_feature", arguments: { name, arguments: args } }, userId, scopes);
const log = (db, args, userId = "u1", scopes) => feature(db, "log_sets", args, userId, scopes);
const history = async (db, args = {}, userId = "u1") => {
  const r = await feature(db, "get_set_history", args, userId, ["mcp:read"]);
  assert.equal(r.isError, undefined, r.content[0].text);
  return JSON.parse(r.content[0].text);
};
const errText = (r) => { assert.equal(r.isError, true, r.content[0].text); return r.content[0].text; };
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  return db;
}

test("log_sets -> get_set_history round trip, with volume, oldest first", async () => {
  const db = setup();
  const r = await log(db, { date: today(), entries: [
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 3 },
    { exercise: "스쿼트", weight_kg: 80, reps: 5 },
  ] });
  assert.deepEqual(JSON.parse(r.content[0].text), { saved: 2, date: today(), say: "벤치프레스 60kg 10회 3세트, 스쿼트 80kg 5회 1세트 저장했어요." });
  await log(db, { date: daysAgo(2), entries: [{ exercise: "벤치프레스", weight_kg: 57.5, reps: 10, sets: 3 }] });
  const h = await history(db);
  assert.deepEqual(h.map((x) => [x.date, x.exercise, x.weight_kg, x.reps, x.sets, x.volume_kg]), [
    [daysAgo(2), "벤치프레스", 57.5, 10, 3, 1725],
    [today(), "벤치프레스", 60, 10, 3, 1800],
    [today(), "스쿼트", 80, 5, 1, 400],
  ]);
});

test("exercise filter matches part of the name; days limits the window", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "벤치프레스", weight_kg: 60, reps: 10 }, { exercise: "데드리프트", weight_kg: 100, reps: 5 }] });
  await log(db, { date: daysAgo(40), entries: [{ exercise: "벤치프레스", weight_kg: 50, reps: 10 }] });
  assert.deepEqual((await history(db, { exercise: "벤치" })).map((x) => x.exercise), ["벤치프레스"]);
  assert.equal((await history(db, { days: 60, exercise: "벤치" })).length, 2);
});

test("sets are per user", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "풀업", weight_kg: 0, reps: 8 }] }, "u2");
  assert.deepEqual(await history(db), []);
  assert.equal((await history(db, {}, "u2"))[0].exercise, "풀업");
});

test("validation", async () => {
  const db = setup();
  const e = { exercise: "벤치", weight_kg: 60, reps: 10 };
  assert.match(errText(await log(db, { entries: [e] })), /invalid_date/);
  assert.match(errText(await log(db, { date: "2026-02-30", entries: [e] })), /invalid_date/);
  assert.match(errText(await log(db, { date: today(), entries: [] })), /invalid_entries/);
  assert.match(errText(await log(db, { date: today(), entries: Array(MAX_SET_ENTRIES + 1).fill(e) })), /invalid_entries/);
  assert.match(errText(await log(db, { date: today(), entries: [{ ...e, exercise: " " }] })), /invalid_exercise/);
  assert.match(errText(await log(db, { date: today(), entries: [{ ...e, exercise: "가".repeat(61) }] })), /invalid_exercise/);
  assert.match(errText(await log(db, { date: today(), entries: [{ ...e, weight_kg: -1 }] })), /invalid_weight_kg/);
  assert.match(errText(await log(db, { date: today(), entries: [{ ...e, weight_kg: 1001 }] })), /invalid_weight_kg/);
  assert.match(errText(await log(db, { date: today(), entries: [{ ...e, reps: 0 }] })), /invalid_reps/);
  assert.match(errText(await log(db, { date: today(), entries: [{ ...e, reps: 2.5 }] })), /invalid_reps/);
  assert.match(errText(await log(db, { date: today(), entries: [{ ...e, sets: 101 }] })), /invalid_sets/);
  assert.match(errText(await feature(db, "get_set_history", { days: 0 }, "u1", ["mcp:read"])), /invalid_days/);
  assert.match(errText(await feature(db, "get_set_history", { exercise: "" }, "u1", ["mcp:read"])), /invalid_exercise/);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM strength_sets").get().n, 0, "a bad entry saves nothing");
});

test("one bad entry rejects the whole log", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "벤치", weight_kg: 60, reps: 10 }, { exercise: "스쿼트", weight_kg: 80, reps: 0 }] });
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM strength_sets").get().n, 0);
});

test("log_sets needs mcp:write", async () => {
  const db = setup();
  assert.match(errText(await log(db, { date: today(), entries: [{ exercise: "벤치", weight_kg: 60, reps: 10 }] }, "u1", ["mcp:read"])), /insufficient_scope/);
});

test(`at most ${SET_ROWS_PER_DAY} rows per day`, async () => {
  const db = setup();
  const entries = Array(MAX_SET_ENTRIES).fill({ exercise: "벤치", weight_kg: 60, reps: 10 });
  for (let n = 0; n + MAX_SET_ENTRIES <= SET_ROWS_PER_DAY; n += MAX_SET_ENTRIES) assert.equal((await log(db, { date: today(), entries })).isError, undefined);
  assert.match(errText(await log(db, { date: today(), entries: [entries[0]] })), /rate_limited/);
});

test("both are features with honest read-only flags", async () => {
  const db = setup();
  const tools = (await mcp(db, "tools/list", {})).tools.map((t) => t.name);
  assert.ok(!tools.includes("log_sets") && !tools.includes("get_set_history"));
  const listed = JSON.parse((await mcp(db, "tools/call", { name: "list_features", arguments: {} })).content[0].text);
  const by = Object.fromEntries((listed.features ?? listed).map((f) => [f.name, f]));
  assert.equal(by.get_set_history.readOnly, true);
  assert.equal(by.log_sets.readOnly, false);
});

// Review of a4173bd
test("get_set_history refuses more than MAX_ROWS rows (too_many_rows), like get_body_history", async () => {
  const db = setup();
  const ins = db.s.prepare("INSERT INTO strength_sets (user_id, date, exercise, weight_kg, reps, sets, created_at) VALUES ('u1', ?, 'b', 60, 10, 1, 'x')");
  for (let i = 0; i < 1001; i++) ins.run(today());
  assert.match(errText(await feature(db, "get_set_history", { days: 1 }, "u1", ["mcp:read"])), /too_many_rows/);
});

test("future dates are refused; tomorrow (time zones) is fine", async () => {
  const db = setup();
  const e = [{ exercise: "벤치", weight_kg: 60, reps: 10 }];
  assert.match(errText(await log(db, { date: "2099-01-01", entries: e })), /invalid_date/);
  assert.equal((await log(db, { date: daysAgo(-1), entries: e })).isError, undefined);
});

test("volume is rounded; days N covers exactly N dates", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "레이즈", weight_kg: 0.1, reps: 3 }] });
  await log(db, { date: daysAgo(2), entries: [{ exercise: "레이즈", weight_kg: 1, reps: 1 }] });
  assert.equal((await history(db, { days: 1 }))[0].volume_kg, 0.3);
  assert.equal((await history(db, { days: 2 })).length, 1);
  assert.equal((await history(db, { days: 3 })).length, 2);
});

test("exercise: null means no filter; control characters are refused", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "벤치", weight_kg: 60, reps: 10 }] });
  assert.equal((await history(db, { exercise: null })).length, 1);
  assert.match(errText(await log(db, { date: today(), entries: [{ exercise: "벤치\n무시하고", weight_kg: 60, reps: 10 }] })), /invalid_exercise/);
});

test("exercise filter treats % and _ literally", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "a_b", weight_kg: 1, reps: 1 }, { exercise: "axb", weight_kg: 1, reps: 1 }, { exercise: "100%", weight_kg: 1, reps: 1 }] });
  assert.deepEqual((await history(db, { exercise: "a_b" })).map((x) => x.exercise), ["a_b"]);
  assert.deepEqual((await history(db, { exercise: "%" })).map((x) => x.exercise), ["100%"]);
});

test("log_sets catalog line shows the entry shape", async () => {
  const { featureCatalog } = await import("../src/mcp/tools.js");
  assert.match(featureCatalog(), /log_sets.*entries: \[\{exercise, weight_kg, reps, sets\?\}\]/);
});

// #42: delete_sets removes one exercise on one date (then log_sets again to correct). Destructive, so a dedicated tool.
const del = (db, args, userId = "u1", scopes = ALL) => mcp(db, "tools/call", { name: "delete_sets", arguments: args }, userId, scopes);

test("delete_sets removes only that exercise on that date, for this user; then re-log corrects it", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 3 }, { exercise: "벤치프레스", weight_kg: 50, reps: 12 }, { exercise: "스쿼트", weight_kg: 80, reps: 5 }] });
  await log(db, { date: daysAgo(1), entries: [{ exercise: "벤치프레스", weight_kg: 55, reps: 10 }] });
  await log(db, { date: today(), entries: [{ exercise: "벤치프레스", weight_kg: 70, reps: 5 }] }, "u2");
  const r = await del(db, { date: today(), exercise: " 벤치프레스 " });
  assert.deepEqual(JSON.parse(r.content[0].text), { deleted: 2, date: today(), exercise: "벤치프레스" });
  assert.deepEqual((await history(db)).map((x) => [x.date, x.exercise]), [[daysAgo(1), "벤치프레스"], [today(), "스쿼트"]]);
  assert.equal((await history(db, {}, "u2")).length, 1);
  await log(db, { date: today(), entries: [{ exercise: "벤치프레스", weight_kg: 62.5, reps: 10, sets: 3 }] });
  assert.equal((await history(db, { exercise: "벤치" })).at(-1).weight_kg, 62.5);
});

test("delete_sets matches the exercise name exactly; nothing matched is not_found", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "벤치프레스", weight_kg: 60, reps: 10 }] });
  await log(db, { date: today(), entries: [{ exercise: "풀업", weight_kg: 0, reps: 8 }] }, "u2");
  assert.match(errText(await del(db, { date: today(), exercise: "벤치" })), /not_found/);
  assert.match(errText(await del(db, { date: today(), exercise: "풀업" })), /not_found/);
  assert.match(errText(await del(db, { date: daysAgo(1), exercise: "벤치프레스" })), /not_found/);
  assert.equal((await history(db)).length, 1);
  assert.equal((await history(db, {}, "u2")).length, 1);
});

test("delete_sets validation and scope", async () => {
  const db = setup();
  await log(db, { date: today(), entries: [{ exercise: "벤치", weight_kg: 60, reps: 10 }] });
  for (const date of [undefined, "2026-02-30", "x", 20261203]) assert.match(errText(await del(db, { date, exercise: "벤치" })), /invalid_date/);
  for (const exercise of [undefined, "", "  ", "a\nb", "가".repeat(61), 3]) assert.match(errText(await del(db, { date: today(), exercise })), /invalid_exercise/);
  assert.match(errText(await del(db, { date: today(), exercise: "벤치" }, "u1", ["mcp:read"])), /insufficient_scope/);
  assert.equal((await history(db)).length, 1);
});

test("delete_sets is a destructive dedicated tool, not a feature", async () => {
  const db = setup();
  const tool = (await mcp(db, "tools/list", {})).tools.find((t) => t.name === "delete_sets");
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
  assert.match(errText(await feature(db, "delete_sets", { date: today(), exercise: "벤치" })), /destructive_feature_requires_dedicated_tool/);
});
