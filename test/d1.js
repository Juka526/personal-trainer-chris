import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Real SQLite with every migration applied, behind the slice of the D1 API the code uses.
export function d1() {
  const s = new DatabaseSync(":memory:");
  s.exec("PRAGMA foreign_keys = ON"); // D1 enforces foreign keys
  for (const f of readdirSync("migrations").sort()) s.exec(readFileSync(`migrations/${f}`, "utf8"));
  return {
    s,
    prepare: (sql) => ({ bind: (...a) => ({
      run: async () => ({ meta: { changes: Number(s.prepare(sql).run(...a).changes) } }),
      all: async () => ({ results: s.prepare(sql).all(...a) }),
      first: async () => s.prepare(sql).get(...a) ?? null,
    }) }),
  };
}
