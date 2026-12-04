import { test } from "node:test";
import assert from "node:assert/strict";
import { validateHealth, validateBody, isRealDate } from "../src/lib/validate.js";

test("isRealDate rejects impossible dates", () => {
  assert.equal(isRealDate("2026-12-01"), true);
  assert.equal(isRealDate("2026-02-30"), false);
  assert.equal(isRealDate("2026-1-1"), false);
  assert.equal(isRealDate(20261201), false);
});

test("health: ok with weight only", () => {
  const r = validateHealth({ date: "2026-12-01", weight_kg: 83 });
  assert.equal(r.ok, true);
  assert.equal(r.value.weight_kg, 83);
});
test("health: errors by name", () => {
  assert.equal(validateHealth({ weight_kg: 83 }).error, "date_required");
  assert.equal(validateHealth({ date: "bad", weight_kg: 83 }).error, "invalid_date");
  assert.equal(validateHealth({ date: "2026-12-01", weight_kg: 5 }).error, "invalid_weight_kg");
  assert.equal(validateHealth({ date: "2026-12-01", steps: -1 }).error, "invalid_steps");
  assert.equal(validateHealth({ date: "2026-12-01", sleep_hours: 30 }).error, "invalid_sleep_hours");
  assert.equal(validateHealth({ date: "2026-12-01", weight_date: "x", weight_kg: 83 }).error, "invalid_weight_date");
  assert.equal(validateHealth({ date: "2026-12-01" }).error, "no_metrics");
  assert.equal(validateHealth(null).error, "invalid_json");
});
test("health: dates later than tomorrow (UTC) are a mistaken year, rejected (review #54)", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  assert.equal(validateHealth({ date: "2026-12-29", weight_kg: 83 }, now).ok, true);
  assert.equal(validateHealth({ date: "2027-12-28", weight_kg: 83 }, now).error, "invalid_date");
  assert.equal(validateHealth({ date: "2026-12-28", weight_date: "2027-12-28", weight_kg: 83 }, now).error, "invalid_weight_date");
  // Shortcut: date = yesterday (steps/sleep), weight_date = the latest weigh-in, often this morning (review #72).
  assert.equal(validateHealth({ date: "2026-12-27", weight_date: "2026-12-28", steps: 8000, weight_kg: 83 }, now).ok, true);
  assert.equal(validateHealth({ date: "2026-12-28", weight_date: "2026-12-20", weight_kg: 83 }, now).ok, true);
});
test("health: unknown fields are dropped", () => {
  const r = validateHealth({ date: "2026-12-01", weight_kg: 83, evil: "x" });
  assert.equal("evil" in r.value, false);
});

test("body: muscle and fat ok", () => {
  const r = validateBody({ date: "2026-12-01", skeletal_muscle_kg: 35.2, body_fat_pct: 14, device: "InBody 770" });
  assert.equal(r.ok, true);
  assert.equal(r.value.source, "chat_text");
});
test("body: errors by name", () => {
  assert.equal(validateBody({ date: "2026-12-01" }).error, "no_metrics");
  assert.equal(validateBody({ date: "2026-12-01", body_fat_pct: 0 }).error, "invalid_body_fat_pct");
  assert.equal(validateBody({ date: "2026-12-01", skeletal_muscle_kg: 150 }).error, "invalid_skeletal_muscle_kg");
  assert.equal(validateBody({ date: "2026-12-01", weight_kg: 83, source: "hack" }).error, "invalid_source");
  assert.equal(validateBody({ date: "2026-12-01", weight_kg: 83, device: "x".repeat(61) }).error, "invalid_device");
  assert.equal(validateBody({ date: "2026-12-01", weight_kg: 83, measured_at: "nope" }).error, "invalid_measured_at");
});

test("validateCoachQuery: coach is optional and one of the coach ids", async () => {
  const { validateCoachQuery } = await import("../src/lib/validate.js");
  assert.deepEqual(validateCoachQuery({}), { ok: true, value: {} });
  assert.deepEqual(validateCoachQuery({ coach: "bulk" }), { ok: true, value: { coach: "bulk" } });
  assert.match(validateCoachQuery({ coach: "yoga" }).error, /^invalid_coach/);
  assert.match(validateCoachQuery({ coach: 3 }).error, /^invalid_coach/);
});
