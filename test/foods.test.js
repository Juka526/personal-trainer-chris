import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp/server.js";
import { MAX_FOOD_QUERY } from "../src/lib/validate.js";
import { toFood, toSql, isLoadable } from "../scripts/load-foods.mjs";
import { d1 } from "./d1.js";

const rpc = (method, params) => new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const mcp = async (db, method, params, scopes = ["mcp:read"]) =>
  (await (await handleMcp(rpc(method, params), { env: { DB: db }, userId: "u1", scopes, healthConsent: true })).json()).result;
const search = (db, args, scopes) => mcp(db, "tools/call", { name: "run_feature", arguments: { name: "search_food", arguments: args } }, scopes);
const found = async (db, args) => { const r = await search(db, args); assert.equal(r.isError, undefined, r.content[0].text); return JSON.parse(r.content[0].text); };
const errText = (r) => { assert.equal(r.isError, true, r.content[0].text); return r.content[0].text; };

// Rows shaped like the data.go.kr download (all values are strings there).
const RAW = [
  { FOOD_CD: "D306-266000000-0001", FOOD_NM: "김치찌개", FOOD_ORIGIN_NM: "가정식(분석 함량)", REST_NM: "해당없음", NUT_CON_SRTR_QUA: "100g", ENERC: "61", PROT: "3.77", FATCE: "3.75", CHOCDF: "2.98", FOOD_SIZE: "400g", SRC_NM: "식품의약품안전처", CRTR_YMD: "2026-11-25" },
  { FOOD_CD: "D106-266100000-0001", FOOD_NM: "김치찌개_돼지고기", FOOD_ORIGIN_NM: "외식(분석함량)", REST_NM: "해당없음", NUT_CON_SRTR_QUA: "100g", ENERC: "45", PROT: "4.25", FATCE: "2.71", CHOCDF: "1.04", FOOD_SIZE: "200g", SRC_NM: "식품의약품안전처", CRTR_YMD: "2026-11-25" },
  { FOOD_CD: "D706-266100000-0001", FOOD_NM: "김치찌개_돼지고기", FOOD_ORIGIN_NM: "외식(재료량 기반 산출함량)", REST_NM: "해당없음", NUT_CON_SRTR_QUA: "100ml", ENERC: "41", PROT: "3.74", FATCE: "1.77", CHOCDF: "2.60", FOOD_SIZE: "270ml", SRC_NM: "식품의약품안전처", CRTR_YMD: "2026-11-25" },
  { FOOD_CD: "F100-000000000-0001", FOOD_NM: "불고기버거", FOOD_ORIGIN_NM: "외식(프랜차이즈 등 업체 제공 영양정보)", REST_NM: "버거집", NUT_CON_SRTR_QUA: "100g", ENERC: "250", PROT: "12", FATCE: "11", CHOCDF: "26", FOOD_SIZE: "200g", SRC_NM: "식품의약품안전처", CRTR_YMD: "2026-11-25" },
  { FOOD_CD: "R100-000000000-0001", FOOD_NM: "제육볶음", FOOD_ORIGIN_NM: "가정식(분석 함량)", REST_NM: "해당없음", NUT_CON_SRTR_QUA: "100g", ENERC: "180", PROT: "", FATCE: "9", CHOCDF: "8", FOOD_SIZE: "", SRC_NM: "농촌진흥청(국가표준식품성분표)", CRTR_YMD: "2026-11-25" },
];

async function setup() {
  const db = d1();
  db.s.exec(toSql(RAW.map(toFood)));
  return db;
}

test("toFood: numbers parsed, brand '해당없음' -> null, empty -> null, unit from the 100g/100ml basis", () => {
  assert.deepEqual(toFood(RAW[0]), {
    code: "D306-266000000-0001", name: "김치찌개", origin: "가정식(분석 함량)", brand: null, unit: "g",
    kcal: 61, protein_g: 3.77, fat_g: 3.75, carbs_g: 2.98, serving: 400, source: "식품의약품안전처", source_version: "2026-11-25",
  });
  assert.equal(toFood(RAW[3]).brand, "버거집");
  assert.equal(toFood(RAW[2]).unit, "ml");
  assert.equal(toFood(RAW[4]).protein_g, null);
  assert.equal(toFood(RAW[4]).serving, null);
});

test("non-numeric values ('미량', '-') become null and never reach the SQL as NaN", () => {
  const f = toFood({ ...RAW[0], PROT: "미량", FATCE: "-", FOOD_SIZE: "약 1인분" });
  assert.equal(f.protein_g, null);
  assert.equal(f.fat_g, null);
  assert.equal(f.serving, null);
  const noKcal = toFood({ ...RAW[0], ENERC: "미량" });
  assert.equal(noKcal.kcal, null);
  assert.equal(isLoadable(noKcal), false);
  assert.equal(isLoadable(f), true);
  assert.doesNotMatch(toSql([f]), /NaN|Infinity/);
});

test("toSql: quotes are escaped", () => {
  const db = d1();
  db.s.exec(toSql([toFood({ ...RAW[0], FOOD_NM: "엄마's 찌개" })]));
  assert.equal(db.s.prepare("SELECT name FROM foods").get().name, "엄마's 찌개");
});

test("exact match comes first, with per-100 and per-serving values and source", async () => {
  const db = await setup();
  const r = await found(db, { query: "김치찌개" });
  assert.equal(r.results.length, 3);
  const top = r.results[0];
  assert.equal(top.name, "김치찌개");
  assert.deepEqual(top.per_100, { unit: "g", kcal: 61, protein_g: 3.77, fat_g: 3.75, carbs_g: 2.98 });
  assert.deepEqual(top.serving, { amount: "400g", kcal: 244, protein_g: 15.1, fat_g: 15, carbs_g: 11.9 });
  assert.equal(top.source, "식품의약품안전처");
  assert.equal(top.source_version, "2026-11-25");
  assert.match(r.dataset, /전국통합식품영양성분정보/);
});

test("every word must match, in the name or the brand", async () => {
  const db = await setup();
  assert.deepEqual((await found(db, { query: "돼지고기 김치찌개" })).results.map((x) => x.name), ["김치찌개_돼지고기", "김치찌개_돼지고기"]);
  const b = await found(db, { query: "버거집 불고기" });
  assert.equal(b.results[0].brand, "버거집");
});

test("for the same name, analyzed values come before recipe-computed (급식·재료량 기반, per 100 ml) ones", async () => {
  const db = d1();
  const computed = { ...RAW[2], FOOD_CD: "A000-computed", FOOD_NM: "제육볶음" };
  const analyzed = { ...RAW[1], FOOD_CD: "Z999-analyzed", FOOD_NM: "제육볶음" };
  db.s.exec(toSql([computed, analyzed].map(toFood)));
  assert.deepEqual((await found(db, { query: "제육볶음" })).results.map((x) => x.per_100.unit), ["g", "ml"]);
  const listed = JSON.parse((await mcp(db, "tools/call", { name: "list_features", arguments: {} })).content[0].text);
  assert.match((listed.features ?? listed).find((x) => x.name === "search_food").description, /재료량 기반/);
});

test("'_' in a query is literal, not a LIKE wildcard", async () => {
  const db = await setup();
  assert.equal((await found(db, { query: "김치찌개_" })).results.length, 2);
});

test("no match: empty results and a note to say any number is an estimate", async () => {
  const db = await setup();
  const r = await found(db, { query: "마라탕" });
  assert.deepEqual(r.results, []);
  assert.match(r.note, /estimate/);
});

test("limit caps the results", async () => {
  const db = await setup();
  assert.equal((await found(db, { query: "김치찌개", limit: 1 })).results.length, 1);
});

test("validation: empty, too-long query and bad limit", async () => {
  const db = await setup();
  assert.match(errText(await search(db, { query: "  " })), /invalid_query/);
  assert.match(errText(await search(db, { query: "가".repeat(MAX_FOOD_QUERY + 1) })), /invalid_query/);
  assert.match(errText(await search(db, { query: "김치", limit: 0 })), /invalid_limit/);
  assert.match(errText(await search(db, { query: "김치", limit: 21 })), /invalid_limit/);
});

// #38: Claude picks tools by their listed name and description, so food lookup is a direct tool (one reconnect),
// and still runnable via run_feature for clients that have not reconnected.
test("search_food is a direct read-only tool, preferred over web search, and still runnable via run_feature", async () => {
  const db = await setup();
  const t = (await mcp(db, "tools/list", {})).tools.find((x) => x.name === "search_food");
  assert.ok(t, "search_food in tools/list");
  assert.deepEqual(t.annotations, { readOnlyHint: true, openWorldHint: false });
  assert.match(t.description, /^Use this instead of web search/);
  const direct = await mcp(db, "tools/call", { name: "search_food", arguments: { query: "김치찌개" } });
  assert.equal(JSON.parse(direct.content[0].text).results[0].name, "김치찌개");
  assert.equal((await found(db, { query: "김치찌개" })).results[0].name, "김치찌개");
});
