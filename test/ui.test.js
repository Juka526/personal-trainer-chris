import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { UI_MIME, UI_RESOURCES } from "../src/ui/index.js";
import { movingAvg, linePath, stepValue, saveBatches, sayToday, saySets, nearestIndex, planRows, seoulToday, profileGaps, profileSave } from "../src/ui/logic.js";
import { seoulDate, validateSets, validateProfile, SET_LIMITS, MAX_SET_ENTRIES, MAX_EXERCISE_CHARS, PROFILE_LIMITS } from "../src/lib/validate.js";
import { calcMacros } from "../src/mcp/macros.js";
import { GUIDE } from "../src/ui/guide.js";
import { TOOLS } from "../src/mcp/tools.js";
import { d1 } from "./d1.js";
import { build } from "esbuild";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// #62: MCP Apps. UI resources linked from tools, structuredContent next to the unchanged text, voice `say` lines.
const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const ALL = ["mcp:read", "mcp:write"];
const mcp = async (db, method, params, scopes = ALL) => (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId: "u1", scopes })).json());
const call = async (db, name, args = {}) => (await mcp(db, "tools/call", { name, arguments: args })).result;
function setup() {
  const db = d1();
  db.s.prepare("INSERT INTO users (id, provider, provider_sub, created_at) VALUES ('u1', 'google', 's1', 'x')").run();
  db.s.prepare(`INSERT INTO foods (code, name, origin, brand, unit, kcal, protein_g, fat_g, carbs_g, serving, source, source_version)
    VALUES ('F-JEYUK', '제육볶음', '가정식', NULL, 'g', 180, 15, 9, 8, 200, '식품의약품안전처', '2026-11-25')`).run();
  return db;
}
const URIS = { get_body_history: "ui://pt-chris/weight.html", log_meal: "ui://pt-chris/meal.html", get_today: "ui://pt-chris/today.html",
  get_profile: "ui://pt-chris/profile.html", list_features: "ui://pt-chris/guide.html", get_coaching_status: "ui://pt-chris/coach.html" };

// --- server wiring ---
test("initialize advertises resources next to tools", async () => {
  const r = (await mcp(setup(), "initialize", { protocolVersion: "2025-06-18" })).result;
  assert.deepEqual(r.capabilities, { tools: {}, resources: {} });
});

test("resources/list: one ui:// resource per view, MCP Apps mime type", async () => {
  const { resources } = (await mcp(setup(), "resources/list")).result;
  assert.deepEqual(resources.map((r) => r.uri).sort(), Object.values(URIS).sort());
  for (const r of resources) {
    assert.equal(r.mimeType, "text/html;profile=mcp-app");
    assert.ok(r.name && r.description);
  }
  assert.equal(UI_MIME, "text/html;profile=mcp-app");
});

test("resources/read: self-contained HTML, no external requests, host theme tokens, both color schemes", async () => {
  for (const uri of Object.values(URIS)) {
    const { contents } = (await mcp(setup(), "resources/read", { uri })).result;
    assert.equal(contents.length, 1);
    const [c] = contents;
    assert.equal(c.uri, uri);
    assert.equal(c.mimeType, UI_MIME);
    assert.match(c.text, /^<!doctype html>/i);
    assert.doesNotMatch(c.text, /(src|href)\s*=\s*["']?(https?:)?\/\//i, `${uri} loads something external`);
    assert.doesNotMatch(c.text, /@import|url\(\s*["']?https?:/i);
    assert.match(c.text, /var\(--color-background-primary/);
    assert.match(c.text, /prefers-color-scheme: dark/);
    assert.match(c.text, /ui\/initialize/);
    assert.match(c.text, /ui\/notifications\/tool-result/);
    assert.deepEqual(c._meta, { ui: { prefersBorder: true } });
    assert.doesNotMatch(c.text, /[\u{1F300}-\u{1FAFF}✨]/u, `${uri} has emoji`);
    assert.doesNotMatch(c.text, /linear-gradient|radial-gradient|box-shadow:\s*0 0 \d+px/, `${uri} has gradients or glows`);
    assert.doesNotMatch(c.text, /구독|업그레이드|upgrade|subscribe/i, "no upsell inside chat");
  }
});

test("resources/read: unknown uri is an error, not an empty page", async () => {
  const r = await mcp(setup(), "resources/read", { uri: "ui://pt-chris/nope.html" });
  assert.equal(r.error.code, -32002);
  assert.equal((await mcp(setup(), "resources/read", {})).error.code, -32602);
});

test("tools/list: only the UI tools carry _meta.ui.resourceUri, and each points at a real resource", async () => {
  const { tools } = (await mcp(setup(), "tools/list")).result;
  for (const t of tools) {
    if (URIS[t.name]) assert.deepEqual(t._meta, { ui: { resourceUri: URIS[t.name] } }, t.name);
    else assert.equal(t._meta, undefined, t.name);
  }
  for (const uri of Object.values(URIS)) assert.ok(UI_RESOURCES.has(uri));
});

test("today view saves sets through run_feature log_sets, the same path the model uses", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /tools\/call/);
  assert.match(html, /run_feature/);
  assert.match(html, /log_sets/);
});

// --- structuredContent: same data as the text, which stays for clients without UI ---
const same = (r) => {
  assert.equal(r.isError, undefined, r.content[0].text);
  assert.deepEqual(r.structuredContent, JSON.parse(r.content[0].text));
  return r.structuredContent;
};

test("get_body_history, log_meal and get_today return structuredContent equal to their text JSON", async () => {
  const db = setup();
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES ('u1', ?, 80.2, 'chat_text', 'x')").run(seoulDate());
  same(await call(db, "get_body_history", { days: 30 }));
  same(await call(db, "log_meal", { meal_type: "lunch", items: [{ name: "제육볶음", amount: 200, food_code: "F-JEYUK" }] }));
  same(await call(db, "get_today"));
  same(await call(db, "get_profile"));
});

test("errors stay plain text without structuredContent", async () => {
  const r = await call(setup(), "get_body_history", { days: 0 });
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent, undefined);
});

test("get_today: last_sets.entries lists that session's rows in order, so the set table can prefill each set", async () => {
  const db = setup();
  await call(db, "run_feature", { name: "log_sets", arguments: { date: "2026-12-01", entries: [{ exercise: "스쿼트", weight_kg: 60, reps: 8, sets: 3 }] } });
  await call(db, "run_feature", { name: "log_sets", arguments: { date: "2026-12-02", entries: [
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 2 }, { exercise: "벤치프레스", weight_kg: 62.5, reps: 8 },
    { exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 3 }] } });
  const out = same(await call(db, "get_today"));
  assert.deepEqual(out.last_sets.exercises, ["벤치프레스", "스쿼트"]);
  assert.deepEqual(out.last_sets.entries, [
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 2 },
    { exercise: "벤치프레스", weight_kg: 62.5, reps: 8, sets: 1 },
    { exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 3 }]);
  assert.equal(typeof out.say, "string");
});

test("log_sets answers with a short spoken line for voice clients (Apple Watch)", async () => {
  const db = setup();
  const r = await call(db, "run_feature", { name: "log_sets", arguments: { date: "2026-12-02", entries: [{ exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 3 }] } });
  const out = same(r);
  assert.equal(out.saved, 1);
  assert.equal(out.say, "스쿼트 80kg 5회 3세트 저장했어요.");
});

// --- pure view logic, shared by the server and the inlined view script ---
test("movingAvg: trailing average over the last n calendar days (not n measurements), rounded to 0.1", () => {
  assert.deepEqual(movingAvg([], [], 7), []);
  assert.deepEqual(movingAvg(["2026-12-01", "2026-12-02", "2026-12-03"], [80, 81, 82], 2), [80, 80.5, 81.5]);
  // a sparse logger: 11-01 falls outside the 7-day window of 11-20
  assert.deepEqual(movingAvg(["2026-11-01", "2026-11-15", "2026-11-20"], [84, 80, 81], 7), [84, 80, 80.5]);
});

test("linePath: SVG path inside the box, higher values drawn higher, flat and single series stay centered", () => {
  const p = linePath([80, 82], 100, 50, 5);
  const pts = [...p.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  assert.match(p, /^M/);
  assert.equal(pts.length, 2);
  assert.deepEqual(pts[0][0], 5);
  assert.deepEqual(pts[1][0], 95);
  assert.ok(pts[1][1] < pts[0][1], "82 sits above 80");
  for (const [x, y] of pts) assert.ok(x >= 5 && x <= 95 && y >= 5 && y <= 45);
  assert.equal(linePath([], 100, 50, 5), "");
  assert.equal(linePath([70], 100, 50, 5), "M50 25");
  assert.equal(linePath([70, 70], 100, 50, 5), "M5 25 L95 25");
  assert.equal(linePath([80, 82], 100, 50, 5, [78, 84]), linePath([80, 82], 100, 50, 5, [78, 84])); // explicit domain
});

test("stepValue: plate steps, clamped, no float drift", () => {
  assert.equal(stepValue(60, 2.5, { min: 0, max: 1000 }), 62.5);
  assert.equal(stepValue(0, -2.5, { min: 0, max: 1000 }), 0);
  assert.equal(stepValue(0.1 + 0.2, 0.1, { min: 0, max: 1 }), 0.4);
  assert.equal(stepValue(999, 5, { min: 0, max: 1000 }), 1000);
  assert.equal(stepValue(1, -1, { min: 1, max: 1000 }), 1);
});

const row = (exercise, ...done) => ({ exercise, sets: done.map(([weight_kg, reps, ok = true]) => ({ weight_kg, reps, done: ok })) });

test("saveBatches: each done set keeps its own weight and reps; consecutive equal sets merge; each batch knows its sets", () => {
  const batches = saveBatches("2026-12-04", [
    row(" 벤치프레스 ", [60, 10], [60, 10], [62.5, 8], [62.5, 8, false], [60, 10]),
    row("스쿼트", [80, 5, false]),
    row("", [20, 10]),
  ], 30);
  assert.deepEqual(batches, [{ args: { date: "2026-12-04", entries: [
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 2 },
    { exercise: "벤치프레스", weight_kg: 62.5, reps: 8, sets: 1 },
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 1 }] }, sets: [[0, 0], [0, 1], [0, 2], [0, 4]] }]);
  assert.deepEqual(saveBatches("2026-12-04", [], 30), []);
  assert.deepEqual(saveBatches("2026-12-04", [row("스쿼트", [80, 5, false])], 30), []);
});

test("saveBatches: more entries than log_sets takes in one call split into batches that each pass validateSets", () => {
  // 7 exercises x 5 sets of a pyramid = 35 entries, over MAX_SET_ENTRIES (review on PR 63)
  const rows = Array.from({ length: 7 }, (_, i) => row("종목" + i, [60, 10], [62.5, 9], [65, 8], [67.5, 8], [70, 7]));
  const batches = saveBatches("2026-12-04", rows, MAX_SET_ENTRIES);
  assert.deepEqual(batches.map((b) => b.args.entries.length), [30, 5]);
  for (const b of batches) assert.equal(validateSets(b.args, new Date("2026-12-04T03:00:00Z")).ok, true);
  assert.equal(batches.flatMap((b) => b.sets).length, 35);
  // a run of equal sets never exceeds the per-entry sets limit
  const many = saveBatches("2026-12-04", [row("플랭크", ...Array(150).fill([0, 1]))], MAX_SET_ENTRIES);
  assert.deepEqual(many[0].args.entries.map((e) => e.sets), [SET_LIMITS.sets[1], 50]);
});

test("seoulToday: the view's own copy of the Korean date matches the server's seoulDate", () => {
  for (const t of ["2026-12-04T14:59:59Z", "2026-12-04T15:00:00Z", "2026-12-31T20:00:00Z", "2026-03-01T00:00:00Z"]) {
    assert.equal(seoulToday(new Date(t)), seoulDate(new Date(t)));
  }
});

test("today view saves with the date at save time, never the card's date, and only fails on a host error", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /saveBatches\(seoulToday\(\)/);
  assert.doesNotMatch(html, /setsArgs\(today\.date/);
  assert.match(html, /callTool = \(name, args\) => request\("tools\/call", \{ name, arguments: args \}, 0\)/);
});

test("view input limits come from validate.js, not hand copies", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, new RegExp(`maxlength="${MAX_EXERCISE_CHARS}"`));
  assert.ok(html.includes(`const LIMITS = ${JSON.stringify({ ...SET_LIMITS, entries: MAX_SET_ENTRIES })};`));
  assert.match(html, /\.check \{[^}]*height: 44px/);
});

test("a tool error shows a short message instead of an empty card", () => {
  for (const uri of Object.values(URIS)) assert.match(UI_RESOURCES.get(uri).html(), /result\.isError/);
});

test("resources/read with params: null is invalid_uri, not a crash", async () => {
  const r = await (await handleMcp(new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: null }) }),
    { env: { DB: setup() }, userId: "u1", scopes: ALL })).json();
  assert.equal(r.error.code, -32602);
  assert.equal(r.error.message, "invalid_uri");
});

test("planRows: last session's entries become one row per set, grouped by exercise, with last time's values shown", () => {
  assert.deepEqual(planRows([
    { exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 2 },
    { exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 1 },
    { exercise: "벤치프레스", weight_kg: 62.5, reps: 8, sets: 1 },
  ]), [
    { exercise: "벤치프레스", sets: [
      { weight_kg: 60, reps: 10, prev: { weight_kg: 60, reps: 10 }, done: false },
      { weight_kg: 60, reps: 10, prev: { weight_kg: 60, reps: 10 }, done: false },
      { weight_kg: 62.5, reps: 8, prev: { weight_kg: 62.5, reps: 8 }, done: false }] },
    { exercise: "스쿼트", sets: [{ weight_kg: 80, reps: 5, prev: { weight_kg: 80, reps: 5 }, done: false }] },
  ]);
  assert.deepEqual(planRows([]), []);
  assert.deepEqual(planRows(undefined), []);
});

test("today view: set table with a check per row, a selected row the steppers edit, and add-set", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /planRows/);
  assert.match(html, /class="settable"|"settable"/);
  assert.match(html, /세트 추가/);
});

test("saySets / sayToday: one short Korean sentence, fine to read aloud", () => {
  assert.equal(saySets([{ exercise: "벤치프레스", weight_kg: 60, reps: 10, sets: 1 }]), "벤치프레스 60kg 10회 1세트 저장했어요.");
  assert.equal(saySets([{ exercise: "턱걸이", weight_kg: 0, reps: 8, sets: 3 }, { exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 3 }]),
    "턱걸이 맨몸 8회 3세트, 스쿼트 80kg 5회 3세트 저장했어요.");
  assert.equal(sayToday({ meals: { total: { kcal: 1200 }, remaining: { kcal: 800 } }, last_sets: { date: "2026-12-02", exercises: ["스쿼트"] } }),
    "오늘 1200kcal 먹었고 800kcal 남았어요. 마지막 근력 운동은 12월 2일 스쿼트예요.");
  assert.match(sayToday({ meals: { total: { kcal: 0 } }, last_sets: { date: "2026-12-02", exercises: ["풀업"] } }), /풀업이에요\.$/);
  assert.equal(sayToday({ meals: { total: { kcal: 0 }, missing_target: ["sex"] }, last_sets: null }),
    "오늘 기록한 식사는 0kcal예요. 아직 기록한 근력 운동이 없어요.");
  assert.equal(sayToday({ meals: { total: { kcal: 2300 }, remaining: { kcal: -300 } }, last_sets: null }),
    "오늘 2300kcal 먹어서 목표보다 300kcal 많아요. 아직 기록한 근력 운동이 없어요.");
});

test("nearestIndex: the point under the finger, matching linePath's x positions, clamped to the ends", () => {
  // 5 points over w=100 with pad 10 sit at x = 10, 30, 50, 70, 90
  assert.equal(nearestIndex(10, 5, 100, 10), 0);
  assert.equal(nearestIndex(39, 5, 100, 10), 1);
  assert.equal(nearestIndex(41, 5, 100, 10), 2);
  assert.equal(nearestIndex(-20, 5, 100, 10), 0);
  assert.equal(nearestIndex(500, 5, 100, 10), 4);
  assert.equal(nearestIndex(77, 1, 100, 10), 0);
  assert.equal(nearestIndex(50, 0, 100, 10), -1);
});

test("weight view scrubs: pointer events on the chart, a crosshair, and the figure shows the touched date and kg", () => {
  const html = UI_RESOURCES.get(URIS.get_body_history).html();
  assert.match(html, /pointermove/);
  assert.match(html, /nearestIndex/);
  assert.match(html, /id="cross"|class: "cross"/);
});

// PR 63 review 2: wrangler bundles with keepNames, so esbuild wraps named arrows in __name(...). The inlined
// functions must still run inside the iframe, where the bundle's __name helper does not exist.
test("deployed bundle: the inlined view functions run (keepNames __name wrappers are defined)", async () => {
  const out = await build({ entryPoints: ["src/ui/index.js"], bundle: true, keepNames: true, format: "esm", platform: "neutral", write: false });
  const file = join(mkdtempSync(join(tmpdir(), "ui-")), "ui.mjs");
  writeFileSync(file, out.outputFiles[0].text);
  const { UI_RESOURCES: bundled } = await import(file);
  for (const [uri, r] of bundled) {
    const script = r.html().split("<script>")[1];
    const logic = script.slice(0, script.indexOf("const view = {"));
    assert.match(logic, /__name\(/, `${uri}: the bundle should wrap names, or this test checks nothing`);
    const run = new Function(`${logic}; return [linePath([80, 82], 100, 50, 5), saySets([{ exercise: "스쿼트", weight_kg: 80, reps: 5, sets: 1 }]), movingAvg(["2026-12-01"], [80], 7)];`);
    assert.deepEqual(run(), ["M5 45 L95 5", "스쿼트 80kg 5회 1세트 저장했어요.", [80]], uri);
  }
});

test("today view: while saving, nothing re-enables the save button, and only a fully saved card clears storage", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /\$\("#save"\)\.disabled = saving \|\|/);
  assert.match(html, /if \(saving\) return;/);
  assert.match(html, /if \(!rows\.some\(\(r\) => r\.sets\.some\(\(x\) => x\.done\)\)\) store\.clear\(\)/);
  // one storage key; the date lives inside the value, so a workout across midnight is not lost
  assert.match(html, /key: "pt-chris-workout"/);
});

test("meal card shows the date when the meal was logged for another day", () => {
  assert.match(UI_RESOURCES.get(URIS.log_meal).html(), /d\.date !== seoulToday\(\)/);
});

// --- #73: profile card (fill only the gaps) ---
const YEAR = new Date().getUTCFullYear();

test("get_profile: target is the server's calcMacros once every input is known, else null", async () => {
  const db = setup();
  assert.equal(same(await call(db, "get_profile")).target, null);
  await call(db, "set_profile", { sex: "male", birth_year: YEAR - 31, height_cm: 178, activity: "moderate" });
  db.s.prepare("INSERT INTO body_measurements (user_id, date, weight_kg, source, created_at) VALUES ('u1', '2026-11-22', 81.5, 'chat_text', 'x')").run();
  assert.equal(same(await call(db, "get_profile")).target, null, "goal still missing");
  await call(db, "set_profile", { goal: "cut" });
  const p = same(await call(db, "get_profile"));
  assert.deepEqual(p.target, calcMacros({ sex: "male", age: 31, height_cm: 178, weight_kg: 81.5, activity: "moderate", goal: "cut" }));
  assert.deepEqual(p.missing, [], "missing keeps its meaning: the three body fields only");
});

test("profileGaps: every empty field the card asks for, in card order; weight counts too", () => {
  assert.deepEqual(profileGaps({}), ["sex", "birth_year", "height_cm", "weight_kg", "activity", "goal"]);
  assert.deepEqual(profileGaps({ sex: "male", birth_year: 1995, height_cm: 178, weight_kg: 81.5, activity: null, goal: null }), ["activity", "goal"]);
  assert.deepEqual(profileGaps({ sex: "male", birth_year: 1995, height_cm: 178, weight_kg: 81.5, activity: "light", goal: "bulk" }), []);
});

test("profileSave: only changed, valid fields go to set_profile; weight only when typed", () => {
  const saved = { sex: "male", birth_year: 1995, height_cm: 178, weight_kg: null, activity: null, goal: null };
  const r = profileSave(saved, { sex: "male", birth_year: "1995", height_cm: "180", weight_kg: "81.5", activity: "moderate", goal: "" }, YEAR, PROFILE_LIMITS);
  assert.deepEqual(r, { ok: true, profile: { height_cm: 180, activity: "moderate" }, weight_kg: 81.5 });
  assert.equal(validateProfile(r.profile).ok, true);
  assert.deepEqual(profileSave(saved, { ...saved, weight_kg: "", height_cm: "99" }, YEAR, PROFILE_LIMITS), { ok: false, error: "height_cm" });
  assert.deepEqual(profileSave(saved, { ...saved, weight_kg: "", birth_year: String(YEAR - 13) }, YEAR, PROFILE_LIMITS), { ok: false, error: "birth_year" });
  assert.deepEqual(profileSave(saved, { ...saved, weight_kg: "400" }, YEAR, PROFILE_LIMITS), { ok: false, error: "weight_kg" });
  assert.deepEqual(profileSave(saved, { ...saved, weight_kg: "" }, YEAR, PROFILE_LIMITS), { ok: true, profile: {}, weight_kg: null });
});

test("profile limits live in validate.js and the server enforces the same ones", () => {
  assert.deepEqual(validateProfile({ height_cm: PROFILE_LIMITS.height_cm[0] - 1 }).error, "invalid_height_cm");
  assert.equal(validateProfile({ birth_year: YEAR - PROFILE_LIMITS.age[0] }).ok, true);
  assert.equal(validateProfile({ birth_year: YEAR - PROFILE_LIMITS.age[0] + 1 }).ok, false);
  const html = UI_RESOURCES.get(URIS.get_profile).html();
  assert.ok(html.includes(`const LIMITS = ${JSON.stringify(PROFILE_LIMITS)};`));
});

test("profile card saves through set_profile (and log_body_measurement for a missing weight), then reloads get_profile", () => {
  const html = UI_RESOURCES.get(URIS.get_profile).html();
  assert.match(html, /callTool\("set_profile"/);
  assert.match(html, /callTool\("log_body_measurement", \{ date: seoulToday\(\), weight_kg/);
  assert.match(html, /callTool\("get_profile", \{\}\)/);
  assert.match(html, /if \(saving\) return;/);
});

// --- #78: profile card first ---
test("initialize and get_profile tell the model to call get_profile first and let the card collect empty fields", async () => {
  const { instructions } = (await mcp(setup(), "initialize", { protocolVersion: "2025-06-18" })).result;
  assert.match(instructions, /first call .*get_profile/i);
  assert.match(instructions, /card/);
  const { tools } = (await mcp(setup(), "tools/list")).result;
  const gp = tools.find((t) => t.name === "get_profile");
  assert.match(gp.description, /card/);
  assert.match(gp.description, /first/);
});

test("a complete profile folds the card into one line that opens on tap", () => {
  const html = UI_RESOURCES.get(URIS.get_profile).html();
  assert.match(html, /id="fold"/);
  assert.match(html, /aria-expanded/);
  assert.match(html, /const folded = !gaps && !open\.length && !expanded/);
});

// --- #80: guide card with try-it buttons ---
test("guide covers every non-destructive tool and feature once, no deletes, no gateways, each with a Korean prompt", () => {
  const items = GUIDE.flatMap((s) => s.items);
  const names = items.map((i) => i.tool);
  assert.equal(new Set(names).size, names.length, "each tool once");
  const want = TOOLS.filter((t) => !t.annotations?.destructiveHint && !["list_features", "run_feature"].includes(t.name)).map((t) => t.name);
  assert.deepEqual([...names].sort(), [...want].sort());
  for (const s of GUIDE) assert.ok(s.title && s.items.length, s.title);
  for (const i of items) {
    assert.ok(i.title && i.summary, i.tool);
    if (i.tool === "link_health") {
      assert.equal(i.prompt, null, "a new code stops the old one: no one-tap button");
      assert.doesNotMatch(i.summary, /자동/, "syncing is manual until background sync (#20)");
      continue;
    }
    assert.match(i.prompt, /[\uac00-\ud7a3]/, i.tool);
    assert.doesNotMatch(i.prompt + i.summary + i.title, /pt-chris|run_feature|_/, `${i.tool}: plain words only`);
    const write = !TOOLS.find((t) => t.name === i.tool).annotations?.readOnlyHint;
    if (write) assert.doesNotMatch(i.prompt, /\d/, `${i.tool}: a write tool's example asks, it never states values to save`);
  }
});

test("list_features keeps its text (the feature array) and adds the guide as structuredContent", async () => {
  const r = await call(setup(), "list_features");
  const text = JSON.parse(r.content[0].text);
  assert.ok(Array.isArray(text));
  assert.deepEqual(r.structuredContent, { features: text, guide: GUIDE });
});

test("guide card sends the example through ui/message and shows it when the host refuses", () => {
  const html = UI_RESOURCES.get(URIS.list_features).html();
  assert.match(html, /request\("ui\/message", \{ role: "user", content: \[\{ type: "text", text: item\.prompt \}\] \}, 0\)/);
  assert.match(html, /r\.isError/);
  assert.match(html, /직접 입력/);
});

test("instructions send 'what can you do' questions to list_features", async () => {
  const { instructions } = (await mcp(setup(), "initialize", { protocolVersion: "2025-06-18" })).result;
  assert.match(instructions, /what pt-chris can do.*list_features/);
});

test("loadPos / coachPrompt: load bar position on a 0-2 scale, and the sentence the coach button sends", async () => {
  const { loadPos, coachPrompt } = await import("../src/ui/logic.js");
  assert.equal(loadPos(null), null);
  assert.equal(loadPos(1), 50);
  assert.equal(loadPos(0.8), 40);
  assert.equal(loadPos(3), 100);
  assert.equal(loadPos(-1), 0);
  assert.equal(coachPrompt({ name: "감량 코치" }), "감량 코치, 내 데이터로 이번 주 계획을 짜 줘.");
});

test("coach card asks through ui/message, shows the sentence when refused, and renders the load bar bands", () => {
  const html = UI_RESOURCES.get("ui://pt-chris/coach.html").html();
  assert.match(html, /request\("ui\/message"/);
  assert.match(html, /채팅창에 직접 입력해 주세요/);
  assert.match(html, /loadPos\(/);
  assert.match(html, /coachPrompt\(/);
  for (const t of ["0.8", "1.3", "1.5"]) assert.ok(html.includes(">" + t + "<"), t);
});

test("topLifts: the card's strength rows are the biggest moves first, then the rest, at most n (review #84)", async () => {
  const { topLifts } = await import("../src/ui/logic.js");
  const ex = [
    { exercise: "a", best_e1rm_14d: 50, change_pct: 1, last_date: "2026-12-05" },
    { exercise: "b", best_e1rm_14d: 80, change_pct: -9, last_date: "2026-12-01" },
    { exercise: "c", best_e1rm_14d: 60, change_pct: null, last_date: "2026-12-04" },
    { exercise: "d", best_reps_14d: 20, best_reps_prev_14d: null, last_date: "2026-12-05" },
    { exercise: "e", best_e1rm_14d: 70, change_pct: 5, last_date: "2026-11-30" },
  ];
  assert.deepEqual(topLifts(ex, 3).map((x) => x.exercise), ["b", "e", "a"]);
  assert.deepEqual(topLifts(ex, 9).map((x) => x.exercise), ["b", "e", "a", "c", "d"]);
  assert.deepEqual(topLifts(undefined, 3), []);
});

test("planRows: a routine target (never done) has no 'last time' value", () => {
  assert.deepEqual(planRows([{ exercise: "딥스", weight_kg: 0, reps: 12, sets: 1, target: true }]),
    [{ exercise: "딥스", sets: [{ weight_kg: 0, reps: 12, prev: null, done: false }] }]);
});

test("today view, self-trainer (#98): day chips, the day that is up preselected, start names the day, mark all done, a hint without a routine", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /셀프 트레이너/);
  assert.match(html, /id="days"/);
  assert.match(html, /routine\.today\.index/);
  assert.match(html, /" 시작"/);
  assert.match(html, /전부 완료/);
  assert.match(html, /내 운동 루틴 저장하고 싶어/);
  assert.match(html, /request\("ui\/message"/);
});

test("coach card names the self-trainer's reason", () => {
  assert.match(UI_RESOURCES.get("ui://pt-chris/coach.html").html(), /routine: "내 루틴 기준"/);
});

test("coach card: signal levels don't reuse the global .good class, and an empty result shows a message", () => {
  const html = UI_RESOURCES.get("ui://pt-chris/coach.html").html();
  assert.match(html, /"lv-" \+ s\.level/);
  assert.match(html, /코치 정보를 불러오지 못했어요/);
});

test("markAllDone skips sets already saved, so a retry after a partial save never resends them (review 35f7aed)", async () => {
  const { markAllDone } = await import("../src/ui/logic.js");
  const rows = [{ exercise: "a", sets: [{ weight_kg: 10, reps: 5, done: false, saved: true }, { weight_kg: 10, reps: 5, done: false }] }];
  markAllDone(rows);
  assert.deepEqual(rows[0].sets.map((x) => [x.done, !!x.saved]), [[false, true], [true, false]]);
  assert.equal(saveBatches("2026-12-05", rows, 30)[0].args.entries[0].sets, 1);
});

test("today card: saved sets are marked saved, all-done uses markAllDone, and saves carry the routine day", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /\.saved = true/);
  assert.match(html, /markAllDone\(rows\)/);
  assert.match(html, /args\.routine = \{ id: routine\.id, day \}/);
});

test("coach card shows reps for bodyweight lifts", () => {
  assert.match(UI_RESOURCES.get("ui://pt-chris/coach.html").html(), /best_reps_14d/);
});

test("planRows: entries saved today come back as saved sets", () => {
  assert.deepEqual(planRows([{ exercise: "a", weight_kg: 10, reps: 5, sets: 1, saved: true }])[0].sets[0].saved, true);
});

test("today card: day chips lock after any change, and the routine tag needs the same routine id (review f51475f)", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /routineId: routine \? routine\.id : null/);
  assert.match(html, /if \(tagged\) for \(const b of batches\)/);
  assert.match(html, /const locked = \(\) =>/);
});

test("today card (review 3b5e787): server-saved rows don't lock the chips, saved rows can't be selected or edited, routine button can't double-send", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /x\.done \|\| x\.local/);
  assert.match(html, /if \(saving \|\| set\.saved\) return/);
  assert.match(html, /!y\.done && !y\.saved/);
  assert.match(html, /delete_sets/);
  assert.match(html, /\$\("#rsave"\)\.disabled = true/);
  assert.match(html, /basis = basisOf\(i\)/);
});

test("sayToday: a routine day with sets today is 'in progress', not finished", async () => {
  const { sayToday } = await import("../src/ui/logic.js");
  const t = sayToday({ meals: {}, last_sets: null, routine: { today: { index: 0, done_today: true }, days: [{ name: "A 가슴" }] } });
  assert.match(t, /기록이 있어요/);
  assert.doesNotMatch(t, /마쳤어요/);
});

test("planRows: a row saved today has no 'last time' value; sayToday asks when the day is uncertain", async () => {
  assert.equal(planRows([{ exercise: "a", weight_kg: 10, reps: 5, sets: 1, saved: true }])[0].sets[0].prev, null);
  const { sayToday } = await import("../src/ui/logic.js");
  assert.match(sayToday({ meals: {}, routine: { today: { index: 0, uncertain: true }, days: [{ name: "A" }] } }), /확인해 주세요/);
});

test("today card (review f7d6578): routine hint text has its own span, and switching chips doesn't store the table", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /id="rmsg"/);
  assert.doesNotMatch(html, /\$\("#rhint"\)\.textContent =/);
  assert.match(html, /basis = basisOf\(i\); rows = freshRows\(\); store\.clear\(\);/);
});

test("coachPrompt: the self-trainer asks for the next routine day, not a new plan", async () => {
  const { coachPrompt } = await import("../src/ui/logic.js");
  const p = coachPrompt({ id: "self", name: "셀프 트레이너" });
  assert.match(p, /루틴/);
  assert.doesNotMatch(p, /계획을 짜/);
});

test("coachAskLabel: the button names what the prompt asks (self = next routine day)", async () => {
  const { coachAskLabel } = await import("../src/ui/logic.js");
  assert.equal(coachAskLabel({ id: "self" }), "다음 차례 묻기");
  assert.equal(coachAskLabel({ id: "bulk" }), "이번 주 계획 묻기");
  assert.equal(coachAskLabel(null), "이번 주 계획 묻기");
  assert.match(UI_RESOURCES.get(URIS.get_coaching_status).html(), /\$\("#ask"\)\.textContent = coachAskLabel\(d\.coach\)/);
});

test("stepperSet: picked row, else first open set, else last done unsaved set, never a saved one", async () => {
  const { stepperSet } = await import("../src/ui/logic.js");
  const S = (done, saved) => ({ done, saved });
  assert.equal(stepperSet([S(false), S(false)], null), 0);
  assert.equal(stepperSet([S(true), S(false)], null), 1);
  assert.equal(stepperSet([S(false), S(false)], 1), 1);
  assert.equal(stepperSet([S(false, true), S(false)], 0), 1); // picked row saved -> skip
  assert.equal(stepperSet([S(true), S(true), S(true)], null), 2); // all done (전부 완료)
  assert.equal(stepperSet([S(true), S(true), S(false, true)], null), 1); // part saved: last done, unsaved
  assert.equal(stepperSet([S(false, true), S(false, true)], null), -1); // all saved
  assert.match(UI_RESOURCES.get(URIS.get_today).html(), /const selOf = \(r\) => stepperSet\(r\.sets, r\.sel\)/);
});

test("today card: while saving, sets can't be edited, checked or added (the sent values must match the rows)", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /function edit\(set, k, v\) \{ if \(saving \|\| set\.saved\) return;/);
  assert.match(html, /ok\.onclick = \(e\) => \{\s*e\.stopPropagation\(\);\s*if \(saving\) return;/);
  assert.match(html, /add\.onclick = \(\) => \{ if \(saving\) return;/);
  assert.match(html, /\$\("#alldone"\)\.onclick = \(\) => \{ if \(saving\) return;/);
});

test("today card: while saving, the locked controls look disabled and the status says why (#113 review)", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  // steppers, checks, add-set, 전부 완료 and the add-exercise button render disabled while saving
  assert.match(html, /function stepper\(label, value, unit, onStep, step, off\)/);
  assert.match(html, /minus\.disabled = plus\.disabled = !!off/);
  assert.match(html, /ok\.disabled = !!x\.saved \|\| saving/);
  assert.match(html, /add\.disabled = saving/);
  assert.match(html, /\$\("#alldone"\)\.disabled = \$\("#addform button"\)\.disabled = saving/);
  // the save handler re-renders right after locking, and the status names the lock
  assert.match(html, /saving = true;\s*renderList\(\);/);
  assert.match(html, /저장이 끝날 때까지 세트는 고칠 수 없어요/);
});

test("today card: an exercise can't be added while saving, and the typed name stays", () => {
  const html = UI_RESOURCES.get(URIS.get_today).html();
  assert.match(html, /\$\("#addform"\)\.onsubmit = \(e\) => \{\s*e\.preventDefault\(\);\s*if \(saving\) return;/);
});
