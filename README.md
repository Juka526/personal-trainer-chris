# personal-trainer-chris (M1)

Cloudflare Workers + D1 + KV. M1 범위: D1 스키마, `/ingest/health`, Google 로그인(OAuth) 뼈대. MCP 도구 4개는 M2에서 추가.

## 구조
- `src/index.js` 진입점 (OAuthProvider, `/authorize` `/callback` `/oauth/*` `/ingest/health`, `/ingest/watch-workouts`(+`/ack`, #64), `/mcp`)
- `src/lib/validate.js` 입력 검증 (건강 수신 + 체성분)
- `src/ingest.js` 토큰(해시) 인증 → 검증 → D1 저장
- `src/lib/account.js` 활동 기록(`last_active_at`, 하루 1회), 계정 삭제(`delete_my_data`·크론 공용, OAuth grant 폐기 포함), 보관 크론
- `src/auth/` Google OIDC(`scope=openid`만, 이메일 미저장), 사용자 upsert, 동의 화면
- `migrations/0001_init.sql` users, ingest_tokens, consents, health_daily, body_measurements
- `migrations/0002_last_active.sql` `users.last_active_at` (기존 행은 `created_at`으로 채움)
- `migrations/0003_profiles.sql` `profiles` (성별·출생연도·키. 나이는 저장하지 않고 `올해 - birth_year`로 계산, 체중은 `body_measurements`와 `health_daily` 중 최근 값, #52)
- `migrations/0004_inquiries.sql` `inquiries` (`submit_inquiry`로 받은 문의)
- `migrations/0009_usage_events.sql` `usage_events` (도구 호출마다 이름·시각만, #52. 아래 "사용 통계")
- `migrations/0010_meals.sql` `meal_logs`, `profiles.activity`·`goal` (#53)

## 프로필
- `set_profile`(`mcp:write`): `sex`·`birth_year`·`height_cm`·`activity`·`goal` 중 들어온 필드만 upsert. `activity`·`goal`은 하루 목표의 기본값이다(#53). `get_profile`(`mcp:read`): 저장 값, 나이, 최신 체중·날짜·출처(`weight_source`), 빈 필드 `missing`.
- 최신 체중(#52): 채팅 기록(`body_measurements`)과 건강 동기화(`health_daily`, 단축어·앱. 날짜는 `weight_date`가 있으면 그 값) 중 날짜가 더 최근인 값. 같은 날짜면 사용자가 채팅에서 확인한 `body_measurements`가 우선이다. `weight_source`는 `body_measurement` | `health_sync`.
- 처음 대화에서 묻기: `initialize` 응답의 `instructions`(feature 목록도 함께 실림, 아래 "기능 추가와 도구 목록")와 `get_profile`·`calc_macros` 설명이 모델에게 "`get_profile` 호출 → 빈 값은 물어서 `set_profile`"을 안내한다.
- `calc_macros`: 모든 입력이 선택이다(#53부터 `activity`·`goal`도 저장값으로 채움). 빠진 값은 프로필·최신 체중으로 채우고(`used`에 출처 표시, 체중은 `health_sync 2026-12-03`처럼), 명시 값이 우선, 그래도 없으면 `missing_<field>` 에러.

## 체성분 기록 조회 (`get_body_history`)
- 범위: `days`(1~3650, 기본 30) 또는 `from`/`to`(`YYYY-MM-DD`, 경계 포함, `days`보다 우선) 또는 `all: true`. `from > to`는 `invalid_range`.
- `device`: 그 기기(앱) 기록만. `group`: `none`(기본, 원시 행 `rows`) | `week`(월요일 날짜) | `month` | `year` → `groups`에 기간·기기별 `count`, 체중 `avg/min/max`, `first`/`last`, 값이 있을 때만 체지방·근육량 평균. 기기는 섞지 않는다.
- 응답 메타: 적용된 `from`/`to`, `total`, `devices`(기기별 건수). `group=none`에서 1000행 초과면 `too_many_rows`.

## 기능 추가와 도구 목록 (`list_features`·`run_feature`)
- claude.ai는 `tools/list`를 캐시하므로 도구가 늘면 커넥터를 다시 연결해야 한다. 그래서 도구 목록은 고정하고, 새 기능은 레지스트리(`TOOLS`) 항목에 `expose: "feature"`로 추가한다. `tools/list`·직접 호출에는 안 나오고 `list_features`로 보이며 `run_feature`로 실행된다. 재연결 불필요.
- `run_feature`(`mcp:read`)는 대상 기능의 scope를 다시 검사한다(`mcp:read` 토큰으로 쓰기 기능 → `insufficient_scope`). 에러: `unknown_feature`, `destructive_feature_requires_dedicated_tool`, `invalid_arguments`, 그 밖에는 대상 기능의 에러 그대로.
- 파괴적 기능(`destructiveHint: true`)은 반드시 전용 도구(`expose: "tool"`, 기본값)이고 `run_feature`로는 실행되지 않는다(테스트로 강제). 이것을 새로 추가할 때만 재연결이 필요하다.
- 기존 도구는 모두 `tools/list`에 그대로 있고, 파괴적이지 않으면 `run_feature`로도 실행된다.
- 모델이 feature를 알게 하는 경로(#35): 웹 검색이 있는 모델은 `list_features`를 스스로 부르지 않는다. 그래서 feature마다 한 줄 `summary`가 필수이고, `featureCatalog()`가 `- 이름(인자, 선택?) [needs mcp:write]: summary` 목록을 만든다. 이 목록은 "웹 검색보다 우선"하라는 문장(`FEATURE_PREFER`)과 함께 `initialize`의 `instructions`(세션마다 전달됨, 주 경로)와 `run_feature` 설명(캐시되므로 재연결 뒤 반영)에 실린다. 도구 이름과 개수는 `test/features.test.js`가 정확히 고정한다.

## 데이터 보관
- **마지막 사용 후 12개월이 지나면 계정과 모든 기록이 자동 삭제된다.** 동의 화면에도 같은 문구가 있다(`TERMS_VERSION` `2026-12-10-heart-rate`(#125에서 운동 중 심박수 추가): 만 14세·약관 동의와 건강정보 동의를 따로 체크하고, 건강정보 체크박스 위에 목적·항목·보유 기간·거부권을 적는다. `consents`에 `service_terms`·`sensitive_health` 두 행으로 기록하며 같은 버전은 다시 쌓지 않는다). `sensitive_health` 행이 없는 계정(이전 동의 화면으로 가입)은 grant와 토큰을 그대로 두고, `/mcp`의 건강 도구가 재연결 안내(`health_consent_required`)를 도구 오류로 돌려주며(`delete_my_data`·`submit_inquiry`·`list_features`는 열려 있다), 앱 경로(`/ingest/*`)는 403 `health_consent_required`를 돌려준다. 거절된 요청은 활동으로 치지 않아 12개월 자동 삭제 대상이 된다. 앱 자동 동기화는 이 403에서 멈추고(`no_consent`) 재연결을 안내한다. 프로필(성별·출생연도·키), 보낸 문의 내용, 기능 사용 기록도 저장 항목에 적혀 있다.
- "사용" = 인증된 `/mcp` 호출, 유효한 앱 토큰으로 들어온 `/ingest/*` 요청(`/ingest/health` 수신, 앱이 워치 운동을 가져가거나 결과를 알리는 `/ingest/watch-workouts`·`/ack`, 앱 기록 화면의 `/ingest/workouts`, 운동 중 심박을 보내거나 그래프를 받는 `/ingest/workout-hr`).
- 크론 `0 18 * * *`(매일 03:00 KST): 비활성 계정 삭제(한 번에 최대 20명), 폐기 후 30일 지난 ingest 토큰 삭제, OAuth KV `purgeExpiredData`(커서는 KV `cron:purge_cursor`).
- `delete_my_data`는 D1 행과 함께 사용자의 OAuth grant·토큰을 모두 폐기한다. 이후 기존 access 토큰은 401.

## 문의 (운영자)
사용자가 Claude 채팅에서 "문의 등록해줘"라고 하면 `submit_inquiry`가 D1 `inquiries`에 바로 저장한다(사용자당 24시간 10건, 넘으면 `rate_limited`). 계정 삭제 시 함께 지워진다. 조회:
```
./node_modules/.bin/wrangler d1 execute DB --remote --command "SELECT id, category, status, created_at, message FROM inquiries WHERE status='open' ORDER BY created_at"
```
처리 후 닫기: `... --command "UPDATE inquiries SET status='closed' WHERE id=<번호>"`. 사용자 식별값(`user_id`)은 조회하지 않는다.

## 식사 기록과 오늘 요약 (`log_meal`·`get_meal_log`·`get_today`, #53)
- `log_meal`(전용 도구, `mcp:write`): 한 끼의 음식 1~20개를 저장한다. 날짜는 한국 날짜(UTC+9) 기준이고 기본값은 오늘이며 미래는 받지 않는다.
  - DB 음식: `search_food` 결과의 `food_code`(#53부터 응답에 포함)와 먹은 양(g/ml)을 받는다. 서버가 `foods`의 100 g(ml)당 값으로 계산하고, 모델이 보낸 숫자는 무시한다. 단위가 음식과 다르면 `invalid_unit`, 없는 코드면 `invalid_food_code`이고 아무것도 저장하지 않는다.
  - DB에 없는 음식: 모델이 웹에서 찾은 값(먹은 양 기준 `kcal`, 선택 `protein_g`·`carbs_g`·`fat_g`)과 출처 `source_url`(https 필수)을 받는다. 서버는 URL 형식만 확인한다. 2026-12-04 사용자 결정으로 모델 추정값은 받지 않는다.
  - 응답: 저장한 항목(출처 포함), 끼니·하루 합계, 저장된 목표(`calc_macros`와 같은 계산) 대비 남은 양. 목표 입력이 없으면 `missing_target`. 24시간에 200행까지.
- `get_meal_log`(feature, 읽기 전용): 최근 N일(기본 7, 최대 90) 또는 `from`/`to`의 날짜별 합계와 항목을 돌려준다.
- `get_today`(전용 도구, 읽기 전용): 오늘 날짜, 현재 플랜, 오늘 식사 합계와 남은 양, 오늘 걸음, 최신 체중과 최근 7일 체중(같은 날짜는 채팅 기록 우선)·변화량, 마지막 운동, 마지막 세트 기록. 플랜이 자유 텍스트라 오늘 할 A/B/C는 모델이 정한다.
- 두 전용 도구가 늘어서 커넥터를 한 번 다시 연결해야 한다. `initialize` instructions에 "한국 음식 칼로리는 `search_food`, 먹은 것은 `log_meal`, 오늘 할 일은 `get_today`"를 넣었다.
- 잘못 기록한 식사를 지우는 도구는 아직 없다.

## 사용 통계 (운영자, #52)
`tools/call` 한 번마다 D1 `usage_events`에 도구 이름과 시각만 1행 남긴다(인자·결과·건강 수치는 남기지 않음). `run_feature`는 실행한 feature 이름으로 남고, 거부된 이름(파괴적 기능, gateway, 없는 이름)은 `run_feature`로 남는다. 성공·실패 모두 남고, 알 수 없는 도구 이름은 남기지 않는다. 기록이 실패해도 도구 호출은 그대로 진행된다. 계정 삭제 시 함께 지워진다. 조회(사용자 식별값은 세기만 하고 보지 않는다):
```
# 주간 활성 사용자(최근 8주, 월요일 시작 UTC)
./node_modules/.bin/wrangler d1 execute DB --remote --command "SELECT date(created_at, '-6 days', 'weekday 1') AS week, COUNT(DISTINCT user_id) AS wau FROM usage_events WHERE created_at >= date('now', '-6 days', 'weekday 1', '-49 days') GROUP BY week ORDER BY week"
# 최근 7일 도구별 호출 수와 사용자 수
./node_modules/.bin/wrangler d1 execute DB --remote --command "SELECT tool_name, COUNT(*) AS calls, COUNT(DISTINCT user_id) AS users FROM usage_events WHERE created_at >= date('now', '-7 days') GROUP BY tool_name ORDER BY calls DESC"
```

## 근력 운동 세트 기록 (`log_sets`·`get_set_history`·`delete_sets`, #30·#42)
- 채팅에서 "오늘 벤치 60kg 10회 3세트"라고 하면 `log_sets`(feature, `mcp:write`)가 D1 `strength_sets`에 저장한다. 한 행은 한 종목을 같은 무게·횟수로 `sets`번 한 것이다. `weight_kg` 0은 맨몸이다. 한 번에 1~30개 항목을 받고, 하나라도 잘못되면 아무것도 저장하지 않는다. 24시간에 300행까지 저장할 수 있다. 날짜는 UTC 기준 내일까지만 받는다(미래 연도 오기입 방지). 종목명에 제어 문자는 넣을 수 없다.
- `delete_sets`(전용 도구, 파괴적, `mcp:write`, #42): 한 날짜의 한 종목 기록을 모두 지운다. 종목명은 정확히 같아야 하고(부분 일치 아님), 지운 게 없으면 `not_found`다. 고칠 때는 지운 뒤 `log_sets`로 다시 기록한다. 도구가 늘어서 커넥터를 한 번 다시 연결해야 한다.
- `get_set_history`(feature, 읽기 전용): 오늘을 포함한 최근 N일(UTC 날짜 기준, 기본 30, 최대 365)의 기록을 오래된 순으로 돌려주고 `volume_kg`(무게×횟수×세트)를 함께 준다. `exercise`는 이름 일부로 거르고 `%`·`_`는 문자 그대로 찾는다. 1000행을 넘으면 `too_many_rows`다.
- 워치나 건강 앱의 운동 기록(`workouts`, #16)과는 자동으로 매칭하지 않는다. 같은 날짜면 모델이 함께 보여 준다. 계정을 삭제하면 같이 지워진다.

## 채팅 안 UI 카드 (MCP Apps, #62)
- `get_body_history`·`log_meal`·`get_today`·`get_profile`·`list_features`·`get_coaching_status`가 `tools/list`의 `_meta.ui.resourceUri`로 카드(`ui://pt-chris/{weight,meal,today,profile,guide,coach}.html`)를 가리킨다. 호스트는 `resources/read`로 HTML을 받아 채팅 안에 그린다. 스펙상 지원: Claude 웹·데스크톱·모바일, ChatGPT(실기기 미확인). UI를 못 그리는 클라이언트는 기존 텍스트 응답을 그대로 쓴다
- 기존 도구는 `_meta`만 붙었지만 `get_coaching_status`(#93)는 새 전용 도구라, 배포 후 커넥터를 다시 연결해야 카드와 도구가 보인다
- 운동 카드(`get_today`)는 세트 표로 기록하고, 저장할 때 `run_feature log_sets`를 부른다. 날짜는 저장 순간의 한국 날짜, 30줄이 넘으면 나눠 보낸다
- 프로필 카드(`get_profile`, #73)는 저장된 값을 요약으로 보이고 빈 항목만 입력칸으로 연다. 저장은 `set_profile`(체중이 없으면 `log_body_measurement`)을 부른 뒤 `get_profile`을 다시 불러 하루 목표(`target`, `calc_macros`와 같은 계산)를 보여 준다
- 대화 첫 호출은 `get_profile`이라 프로필 카드가 먼저 뜨고, 다 채운 프로필은 한 줄로 접힌다(#78)
- 코치 카드(`get_coaching_status`, #93)는 목표별 코치·훈련 부하 막대·우선순위 신호·근력 변화 상위 4종목을 보여 주고, "이번 주 계획 묻기"가 `ui/message`로 코치에게 계획을 묻는다(셀프 트레이너는 "다음 차례 묻기"로 루틴의 다음 날과 지난 기록을 묻는다). 새 전용 도구라 배포 후 커넥터를 한 번 다시 연결해야 한다
- 셀프 트레이너(#98): `save_routine`으로 자기 루틴(분할·종목·세트)을 저장하면 오늘 카드(`get_today`)의 요약 화면에 날짜 칩이 생기고, 다음 차례가 골라진 채 "B 하체 시작"이 된다. 각 종목은 마지막으로 한 무게·횟수로 채우고(처음 하는 종목은 루틴 값), 운동 화면의 "전부 완료"로 세트를 한 번에 체크한다. 무게를 자동으로 올리지 않는다. feature라 재연결은 필요 없다. 루틴이 있으면 `get_coaching_status`는 셀프 트레이너가 기본이다. 셀프 트레이너는 루틴을 바꾸자고 하지 않지만, 저장된 목표(감량·유지·증량) 코치의 경고는 함께 준다
- 가이드 카드(`list_features`, #80)는 기능을 섹션별로 보여 주고, "써보기"가 MCP Apps `ui/message`(content는 `ContentBlock[]`)로 예시 문장을 채팅에 보낸다. 쓰기 도구의 예시는 값 없는 질문이고(누르기만 해도 가짜 기록이 남지 않게), `link_health`는 버튼 없이 설명만 둔다. 호스트가 거절하면 그 문장을 직접 입력하라고 보여 준다. 새 기능을 추가하면 `src/ui/guide.js`에도 넣어야 테스트가 통과한다
- Apple Watch Claude 앱은 카드 렌더가 확인되지 않아 `get_today`·`log_sets`의 `say` 한 줄로 음성 응답한다

## 음식 영양 DB (`search_food`)
- `search_food`는 전용 도구다(`tools/list`에 있음, #38). 처음에는 feature였는데, Claude가 도구 목록의 이름과 설명을 보고 웹 검색을 골라서 바꿨다. 이 변경을 반영하려면 커넥터를 한 번 다시 연결해야 한다. `run_feature`로도 계속 실행된다.
- 출처: 식품의약품안전처 「전국통합식품영양성분정보(음식)표준데이터」, 공공데이터포털 https://www.data.go.kr/data/15100070/standard.do
  - 이용 조건(2026-12-02 확인): 포털 DCAT 메타데이터(`/biz/dcat/metadata/15100070.do`)에서 `dct:rights` "이용허락범위 제한 없음"은 이 데이터의 Open API(DataService) 항목에만 적혀 있다. 우리가 쓰는 파일 데이터셋 항목에는 이용허락 표기가 없고 포털 이용정책 링크만 있다. 같은 기관의 「식품의약품안전처_식품영양성분DB정보」(15127578)도 "제한 없음"이다. 도구 출력에는 출처(`dataset`, 행별 `source`·`source_version`)를 넣는다.
  - 값은 원본 표기대로 100 g 또는 100 ml당이다. 1회 제공량은 `식품중량`이다(단위는 항상 기준량과 같다). '재료량 기반 산출' 항목(급식 전체와 외식 일부, 5,818건)은 밥처럼 고체 음식도 원본이 100 ml로 표기한다. 그래서 `search_food`는 분석값을 먼저 보여 주고, description에서 산출값은 근사치로 안내한다.
  - `scripts/load-foods.mjs`는 숫자가 아닌 값("미량" 등)을 NULL로 넣고, 에너지가 숫자가 아닌 행은 제외한다. SQL에 NaN이 들어가 DELETE 이후 적재가 중간에 끊기는 일을 막기 위해서다.
- 원본 파일은 커밋하지 않는다. 적재·갱신은 아래 명령으로 하고, 매번 전체를 지우고 다시 넣는다(`migrations/0007_foods.sql` 적용 후).
```
node scripts/load-foods.mjs > /tmp/foods.sql   # 포털의 CSV 다운로드와 같은 JSON을 받아 SQL로 변환
./node_modules/.bin/wrangler d1 execute DB --remote --file /tmp/foods.sql
./node_modules/.bin/wrangler d1 execute DB --remote --command "SELECT COUNT(*), MAX(source_version) FROM foods"
```
- 적재 기록: 2026-12-02 원격 적재, 기준일 2026-11-25, 19,669건(PR #32 배포 시 확인).

## 건강 동기화 앱 (`app/`, #45·#19)
- Expo(React Native) 앱이다. 걸음·수면·체중·운동 기록을 기기에서 읽어 `/ingest/health`로 보낸다. 버튼("지금 동기화")과 자동 동기화(#114)가 모두 최근 7일을 보낸다. 자동 동기화는 버튼 동기화가 한 번 성공하면 켜지고, 앱을 열지 않아도 iOS는 HealthKit 변경 때(관찰자, 걸음은 최대 1시간 간격)와 주기 작업으로, Android는 15분 이상 간격의 주기 작업으로 보낸다. iOS는 앱 전환기에서 밀어 닫으면 다음에 앱을 열 때까지 멈춘다(iOS 규칙). iPhone을 재시동한 뒤에는 앱을 열지 않아도 이어진다(2026-12-09 실기기 확인, #120. Expo SDK 58의 scene 시작 문제 expo/expo#52878은 생기지 않았다. 메모리 회수로 종료된 경우는 시험하지 않았다). iPhone이 잠겨 있으면 건강 데이터를 읽을 수 없어 잠금 해제 뒤 다음 변경 때 보낸다. 앱 화면에 상태 줄(켜짐·멈춤·꺼짐, 마지막 성공 시각)이 있고, "이 기기에서 토큰 지우기"가 자동 동기화도 끈다. 알려진 한계: 같은 토큰을 쓰는 폰 두 대가 모두 걸음·수면을 기록하면 `health_daily`는 마지막에 보낸 값이 이겨서 두 폰이 번갈아 덮는다(전에는 버튼을 누를 때만이었지만 이제 자동으로 반복된다). iPhone에서 앱을 지웠다 다시 설치하면 Keychain의 토큰과 기록은 남고 HealthKit 권한은 초기화되는데, 자동 실행은 권한을 묻지 않으므로 "지금 동기화"를 한 번 눌러야 한다. 설계는 `docs/specs/114.md`. 기간 선택 백필은 #20.
- Android는 헬스 커넥트(`react-native-health-connect`)에서 읽는다(`app/src/health.android.js`). 삼성헬스 기록은 삼성헬스 → 설정 → 헬스 커넥트 동기화를 켜야 넘어온다. iOS는 HealthKit(`@kingstinct/react-native-healthkit`)에서 읽는다(`app/src/health.ios.js`, #19). 날 값 변환은 순수 함수 `app/src/healthkit-map.js`가 한다. 걸음은 HealthKit의 일별 통계(아이폰과 워치를 한 번만 셈)로 읽고, 수면은 '수면일' 기준으로 센다(아래). 수면일마다 워치의 단계(코어, 깊은 수면, REM)를 우선 쓰고, 없으면 한 덩어리 '잠듦', 그것도 없으면 iPhone만 쓸 때 기록되는 '침대에 있음' 시간을 쓴다. '깸'은 세지 않는다. 알려진 한계: 워치가 밤 중간에 꺼지면 그 뒤 시간은 다른 앱이 기록했어도 세지 않는다. 운동 종류 이름은 `payload.js`의 `workoutType()`이 플랫폼 공통 snake_case로 바꾼다(예: iOS `traditionalStrengthTraining`과 Android `STRENGTH_TRAINING`은 둘 다 `strength_training`). 이름이 다른 주요 종목(근력, 자전거, 수영, 러닝머신, 기타)만 묶었고, 그 밖의 종목은 플랫폼 이름을 snake_case로만 바꾼다. iOS에서는 거절한 권한을 알 수 없어서, 거절한 항목은 빈 값으로 온다.
- 걸음은 헬스 커넥트 집계(`aggregateGroupByPeriod`)로 읽는다. 폰과 워치가 같은 걸음을 함께 기록해도 한 번만 센다.
- 서버로 보낼 본문은 `app/src/payload.js`(순수 함수)가 만든다. 서버 검증 범위를 벗어난 값은 빼고 보낸다. 그래야 값 하나 때문에 동기화 전체가 거절되지 않는다. `test/app-payload.test.js`는 그 결과가 서버의 `validateIngest`를 통과하는지 확인한다.
- 토큰은 채팅에서 `link_health`로 받아 붙여 넣는다. 앱은 붙여 넣은 내용에서 토큰(hex 48자 덩어리)만 찾아 저장한다(`app/src/token.js`). 카카오톡으로 옮긴 토큰이 401이 난 일 때문에 넣었다. 다음이 섞여 있어도 된다: `Bearer `, JSON 따옴표, 앞뒤의 다른 줄이나 단어, 보이지 않는 서식 문자. 토큰 중간에 줄바꿈이 들어간 경우는 이어 붙이지 않는다. 옆의 글자와 구별할 수 없어서 틀린 토큰을 저장하게 되기 때문이다. 이때는 한 줄로 붙여 넣으라고 안내한다. 토큰이 없으면 형식 오류를, 서로 다른 토큰이 둘 이상이면 하나만 붙여 넣으라는 안내를 보여 주고 저장하지 않는다. 예전 빌드가 저장한 값도 앱을 열 때 한 번 정리한다. `expo-secure-store`에만 저장한다. 전체 토큰은 화면이나 로그에 다시 보이지 않고, 화면에는 글자 수와 앞뒤 4글자만 보인다. "이 기기에서 토큰 지우기"는 기기에서만 지운다. 서버 토큰을 끊는 방법은 `link_health`로 새 토큰을 받는 것이다(이전 토큰이 폐기됨). `link_health` 응답의 `instructions` 필드가 모델에게 고르는 법을 알려 준다. Android면 `app_steps`(앱 버튼 이름 그대로), iPhone이면 `shortcut_steps`와 endpoint·method·headers를 준다(iPhone 앱은 #21 전까지 미배포). 단축어 트리거는 앱 열기다. 도구 설명이 아니라 응답에 넣은 이유는, 클라이언트가 예전 도구 목록을 들고 있을 수 있어서다. 계정당 토큰은 하나라서 새로 받으면 모든 기기에 같은 토큰을 넣어야 한다(`devices_note`, #47).
- 수면일: 수면 기록은 끝난 시각의 날짜에 들어간다. 단, 18시 이후에 끝난 기록은 다음 날로 센다(그날 밤으로 봄). 그래서 자정 전 단계나 한밤중에 오래 깬 밤도 깬 날짜 하나에 들어가고, 오후 낮잠은 그날에 들어간다. 18시 이후 저녁잠은 다음 날 수면에 더해진다. 두 앱이 같은 밤을 기록해 시간이 겹치면 겹친 구간을 한 번만 센다. 동기화 창 첫날 이전의 수면일과 걸음은 보내지 않는다. 일부만 읽힌 날이 서버의 온전한 값을 덮어쓰지 않게 하기 위해서다. 운동은 요청 하나에 최근 100개까지 보낸다. 운동의 거리(`distance_km`)와 칼로리(`energy_kcal`)도 보낸다. iOS는 HealthKit 운동 합계(`totalDistance` 미터, `totalEnergyBurned` kcal)에서 읽고, 단위가 다르거나 서버 범위를 벗어난 값은 그 필드만 빼고 운동은 보낸다. 같은 운동을 다시 동기화하면 비어 있던 값이 채워지고, 이번에 값이 빠진 재전송은 저장된 값을 지우지 않는다(서버 `COALESCE`, #91). Android는 운동 시간 범위로 헬스 커넥트를 집계한다(#55). 거리는 `Distance`, 칼로리는 iOS와 같게 활동 칼로리(`ActiveCaloriesBurned`)를 먼저 쓰고 없을 때만 `TotalCaloriesBurned`를 쓴다. 어떤 앱도 쓰지 않은 집계값(헬스 커넥트가 기초대사로 추정한 값 등)과 거리 0은 보내지 않는다. 활동 칼로리 집계가 실패(오류)하면 총 칼로리로 대신하지 않고 칼로리를 보내지 않는다. 저장된 활동 칼로리를 기초대사가 포함된 값으로 덮지 않기 위해서다. 권한은 타입마다 한 번만 묻고, 나중 빌드에서 추가된 타입(거리·칼로리, 자동 동기화용 백그라운드 읽기 `BackgroundAccessPermission`)은 기존 사용자에게도 한 번 묻는다. 백그라운드 읽기를 거절하면 버튼 동기화는 되고 자동 동기화만 "멈춤"으로 보인다. 데이터 읽기 권한이 하나도 없으면(백그라운드 권한만 남은 경우 포함) 다음 동기화 때 다시 묻는다(`app/src/healthconnect-map.js`). 알려진 한계: 세션 시간 범위로 집계하므로 근력 운동 중 폰이 기록한 걸음 거리가 그 운동의 거리로 붙을 수 있다.
- 알려진 한계: 같은 운동을 두 앱이 함께 기록하면(예: 삼성헬스와 Strava) 레코드 id가 달라서 두 행으로 저장된다.
- iOS 빌드: Apple Developer Program(유료)이 필요하다(#19 결정). 처음 한 번 `cd app && npx eas-cli device:create`로 iPhone을 등록한다. 그다음 `npx eas-cli build -p ios --profile preview`를 실행하고 링크를 iPhone에서 열어 설치한다. iOS 16 이상은 설정 → 개인정보 보호 및 보안 → 개발자 모드를 켜야 실행된다.
- 기록 화면(#125): 토큰을 저장하면 앱 위쪽에 `동기화 | 기록` 전환이 생긴다. 기록은 `GET /ingest/workouts?days=N`(ingest 토큰, 1..84일, 기본 84)으로 서버에 이미 동기화된 운동(최대 500개)과 채팅에서 기록한 근력 세트를 받아, 이번 주 vs 지난주(월요일 시작, 기기 로컬 날짜), 최근 12주 운동 시간, 이번 달 종목 비율, 달리기 페이스(최근 4주 vs 그 전 8주), 최근 운동 30개와 상세(같은 날 세트 포함)를 보여 준다. 출처 앱이 다르고 겹친 시간이 짧은 쪽의 50% 이상인 기록은 #56 규칙으로 한 번만 센다. 계산은 순수 함수 `app/src/history.js`, 화면은 `app/src/HistoryScreen.js`. 디스크에 캐시하지 않는다. 운동 중 심박(2단계): 동기화가 성공하면 같은 실행에서 최근 7일 운동의 시간 범위 안 심박만 읽어 15초 평균으로 `POST /ingest/workout-hr`에 보낸다(`app/src/heart.js`, 서버 `workout_heart_rate`). 기록 화면은 운동별 평균·최고 심박, 심박 그래프(`GET /ingest/workout-hr?id=`), 심박 구간(최대 심박 = 208 - 0.7 × 나이, 50·60·70·80·90%, 출생연도가 없으면 구간 없음)과 이번 주 구간 시간을 보여 준다. 설계는 `docs/specs/125.md`.
- 워치로 운동 보내기(#64, 지금은 Apple Watch만): 채팅에서 `send_workout_to_watch`(feature)로 보낸 운동은 서버 `watch_workouts`에 `pending`으로 쌓인다. iOS 앱은 열릴 때와 동기화 뒤에 `GET /ingest/watch-workouts?target=apple_watch`로 받아(서울 기준 어제 이후 날짜만), 로컬 Expo 모듈 `app/modules/pt-watch`(Swift, WorkoutKit, iOS 17+·watchOS 10+. 페이스·파워 목표는 iOS 17.4+ API라 그 아래에서는 `ios_too_old`로 실패)로 예약하고 `POST /ingest/watch-workouts/ack`로 `scheduled`/`failed`를 알린다. 예약 권한은 처음에 한 번 묻는다. 변환(페이스 → 속도, 날짜 분해, 서버 id → 고정 UUID)은 순수 함수 `app/src/watch.js`가 하고 `test/app-watch.test.js`가 서버 검증기 출력으로 확인한다. 같은 UUID가 이미 워치에 있으면 다시 예약하지 않는다. 워치 예약이 가득 차면 앱이 예약한 운동 중 날짜가 지난 것부터 워치에서 지워 자리를 만든다(다른 앱 운동은 건드리지 않음). 그래도 모자라면(`watch_full`) ack하지 않아 `pending`으로 남고 다음에 다시 시도한다. 날짜가 지나도록 `pending`인 운동은 `get_watch_workouts`에서 `expired`로 보인다. 대개 앱이 가져가지 않은 것이지만, 드물게 예약 결과(ack)를 잃어 이미 워치에 있을 수 있어 다시 보내기 전에 사용자에게 워치를 확인하게 한다. 휴대폰에서 이미 지난 날짜는 오늘로 예약한다. 채팅에서 `cancel_watch_workout`(전용 도구, 파괴적, **배포 후 커넥터를 다시 연결해야 보인다**)으로 취소하면 `pending`·`scheduled` 모두 `canceling`이 된다. 앱은 다음에 열릴 때 GET 응답의 `cancel` 목록을 받아 워치에서 지우고(없으면 없다고 확인) ack의 `canceled`로 알린다. 예약할 수 없는 iPhone(iOS 17 미만, 워치 없음)은 취소를 ack하지 않는다: 같은 토큰을 쓰는 다른 iPhone의 워치에 그 운동이 있을 수 있어서, 그 iPhone이 지울 때까지 `canceling`으로 남는다. 알려진 한계: 예약할 수 있는 iPhone은 자기 워치에 그 운동이 없어도 "없다고 확인"하고 `canceled`로 알린다. 워치는 보통 iPhone 하나와 페어링되므로 대개 문제가 없지만, 같은 토큰을 쓰는 iPhone 둘에 각각 워치가 있으면 이미 예약된 운동은 그 워치와 페어링된 iPhone에서 앱을 먼저 열어야 한다(앱 안내와 `cancel_watch_workout` 설명). 예약된 적 없는 `pending`은 어느 지원 iPhone이 확인해도 된다. 예약한 기기만 취소를 끝내게 하려면 기기 구분이 필요하다. 토큰을 저장한 직후에는 워치 동기화를 돌리지 않는다(다음 실행이나 "지금 동기화" 때, 백그라운드에 있던 앱을 다시 앞으로 가져올 때도(그때는 조용히 확인한다: 오프라인이나 서버 오류로 확인하지 못하면 이전 줄을 그대로 두고, 할 일이 없으면 다시 시도하면 풀리는 실패 줄(토큰 오류·권한·ack 실패 등)만 지우고 예약·취소 결과 줄은 남긴다. 이미 확인이 진행 중이면 그 뒤에 한 번 더 확인한다) 건강 데이터가 없어도 워치는 확인한다. 건강 데이터 전송이 401이면 같은 토큰이라 워치 확인은 건너뛴다). 토큰을 지우거나 바꾸면 이전 토큰으로 돌던 결과는 화면에 보이지 않고, 버튼으로 겹친 실행은 진행 중인 하나를 함께 기다린다(`watchRunner`, 이때 조용한 확인이면 조용히 하기를 끈다). `cancel_watch_workout` 응답의 `next`에도 어느 iPhone에서 앱을 열지 안내가 있다(예전 도구 설명을 들고 있는 클라이언트용). `pending`도 앱을 거치는 이유: 앱이 예약했는데 ack를 잃은 운동은 서버에서 `pending`으로 보이기 때문이다. 취소 직후 늦게 도착한 예약 ack는 `canceling`을 바꾸지 않아서 다음 실행에서 지워진다. 워치가 가득 차 앱이 지난 운동을 정리해도 서버에는 알리지 않아, 지난 날짜의 `scheduled`는 이미 워치에서 지워졌을 수 있다. 수정은 취소 후 다시 보내기다. 자동 동기화(#114)는 워치 운동을 가져가지 않는다. 워치로 보내려면 앱을 열어야 한다(새로 시작하거나, 백그라운드에 있던 앱을 다시 앞으로 가져올 때마다 확인한다).
- Android 빌드: EAS Build 무료 플랜으로 APK를 만든다. `cd app && npx eas-cli build -p android --profile preview`를 실행하고(Expo 계정 로그인 필요), 빌드 링크를 폰에서 열어 설치한다. Expo Go에서는 돌아가지 않는다.

## 개발
```
npm install
npm test                 # 단위 테스트 439개 (서버 불필요)
npm run db:local         # 로컬 D1 마이그레이션
printf 'GOOGLE_CLIENT_ID=x\nGOOGLE_CLIENT_SECRET=y\n' > .dev.vars
npm run dev              # http://localhost:8787
# 크론 로컬 실행: wrangler dev --test-scheduled 후 curl "localhost:8787/__scheduled?cron=0+18+*+*+*"
```

## 배포 (처음 한 번)
1. `npx wrangler d1 create personal-trainer-chris` → 출력된 database_id를 `wrangler.toml`에
2. `npx wrangler kv namespace create OAUTH_KV` → id를 `wrangler.toml`에
3. `npm run db:remote`
4. Google Cloud Console → OAuth 클라이언트(웹) 생성, 승인된 리디렉션 URI: `https://<배포주소>/callback`
5. `npx wrangler secret put GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`
6. `npm run deploy`

## 아직 안 된 것
- Google 로그인 end-to-end (실제 Google 자격 증명 필요, 로컬에서는 토큰 교환 단위 테스트만)
- iPhone 단축어: 수동 실행은 검증됨(2026-12-03, 이슈 #2). 단축어가 최근 30일 걸음·체중을 `{"days":[...]}` 한 번으로 `/ingest/health`에 보내고, D1 `health_daily`에 31행이 들어온 것까지 확인했다. 남은 것:
  - Claude 채팅에서 `get_health_history`로 조회되는지 확인(#2에 기록 필요)
  - 자동 실행 트리거는 잠금 해제 뒤에 여는 앱(카카오톡)이다. iOS는 잠긴 동안 Health 데이터를 보호한다고 알려져 있어서, 정해진 시각 트리거는 시험하지 않았다. 매일 실제로 도는지는 #18에서 측정한다.
  - 단축어에 수면(`sleep_hours`) 추가. 서버는 이미 받는다.
