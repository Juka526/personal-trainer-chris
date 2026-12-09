import { OAuthProvider, authorizationErrorRedirect, getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { handleIngest, handleWatchWorkouts, handleWatchAck, handleWorkoutHistory, handleWorkoutHr } from "./ingest.js";
import { googleAuthorizeUrl, exchangeGoogleCode } from "./auth/google.js";
import { upsertUser } from "./auth/users.js";
import { handleMcp } from "./mcp/server.js";
import { consentAccepted, consentPage } from "./auth/consent-page.js";
import { recordConsents, grantProps, grantHealthConsent } from "./auth/consents.js";
import { touchActive, runRetention } from "./lib/account.js";
import { sitePage } from "./site/pages.js";


const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const s256 = async (v) => b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
const html = (headers, body, status = 200) => { headers.set("content-type", "text/html; charset=utf-8"); return new Response(body, { status, headers }); };

const apiHandler = {
  async fetch(request, env, ctx) {
    // Without the health-data consent, health tools answer with a reconnect notice (server.js); not activity.
    const healthConsent = await grantHealthConsent(env.DB, ctx.props);
    if (healthConsent) ctx.waitUntil(touchActive(env.DB, ctx.props.userId));
    return handleMcp(request, { env, userId: ctx.props.userId, scopes: ctx.auth?.scope ?? [], healthConsent });
  },
};

const defaultHandler = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const oauth = env.OAUTH_PROVIDER;
    const redirectUri = `${url.origin}/callback`;

    const page = sitePage(request); // public pages: /, /privacy, /terms, /delete, /contact (#61)
    if (page) return page;
    if (url.pathname === "/ingest/health") return handleIngest(request, env);
    if (url.pathname === "/ingest/watch-workouts") return handleWatchWorkouts(request, env);
    if (url.pathname === "/ingest/watch-workouts/ack") return handleWatchAck(request, env);
    if (url.pathname === "/ingest/workouts") return handleWorkoutHistory(request, env);
    if (url.pathname === "/ingest/workout-hr") return handleWorkoutHr(request, env);

    if (url.pathname === "/authorize") {
      if (request.method === "GET") {
        const req = await oauth.parseAuthRequest(request);
        const details = await oauth.describeConsent(req);
        const consent = await oauth.beginConsent(req);
        return html(consent.headers, consentPage(details, consent.handle));
      }
      const form = await request.formData();
      const handle = String(form.get("handle"));
      if (!consentAccepted(form)) {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(request, handle, { scope: form.getAll("scope").map(String) });
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
      headers.set("Location", googleAuthorizeUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri, state, codeChallenge: await s256(verifier) }));
      return new Response(null, { status: 302, headers });
    }

    if (url.pathname === "/callback") {
      const { request: original, data, headers } = await oauth.finishUpstream(request);
      if (url.searchParams.get("error")) {
        headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
        return new Response(null, { status: 302, headers });
      }
      const { sub } = await exchangeGoogleCode({ code: url.searchParams.get("code"), verifier: data.verifier, redirectUri, env });
      const userId = await upsertUser(env.DB, "google", sub);
      await recordConsents(env.DB, userId, new Date().toISOString());
      const { redirectTo } = await oauth.completeAuthorization({
        request: original, userId, metadata: {}, scope: original.scope, props: grantProps(userId),
      });
      headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};

const oauthOptions = (origin) => ({
  apiRoute: "/mcp",
  apiHandler,
  defaultHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  scopesSupported: ["mcp:read", "mcp:write"],
  // Advertised in the 401 challenge, so MCP clients request both up front; enforced per tool in server.js.
  requiredScopes: ["mcp:read", "mcp:write"],
  resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
});
const providers = new Map();
function providerFor(origin) {
  if (!providers.has(origin)) providers.set(origin, new OAuthProvider(oauthOptions(origin)));
  return providers.get(origin);
}

export default {
  fetch: (request, env, ctx) => providerFor(new URL(request.url).origin).fetch(request, env, ctx),
  // Daily: delete accounts inactive for 12 months, stale ingest tokens, expired/orphaned OAuth KV data.
  async scheduled(controller, env) {
    // Grant and purge helpers only touch OAUTH_KV, so the origin here is a placeholder.
    const oauth = getOAuthApi(oauthOptions("https://cron.invalid"), env);
    console.log(JSON.stringify({ cron: controller.cron, ...(await runRetention(env, oauth)) }));
  },
};
