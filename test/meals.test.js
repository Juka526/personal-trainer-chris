import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { calcMacros } from "../src/mcp/macros.js";
import { seoulDate, validateMeal, MAX_MEAL_ITEMS } from "../src/lib/validate.js";
import { d1 } from "./d1.js";

// #53: meal logging (log_meal, get_meal_log), saved targets in profiles, and get_today.
const YEAR = new Date().getUTCFullYear();
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ALL = ["mcp:read", "mcp:write"];
const mcp = async (db, method, params, scopes = ALL, userId = "u1") =>
  (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId, scopes, healthConsent: true })).json()).result;
const call = (db, name, args = {}, scopes, userId) => mcp(db, "tools/call", { name, arguments: args }, scopes, userId);
const ok = (r) => { assert.equal(r.isError, undefined, r.content[0].text); return JSON.parse(r.content[0].text); };
const err = (r, re) => { assert.equal(r.isError, true, r.content[0].text); assert.match(r.content[0].text, re); };
const today = () => seoulDate();
const meals = (db, userId = "u1") => db.s.prepare("SELECT * FROM meal_logs WHERE user_id = ? ORDER BY id").all(userId);

function setup() {
  const db = d1();
  for (const id of ["u1", "u2"]) db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES (?, 'google', ?, 'x')").run(id, `s-${id}`);
  const food = db.s.prepare(`INSERT INTO foods (code, name, origin, brand, unit, kcal, protein_g, fat_g, carbs_g, serving, source, source_version)
    VALUES (?, ?, '가정식(분석 함량)', NULL, ?, ?, ?, ?, ?, ?, '식품의약품안전처', '2026-11-25')`);
  food.run("F-JEYUK", "제육볶음", "g", 180, 15, 9, 8, 200);
  food.run("F-SOUP", "된장국", "ml", 40, 3, 1, 4, 250);
  food.run("F-NOPROT", "식혜", "ml", 90, null, 0, 22, 200);
  return db;
}
const profile = (db, extra = {}) => call(db, "set_profile", { sex: "male", birth_year: YEAR - 30, height_cm: 180, ...extra });
const weigh = (db, date, kg, userId = "u1") =>
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES (?, ?, ?, 'chat_text', 'x')").run(userId, date, kg);
const WEB = { name: "교촌 허니콤보", amount: 300, kcal: 870, protein_g: 52, carbs_g: 60, fat_g: 45, source_url: "https://example.com/kyochon" };

// --- dates ---
test("seoulDate: the Korean date, which runs 9 hours ahead of UTC", () => {
  assert.equal(seoulDate(new Date("2026-12-04T14:59:59Z")), "2026-12-04");
  assert.equal(seoulDate(new Date("2026-12-04T15:00:00Z")), "2026-12-05");
  assert.equal(seoulDate(new Date("2026-12-31T20:00:00Z")), "2027-01-01");
});

// --- validation ---
test("validateMeal: food_code items need only name + amount; web items need kcal + https source_url", () => {
  const now = new Date("2026-12-04T03:00:00Z");
  assert.equal(validateMeal({ meal_type: "lunch", items: [{ name: "제육", amount: 200, food_code: "F-JEYUK" }] }, now).ok, true);
  assert.equal(validateMeal({ meal_type: "lunch", items: [WEB] }, now).value.date, "2026-12-04"); // default: today in Seoul
  const bad = [
    [{ meal_type: "brunch", items: [WEB] }, "invalid_meal_type"],
    [{ meal_type: "lunch", items: [] }, "invalid_items"],
    [{ meal_type: "lunch", items: Array(MAX_MEAL_ITEMS + 1).fill(WEB) }, "invalid_items"],
    [{ meal_type: "lunch", date: "2026-12-05", items: [WEB] }, "invalid_date"], // tomorrow in Seoul
    [{ meal_type: "lunch", date: "2026-02-30", items: [WEB] }, "invalid_date"],
    [{ meal_type: "lunch", items: [{ ...WEB, name: "" }] }, "invalid_name"],
    [{ meal_type: "lunch", items: [{ ...WEB, name: "a\u0007" }] }, "invalid_name"],
    [{ meal_type: "lunch", items: [{ ...WEB, amount: 0 }] }, "invalid_amount"],
    [{ meal_type: "lunch", items: [{ ...WEB, unit: "oz" }] }, "invalid_unit"],
    [{ meal_type: "lunch", items: [{ ...WEB, kcal: undefined }] }, "invalid_kcal"],
    [{ meal_type: "lunch", items: [{ ...WEB, protein_g: -1 }] }, "invalid_protein_g"],
    [{ meal_type: "lunch", items: [{ ...WEB, source_url: undefined }] }, "invalid_source_url"],
    [{ meal_type: "lunch", items: [{ ...WEB, source_url: "http://example.com" }] }, "invalid_source_url"],
    [{ meal_type: "lunch", items: [{ ...WEB, source_url: "javascript:alert(1)" }] }, "invalid_source_url"],
    [{ meal_type: "lunch", items: [{ name: "x", amount: 1, food_code: "" }] }, "invalid_food_code"],
  ];
  for (const [args, e] of bad) assert.deepEqual(validateMeal(args, now), { ok: false, error: e }, e);
});

// --- set_profile / calc_macros targets ---
test("set_profile saves activity and goal; get_profile returns them", async () => {
  const db = setup();
  assert.equal((await profile(db, { activity: "moderate", goal: "cut" })).isError, undefined);
  const p = ok(await call(db, "get_profile"));
  assert.equal(p.activity, "moderate");
  assert.equal(p.goal, "cut");
  err(await call(db, "set_profile", { activity: "lazy" }), /invalid_activity/);
  err(await call(db, "set_profile", { goal: "shred" }), /invalid_goal/);
  assert.equal((await call(db, "set_profile", { goal: "maintain" })).isError, undefined); // partial update keeps the rest
  assert.equal(ok(await call(db, "get_profile")).activity, "moderate");
});

test("calc_macros: activity and goal come from the profile when omitted", async () => {
  const db = setup();
  await profile(db, { activity: "moderate", goal: "cut" });
  weigh(db, "2026-12-01", 80);
  const out = ok(await call(db, "calc_macros", {}, ["mcp:read"]));
  assert.equal(out.kcal, calcMacros({ sex: "male", age: 30, height_cm: 180, weight_kg: 80, activity: "moderate", goal: "cut" }).kcal);
  assert.equal(out.used.activity, "profile");
  assert.equal(out.used.goal, "profile");
  const bulk = ok(await call(db, "calc_macros", { goal: "bulk" }, ["mcp:read"]));
  assert.equal(bulk.kcal, calcMacros({ sex: "male", age: 30, height_cm: 180, weight_kg: 80, activity: "moderate", goal: "bulk" }).kcal);
});

test("calc_macros: no saved or given activity/goal is missing_activity, missing_goal", async () => {
  const db = setup();
  await profile(db);
  weigh(db, "2026-12-01", 80);
  const r = await call(db, "calc_macros", {}, ["mcp:read"]);
  err(r, /missing_activity/);
  err(r, /missing_goal/);
});

// --- log_meal ---
test("log_meal: DB food computed from foods per 100 g/ml; model-sent numbers ignored", async () => {
  const db = setup();
  const out = ok(await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch", items: [
    { name: "제육볶음", amount: 200, food_code: "F-JEYUK", kcal: 1 },
    { name: "된장국", amount: 250, unit: "ml", food_code: "F-SOUP" },
    { name: "식혜", amount: 100, food_code: "F-NOPROT" },
  ] }));
  assert.deepEqual(out.saved.map((s) => [s.name, s.amount, s.unit, s.kcal, s.protein_g, s.source]), [
    ["제육볶음", 200, "g", 360, 30, "food_db"],
    ["된장국", 250, "ml", 100, 7.5, "food_db"],
    ["식혜", 100, "ml", 90, null, "food_db"],
  ]);
  assert.equal(out.saved[0].source_name, "식품의약품안전처 2026-11-25");
  assert.deepEqual(out.meal_total, { kcal: 550, protein_g: 37.5, carbs_g: 48, fat_g: 20.5 });
  assert.equal(meals(db).length, 3);
  assert.equal(meals(db)[0].food_code, "F-JEYUK");
});

test("log_meal: web item saved with its source_url", async () => {
  const db = setup();
  const out = ok(await call(db, "log_meal", { date: "2026-12-01", meal_type: "dinner", items: [WEB] }));
  assert.deepEqual(out.saved[0], { name: WEB.name, amount: 300, unit: "g", kcal: 870, protein_g: 52, carbs_g: 60, fat_g: 45, source: "web", source_url: WEB.source_url });
  assert.equal(meals(db)[0].source_url, WEB.source_url);
});

test("log_meal: unknown food_code or unit mismatch saves nothing", async () => {
  const db = setup();
  err(await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch", items: [WEB, { name: "x", amount: 100, food_code: "NOPE" }] }), /invalid_food_code/);
  err(await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch", items: [{ name: "국", amount: 100, unit: "g", food_code: "F-SOUP" }] }), /invalid_unit/);
  assert.equal(meals(db).length, 0);
});

test("log_meal: day total adds earlier meals of that date only, this user only", async () => {
  const db = setup();
  await call(db, "log_meal", { date: "2026-12-01", meal_type: "breakfast", items: [{ ...WEB, kcal: 400, protein_g: 20, carbs_g: 50, fat_g: 10 }] });
  await call(db, "log_meal", { date: "2026-11-30", meal_type: "dinner", items: [WEB] });
  await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch", items: [WEB] }, ALL, "u2");
  const out = ok(await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch", items: [{ name: "제육볶음", amount: 200, food_code: "F-JEYUK" }] }));
  assert.deepEqual(out.day_total, { kcal: 760, protein_g: 50, carbs_g: 66, fat_g: 28 });
});

test("log_meal: remaining = saved target - day total; without a target says what is missing", async () => {
  const db = setup();
  const first = ok(await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch", items: [{ name: "제육볶음", amount: 200, food_code: "F-JEYUK" }] }));
  assert.equal(first.remaining, undefined);
  assert.deepEqual(first.missing_target.sort(), ["activity", "age", "goal", "height_cm", "sex", "weight_kg"]);
  await profile(db, { activity: "moderate", goal: "cut" });
  weigh(db, "2026-12-01", 80);
  const t = calcMacros({ sex: "male", age: 30, height_cm: 180, weight_kg: 80, activity: "moderate", goal: "cut" });
  const out = ok(await call(db, "log_meal", { date: "2026-12-01", meal_type: "snack", items: [WEB] }));
  assert.deepEqual(out.target, { kcal: t.kcal, protein_g: t.protein_g, carbs_g: t.carbs_g, fat_g: t.fat_g });
  assert.equal(out.remaining.kcal, t.kcal - 360 - 870);
  assert.equal(out.remaining.protein_g, t.protein_g - 30 - 52);
});

test("log_meal needs mcp:write; get_meal_log is read-only", async () => {
  const db = setup();
  err(await call(db, "log_meal", { meal_type: "lunch", items: [WEB] }, ["mcp:read"]), /insufficient_scope/);
  assert.equal(meals(db).length, 0);
});

// --- get_meal_log ---
test("get_meal_log (feature): days grouped by date with totals and per-item source, this user only", async () => {
  const db = setup();
  const d = today();
  await call(db, "log_meal", { meal_type: "breakfast", items: [{ name: "제육볶음", amount: 100, food_code: "F-JEYUK" }] });
  await call(db, "log_meal", { meal_type: "lunch", items: [WEB] });
  await call(db, "log_meal", { meal_type: "lunch", items: [WEB] }, ALL, "u2");
  const out = ok(await call(db, "run_feature", { name: "get_meal_log", arguments: { days: 7 } }, ["mcp:read"]));
  assert.equal(out.days.length, 1);
  assert.equal(out.days[0].date, d);
  assert.deepEqual(out.days[0].total, { kcal: 1050, protein_g: 67, carbs_g: 68, fat_g: 54 });
  assert.deepEqual(out.days[0].items.map((i) => [i.meal_type, i.name, i.source]), [["breakfast", "제육볶음", "food_db"], ["lunch", WEB.name, "web"]]);
  assert.equal(out.days[0].items[1].source_url, WEB.source_url);
  err(await call(db, "run_feature", { name: "get_meal_log", arguments: { days: 0 } }, ["mcp:read"]), /invalid_days/);
  err(await call(db, "run_feature", { name: "get_meal_log", arguments: { from: "2026-12-05", to: "2026-12-01" } }, ["mcp:read"]), /invalid_range/);
});

test("get_meal_log: from/to range", async () => {
  const db = setup();
  for (const date of ["2026-11-28", "2026-11-30", "2026-12-02"]) await call(db, "log_meal", { date, meal_type: "lunch", items: [WEB] });
  const out = ok(await call(db, "run_feature", { name: "get_meal_log", arguments: { from: "2026-11-29", to: "2026-12-01" } }, ["mcp:read"]));
  assert.deepEqual(out.days.map((x) => x.date), ["2026-11-30"]);
});

// --- get_today ---
test("get_today: empty account still answers, with what is missing", async () => {
  const out = ok(await call(setup(), "get_today", {}, ["mcp:read"]));
  assert.equal(out.date, today());
  assert.deepEqual(out.plans, { workout: null, diet: null });
  assert.deepEqual(out.meals.total, { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
  assert.ok(out.meals.missing_target.includes("goal"));
  assert.equal(out.steps, null);
  assert.equal(out.weight.latest, null);
  assert.deepEqual(out.weight.last_7_days, []);
  assert.equal(out.last_workout, null);
  assert.equal(out.last_sets, null);
});

test("get_today: a stored future-dated synced weight is not in the trend (review #72)", async () => {
  const db = setup();
  weigh(db, today(), 80);
  db.s.prepare("INSERT INTO health_daily (user_id, date, weight_date, weight_kg, received_at) VALUES ('u1', '2099-12-28', '2099-12-28', 90, 'x')").run();
  db.s.prepare("INSERT INTO health_daily (user_id, date, weight_kg, received_at) VALUES ('u1', '2099-12-29', 91, 'x')").run();
  const out = ok(await call(db, "get_today", {}, ["mcp:read"]));
  assert.deepEqual(out.weight.last_7_days, [{ date: today(), weight_kg: 80, source: "body_measurement" }]);
  assert.equal(out.weight.change_kg, undefined);
});

test("get_today: plans, meals vs target, steps, 7-day weight trend, last workout and sets", async () => {
  const db = setup();
  const d = today();
  const day = (n) => seoulDate(new Date(Date.now() - n * 86400000));
  await profile(db, { activity: "moderate", goal: "cut" });
  await call(db, "run_feature", { name: "save_plan", arguments: { kind: "workout", content: "A/B/C 분할" } });
  weigh(db, day(8), 83); // outside the 7 days
  weigh(db, day(5), 81);
  db.s.prepare("INSERT INTO health_daily (user_id, date, weight_date, weight_kg, steps, received_at) VALUES ('u1', ?, ?, 80.4, 9000, 'x')").run(d, day(1));
  db.s.prepare("INSERT INTO health_daily (user_id, date, steps, received_at) VALUES ('u2', ?, 20000, 'x')").run(d);
  db.s.prepare("INSERT INTO workouts (user_id, external_id, type, start_at, end_at, received_at) VALUES ('u1', 'w1', 'running', '2026-11-01T00:00:00.000Z', '2026-11-01T00:30:00.000Z', 'x')").run();
  db.s.prepare("INSERT INTO workouts (user_id, external_id, type, start_at, end_at, received_at) VALUES ('u1', 'w2', 'swimming', '2026-11-20T00:00:00.000Z', '2026-11-20T00:40:00.000Z', 'x')").run();
  await call(db, "run_feature", { name: "log_sets", arguments: { date: day(2), entries: [{ exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 3 }] } });
  await call(db, "log_meal", { meal_type: "lunch", items: [{ name: "제육볶음", amount: 200, food_code: "F-JEYUK" }] });
  const out = ok(await call(db, "get_today", {}, ["mcp:read"]));
  assert.equal(out.plans.workout.content, "A/B/C 분할");
  assert.equal(out.plans.diet, null);
  assert.equal(out.meals.total.kcal, 360);
  assert.equal(out.meals.count, 1);
  const t = calcMacros({ sex: "male", age: 30, height_cm: 180, weight_kg: 80.4, activity: "moderate", goal: "cut" });
  assert.equal(out.meals.target.kcal, t.kcal);
  assert.equal(out.meals.remaining.kcal, t.kcal - 360);
  assert.equal(out.steps, 9000);
  assert.deepEqual(out.weight.latest, { weight_kg: 80.4, date: day(1), source: "health_sync" });
  assert.deepEqual(out.weight.last_7_days, [{ date: day(5), weight_kg: 81, source: "body_measurement" }, { date: day(1), weight_kg: 80.4, source: "health_sync" }]);
  assert.equal(out.weight.change_kg, -0.6);
  assert.equal(out.last_workout.type, "swimming");
  assert.deepEqual(out.last_sets, { date: day(2), exercises: ["벤치프레스"], entries: [{ exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 3 }] });
});

// --- registry, consent, deletion ---
test("log_meal and get_today are direct tools; get_meal_log is a feature", async () => {
  const tools = (await mcp(setup(), "tools/list", {})).tools;
  const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  assert.deepEqual(by.log_meal.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  assert.deepEqual(by.get_today.annotations, { readOnlyHint: true, openWorldHint: false });
  assert.ok(!by.get_meal_log);
  assert.match(by.log_meal.description, /search_food/);
});

test("initialize instructions send Korean food questions to search_food and meals to log_meal (#38, #53)", async () => {
  const init = await mcp(setup(), "initialize", { protocolVersion: "2025-06-18" });
  assert.match(init.instructions, /search_food/);
  assert.match(init.instructions, /log_meal/);
  assert.match(init.instructions, /get_today/);
});

// --- review of c17829f ---
test("search_food returns food_code, and that code logs through log_meal (search -> log path)", async () => {
  const db = setup();
  const found = ok(await call(db, "search_food", { query: "제육볶음" }, ["mcp:read"]));
  assert.equal(found.results[0].food_code, "F-JEYUK");
  const tools = (await mcp(db, "tools/list", {})).tools;
  assert.match(tools.find((t) => t.name === "search_food").description, /food_code.*log_meal/s);
  const out = ok(await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch",
    items: [{ name: "제육볶음", amount: Number(found.results[0].serving.amount.replace(/\D+$/, "")), food_code: found.results[0].food_code }] }));
  assert.equal(out.saved[0].kcal, 360);
  assert.equal(out.saved[0].source, "food_db");
});

test("validateMeal: null optional fields count as omitted", () => {
  const now = new Date("2026-12-04T03:00:00Z");
  const v = validateMeal({ meal_type: "lunch", date: null, items: [{ ...WEB, food_code: null, unit: null, protein_g: null, carbs_g: null, fat_g: null }] }, now);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.value.items[0].unit, "g");
  assert.equal(v.value.items[0].protein_g, null);
  assert.equal(validateMeal({ meal_type: "lunch", items: [{ name: "제육", amount: 200, food_code: "F-JEYUK", unit: null }] }, now).ok, true);
});

test("log_meal: response names the logged date's count, and missing weight points to log_body_measurement", async () => {
  const db = setup();
  const out = ok(await call(db, "log_meal", { date: "2026-12-01", meal_type: "lunch", items: [WEB] }));
  assert.equal(out.meals_logged_on_date, 1);
  assert.equal(out.meals_logged_today, undefined);
  const tools = (await mcp(db, "tools/list", {})).tools;
  assert.match(tools.find((t) => t.name === "log_meal").description, /log_body_measurement/);
});
