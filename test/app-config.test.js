import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// #114: auto-sync needs build settings that no unit test of app code would notice missing.
const { expo } = JSON.parse(readFileSync(new URL("../app/app.json", import.meta.url)));
const pkg = JSON.parse(readFileSync(new URL("../app/package.json", import.meta.url)));
const plugin = (name) => expo.plugins.find((p) => (Array.isArray(p) ? p[0] : p) === name);

test("iOS: the HealthKit plugin keeps the background-delivery entitlement", () => {
  const hk = plugin("@kingstinct/react-native-healthkit");
  assert.ok(hk, "healthkit plugin");
  assert.notEqual(hk[1]?.background, false); // the plugin adds the entitlement unless this is false
});

test("Android: background reads are declared", () => {
  assert.ok(expo.android.permissions.includes("android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND"));
});

test("the periodic task library is installed", () => {
  assert.ok(pkg.dependencies["expo-background-task"]);
  assert.ok(pkg.dependencies["expo-task-manager"]);
});
