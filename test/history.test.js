import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { d1 } from "./d1.js";

const rpc = (body) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) });
const call = async (db, args = {}, userId = "u1") =>
  (await (await handleMcp(rpc({ method: "tools/call", params: { name: "get_body_history", arguments: args } }), { env: { DB: db }, userId, scopes: ["mcp:read"], healthConsent: true })).json()).result;
const json = (r) => { assert.equal(r.isError, undefined, r.content[0].text); return JSON.parse(r.content[0].text); };
const err = async (db, args, name) => {
  const r = await call(db, args);
  assert.equal(r.isError, true, JSON.stringify(args));
  assert.match(r.content[0].text, new RegExp(name), JSON.stringify(args));
};
const ago = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  return db;
}
const add = (db, date, weight_kg, device = null, extra = {}, userId = "u1", measured_at = null) =>
  db.s.prepare(
    `INSERT INTO body_measurements (user_id, date, measured_at, weight_kg, body_fat_pct, skeletal_muscle_kg, source, device, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'apple_health', ?, 'x')`,
  ).run(userId, date, measured_at, weight_kg, extra.body_fat_pct ?? null, extra.skeletal_muscle_kg ?? null, device);

test("history: days still works (backward compatible), default 30", async () => {
  const db = setup();
  add(db, ago(400), 90);
  add(db, ago(100), 85);
  add(db, ago(5), 80);
  assert.deepEqual(json(await call(db)).rows.map((r) => r.weight_kg), [80]);
  assert.deepEqual(json(await call(db, { days: 365 })).rows.map((r) => r.weight_kg), [85, 80]);
});

test("history: days 1..3650, otherwise invalid_days", async () => {
  const db = setup();
  add(db, ago(3000), 90);
  assert.deepEqual(json(await call(db, { days: 3650 })).rows.map((r) => r.weight_kg), [90]);
  assert.equal(json(await call(db, { days: 1 })).total, 0);
  for (const days of [3651, 0, 1.5, "30"]) await err(db, { days }, "invalid_days");
});

test("history: from/to inclusive, override days; bad input is invalid_*", async () => {
  const db = setup();
  for (const d of ["2020-01-01", "2020-01-02", "2020-01-03", "2020-01-04"]) add(db, d, 80);
  const out = json(await call(db, { from: "2020-01-02", to: "2020-01-03", days: 1 }));
  assert.deepEqual(out.rows.map((r) => r.date), ["2020-01-02", "2020-01-03"]);
  assert.equal(out.from, "2020-01-02");
  assert.equal(out.to, "2020-01-03");
  assert.deepEqual(json(await call(db, { from: "2020-01-04" })).rows.map((r) => r.date), ["2020-01-04"]);
  assert.deepEqual(json(await call(db, { to: "2020-01-01" })).rows.map((r) => r.date), ["2020-01-01"]);
  await err(db, { from: "2020-01-03", to: "2020-01-02" }, "invalid_range");
  await err(db, { from: "2020-02-30" }, "invalid_from");
  await err(db, { to: "20200101" }, "invalid_to");
  await err(db, { all: "yes" }, "invalid_all");
  await err(db, { group: "day" }, "invalid_group");
  await err(db, { device: 5 }, "invalid_device");
});

test("history: all:true reaches the oldest record; meta has applied range, total, devices", async () => {
  const db = setup();
  add(db, "2019-05-27", 95, "Health");
  add(db, ago(3), 80, "InBody");
  add(db, ago(2), 81, "Health");
  const out = json(await call(db, { all: true }));
  assert.equal(out.rows[0].date, "2019-05-27");
  assert.equal(out.total, 3);
  assert.equal(out.from, "2019-05-27");
  assert.equal(out.to, ago(2));
  assert.deepEqual(out.devices, [{ device: "Health", count: 2 }, { device: "InBody", count: 1 }]);
});

test("history: device filter", async () => {
  const db = setup();
  add(db, "2024-01-01", 80, "Health");
  add(db, "2024-01-01", 82, "InBody");
  const out = json(await call(db, { all: true, device: "InBody" }));
  assert.deepEqual(out.rows.map((r) => r.weight_kg), [82]);
  assert.deepEqual(out.devices, [{ device: "InBody", count: 1 }]);
});

test("history: group=month splits by device; count/avg/min/max/first/last exact", async () => {
  const db = setup();
  add(db, "2024-03-01", 80, "Health", {}, "u1", "2024-03-01T21:00:00Z");
  add(db, "2024-03-01", 81, "Health", {}, "u1", "2024-03-01T07:00:00Z");
  add(db, "2024-03-20", 79, "Health");
  add(db, "2024-03-10", 90, "InBody", { body_fat_pct: 20, skeletal_muscle_kg: 35 });
  add(db, "2024-03-25", 88, "InBody", { body_fat_pct: 18 });
  add(db, "2024-04-02", 78, "Health");
  const out = json(await call(db, { all: true, group: "month" }));
  assert.equal(out.rows, undefined);
  assert.deepEqual(out.groups, [
    { period: "2024-03", device: "Health", count: 3, weight_count: 3, avg_weight_kg: 80, min_weight_kg: 79, max_weight_kg: 81,
      first: { date: "2024-03-01", weight_kg: 81 }, last: { date: "2024-03-20", weight_kg: 79 } },
    { period: "2024-03", device: "InBody", count: 2, weight_count: 2, avg_weight_kg: 89, min_weight_kg: 88, max_weight_kg: 90,
      first: { date: "2024-03-10", weight_kg: 90 }, last: { date: "2024-03-25", weight_kg: 88 },
      avg_body_fat_pct: 19, avg_skeletal_muscle_kg: 35 },
    { period: "2024-04", device: "Health", count: 1, weight_count: 1, avg_weight_kg: 78, min_weight_kg: 78, max_weight_kg: 78,
      first: { date: "2024-04-02", weight_kg: 78 }, last: { date: "2024-04-02", weight_kg: 78 } },
  ]);
  assert.equal(out.total, 6);
});

test("history: group=year and group=week (week = Monday start date)", async () => {
  const db = setup();
  add(db, "2023-12-31", 82, "Health"); // Sunday -> week of 2023-12-25
  add(db, "2024-01-01", 80, "Health"); // Monday
  add(db, "2024-01-07", 81, "Health"); // Sunday, same week
  const year = json(await call(db, { all: true, group: "year" })).groups;
  assert.deepEqual(year.map((g) => [g.period, g.count, g.avg_weight_kg]), [["2023", 1, 82], ["2024", 2, 80.5]]);
  const week = json(await call(db, { all: true, group: "week" })).groups;
  assert.deepEqual(week.map((g) => [g.period, g.count]), [["2023-12-25", 1], ["2024-01-01", 2]]);
});

test("history: more than 1000 rows with group=none is too_many_rows; grouping still works", async () => {
  const db = setup();
  const ins = db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES ('u1', ?, 80, 'apple_health', 'x')");
  for (let i = 0; i < 1001; i++) ins.run(new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10));
  await err(db, { all: true }, "too_many_rows");
  assert.match((await call(db, { all: true })).content[0].text, /group/);
  assert.equal(json(await call(db, { all: true, group: "year" })).total, 1001);
});

test("history: other users' rows never show up", async () => {
  const db = setup();
  add(db, "2024-01-01", 70, "Health", {}, "u2");
  add(db, "2024-01-01", 80, "Health");
  for (const group of ["none", "year"]) {
    const out = json(await call(db, { all: true, group }));
    assert.equal(out.total, 1);
    assert.deepEqual(out.devices, [{ device: "Health", count: 1 }]);
  }
  assert.equal(json(await call(db, { all: true, group: "year" })).groups[0].avg_weight_kg, 80);
});

// The same SQL used against remote D1 for the #15 cross-check; must equal the tool's group=year output.
export const YEAR_SQL = `SELECT substr(date, 1, 4) AS period, device, COUNT(*) AS count,
  AVG(weight_kg) AS avg_weight_kg, MIN(weight_kg) AS min_weight_kg, MAX(weight_kg) AS max_weight_kg
  FROM body_measurements WHERE user_id = ? AND source = 'apple_health' GROUP BY period, device ORDER BY period, device`;

test("history: group=year equals a plain SQL aggregate (count/avg/min/max)", async () => {
  const db = setup();
  const devices = ["Health", "InBody", "OntoFit", "Fitdays", null];
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 115; i++) {
    const date = new Date(Date.UTC(2019, 4, 27) + Math.floor(rnd() * 2700) * 86400000).toISOString().slice(0, 10);
    add(db, date, Math.round((70 + rnd() * 20) * 10) / 10, devices[i % devices.length]);
  }
  add(db, "2024-01-01", 60, "Health", {}, "u2");
  const tool = json(await call(db, { all: true, group: "year" })).groups
    .map(({ period, device, count, avg_weight_kg, min_weight_kg, max_weight_kg }) => ({ period, device, count, avg_weight_kg, min_weight_kg, max_weight_kg }));
  const sql = db.s.prepare(YEAR_SQL).all("u1").map((r) => ({ ...r }));
  assert.ok(sql.length > 5);
  const key = (g) => `${g.period}|${g.device ?? ""}`;
  const sorted = (xs) => [...xs].sort((a, b) => key(a).localeCompare(key(b)));
  // The tool rounds avg to 2 decimals; SQL avg is raw, so they agree within half a cent.
  const t = sorted(tool), s = sorted(sql);
  assert.deepEqual(t.map(({ avg_weight_kg, ...g }) => g), s.map(({ avg_weight_kg, ...g }) => g));
  t.forEach((g, i) => assert.ok(Math.abs(g.avg_weight_kg - s[i].avg_weight_kg) <= 0.005 + 1e-9, key(g)));
});
