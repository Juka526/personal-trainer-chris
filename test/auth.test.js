import { test } from "node:test";
import assert from "node:assert/strict";
import { googleAuthorizeUrl, exchangeGoogleCode } from "../src/auth/google.js";
import { upsertUser } from "../src/auth/users.js";

test("authorize url: openid only, PKCE, no email", () => {
  const u = new URL(googleAuthorizeUrl({ clientId: "cid", redirectUri: "https://h/callback", state: "s1", codeChallenge: "cc" }));
  assert.equal(u.searchParams.get("scope"), "openid");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("state"), "s1");
  assert.equal(u.searchParams.get("client_id"), "cid");
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const fakeFetch = (status, payload) => async () => new Response(JSON.stringify(payload), { status });

test("exchange returns sub from id_token", async () => {
  const id_token = `h.${b64({ sub: "g-123", aud: "cid" })}.s`;
  const r = await exchangeGoogleCode({ code: "c", verifier: "v", redirectUri: "https://h/callback",
    env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "sec" }, fetchFn: fakeFetch(200, { id_token }) });
  assert.equal(r.sub, "g-123");
});
test("exchange rejects wrong audience and http errors", async () => {
  const env = { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "sec" };
  const bad = `h.${b64({ sub: "x", aud: "other" })}.s`;
  await assert.rejects(exchangeGoogleCode({ code: "c", verifier: "v", redirectUri: "r", env, fetchFn: fakeFetch(200, { id_token: bad }) }));
  await assert.rejects(exchangeGoogleCode({ code: "c", verifier: "v", redirectUri: "r", env, fetchFn: fakeFetch(400, { error: "invalid_grant" }) }));
});

function fakeUsersDb() {
  const rows = [];
  return {
    rows,
    prepare(sql) {
      return { bind: (...a) => ({
        first: async () => rows.find((r) => r.provider === a[0] && r.provider_sub === a[1]) ?? null,
        run: async () => { rows.push({ id: a[0], provider: a[1], provider_sub: a[2] }); return {}; },
      }) };
    },
  };
}
test("upsertUser creates once, then reuses", async () => {
  const db = fakeUsersDb();
  const a = await upsertUser(db, "google", "g-123");
  const b = await upsertUser(db, "google", "g-123");
  assert.equal(a, b);
  assert.equal(db.rows.length, 1);
});
