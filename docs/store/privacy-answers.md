# 개인정보 답안 초안 (App Store 라벨, Play 데이터 보안, 헬스 커넥트 신청서)

범위: 스토어 라벨은 앱 화면에서 보내는 것만이 아니라 **PT Chris 서비스가 계정에 저장하는 것 전부**를 신고한다(앱이 그 서비스의 클라이언트이고, 같은 계정에 연결되기 때문). 목록의 기준은 가입 동의 화면 `src/auth/consent-page.js`의 "저장하는 정보"다. 그 문장이 바뀌면 이 답안도 함께 고친다.

근거 코드: `app/src/payload.js`(보내는 필드), `src/mcp/server.js`(사용 기록), `app/src/health.*.js`(읽는 타입), `src/lib/account.js`(삭제·12개월 비활성 삭제). 앱은 분석·광고·크래시 SDK가 없다. 토큰은 기기 보안 저장소에만 있다.

서버 코드가 새로 무엇을 저장하게 되면 이 답안도 함께 고친다. 사유 문장은 지금 코드가 실제로 하는 일만 적는다. 기능이 생기면(예: 걸음 목표) 문장을 고치고 신고서를 다시 낸다.

## 앱이 보내는 데이터
| 항목 | 출처 | 용도 |
|---|---|---|
| 일별 걸음 수, 수면 시간, 체중 | HealthKit / 헬스 커넥트 | 사용자가 채팅에서 요청한 기록 조회·코칭 |
| 운동(종류, 시작·종료, 시간, 거리, 활동 칼로리) | HealthKit / 헬스 커넥트 | 같음 |
| 운동 중 심박수(운동 시간 안의 샘플만, 15초 이상 평균, `workout_heart_rate`, #125) | HealthKit / 헬스 커넥트 | 앱 기록 화면의 심박 그래프·심박 구간(채팅에서는 아직 쓰지 않는다). 하루 종일 심박은 읽지 않는다 |
| 기록 출처 앱(`source_app`, iOS는 번들 ID 등) | HealthKit / 헬스 커넥트 | 같은 기록이 어느 앱에서 왔는지 구분 |
| 연결 토큰 | 사용자가 붙여 넣음 | 인증(서버에는 해시만 저장). 계정을 가리키므로 App Privacy에서는 User ID로 신고 |

서버가 따로 남기는 기록(앱이 보내지 않아도 계정에 연결됨):

| 항목 | 근거 코드 | 용도 |
|---|---|---|
| 채팅에서 부른 도구 이름과 시각(`usage_events`) | `src/mcp/server.js`, `migrations/0009_usage_events.sql` | 기능 사용량 파악(대화 내용·인자는 저장하지 않음) |
| 마지막 활동 시각(`users.last_active_at`) | `migrations/0002`, `src/lib/account.js` | 12개월 비활성 계정 자동 삭제 |

채팅 커넥터로 저장하는 기록(사용자가 채팅에서 입력·요청한 것, 같은 계정):

| 항목 | 근거 | App Store 분류 | Play 분류 |
|---|---|---|---|
| 프로필(성별·출생연도·키), 목표(활동량·감량/유지/증량) | `migrations/0003`, #53 | Health & Fitness → Fitness (성별·출생연도는 제출 전 재확인) | 건강 및 피트니스 → 피트니스 정보 (성별·출생연도는 개인 정보 → 기타 정보인지 제출 전 재확인) |
| 몸무게·체성분 입력 | `migrations/0001` | Health & Fitness → Health | 건강 및 피트니스 → 건강 정보 |
| 식사 기록(음식·양·영양 값·출처) | `migrations/0010_meals.sql` | Health & Fitness → Health | 건강 및 피트니스 → 건강 정보 |
| 근력 세트, 운동·식단 플랜, 루틴, 워치로 보낸 운동 | `0008`, `0006`, `0012`, `0011` | Health & Fitness → Fitness | 건강 및 피트니스 → 피트니스 정보 |
| 문의 내용 | `migrations/0004_inquiries.sql` | User Content → Customer Support | 앱 활동 → 기타 사용자 생성 콘텐츠 (제출 전 재확인) |

위치(GPS 경로), 연락처, 이메일, 기기 식별자, 광고 ID는 읽거나 저장하지 않는다.

## App Store Connect: App Privacy
- Data Used to Track You: 없음
- Data Linked to You: Health & Fitness → Health, Fitness / Identifiers → User ID(연결 토큰) / Usage Data → Product Interaction(도구 이름·시각, 마지막 활동 시각) / User Content → Customer Support(문의). 용도: App Functionality(Product Interaction은 Analytics도 체크)
- 위 세 표의 항목이 전부다. 연락처, 위치, 이메일은 수집하지 않는다(로그인은 채팅 커넥터의 Google 로그인이며 provider와 sub만 저장한다)

## Play Console: 데이터 보안
- 수집: 건강 및 피트니스 → 건강 정보, 피트니스 정보 / 개인 식별자 → 사용자 ID(연결 토큰) / 앱 활동 → 앱 상호작용(도구 이름·시각, 마지막 활동 시각), 기타 사용자 생성 콘텐츠(문의). 처리 목적: 앱 기능(앱 상호작용은 분석도). 분류가 표에서 "재확인"인 항목은 제출 전에 Play 고객센터 정의로 확정한다
- 공유: 아니요로 답할 예정, 근거는 두 가지다. (1) Cloudflare는 PT Chris 대신 처리하는 서비스 제공자다. (2) 사용자가 채팅에서 직접 요청할 때만 그 사용자가 연결한 AI(Claude·ChatGPT)로 기록을 돌려준다. Google 양식은 사용자가 직접 시작한 전송을 공유에서 뺀다고 설명하지만, 제출 전에 Play 고객센터의 데이터 보안 "공유" 정의를 다시 읽고 확정한다. 방침(#61)에도 같은 설명을 쓴다
- 전송 중 암호화: 예(HTTPS)
- 삭제 요청 방법: 예. 앱 밖 삭제 URL = `/delete` 페이지(#61)
- 선택 사항 여부: 필수(앱의 핵심 기능)

## Play Console: 건강 앱 신고서(헬스 커넥트)
요청하는 권한은 `app/app.json`의 읽기 8개와 백그라운드 읽기 1개다. 쓰지 않는 권한은 넣지 않는다(`test/app-healthconnect.test.js`가 앱 코드와 일치를 확인).

| 권한 | 범주 | 사유(신청서에 적을 문장) |
|---|---|---|
| READ_STEPS | Activity and fitness | 사용자가 채팅에서 걷기 활동량을 물을 때 일별 걸음 수 기록을 보여 준다 |
| READ_EXERCISE | Activity and fitness | 운동 종류·시간을 사용자의 운동 기록 조회와 주간 훈련 부하 계산(코칭 상태)에 쓴다 |
| READ_DISTANCE | Activity and fitness | 운동 기록 조회에서 운동별 거리를 보여 준다 |
| READ_ACTIVE_CALORIES_BURNED | Energy | 운동 기록 조회에서 운동별 소모 칼로리를 보여 준다 |
| READ_TOTAL_CALORIES_BURNED | Energy | 활동 칼로리를 기록하지 않는 앱의 운동에서만 대신 보여 준다 |
| READ_HEART_RATE | Vitals | 운동 시간 동안의 심박수만 읽어 앱 기록 화면에 운동별 심박 그래프와 심박 구간(최대 심박 대비 %)별 시간을 보여 준다. 운동 밖의 심박은 읽지 않는다 |
| READ_WEIGHT | Body composition | 체중 기록을 보여 주고 주간 변화를 사용자가 저장한 목표(감량·유지·증량)와 비교한다 |
| READ_SLEEP | Sleep management | 수면 기록을 보여 주고 회복 신호(코칭 상태)에 쓴다 |
| READ_HEALTH_DATA_IN_BACKGROUND | (백그라운드 접근) | 사용자가 켠 자동 동기화(#114)가 앱을 열지 않아도 최근 7일 기록을 주기적으로 보낸다. 토큰을 지우면 멈춘다 |

- 개인정보처리방침: 스토어 등록 정보와 헬스 커넥트 권한 화면에 같은 URL(`/privacy`)

## 한국 법령(개인정보보호법) 체크
- 건강정보는 민감정보: 다른 동의와 분리한 별도 동의 화면(#61 규제 준비)
- 국외 이전 고지(Cloudflare), 보호책임자 연락처, 보유·파기(12개월 비활성 삭제)
