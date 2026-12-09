import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { calcMacros } from "../src/mcp/macros.js";
import { d1 } from "./d1.js";

const YEAR = new Date().getUTCFullYear();
const rpc = (body) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) });
const call = async (db, userId, name, args = {}, scopes = ["mcp:read", "mcp:write"]) =>
  (await (await handleMcp(rpc({ method: "tools/call", params: { name, arguments: args } }), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;
const json = (r) => JSON.parse(r.content[0].text);

function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  return db;
}
const weigh = (db, userId, date, weight_kg, measured_at = null) =>
  db.s.prepare("INSERT INTO body_measurements (user_id, date, measured_at, weight_kg, source, created_at) VALUES (?, ?, ?, ?, 'chat_text', 'x')").run(userId, date, measured_at, weight_kg);

test("set_profile: partial input upserts only the given fields", async () => {
  const db = setup();
  assert.equal((await call(db, "u1", "set_profile", { sex: "male", height_cm: 175 })).isError, undefined);
  assert.equal((await call(db, "u1", "set_profile", { birth_year: 2003 })).isError, undefined);
  assert.equal((await call(db, "u1", "set_profile", { height_cm: 176 })).isError, undefined);
  const p = json(await call(db, "u1", "get_profile"));
  assert.equal(p.sex, "male");
  assert.equal(p.birth_year, 2003);
  assert.equal(p.height_cm, 176);
  assert.deepEqual(p.missing, []);
});

test("set_profile: out-of-range values are invalid_*, nothing saved", async () => {
  const db = setup();
  const cases = [
    [{ sex: "x" }, "invalid_sex"],
    [{ birth_year: YEAR - 13 }, "invalid_birth_year"],
    [{ birth_year: YEAR - 101 }, "invalid_birth_year"],
    [{ birth_year: 2000.5 }, "invalid_birth_year"],
    [{ height_cm: 99 }, "invalid_height_cm"],
    [{ height_cm: 251 }, "invalid_height_cm"],
    [{ sex: "male", height_cm: "175" }, "invalid_height_cm"],
  ];
  for (const [args, err] of cases) {
    const r = await call(db, "u1", "set_profile", args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, new RegExp(err));
  }
  assert.equal((await call(db, "u1", "set_profile", {})).isError, true);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM profiles").get().n, 0);
  // Range edges are accepted.
  assert.equal((await call(db, "u1", "set_profile", { birth_year: YEAR - 14, height_cm: 100 })).isError, undefined);
  assert.equal((await call(db, "u1", "set_profile", { birth_year: YEAR - 100, height_cm: 250 })).isError, undefined);
});

test("set_profile needs mcp:write", async () => {
  const db = setup();
  const r = await call(db, "u1", "set_profile", { sex: "male" }, ["mcp:read"]);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /insufficient_scope/);
  assert.equal(db.s.prepare("SELECT COUNT(*) AS n FROM profiles").get().n, 0);
});

test("get_profile: empty profile lists all three as missing", async () => {
  const p = json(await call(setup(), "u1", "get_profile", {}, ["mcp:read"]));
  assert.deepEqual(p.missing.sort(), ["birth_year", "height_cm", "sex"]);
  assert.equal(p.age, null);
  assert.equal(p.weight_kg, null);
});

test("get_profile: age from birth year, latest weight with its date", async () => {
  const db = setup();
  await call(db, "u1", "set_profile", { sex: "male", birth_year: 2003, height_cm: 175 });
  weigh(db, "u1", "2026-11-01", 84);
  weigh(db, "u1", "2026-12-01", 82, "2026-12-01T07:00:00Z");
  weigh(db, "u1", "2026-12-01", 81.5, "2026-12-01T21:00:00Z");
  weigh(db, "u1", "2026-12-02", null); // body-fat-only row has no weight
  db.s.prepare("UPDATE body_measurements SET body_fat_pct = 15 WHERE weight_kg IS NULL").run();
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.age, YEAR - 2003);
  assert.equal(p.weight_kg, 81.5);
  assert.equal(p.weight_date, "2026-12-01");
});

test("get_profile is isolated per user", async () => {
  const db = setup();
  await call(db, "u2", "set_profile", { sex: "female", birth_year: 1990, height_cm: 160 });
  weigh(db, "u2", "2026-12-01", 55);
  const p = json(await call(db, "u1", "get_profile"));
  assert.equal(p.sex, null);
  assert.equal(p.weight_kg, null);
  assert.equal(p.missing.length, 3);
});

const base = { activity: "moderate", goal: "cut" };

test("calc_macros: no body args, uses profile and latest weight", async () => {
  const db = setup();
  await call(db, "u1", "set_profile", { sex: "male", birth_year: YEAR - 30, height_cm: 180 });
  weigh(db, "u1", "2026-12-01", 80);
  const r = await call(db, "u1", "calc_macros", base, ["mcp:read"]);
  assert.equal(r.isError, undefined, r.content[0].text);
  const out = json(r);
  assert.equal(out.kcal, calcMacros({ sex: "male", age: 30, height_cm: 180, weight_kg: 80, ...base }).kcal);
  assert.deepEqual(Object.keys(out.used).sort(), ["age", "height_cm", "sex", "weight_kg"]);
  assert.match(out.used.weight_kg, /2026-12-01/);
});

test("calc_macros: explicit values win over profile", async () => {
  const db = setup();
  await call(db, "u1", "set_profile", { sex: "male", birth_year: YEAR - 30, height_cm: 180 });
  weigh(db, "u1", "2026-12-01", 80);
  const out = json(await call(db, "u1", "calc_macros", { ...base, weight_kg: 90, age: 40 }));
  assert.equal(out.kcal, calcMacros({ sex: "male", age: 40, height_cm: 180, weight_kg: 90, ...base }).kcal);
  assert.deepEqual(Object.keys(out.used).sort(), ["height_cm", "sex"]);
});

test("calc_macros: still missing after filling is missing_<field>", async () => {
  const db = setup();
  await call(db, "u1", "set_profile", { sex: "male" });
  const r = await call(db, "u1", "calc_macros", { ...base, height_cm: 180 });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /missing_age/);
  assert.match(r.content[0].text, /missing_weight_kg/);
  assert.doesNotMatch(r.content[0].text, /missing_sex|missing_height_cm/);
});

test("calc_macros: all values explicit still works without a profile (backward compatible)", async () => {
  const r = await call(setup(), "u1", "calc_macros", { sex: "male", age: 30, height_cm: 180, weight_kg: 80, ...base });
  const out = json(r);
  assert.equal(out.bmr, 1780);
  assert.equal(out.kcal, 2207);
  assert.deepEqual(out.used, {});
});

// #52: weight synced from Apple Health / Health Connect lands in health_daily, not body_measurements.
const synced = (db, userId, date, weight_kg, weight_date = null) =>
  db.s.prepare("INSERT INTO health_daily (user_id, date, weight_date, weight_kg, received_at) VALUES (?, ?, ?, ?, 'x')").run(userId, date, weight_date, weight_kg);

test("get_profile: health sync weight newer than body_measurements wins (#52)", async () => {
  const db = setup();
  weigh(db, "u1", "2026-11-22", 84);
  synced(db, "u1", "2026-12-03", 82.4);
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.weight_kg, 82.4);
  assert.equal(p.weight_date, "2026-12-03");
  assert.equal(p.weight_source, "health_sync");
});

test("get_profile: only health sync weight, rows without weight skipped (#52)", async () => {
  const db = setup();
  synced(db, "u1", "2026-12-01", 83);
  synced(db, "u1", "2026-12-02", null); // steps-only day
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.weight_kg, 83);
  assert.equal(p.weight_date, "2026-12-01");
  assert.equal(p.weight_source, "health_sync");
});

test("get_profile: same date, body_measurements wins over health sync (#52)", async () => {
  const db = setup();
  synced(db, "u1", "2026-12-03", 82.4);
  weigh(db, "u1", "2026-12-03", 81.9);
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.weight_kg, 81.9);
  assert.equal(p.weight_source, "body_measurement");
});

test("get_profile: health sync weight dated by weight_date, not the row date (#52)", async () => {
  const db = setup();
  weigh(db, "u1", "2026-12-02", 83);
  synced(db, "u1", "2026-12-04", 85, "2026-11-30"); // last scale reading was older than the row
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.weight_kg, 83);
  assert.equal(p.weight_source, "body_measurement");
  synced(db, "u1", "2026-12-05", 82, "2026-12-05");
  const q = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(q.weight_kg, 82);
  assert.equal(q.weight_date, "2026-12-05");
});

test("get_profile: a stored future-dated synced weight is ignored (review #54)", async () => {
  const db = setup();
  weigh(db, "u1", "2026-12-02", 80);
  synced(db, "u1", "2099-12-28", 90, "2099-12-28"); // stored before the ingest date check existed
  synced(db, "u1", "2026-12-01", 81, "2099-12-28");
  synced(db, "u1", "2099-12-29", 91); // no weight_date: ordered by the row date
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.weight_kg, 80);
  assert.equal(p.weight_source, "body_measurement");
});

test("get_profile: other users' synced weight is not used (#52)", async () => {
  const db = setup();
  synced(db, "u2", "2026-12-03", 60);
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.weight_kg, null);
  assert.equal(p.weight_source, null);
});

test("calc_macros: uses the newer synced weight and says where it came from (#52)", async () => {
  const db = setup();
  await call(db, "u1", "set_profile", { sex: "male", birth_year: YEAR - 30, height_cm: 180 });
  weigh(db, "u1", "2026-11-22", 84);
  synced(db, "u1", "2026-12-03", 80);
  const out = json(await call(db, "u1", "calc_macros", base, ["mcp:read"]));
  assert.equal(out.kcal, calcMacros({ sex: "male", age: 30, height_cm: 180, weight_kg: 80, ...base }).kcal);
  assert.equal(out.used.weight_kg, "health_sync 2026-12-03");
});

test("body_measurements only: weight_source and calc_macros used label (#52, review #54)", async () => {
  const db = setup();
  await call(db, "u1", "set_profile", { sex: "male", birth_year: YEAR - 30, height_cm: 180 });
  weigh(db, "u1", "2026-12-01", 80);
  const p = json(await call(db, "u1", "get_profile", {}, ["mcp:read"]));
  assert.equal(p.weight_source, "body_measurement");
  const out = json(await call(db, "u1", "calc_macros", base, ["mcp:read"]));
  assert.equal(out.used.weight_kg, "body_measurement 2026-12-01");
});
