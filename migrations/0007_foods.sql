-- Korean food nutrition reference (#5), loaded by scripts/load-foods.mjs. Not user data.
-- kcal/protein_g/fat_g/carbs_g are per 100 `unit` (g or ml); serving is one serving in the same unit.
CREATE TABLE foods (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL,
  brand TEXT,
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml')),
  kcal REAL NOT NULL,
  protein_g REAL,
  fat_g REAL,
  carbs_g REAL,
  serving REAL,
  source TEXT NOT NULL,
  source_version TEXT NOT NULL
);
