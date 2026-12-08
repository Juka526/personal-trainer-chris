// Store release config for the health-sync app (TestFlight / Play beta, then public release).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ORIGIN, LINKS } from "../app/src/links.js";

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const eas = json("../app/eas.json");
const app = json("../app/app.json").expo;

test("production profile builds store binaries: App Store ipa and Play app bundle", () => {
  const p = eas.build.production;
  assert.ok(p, "build.production");
  assert.notEqual(p.distribution, "internal"); // internal = ad hoc ipa / apk, which stores reject
  assert.notEqual(p.android?.buildType, "apk");
  assert.equal(p.autoIncrement, true); // stores refuse a build number they have already seen
});

test("build numbers live on EAS, so builds from any checkout never repeat one", () => {
  assert.equal(eas.cli.appVersionSource, "remote");
});

test("preview stays an internal build for devices that are not in a store track", () => {
  assert.equal(eas.build.preview.distribution, "internal");
  assert.equal(eas.build.preview.android.buildType, "apk");
});

test("submit.production uploads Android to the internal track as a draft, never straight to users", () => {
  const a = eas.submit?.production?.android;
  assert.ok(a, "submit.production.android");
  assert.equal(a.track, "internal");
  assert.equal(a.releaseStatus, "draft");
});

test("the app only reads health data (store privacy answers say read-only)", () => {
  const hk = app.plugins.find((p) => Array.isArray(p) && p[0] === "@kingstinct/react-native-healthkit")[1];
  assert.equal(hk.NSHealthUpdateUsageDescription, false);
  assert.match(hk.NSHealthShareUsageDescription, /걸음|수면|체중|운동/);
});

test("app links: privacy policy and data deletion pages on the server origin (Apple 5.1.1(i), Play HC declaration)", () => {
  assert.equal(ORIGIN, "https://personal-trainer-chris.capomatic.workers.dev");
  assert.deepEqual(Object.keys(LINKS).sort(), ["delete", "privacy", "terms"]);
  assert.equal(LINKS.privacy.url, `${ORIGIN}/privacy`);
  assert.equal(LINKS.delete.url, `${ORIGIN}/delete`);
  assert.equal(LINKS.terms.url, `${ORIGIN}/terms`);
  for (const l of Object.values(LINKS)) assert.ok(l.label.length > 0);
});

test("App.js uses the shared origin and shows every link (Health Connect opens the main screen as its rationale page)", () => {
  const src = readFileSync(new URL("../app/App.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /https:\/\/personal-trainer-chris/); // one origin, from links.js
  assert.match(src, /from "\.\/src\/links"/);
  assert.match(src, /Object\.values\(LINKS\)/);
});
