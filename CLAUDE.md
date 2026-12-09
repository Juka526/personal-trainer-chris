# personal-trainer-chris

Chat(Claude/ChatGPT)에서 호출하는 개인 트레이너 MCP 서버. Cloudflare Workers + D1 + KV. 사용자는 한국어 설명을 선호한다.

## 구조
- `src/index.js` 진입점. OAuthProvider(요청 origin별 lazy 생성), 공개 페이지(`src/site/`), `/authorize` `/callback` `/oauth/*`, `/ingest/health`, `/ingest/watch-workouts`(+`/ack`), `/mcp`
- `src/mcp/` JSON-RPC 서버(`server.js`, `initialize`의 `instructions`로 프로필 먼저 묻기 안내), 도구(`tools.js`), 매크로 계산(`macros.js`). `get_body_history`는 `days`(≤3650)·`from`/`to`·`all`·`device`·`group`(week/month/year, 기기별 요약) 지원, 응답은 `{from,to,total,devices,rows|groups}`
- `src/mcp/server.js`가 `tools/call`마다 `usage_events`에 도구 이름만 기록(#52, 실패해도 호출은 진행). 최신 체중은 `loadProfile`이 `body_measurements`와 `health_daily` 중 최근 값(같은 날짜면 `body_measurements`)
- 날짜: 식사·`get_today`의 "오늘"은 `seoulDate()`(UTC+9). 식사 기록(`meal_logs`)은 DB 음식이면 서버가 `foods`로 계산, 아니면 웹 값 + `source_url` 필수(#53)
- `src/ui/` MCP Apps 채팅 UI(#62). `index.js`가 `ui://pt-chris/{weight,meal,today,profile,guide,coach}.html` 리소스 레지스트리, `views.js` 화면, `shell.js` 테마 토큰·`ui/*` postMessage 브리지, `logic.js` 순수 함수(서버와 화면이 함께 씀, `shell.js`가 `toString`으로 인라인하므로 import·외부 참조 금지). 화면의 입력 한도는 `validate.js`의 `SET_LIMITS`·`MAX_SET_ENTRIES`·`MAX_EXERCISE_CHARS`·`PROFILE_LIMITS`를 주입한다. `TOOLS`의 `ui` 키가 `tools/list`의 `_meta.ui.resourceUri`가 되고, 그 도구는 `structuredContent`를 텍스트 JSON과 같이 돌려준다(예외: `list_features`는 텍스트가 기능 배열 그대로이고 `structuredContent`는 `{features, guide}`, 가이드 내용은 `src/ui/guide.js`, #80). 외부 요청·SDK 없음. Apple Watch Claude 앱은 UI 렌더가 확인되지 않아 `get_today`·`log_sets`의 `say` 한 줄로 대응
- 코칭(#83, #93): `src/mcp/coaching.js`의 순수 함수 `coachingStatus`가 부하(7일 vs 28일 ACWR)·근력 진행(Epley e1RM, 14일 vs 이전 14일)·회복·체중(주간 변화 %) vs 목표·단백질과 `signals`(코드 + 한국어 한 줄)를 계산한다. `src/mcp/coaches.js`가 목표별 코치(cut 감량·maintain 건강·체력·bulk 근성장, 목표 없으면 maintain + `goal_missing`)의 미션·전용 신호·신호 우선순위·모델용 `brief`를 갖고, 전용 도구 `get_coaching_status`(코치 카드 UI)가 D1에서 데이터를 모아 넘긴다. 루틴을 저장한 사용자는 셀프 트레이너(`self`, #98)가 맡고, 저장된 목표 코치의 경고(체중 속도·변화, 칼로리, 단백질, 근력, 주간 운동 시간)도 함께 준다(2026-12-08 사용자 결정). 근력 정체는 사실만 알리고 증량은 권하지 않는다. 서버는 LLM을 돌리지 않는다. 판단 기준은 테스트(`test/coaching.test.js`, `test/coaches.test.js`)로 고정
- 셀프 트레이너(#98): 사용자 자신의 루틴을 `save_routine`·`get_routine`(feature, `routines` 테이블, 최신이 현재)으로 저장·조회. `src/mcp/routine.js`의 순수 함수 `routineState`가 가장 최근에 맞는 날(종목 절반 이상) 다음 날을 고르고 각 날을 종목별 마지막 기록으로 채운다. `get_today`가 `routine`을 함께 주고 오늘 카드가 날짜 칩·"B 하체 시작"·전부 완료로 이어 가게 한다. 자동 증량은 하지 않는다
- `src/lib/account.js` 활동 기록·계정 삭제(OAuth grant 폐기 포함)·보관 크론. 계정 삭제는 반드시 `deleteUser` 하나로
- `src/mcp/tools.js`의 `TOOLS`가 도구·기능 레지스트리. `expose`(기본 `"tool"`)로 `tools/list` 노출 여부를 정하고, `list_features`/`run_feature`가 파괴적이지 않은 모든 항목을 노출·실행(`test/features.test.js`)
- `src/lib/validate.js` 모든 입력 검증의 단일 출처. 에러 이름은 `invalid_<field>`, `invalid_range`, `date_required`, `no_metrics`, `no_fields`, `invalid_json`, `invalid_arguments`(run_feature). 예외: `resources/read`의 `invalid_uri`·`resource_not_found`는 JSON-RPC 프로토콜 수준 검사라 `server.js`에 있다
- 워치로 운동 보내기(#64): feature `send_workout_to_watch`·`get_watch_workouts`가 `watch_workouts`에 `pending`으로 저장, iOS 앱이 열릴 때 `GET /ingest/watch-workouts`로 받아 로컬 Expo 모듈 `app/modules/pt-watch`(Swift, WorkoutKit)로 예약하고 `POST /ingest/watch-workouts/ack`(`watch_full`은 ack하지 않아 재시도). 취소는 전용 도구 `cancel_watch_workout`(파괴적, 2026-12-05 사용자 결정: 취소만, 수정은 취소 후 다시 보내기): pending·scheduled 모두 canceling → 앱이 GET의 `cancel`로 받아 워치에서 지우고(없으면 확인만) ack `canceled`(ack를 잃은 운동도 지우기 위해 pending도 앱을 거친다). 재연결 필요. 형식 검증은 `validateWatchWorkout`(한도는 `WATCH_RANGES` 하나를 스키마와 공유), 앱 변환은 순수 함수 `app/src/watch.js`. `app/.gitignore`는 `/ios/`·`/android/`(앱 루트 prebuild만)라서 로컬 모듈의 `ios/`는 커밋된다. 지금은 `apple_watch`만, Garmin(Training API)은 #60 승인 후
- `src/auth/` Google OIDC(scope=openid만), 사용자 upsert, 동의 화면
- `src/site/` 공개 페이지(#61): `/`·`/privacy`·`/terms`·`/delete`·`/contact`(정적 HTML, 스크립트·외부 요청 없음). 운영자·보호책임자·이메일·시행일은 `operator.js`(값이 null이면 "지정 예정"으로 보인다). 새 테이블을 만들면 `/privacy`에 무엇을 담는지 적고 `test/site.test.js`의 테이블 목록에 넣어야 테스트가 통과한다. 동의 화면은 [필수] 만 14세·약관 동의와 [필수] 건강정보(민감정보) 동의 두 체크박스이고 `consents`에 `service_terms`·`sensitive_health` 두 행으로 기록한다(`consentAccepted`·`consentRows`, D1 쓰기는 `src/auth/consents.js`의 `recordConsents`). `sensitive_health` 행이 없는 계정은 건강정보를 쓸 수 없다: `/mcp`는 `grantHealthConsent`(새 grant는 props `healthConsent`로 조회 생략) 결과를 `handleMcp`에 넘겨 `HEALTH_FREE_TOOLS`(삭제·문의·기능 목록) 밖의 도구를 재연결 안내로 거절하고, `/ingest/*`는 토큰 조회에 `healthConsentExists`를 넣어 403. 거절은 활동(`touchActive`)으로 치지 않는다. 401로 막지 않는다(refresh가 props를 유지해 반복되고, 삭제까지 막힌다). 앱 링크(`app/src/links.js`)가 이 경로를 연다
- `migrations/` D1 스키마. 변경은 새 번호 파일로 추가, 기존 파일 수정 금지
- `app/` 건강 동기화 Expo 앱(README "건강 동기화 앱"). 플랫폼별 읽기는 `src/health.<platform>.js`, HealthKit 원시 값 변환은 순수 함수 `src/healthkit-map.js`, 헬스 커넥트 권한·운동 합계는 순수 함수 `src/healthconnect-map.js`, 자동 동기화(#114: iOS HealthKit 관찰자 `configureBackgroundTypes` + `expo-background-task`(Android WorkManager 15분 이상 주기, iOS BGTask는 시각을 iOS가 정해 보장 없음), 앱을 열지 않아도 전송, iOS는 밀어 닫으면 다시 열 때까지 멈추고, 재시동 뒤에는 열지 않아도 이어진다(2026-12-09 실기기 확인, #120. 메모리 회수 종료는 미시험))는 모든 경로가 `src/sync-run.js`의 `runSync` 하나를 거치고(한 번에 하나), 실행 여부·한 번에 하나(`createRunner`)·결과 분류는 순수 함수 `src/autosync.js`(모든 트리거가 최근 7일을 다시 보낸다), 진입점은 `background.js`(`index.js`가 먼저 import), 수면일 규칙(18시 이후 끝나면 다음 날)은 `payload.js`의 `sleepDay`, 붙여 넣은 토큰 해석은 순수 함수 `src/token.js`(길이는 서버 `newToken`과 테스트로 대조), 서버로 보낼 본문은 순수 함수 `src/payload.js`(루트 `npm test`가 서버 검증기와 함께 테스트). 서버 주소와 개인정보처리방침·약관·삭제 링크는 `src/links.js` 하나에만 둔다(`ORIGIN`을 다른 파일에 다시 쓰지 않는다, #117). 기록 화면(#125)은 `GET /ingest/workouts`(읽기 전용)를 받아 순수 함수 `src/history.js`(겹친 기록 묶기 #56 규칙, 주간·12주·종목·페이스)로 계산하고 `src/HistoryScreen.js`가 그린다. 운동 중 심박은 동기화 성공 뒤 `src/heart.js`(15초 평균, 운동 시간만)로 `POST /ingest/workout-hr`에 보내고, 서버 순수 함수 `src/lib/heart.js`가 나이 추정 최대 심박 %로 구간을 계산한다(2026-12-09 사용자 결정). 스토어 빌드·제출 절차와 스토어 답안 초안은 `docs/store/`(`eas.json`의 `production` 프로필). 앱 번들은 서버 코드를 import하지 않으므로 `payload.js`의 `LIMITS`는 `validate.js`의 `HEALTH_RANGES`·`WORKOUT_MAX_CHARS`·`WORKOUT_RANGES`·`MAX_WORKOUTS` 복사본이고, 테스트가 둘이 같은지 확인한다

## 원칙
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현. `npm test`는 서버 없이 돈다(530개). D1 쿼리 검증은 `node:sqlite`에 실제 마이그레이션을 적용해서(`test/d1.js`, `test/account.test.js`, `test/profile.test.js`, `test/history.test.js`, `test/sets.test.js`, `test/usage.test.js`, `test/meals.test.js`, `test/watch.test.js`, `test/coaching.test.js`, `test/coaches.test.js`, `test/routine.test.js`, `test/consents.test.js`, `test/workout-feed.test.js`, `test/heart.test.js`)
- 개인정보 최소화: 이메일 저장 안 함, provider+sub만. 토큰은 해시만 저장
- 프로필(`profiles`)은 성별·출생연도·키와 목표 입력(`activity`·`goal`, #53)만. 나이 대신 출생연도, 체중은 `body_measurements`와 `health_daily` 중 최근 값(같은 날짜면 `body_measurements`, #52). `calc_macros`는 빠진 값을 여기서 채운다
- 도구 목록 고정: 새 기능은 기본 `expose: "feature"`로 추가(`list_features`/`run_feature`로만 노출, 재연결 불필요). feature에는 한 줄 `summary`가 필수다. 이 목록이 `initialize`의 instructions와 `run_feature` 설명에 자동으로 실려야 모델이 웹 검색 대신 feature를 쓴다(#35). 파괴적 기능(`destructiveHint:true`)만 전용 도구 `expose: "tool"`로 추가하고 사용자에게 커넥터 재연결이 필요하다고 알린다. 기존 도구는 `feature`로 옮기지 않는다. 예외: `search_food`는 파괴적이지 않지만 전용 도구다(#38). feature로 두니 사용자가 커넥터 이름을 말하지 않으면 모델이 웹 검색을 골랐다. `log_meal`·`get_today`도 같은 이유의 사용자 결정으로 전용 도구다(#53). `get_coaching_status`는 코치 카드 UI 때문에 전용 도구다(#93, MCP Apps 카드는 `tools/list`의 도구에만 붙는다). 자주 쓰는 핵심 조회를 도구로 올리는 것은 사용자 결정 사항이고, 재연결이 필요하다
- 도구 어노테이션은 실제 동작과 일치: 읽기 전용만 readOnlyHint=true, 삭제는 destructiveHint=true
- 여러 세션(탭) 동시 작업: 코드 수정은 세션마다 별도 git worktree·브랜치에서 한다. 한 체크아웃을 여러 세션이 공유하지 않는다(브랜치 전환이 다른 세션 파일을 바꾼다)
- 배포(`wrangler deploy`, 원격 D1 migration)는 PR을 main에 머지한 뒤 최신 main에서만 한다. 브랜치에서 배포하면 다른 세션이 머지한 기능이 운영에서 빠진다(2026-12-02 실제 발생). migration 번호는 머지 직전 main 기준으로 다시 확인
- 모든 쿼리는 로그인한 user_id로 한정. 쓰기 도구는 `mcp:write` 필요
- 의존성 `@cloudflare/workers-oauth-provider`는 1.4.0 기준. 문서는 `node_modules/.../docs/`에 있고 필요한 부분만 읽을 것

## 세션 역할 (herdr 워크스페이스 personal-trainer-chris-app)
- `plan-build` 탭: 조사·기획 → 이슈 작성 → 이슈마다 새 worktree에서 TDD 구현 → PR 생성. 머지·배포는 하지 않는다
  - 큰 이슈(새 테이블·migration, 새 도구, 화면 저장 흐름, 판정 규칙처럼 경계 사례가 많은 것)는 구현 전에 EGM(`egm@egm`, Mac에 사용자 범위 설치, Claude Code 2.1.271 이상이어야 goldfish 격리가 보장된다)으로 스펙을 검토한다. 1-5단계는 그 이슈의 worktree에서 한다(경로는 모두 작업 폴더 기준). 작은 수정은 건너뛴다. PR 리뷰(`fresh-review`)에는 EGM을 넣지 않는다. 근거: 2026-12-05 04:42 UTC 기준 리뷰 52회 중 29회가 REQUEST_CHANGES(PR당 2.3회)였고, 다시 리뷰하게 만든 지적은 주로 구현 전에 거를 수 있던 경계 사례였다(#63 30개 초과·중복 저장, #84 기록 없음 판정)
    1. 스펙을 `docs/specs/<n>.md`에 쓴다. 구현 계획은 `## Detailed Implementation Plan` 제목 하나로만 둔다(`## Implementation Plan`·`## Work Breakdown`·`## Implementation Steps`도 같은 제목으로 쳐서, 둘 이상이면 EGM이 어느 것인지 묻고 멈춘다. 없으면 구현 준비도 단계를 빼자고 제안하며 멈출 수 있다). 스펙에는 URL이나 작업 폴더 밖(`../`) 링크를 넣지 않는다(EGM이 넣을지 묻고 멈춘다). 스펙은 PR에 함께 커밋한다
    2. 이슈를 파일로 저장한다: `mkdir -p .egm/<n> && gh issue view <n> --json number,title,body,comments > .egm/<n>/issue.json && test -s .egm/<n>/issue.json`(리뷰어는 파일만 읽는다. `gh issue view --comments`는 파이프로 보내면 본문 없이 댓글만 나오니 쓰지 않는다. 이슈 URL을 주면 EGM이 페이지 저장을 시도하다 멈출 수 있다)
    3. 플러그인 경로를 정한다: `ls -d ~/.claude/plugins/cache/egm/egm/*/`가 정확히 하나면 그것이 `<egm-root>`다. 둘 이상이거나 없으면 사용자에게 묻는다(EGM 문서가 캐시 버전 추측을 금지한다)
    4. EGM 스킬은 `disable-model-invocation: true`라서 Skill 도구가 거부한다. plan-build가 `<egm-root>/skills/egm-review/SKILL.md`를 읽고 같은 대화에서 그대로 따른다(EGM `docs/claude.md`가 하위 스킬에 쓰라는 방식). `${CLAUDE_PLUGIN_ROOT}`는 `<egm-root>`로 바꿔 읽는다. 입력: `TargetFile=docs/specs/<n>.md`, `GoldfishContext=[.egm/<n>/issue.json, 바꿀 소스 파일 경로]`, `Step=uninterrupted`, 그리고 `EGM artifact directory: .egm/<n>/` 줄을 단독 줄로 둔다. 서브에이전트(특히 `egm-synthesizer`)에 주는 task에도 이 줄을 그대로 넣는다(사용자가 직접 돌릴 때는 슬래시 명령 `/egm:egm-review`에 같은 값과 이 줄을 적는다)
    5. `.egm/<n>/consolidated_review_report.md`의 🔴·🟡 지적은 스펙에 반영하거나 이슈에 이유를 남긴 뒤 TDD 테스트 목록으로 옮긴다. `.egm/`는 커밋하지 않는다
- `review-merge` 탭(main 체크아웃): 리뷰 요청마다 `fresh-review` 스킬(`.claude/skills/fresh-review/run.sh <pr>`)로 **새 탭·새 Claude 리뷰어**를 띄운다. 리뷰어가 PR에 남긴 `VERDICT`가 현재 head SHA의 APPROVE일 때만 `gh pr merge <n> --squash --match-head-commit <run.sh가 출력한 SHA>`로 머지 → 최신 main에서 배포(migration이 있으면 원격 적용 먼저) → 실서버 확인. 이 탭은 같은 대화에서 계속 리뷰하면 판단이 관대해지므로 직접 리뷰하지 않고, 코드도 고치지 않는다
- 리뷰어(`review-<pr>-<sha7>` 탭, 1회용): PR head의 detached worktree에서 읽기 전용으로 리뷰하고, 판정 코멘트 1개를 남긴 뒤 스크립트가 탭과 worktree를 지운다. 재리뷰도 매번 새 리뷰어가 한다
- 주고받기
  - PR을 만들거나 고치면 plan-build가 review-merge에 SendMessage로 PR 번호를 알린다
  - 수정 요청은 1회용 리뷰어가 남긴 VERDICT 코멘트다. review-merge가 그 URL을 SendMessage로 알리면, plan-build는 `gh pr view <n> --comments`로 읽고 그 PR의 worktree에서 고쳐 push한다. 그러면 새 head로 새 리뷰어가 뜬다
  - 머지·배포가 끝나면 review-merge가 알린다. plan-build는 다음 작업을 최신 `origin/main`에서 새 worktree로 시작한다
  - 세션 이름은 탭 이름과 다르다. `ListAgents`로 확인한다. 상대 탭 화면은 `herdr agent read <pane>`로 읽을 수 있다(읽기만)

## 미검증 (확인 전까지 가정하지 말 것)
- Claude 무료 계정에서 커넥터 연결 및 도구 호출
- Apple Shortcut이 카카오톡 열기 트리거로 매일 자동 실행되는지(#18)

## 다음 할 일
작업은 GitHub 이슈(`gh issue view <번호>`)가 기준이다. 이슈 본문의 "결정 필요"는 구현 전에 사용자에게 확인할 것.
1. #1 M2 검증: Claude 커넥터 연결·도구 4개 호출·무료 계정 지원 여부
2. #2 M3: `link_health`·`get_health_history` 구현·배포 완료. 실기기 단축어(최근 30일 걸음·체중 일괄 전송) 수동 실행 → D1 저장 확인. 트리거는 카카오톡 열기(iOS 잠금 중 Health 보호로 알려져 시각 트리거는 시험 안 함). 남은 것(사용자): Claude 채팅에서 `get_health_history` 조회 확인, 다음 날 자동 실행 1회 확인 → 그러면 #2 종료(매일 실행 측정은 #18), 단축어에 수면(`sleep_hours`) 추가(서버는 이미 지원)
3. #3 M3: 12개월 비활성 계정 자동 삭제(크론) + `delete_my_data` grant 폐기 완료. 남은 것: 배포 후 `wrangler tail`에서 크론 로그 확인
4. #4 M4: 운동·식단 플랜 저장·조회(`save_plan`·`get_current_plan`, feature) 완료. #30 근력 세트 기록(`log_sets`·`get_set_history`, feature, workouts와 자동 매칭 없이 날짜로만 함께 봄). #42 `delete_sets`(전용 도구, 날짜+종목 정확히 일치, 고칠 때는 지우고 다시 기록)
5. #5 M4: 한국 음식 영양 DB + `search_food`(#38부터 전용 도구) 구현. 데이터는 `scripts/load-foods.mjs`로 원격 D1에 적재(README "음식 영양 DB"). 남은 것: 새 채팅에서 "김치찌개 1인분 칼로리"로 호출 확인(사용자)
6. #11 프로필(`set_profile`·`get_profile`, `calc_macros` 자동 채움) 구현·배포 완료. 남은 것: 커넥터 재연결 후 새 채팅에서 먼저 묻는지 확인(사용자)
7. #15 `get_body_history` 범위·기기·기간 요약 확장 완료.
8. #12 `submit_inquiry`(문의 → D1 `inquiries`) 완료. 남은 것: 커넥터 재연결 후 "문의 등록해줘"로 접수 번호 확인(사용자). 운영자 조회는 README "문의 (운영자)"
9. #24 도구 목록 고정(`list_features`·`run_feature`, `expose`) 완료. 남은 것: 마지막 1회 커넥터 재연결 후 새 채팅에서 "쓸 수 있는 기능 목록 보여줘"로 `list_features` 호출 확인(사용자)
10. #10 M5(상위): 건강 데이터 자동 수집. 2026-12-03 사용자 결정으로 #18 결과를 기다리지 않고 앱을 시작했다. #45 Android 수동 동기화(머지, 갤럭시 확인 대기) → #19 iOS 수동 동기화(Apple Developer 가입 후 EAS 빌드) → #114 자동 동기화(iOS 백그라운드 #20 일부 + Android #105, PR #115, 실기기 확인 대기) → #20 백필 → #21 요약 카드·TestFlight. #22는 스토어 출시만 남았고 보류다. #18 측정은 계속한다

배포는 완료(2026-12-02): `https://personal-trainer-chris.capomatic.workers.dev`. wrangler는 `./node_modules/.bin/wrangler`로 실행(`npx wrangler`는 RTK 훅이 깨뜨림).
