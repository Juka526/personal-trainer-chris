// Public pages (#61): /, /privacy, /terms, /delete, /contact. Static HTML (no scripts, no outside requests).
// The app links here (app/src/links.js) and the stores ask for these URLs (docs/store/).
// What the policy says the service stores must stay in step with the consent text (src/auth/consent-page.js)
// and the tables in migrations/; test/site.test.js checks the items.
import { SITE } from "./operator.js";
import { esc } from "../lib/html.js";

const orPending = (v) => (v ? esc(v) : "지정 예정");
const mail = (v) => (v ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : "지정 예정");

const CSS = `:root{color-scheme:light dark;--fg:#1c1c1e;--muted:#6e6e73;--bg:#fff;--line:#e5e5ea;--accent:#0a7d3b}
@media (prefers-color-scheme:dark){:root{--fg:#f2f2f7;--muted:#a1a1a6;--bg:#000;--line:#2c2c2e;--accent:#30d158}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif}
main,header,footer{max-width:760px;margin:0 auto;padding:0 20px}
header{padding-top:24px}header a{color:var(--fg);font-weight:700;text-decoration:none;font-size:20px}
h1{font-size:28px;margin:24px 0 8px}h2{font-size:20px;margin:32px 0 8px}h3{font-size:17px;margin:20px 0 4px}
a{color:var(--accent)}.muted{color:var(--muted)}table{border-collapse:collapse;width:100%;font-size:15px}
th,td{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
code{font-size:14px}li.prompt{font-style:italic}
footer{border-top:1px solid var(--line);margin-top:48px;padding-top:16px;padding-bottom:40px;font-size:14px}
footer nav a{margin-right:14px}section[lang=en]{border-top:1px solid var(--line);margin-top:40px}`;

function layout(title, body) {
  const t = title ? `${esc(title)} | ${orPending(SITE.service)}` : esc(SITE.service);
  return `<!doctype html>
<html lang="ko">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t}</title>
<style>${CSS}</style>
<header><a href="/">${orPending(SITE.service)}</a></header>
<main>
${body}
</main>
<footer>
<nav><a href="/">서비스 소개</a><a href="/privacy">개인정보처리방침</a><a href="/terms">이용약관</a><a href="/delete">데이터 삭제</a><a href="/contact">문의</a></nav>
<p class="muted">서비스: ${orPending(SITE.service)} · 운영: ${orPending(SITE.operator)}</p>
</footer>
</html>`;
}

// What the service stores, in one place for the policy (kept in step with the consent text).
const STORED = [
  ["로그인 식별값", "Google 로그인의 provider와 고유 ID(sub). 이메일·이름·사진은 받지 않습니다", "필수"],
  ["연결 토큰", "건강 앱 연결용 토큰의 해시값(원문은 저장하지 않습니다)", "건강 앱을 연결한 경우"],
  ["프로필·목표", "성별, 출생연도, 키, 활동량, 목표(감량·유지·증량)", "입력한 경우"],
  ["건강 기록(민감정보)", "체중·체성분(측정 기기 또는 앱 이름 포함), 일별 걸음 수, 수면 시간, 운동 기록(종류, 시작·종료, 시간, 거리, 활동 칼로리, 기록한 앱 이름), 운동 중 심박수(운동 시간 안의 값만 15초 이상 평균으로, 하루 종일 심박은 받지 않습니다)", "입력하거나 건강 앱에서 보낸 경우"],
  ["운동·식단 기록", "채팅으로 기록한 식사(음식, 양, 영양 값, 출처), 근력 운동 세트, 합의해 저장한 운동·식단 플랜, 내 루틴, 워치로 보낸 운동", "기록을 요청한 경우"],
  ["문의", "보낸 문의의 종류와 내용", "문의한 경우"],
  ["기능 사용 기록", "어떤 기능을 언제 썼는지(입력 내용은 제외), 마지막 사용 시각", "자동"],
  ["동의 기록", "동의한 항목(이용약관·개인정보처리방침, 건강정보 처리), 약관 버전, 시각", "가입할 때"],
];

const PAGES = {
  "/": () => layout("", `<h1>채팅에서 쓰는 개인 트레이너</h1>
<p>${orPending(SITE.service)}는 Claude 채팅에 연결해 쓰는 개인 트레이너 커넥터입니다(ChatGPT 연결은 아직 확인 중입니다). 운동·식단·체중 기록을 저장하고, 내 실제 기록을 바탕으로 답합니다. 한국 음식은 식품의약품안전처 영양 DB로 계산합니다.</p>
<h2>연결 방법</h2>
<ol>
<li>Claude의 커넥터 설정에서 사용자 지정 커넥터를 추가하고, 서버 주소에 이 사이트 주소 뒤에 <code>/mcp</code>를 붙여 넣습니다.</li>
<li>Google로 로그인하고, 저장하는 정보에 동의합니다.</li>
<li>채팅에서 바로 물어보세요.</li>
</ol>
<h2>문제 해결</h2>
<ul>
<li>채팅이나 앱에 "건강정보 동의가 필요합니다"라는 안내가 나오면, 커넥터 설정에서 연결을 해제한 뒤 다시 연결하고 동의 화면의 건강정보 처리 동의에 체크해 주세요. 앱은 다시 연결한 뒤 "지금 동기화"를 한 번 누르면 이어집니다.</li>
<li>동의하지 않고 탈퇴하려면 채팅에서 "내 데이터 삭제해줘"라고 말하면 됩니다. 이 기능은 동의 없이도 쓸 수 있습니다.</li>
</ul>
<h2>이렇게 물어보세요</h2>
<ul>
<li class="prompt">김치찌개 1인분 칼로리 알려줘</li>
<li class="prompt">점심에 제육볶음 먹었어, 기록해줘</li>
<li class="prompt">오늘 뭐 하면 돼?</li>
<li class="prompt">이번 주 운동 기록 보여줘</li>
</ul>
<h2>건강 앱 연결</h2>
<p>iPhone의 건강 앱(Apple Health)이나 Android의 헬스 커넥트(삼성헬스 포함)에 있는 걸음 수·수면·체중·운동 기록과 운동 중 심박수를 PT Chris 앱으로 보낼 수 있고, 앱의 기록 화면에서 이번 주 운동과 심박 구간을 볼 수 있습니다. 앱은 건강 앱의 기록을 읽기만 합니다. 채팅에서 "건강 데이터 연결해줘"라고 하면 앱에 넣을 토큰을 받습니다.</p>
<h2>개인정보 원칙</h2>
<ul>
<li>대화 원문은 저장하지 않습니다. 저장하는 것은 기록해 달라고 한 값, 건강 앱에서 보낸 기록, 기능 사용 기록뿐입니다.</li>
<li>내 기록은 내 계정에서만 보이고, 광고에 쓰지 않습니다.</li>
<li>채팅에서 "내 데이터 삭제해줘"로 언제든 전부 지울 수 있습니다. <a href="/delete">삭제 방법</a></li>
<li>마지막 사용 후 12개월이 지나면 계정과 기록이 자동으로 삭제됩니다.</li>
</ul>
<p class="muted">${orPending(SITE.service)}는 의료 기기가 아니며, 의료 조언·진단·치료를 제공하지 않습니다. 만 14세 이상만 이용할 수 있습니다.</p>
<section lang="en"><h2>In English</h2>
<p>${orPending(SITE.service)} is a personal-trainer connector for Claude chats (ChatGPT is still being tested). Add a custom connector with this site's address followed by <code>/mcp</code>, sign in with Google, and ask about your workouts, meals and weight. It stores only what you ask it to record, never the conversation itself, and you can delete everything by asking "delete my data". Not medical advice. Ages 14 and over.</p></section>`),

  "/privacy": () => layout("개인정보처리방침", `<h1>개인정보처리방침</h1>
<p>${orPending(SITE.operator)}(이하 "운영자")는 ${orPending(SITE.service)} 서비스(이하 "서비스")를 운영하며, 「개인정보 보호법」 제30조에 따라 이용자의 개인정보를 어떻게 처리하는지 알립니다.</p>

<h2>1. 개인정보의 처리 목적</h2>
<ul>
<li>회원 식별과 로그인 유지, 커넥터 연결(OAuth) 처리</li>
<li>이용자가 채팅에서 요청한 기록의 저장·조회와, 그 기록에 근거한 운동·식단 안내(영양 계산, 훈련 부하·회복·체중 변화 신호)</li>
<li>건강 앱(Apple Health, 헬스 커넥트)에서 보낸 기록의 저장, PT Chris 앱 기록 화면에서의 조회(주간 요약, 운동 중 심박 그래프·심박 구간), 워치로 운동 보내기</li>
<li>문의 응대, 기능 사용량 파악과 서비스 개선(어떤 기능을 썼는지만, 입력 내용은 제외), 장기 미사용 계정 삭제</li>
</ul>

<h2>2. 처리하는 개인정보 항목</h2>
<table><tr><th>항목</th><th>내용</th><th>수집 시점</th></tr>
${STORED.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`).join("\n")}
</table>
<p>이메일, 이름, 전화번호, 위치(GPS 경로), 연락처, 광고 식별자는 수집하지 않습니다. <strong>대화 원문은 저장하지 않습니다.</strong> 위 표의 항목만 저장합니다. Claude·ChatGPT의 메모리나 대화 기록을 조회하지 않습니다.</p>

<h2>3. 민감정보(건강정보)의 처리</h2>
<p>체중·체성분, 걸음 수, 수면, 운동(운동 중 심박수 포함), 식사 기록은 「개인정보 보호법」 제23조의 건강에 관한 정보(민감정보)에 해당할 수 있습니다. 가입 화면에서 건강정보 처리에 대한 동의는 이용약관·개인정보처리방침 동의와 별도의 체크박스로 받고, 두 동의를 각각 항목·약관 버전·시각과 함께 기록합니다. 이 별도 동의 기록이 없는 계정(예전 동의 화면으로 가입한 계정 포함)은 커넥터를 다시 연결해 동의하기 전까지 건강정보를 보내거나 조회할 수 없습니다(앱 전송과 워치로 보낸 운동 포함). 데이터 삭제 요청과 문의는 동의 없이도 채팅에서 할 수 있습니다. 건강정보 처리에 동의하지 않으면 서비스를 이용할 수 없습니다(기록 저장이 서비스의 핵심 기능입니다).</p>

<h2>4. 보유·이용 기간</h2>
<ul>
<li>회원 탈퇴(데이터 삭제 요청) 때까지 보유하고, 요청 즉시 계정과 모든 기록을 삭제합니다.</li>
<li>마지막 사용 후 12개월 동안 이용하지 않으면 계정과 모든 기록을 자동으로 삭제합니다.</li>
<li>데이터베이스 복구용 기록(Cloudflare D1 Time Travel)에는 삭제 후 최대 30일 동안 남았다가 자동으로 덮어쓰기됩니다. 이 기간에도 서비스에서 조회되지 않습니다.</li>
</ul>

<h2>5. 개인정보의 파기 절차와 방법</h2>
<p>삭제 요청이나 보유 기간 만료 시 데이터베이스에서 해당 이용자의 행을 지우고, 커넥터 연결 권한(OAuth grant)과 연결 토큰을 함께 폐기합니다. 종이 문서는 만들지 않습니다.</p>

<h2>6. 개인정보의 제3자 제공</h2>
<p>운영자는 개인정보를 제3자에게 제공하지 않습니다. 다만 이용자가 채팅에서 자신의 기록을 요청하면, 그 답을 만들기 위해 이용자가 직접 연결한 AI 서비스(Anthropic의 Claude 또는 OpenAI의 ChatGPT)에 요청한 기록이 전달됩니다. 전달된 내용은 그 AI 제공자가 자체 개인정보처리방침에 따라 처리합니다. 이 전달은 이용자의 요청에 따라 이용자가 선택한 서비스로 보내는 것이며, 운영자가 그 AI 제공자에게 따로 제공하지 않습니다.</p>

<h2>7. 개인정보 처리 위탁</h2>
<table><tr><th>수탁자</th><th>위탁 업무</th></tr>
<tr><td>Cloudflare, Inc.</td><td>서비스 서버 운영(Workers), 데이터베이스 저장(D1), 로그인 세션 저장(KV)</td></tr>
</table>
<p>Google 로그인은 이용자가 Google 계정으로 본인임을 확인하는 절차이며, 운영자는 Google로부터 고유 ID(sub)만 받습니다.</p>

<h2>8. 개인정보의 국외 이전</h2>
<table><tr><th>이전받는 자</th><th>국가</th><th>항목</th><th>시기·방법</th><th>목적·보유 기간</th></tr>
<tr><td>Cloudflare, Inc. (privacy@cloudflare.com)</td><td>미국 및 Cloudflare가 운영하는 데이터센터 국가</td><td>2항의 모든 항목</td><td>서비스 이용 시 네트워크로 전송·저장</td><td>서비스 운영. 4항의 보유 기간과 같음</td></tr>
</table>
<p>국외 이전을 원하지 않으면 서비스를 이용하지 않거나 <a href="/delete">데이터 삭제</a>를 요청할 수 있습니다. 이 경우 서비스를 이용할 수 없습니다.</p>

<h2>9. 생성형 AI 관련 사항</h2>
<ul>
<li>서비스 서버는 생성형 AI 모델을 직접 실행하지 않습니다. 답변은 이용자가 연결한 Claude 또는 ChatGPT가 만듭니다.</li>
<li>AI에 넘어가는 정보: 이용자가 채팅에서 요청한 기록과 계산 결과(예: 최근 운동 목록, 식사 합계, 코칭 신호)뿐입니다.</li>
<li>운영자는 이용자의 기록을 AI 학습에 쓰지 않고, 학습용으로 제공하지 않습니다. AI 제공자의 학습 여부는 각 제공자의 설정과 방침을 따릅니다.</li>
<li>AI 답변이나 자동 계산(코칭 신호 등)에 이의가 있으면 <a href="/contact">문의</a>로 알려 주세요. 운영자가 계산 근거를 설명하고 오류를 바로잡습니다.</li>
</ul>

<h2>10. 정보주체의 권리와 행사 방법</h2>
<p>이용자는 언제든 개인정보의 열람·정정·삭제·처리정지를 요구할 수 있습니다.</p>
<ul>
<li>열람: 채팅에서 내 기록을 요청하면 바로 보여 줍니다.</li>
<li>삭제: "내 데이터 삭제해줘"로 계정 전체를 삭제할 수 있습니다(<a href="/delete">방법</a>). 채팅으로 기록한 체중과 근력 세트는 하나씩 지울 수 있습니다. 그 밖의 기록을 하나씩 고치거나 지우려면 문의로 요청하세요.</li>
<li>정정: 프로필·목표는 채팅에서 다시 저장하면 바뀝니다. 다른 기록의 정정은 문의로 요청하세요.</li>
<li>처리정지·동의 철회: 커넥터 연결을 해제하고 데이터 삭제를 요청하면 됩니다.</li>
<li>위 방법이 어렵다면 <a href="/contact">문의</a>로 요청하세요. 지체 없이(10일 이내) 처리합니다. 운영자는 이메일을 저장하지 않으므로, 이메일 요청은 연결된 채팅에서 "문의 등록해줘"로 받은 접수 번호를 함께 보내 주셔야 본인 계정을 확인할 수 있습니다.</li>
</ul>

<h2>11. 만 14세 미만 아동</h2>
<p>서비스는 만 14세 이상만 이용할 수 있습니다. 가입 화면에서 만 14세 이상임을 확인받으며, 만 14세 미만 아동의 개인정보는 수집하지 않습니다. 만 14세 미만으로 확인되면 해당 계정의 기록을 삭제합니다.</p>

<h2>12. 개인정보의 안전성 확보 조치</h2>
<ul>
<li>모든 통신은 HTTPS로 암호화합니다.</li>
<li>연결 토큰과 접근 토큰은 원문 대신 해시값만 저장합니다.</li>
<li>모든 조회는 로그인한 이용자 본인의 기록으로 한정하고, 쓰기 기능은 별도 권한이 있어야 실행됩니다.</li>
<li>운영 데이터베이스 접근은 운영자 계정으로 제한합니다.</li>
</ul>

<h2>13. 쿠키 등 자동 수집 장치</h2>
<p>서비스와 이 사이트는 광고·분석용 쿠키를 쓰지 않습니다. 커넥터 연결(로그인·동의) 중에만 짧은 수명의 보안 쿠키(<code>__Host-oauth-…</code>)를 써서 요청 위조를 막고, 연결이 끝나면 쓰지 않습니다. 브라우저에서 쿠키를 거부하면 로그인할 수 없습니다.</p>

<h2>14. 개인정보 보호책임자</h2>
<table><tr><th>개인정보 보호책임자</th><td>${orPending(SITE.privacyOfficer)}</td></tr>
<tr><th>연락처</th><td>${mail(SITE.email)}</td></tr></table>

<h2>15. 권익침해 구제 방법</h2>
<ul>
<li>개인정보분쟁조정위원회: 1833-6972 (www.kopico.go.kr)</li>
<li>개인정보침해신고센터: 118 (privacy.kisa.or.kr)</li>
<li>대검찰청: 1301 (www.spo.go.kr)</li>
<li>경찰청: 182 (ecrm.police.go.kr)</li>
</ul>

<h2>16. 시행일과 변경</h2>
<p>이 방침은 ${orPending(SITE.effectiveDate)}부터 시행합니다. 내용이 바뀌면 시행 7일 전부터 이 페이지에 알립니다.</p>

<section lang="en"><h2>Summary in English</h2>
<p>Operator: ${orPending(SITE.operator)}. We store only what you ask the service to record (profile, weight, steps, sleep, workouts, meals, strength sets, plans, routines, workouts sent to your watch, inquiries), a Google sign-in ID (no email), and which features you used. We never store your conversation text, never use your data for ads or AI training, and do not sell it or give it to third parties, except as follows. When you ask in chat, the records you asked for are returned to the AI service you connected (Claude or ChatGPT). Data is hosted by Cloudflare (USA and its data centers). Health data is processed only with a separate consent checkbox at sign-up, recorded with its version and time; accounts without that consent must reconnect and give it before health data is sent or read. Delete everything anytime by asking "delete my data"; accounts unused for 12 months are deleted automatically; database backups roll over within 30 days. Ages 14+ only. Privacy officer: ${orPending(SITE.privacyOfficer)} (${mail(SITE.email)}). Korean residents may also contact the Personal Information Dispute Mediation Committee (1833-6972) or the KISA privacy center (118).</p></section>`),

  "/terms": () => layout("이용약관", `<h1>이용약관</h1>
<h2>1. 서비스</h2>
<p>${orPending(SITE.service)}(운영: ${orPending(SITE.operator)})는 Claude 등 AI 채팅에 연결해 운동·식단·체중 기록을 저장하고 조회하는 개인 트레이너 커넥터와, 건강 앱 기록을 보내는 동기화 앱을 제공합니다.</p>
<h2>2. 이용 자격</h2>
<p>만 14세 이상만 이용할 수 있습니다. 가입 화면에서 만 14세 이상임과 이 약관에 동의함을 체크해야 가입됩니다.</p>
<h2>3. 의료 조언이 아님</h2>
<p>서비스는 의료 기기가 아니며, 의료 조언·진단·치료를 제공하지 않습니다. 영양 계산과 운동 안내는 일반적인 정보이며, 질환이 있거나 임신 중이거나 통증이 있으면 운동·식단을 바꾸기 전에 의사와 상담하세요. 응급 상황에서는 119에 연락하세요.</p>
<h2>4. 계정과 데이터</h2>
<p>계정은 Google 로그인으로 만들어집니다. 저장되는 정보와 처리 방법은 <a href="/privacy">개인정보처리방침</a>을 따릅니다. 이용자는 언제든 <a href="/delete">데이터를 삭제</a>하고 탈퇴할 수 있습니다. 12개월 동안 이용하지 않으면 계정이 자동으로 삭제됩니다.</p>
<h2>5. 요금</h2>
<p>회원 이용은 무료입니다. 채팅 안에서는 구독을 팔거나 업그레이드를 권하지 않습니다. 유료 기능이 생기면 운영자의 웹사이트에서 따로 안내하고 결제를 받습니다.</p>
<h2>6. 이용자의 의무</h2>
<p>다른 사람의 계정이나 연결 토큰을 쓰지 않고, 서비스를 방해하거나 다른 이용자의 정보에 접근하려 하지 않습니다.</p>
<h2>7. 책임의 한계</h2>
<p>운영자는 기록의 정확성(건강 앱이나 이용자가 보낸 값, 공공 영양 DB의 값)과 AI 답변의 내용을 보증하지 않습니다. 운영자의 고의 또는 중대한 과실이 없는 한, 서비스 이용으로 생긴 손해에 대해 책임지지 않습니다. 서비스는 점검이나 장애로 중단될 수 있습니다.</p>
<h2>8. 약관의 변경</h2>
<p>약관이 바뀌면 시행 7일 전부터 이 페이지에 알립니다(이용자에게 불리한 변경은 30일 전). 바뀐 약관에 동의하지 않으면 탈퇴할 수 있습니다.</p>
<h2>9. 준거법</h2>
<p>이 약관은 대한민국 법을 따릅니다.</p>
<p class="muted">시행일: ${orPending(SITE.effectiveDate)}</p>
<section lang="en"><h2>Summary in English</h2>
<p>${orPending(SITE.service)} is free for members and is not medical advice. Ages 14+ only. Nothing is sold inside the chat. You can delete your data at any time. Governed by the laws of the Republic of Korea.</p></section>`),

  "/delete": () => layout("데이터 삭제", `<h1>데이터 삭제 방법</h1>
<h2>계정과 모든 기록 삭제</h2>
<ol>
<li>${orPending(SITE.service)}를 연결한 Claude 또는 ChatGPT 채팅에서 <strong>"내 데이터 삭제해줘"</strong>라고 말합니다(도구 <code>delete_my_data</code>).</li>
<li>확인을 거쳐 계정과 모든 기록(프로필, 체중·걸음·수면·운동, 식사, 세트, 플랜, 루틴, 워치 운동, 문의, 사용 기록, 동의 기록)이 즉시 삭제되고, 커넥터 연결 권한과 건강 앱 연결 토큰도 폐기됩니다.</li>
<li>채팅의 커넥터 설정에서 ${orPending(SITE.service)} 연결을 해제합니다.</li>
</ol>
<p>채팅을 쓸 수 없다면 <a href="/contact">문의</a>로 요청하세요. 운영자는 이메일을 저장하지 않아 이메일만으로는 계정을 찾을 수 없습니다. 연결된 채팅에서 받은 문의 접수 번호를 함께 보내 주시면 확인 뒤 10일 이내에 삭제합니다.</p>
<h2>일부 기록만 삭제</h2>
<p>채팅에서 "오늘 기록한 체중 지워줘", "어제 스쿼트 세트 지워줘"처럼 요청하면 해당 기록만 지웁니다.</p>
<h2>건강 앱(동기화 앱)</h2>
<p>앱의 <strong>"이 기기에서 토큰 지우기"</strong>는 그 기기에서 연결만 끊고 자동 동기화를 멈춥니다. 이미 보낸 기록은 위의 방법으로 삭제합니다. 앱을 지워도 서버의 기록은 남습니다.</p>
<h2>자동 삭제와 백업</h2>
<ul>
<li>마지막 사용 후 12개월이 지나면 계정과 모든 기록이 자동으로 삭제됩니다.</li>
<li>삭제한 기록은 데이터베이스 복구용 기록에 최대 30일 남았다가 자동으로 덮어쓰기됩니다. 그동안에도 서비스에서 조회되지 않습니다.</li>
</ul>
<section lang="en"><h2>In English</h2>
<p>To delete your account and all data, say "delete my data" in the Claude or ChatGPT chat connected to ${orPending(SITE.service)} (tool <code>delete_my_data</code>), then remove the connector. Deletion is immediate; backups roll over within 30 days. Accounts unused for 12 months are deleted automatically. If you cannot use the chat, contact us.</p></section>`),

  "/contact": () => layout("문의", `<h1>문의</h1>
<h2>채팅에서 문의</h2>
<p>${orPending(SITE.service)}를 연결한 채팅에서 "문의 등록해줘"라고 말하면 접수 번호를 받습니다.</p>
<h2>운영자</h2>
<table>
<tr><th>서비스</th><td>${orPending(SITE.service)}</td></tr>
<tr><th>운영</th><td>${orPending(SITE.operator)}</td></tr>
<tr><th>개인정보 보호책임자</th><td>${orPending(SITE.privacyOfficer)}</td></tr>
<tr><th>이메일</th><td>${mail(SITE.email)}</td></tr>
</table>
<p>개인정보 열람·정정·삭제 요청, 계산 결과에 대한 이의 제기도 같은 곳으로 보내 주세요.</p>
<section lang="en"><h2>In English</h2>
<p>Ask "submit an inquiry" in the connected chat, or email us${SITE.email ? ` at ${mail(SITE.email)}` : ""}. Operator: ${orPending(SITE.operator)}.</p></section>`),
};

export const SITE_PATHS = Object.keys(PAGES);

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "public, max-age=300",
};

// -> Response for a public page, or null to let the other routes handle the request.
export function sitePage(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  let path = new URL(request.url).pathname;
  if (path.length > 1 && path.endsWith("/") && !path.endsWith("//")) path = path.slice(0, -1); // /privacy/ -> /privacy
  const render = PAGES[path];
  if (!render) return null;
  return new Response(request.method === "HEAD" ? null : render(), { headers: HEADERS });
}
