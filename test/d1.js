import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Real SQLite with every migration applied, behind the slice of the D1 API the code uses.
export function d1() {
  const s = new DatabaseSync(":memory:");
  s.exec("PRAGMA foreign_keys = ON"); // D1 enforces foreign keys
  for (const f of readdirSync("migrations").sort()) s.exec(readFileSync(`migrations/${f}`, "utf8"));
  const exec = (sql, a) => ({ meta: { changes: Number(s.prepare(sql).run(...a).changes), last_row_id: Number(s.prepare("SELECT last_insert_rowid() AS id").get().id) } });
  return {
    s,
    prepare: (sql) => ({ bind: (...a) => ({
      sql, args: a,
      run: async () => exec(sql, a),
      all: async () => ({ results: s.prepare(sql).all(...a) }),
      first: async () => s.prepare(sql).get(...a) ?? null,
    }) }),
    // D1 runs a batch as one transaction: any failure rolls back every statement.
    batch: async (stmts) => {
      s.exec("BEGIN");
      try { const r = stmts.map((st) => exec(st.sql, st.args)); s.exec("COMMIT"); return r; }
      catch (e) { s.exec("ROLLBACK"); throw e; }
    },
  };
}
