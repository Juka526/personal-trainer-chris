// Consent records in D1 (review of 13cf930). Writes go through recordConsents; the health-data gate for /mcp is
// mcpConsentGate, and /ingest/health checks the same row in its token lookup (src/ingest.js).
import { consentRows, TERMS_VERSION } from "./consent-page.js";

// One row per kind, skipped when this user already has that kind at this version, so reconnects don't pile up rows.
export function recordConsents(db, userId, givenAt) {
  const insert = db.prepare(
    `INSERT INTO consents (user_id, kind, version, given_at) SELECT ?, ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM consents WHERE user_id = ? AND kind = ? AND version = ?)`,
  );
  return db.batch(consentRows(userId, givenAt).map((r) => insert.bind(r.user_id, r.kind, r.version, r.given_at, r.user_id, r.kind, r.version)));
}

// Any version counts: a later wording change doesn't force everyone to reconnect.
export const HEALTH_CONSENT_SQL = "SELECT 1 FROM consents c WHERE c.user_id = ? AND c.kind = 'sensitive_health'";
export async function hasHealthConsent(db, userId) {
  return (await db.prepare(`${HEALTH_CONSENT_SQL} LIMIT 1`).bind(userId).first()) !== null;
}

// Grant props set at /callback after both boxes were ticked.
export const grantProps = (userId) => ({ userId, health: TERMS_VERSION });

// null = go ahead. Grants from before the separate health consent (no `health` prop) are checked in D1 and, without
// a sensitive_health row, get invalid_token: MCP clients then run the sign-in again, which shows the consent screen.
export async function mcpConsentGate(db, props) {
  if (props.health || (await hasHealthConsent(db, props.userId))) return null;
  return Response.json(
    { error: "health_consent_required", error_description: "건강정보 처리 동의가 필요합니다. 커넥터를 다시 연결해 주세요." },
    { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="OAuth", error="invalid_token", error_description="health consent required, sign in again"' } },
  );
}
