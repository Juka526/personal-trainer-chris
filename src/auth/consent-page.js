export const TERMS_VERSION = "2026-12-10-heart-rate"; // bump whenever the consent text changes (test/account.test.js pins it)
import { esc } from "../lib/html.js";

// Two required consents, each recorded as its own row (PIPA art. 23: sensitive data needs its own consent).
export const CONSENT_KINDS = ["service_terms", "sensitive_health"];

// The POST from the consent screen goes ahead only with "approve" and both boxes ticked.
export const consentAccepted = (form) =>
  form.get("decision") === "approve" && form.get("terms") === "yes" && form.get("health") === "yes";

export const consentRows = (userId, givenAt) =>
  CONSENT_KINDS.map((kind) => ({ user_id: userId, kind, version: TERMS_VERSION, given_at: givenAt }));

export function consentPage(details, handle) {
  const scopes = details.scope
    .map((s) => `<label><input type="checkbox" name="scope" value="${esc(s)}" checked> ${esc(s)}</label>`)
    .join("<br>");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Personal Trainer | Chris</title>
<h1>${esc(details.clientName)} 앱이 접근하려고 합니다</h1>
<p>${details.clientDomain ? `게시자: <strong>${esc(details.clientDomain)}</strong>` : "이 앱은 스스로 등록했으며 이름이 검증되지 않았습니다."}
 접근 정보는 <strong>${esc(details.redirectHost)}</strong>로 전달됩니다.</p>
<p>저장하는 정보: 로그인 식별값(이메일은 저장하지 않음), 사용자가 입력한 프로필(성별·출생연도·키), 사용자가 입력하거나 전송한 몸무게·체성분·걸음 수·수면·운동 기록과 운동 중 심박수, 합의해 저장한 운동·식단 플랜, 채팅으로 기록한 근력 운동 세트 기록, 채팅으로 기록한 식사(음식·양·영양 값·출처), 내 운동 루틴, 워치로 보낸 운동, 목표(활동량·감량/유지/증량), 보낸 문의 내용, 기능 사용 기록(어떤 기능을 언제 썼는지, 입력 내용은 제외). 언제든 삭제를 요청할 수 있습니다. 마지막 사용 후 12개월이 지나면 계정과 모든 기록이 자동 삭제됩니다. 자세한 내용은 <a href="/privacy" target="_blank">개인정보처리방침</a>과 <a href="/terms" target="_blank">이용약관</a>에 있습니다.</p>
<form method="post">
<input type="hidden" name="handle" value="${esc(handle)}">
${scopes}
<p><label><input type="checkbox" name="terms" value="yes" required> [필수] 만 14세 이상이며, 이용약관과 개인정보처리방침에 동의합니다</label></p>
<p id="health-notice">건강정보(민감정보) 처리 안내. 목적: 기록 저장·조회와 그 기록에 근거한 운동·식단 안내. 항목: 체중·체성분·걸음 수·수면·운동(운동 중 심박수 포함)·식사 기록. 보유 기간: 삭제를 요청할 때까지, 또는 마지막 사용 후 12개월. 동의를 거부할 수 있으나, 거부하면 이 서비스를 이용할 수 없습니다.</p>
<p><label><input type="checkbox" name="health" value="yes" required aria-describedby="health-notice"> [필수] 위 건강정보(민감정보) 처리에 별도로 동의합니다</label></p>
<p><button name="decision" value="approve">Google로 계속</button> <button name="decision" value="deny" formnovalidate>취소</button></p>
</form>`;
}
