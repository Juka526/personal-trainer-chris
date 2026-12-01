export function googleAuthorizeUrl({ clientId, redirectUri, state, codeChallenge }) {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid", // identifier only: no email, no profile
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

export async function exchangeGoogleCode({ code, verifier, redirectUri, env, fetchFn = fetch }) {
  const res = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error("google_token_exchange_failed");
  const { id_token } = await res.json();
  // id_token came straight from Google's token endpoint over TLS, so reading its claims is allowed.
  const payload = JSON.parse(atob((id_token.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")));
  if (payload.aud !== env.GOOGLE_CLIENT_ID || !payload.sub) throw new Error("google_bad_id_token");
  return { sub: String(payload.sub) };
}
