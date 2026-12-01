// Builds the SQL that (re)loads `foods` from data.go.kr "전국통합식품영양성분정보(음식)표준데이터" (15100070).
//   node scripts/load-foods.mjs > /tmp/foods.sql
//   ./node_modules/.bin/wrangler d1 execute DB --remote --file /tmp/foods.sql
// Fetches the same JSON the portal's "CSV 다운로드" button builds its file from; nothing is committed.
import { pathToFileURL } from "node:url";

const PK = "15100070";
const PORTAL = "https://www.data.go.kr/download";
const ROWS_PER_INSERT = 200; // keeps each statement well under D1's 100 KB statement limit

// "미량", "-", "" and the like become null: a NaN in the SQL would fail the load halfway, after the DELETE.
const num = (s) => {
  const n = s === undefined || s === null || String(s).trim() === "" ? NaN : Number(s);
  return Number.isFinite(n) ? n : null;
};

export const isLoadable = (f) => Boolean(f.code && f.name) && f.kcal !== null;

export function toFood(r) {
  const unit = r.NUT_CON_SRTR_QUA === "100ml" ? "ml" : "g";
  const size = /^([\d.]+)\s*(g|ml)$/i.exec(r.FOOD_SIZE ?? "");
  return {
    code: r.FOOD_CD,
    name: r.FOOD_NM,
    origin: r.FOOD_ORIGIN_NM,
    brand: !r.REST_NM || r.REST_NM === "해당없음" ? null : r.REST_NM,
    unit,
    kcal: num(r.ENERC),
    protein_g: num(r.PROT),
    fat_g: num(r.FATCE),
    carbs_g: num(r.CHOCDF),
    serving: size && size[2].toLowerCase() === unit ? Number(size[1]) : null,
    source: r.SRC_NM,
    source_version: r.CRTR_YMD,
  };
}

const COLS = ["code", "name", "origin", "brand", "unit", "kcal", "protein_g", "fat_g", "carbs_g", "serving", "source", "source_version"];
const lit = (v) => {
  if (v === null) return "NULL";
  if (typeof v !== "number") return `'${String(v).replaceAll("'", "''")}'`;
  if (!Number.isFinite(v)) throw new Error(`non-finite number ${v}`);
  return String(v);
};

export function toSql(foods) {
  const out = ["DELETE FROM foods;"];
  for (let i = 0; i < foods.length; i += ROWS_PER_INSERT) {
    const rows = foods.slice(i, i + ROWS_PER_INSERT).map((f) => `(${COLS.map((c) => lit(f[c])).join(",")})`);
    out.push(`INSERT INTO foods (${COLS.join(",")}) VALUES\n${rows.join(",\n")};`);
  }
  return out.join("\n") + "\n";
}

async function fetchAll() {
  const head = await (await fetch(`${PORTAL}/columList.json?pk=${PK}&ext=CSV`)).json();
  const { svcTableNm, colNmList } = head.tableVO;
  const rows = [];
  for (let page = 1; rows.length < head.totalCount; page++) {
    const q = new URLSearchParams({ publicDataPk: PK, svcTableNm, perPage: "10000", page: String(page), totalCount: String(head.totalCount) });
    for (const c of colNmList) q.append("colNmList", c);
    const batch = await (await fetch(`${PORTAL}/standard.json?${q}`)).json();
    if (!batch.length) break;
    rows.push(...batch);
  }
  if (rows.length !== head.totalCount) throw new Error(`expected ${head.totalCount} rows, got ${rows.length}`);
  return rows;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const foods = (await fetchAll()).map(toFood).filter(isLoadable);
  process.stderr.write(`${foods.length} foods, source_version ${foods[0]?.source_version}\n`);
  process.stdout.write(toSql(foods));
}
