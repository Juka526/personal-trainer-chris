// Store release config for the health-sync app (TestFlight / Play beta, then public release).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ORIGIN, LINKS, openLink } from "../app/src/links.js";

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
  assert.equal(eas.build.preview.autoIncrement, true); // remote build numbers would otherwise stay fixed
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
  assert.deepEqual(Object.keys(LINKS).sort(), ["dataDeletion", "privacy", "terms"]);
  assert.equal(LINKS.privacy.url, `${ORIGIN}/privacy`);
  assert.equal(LINKS.dataDeletion.url, `${ORIGIN}/delete`);
  assert.equal(LINKS.terms.url, `${ORIGIN}/terms`);
  for (const l of Object.values(LINKS)) assert.ok(l.label.length > 0);
});

test("App.js uses the shared origin and shows every link (Health Connect opens the main screen as its rationale page)", () => {
  const src = readFileSync(new URL("../app/App.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /https:\/\/personal-trainer-chris/); // one origin, from links.js
  assert.match(src, /from "\.\/src\/links"/);
  assert.match(src, /Object\.values\(LINKS\)/);
});

// Footer links: reachable, and failures are reported
test("the screen scrolls, so the footer links stay reachable on small screens and large text", () => {
  const src = readFileSync(new URL("../app/App.js", import.meta.url), "utf8");
  assert.match(src, /<ScrollView[^>]*contentContainerStyle=\{s\.screen\}/);
  assert.match(src, /screen: \{ flexGrow: 1,/);
});

test("openLink: a page that fails to open reports a message naming the page and its address", async () => {
  const said = [];
  await openLink({ openURL: async () => { throw new Error("no browser"); } }, LINKS.privacy, (m) => said.push(m));
  assert.equal(said.length, 1);
  assert.ok(said[0].includes(LINKS.privacy.label) && said[0].includes(LINKS.privacy.url));
  const opened = [];
  await openLink({ openURL: async (u) => { opened.push(u); } }, LINKS.terms, (m) => said.push(m));
  assert.deepEqual(opened, [LINKS.terms.url]);
  assert.equal(said.length, 1);
});

test("App.js opens footer links through openLink", () => {
  assert.match(readFileSync(new URL("../app/App.js", import.meta.url), "utf8"), /openLink\(Linking, l, setStatus\)/);
});
test("the footer claims only what the code guarantees (no 'AI training' promise before the #61 policy)", () => {
  const src = readFileSync(new URL("../app/App.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /AI 학습/);
});

test("Health Connect rationale screen: react-native-health-connect >= 4.1.3 adds the intent filter to the main activity", () => {
  // Its app.plugin.js adds androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE to MainActivity and the
  // ViewPermissionUsageActivity alias (Android 14+), so the main screen with the policy links is the rationale page.
  const pkg = json("../app/package.json");
  const [maj, min, pat] = pkg.dependencies["react-native-health-connect"].replace(/^[\^~]/, "").split(".").map(Number);
  assert.ok(maj > 4 || (maj === 4 && (min > 1 || (min === 1 && pat >= 3))), "react-native-health-connect >= 4.1.3");
  assert.ok(app.plugins.includes("react-native-health-connect"));
});
