// Consent records in D1 (reviews of 13cf930, 787b9f2). Writes go through recordConsents. Accounts without the
// separate health-data consent (signed up on the old consent screen) keep their grant and ingest token, but every
// health-data path refuses them until they reconnect: /mcp per tool (server.js, HEALTH_FREE_TOOLS stay open, so
// deleting one's data never needs that consent first) and the app endpoints in src/ingest.js. A refused request is
// not activity, so such accounts still age out after 12 months.
import { consentRows, TERMS_VERSION } from "./consent-page.js";

// One row per kind, skipped when this user already has that kind at this version, so reconnects don't pile up rows.
export function recordConsents(db, userId, givenAt) {
  const insert = db.prepare(
    `INSERT INTO consents (user_id, kind, version, given_at) SELECT ?, ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM consents WHERE user_id = ? AND kind = ? AND version = ?)`,
  );
  return db.batch(consentRows(userId, givenAt).map((r) => insert.bind(r.user_id, r.kind, r.version, r.given_at, r.user_id, r.kind, r.version)));
}

// SQL condition: the user in `userColumn` gave the health consent. Any version counts, so a later wording change
// doesn't force everyone to reconnect. userColumn is a column name from our own code, never input.
export const healthConsentExists = (userColumn) =>
  `EXISTS (SELECT 1 FROM consents c WHERE c.user_id = ${userColumn} AND c.kind = 'sensitive_health')`;

// #125: heart rate during workouts joined the consent text at 2026-12-10-heart-rate. Storing or reading it needs a
// sensitive_health row at a version whose text lists it (PIPA art. 23: consent per item), so earlier consenters
// reconnect first. An explicit list, not string order (several versions shared one date): every TERMS_VERSION bump
// whose text still lists heart rate is added here, and test/heart.test.js fails until it is.
export const HEART_RATE_CONSENT_VERSIONS = ["2026-12-10-heart-rate"];
export const heartRateConsentExists = (userColumn) =>
  `EXISTS (SELECT 1 FROM consents c WHERE c.user_id = ${userColumn} AND c.kind = 'sensitive_health' AND c.version IN (${HEART_RATE_CONSENT_VERSIONS.map((v) => `'${v}'`).join(", ")}))`;

export async function hasHealthConsent(db, userId) {
  const row = await db.prepare(`SELECT ${healthConsentExists("?")} AS ok`).bind(userId).first();
  return !!row?.ok;
}

// Grant props set at /callback, after both boxes were ticked.
export const grantProps = (userId) => ({ userId, healthConsent: TERMS_VERSION });

// Whether this grant may use health data: new grants say so in props (no query); older ones are looked up.
export async function grantHealthConsent(db, props) {
  return !!props.healthConsent || (await hasHealthConsent(db, props.userId));
}

// The tool answer for a health tool called without the consent (the model relays it to the user).
export const HEALTH_CONSENT_NOTICE =
  "health_consent_required: 건강정보(민감정보) 처리에 대한 별도 동의 기록이 없어 이 기능을 쓸 수 없습니다. 커넥터 설정에서 pt-chris 연결을 해제한 뒤 다시 연결하고, 동의 화면에서 건강정보 처리에 동의해 주세요. 동의하지 않고 데이터를 지우려면 \"내 데이터 삭제해줘\"(delete_my_data)는 그대로 쓸 수 있습니다.";
