# 개인정보 답안 초안 (App Store 라벨, Play 데이터 보안, 헬스 커넥트 신청서)

근거 코드: `app/src/payload.js`(보내는 필드), `app/src/health.*.js`(읽는 타입), `src/lib/account.js`(삭제·12개월 비활성 삭제). 앱은 분석·광고·크래시 SDK가 없다. 토큰은 기기 보안 저장소에만 있다.

## 앱이 보내는 데이터
| 항목 | 출처 | 용도 |
|---|---|---|
| 일별 걸음 수, 수면 시간, 체중 | HealthKit / 헬스 커넥트 | 사용자가 채팅에서 요청한 기록 조회·코칭 |
| 운동(종류, 시작·종료, 시간, 거리, 활동 칼로리) | HealthKit / 헬스 커넥트 | 같음 |
| 연결 토큰 | 사용자가 붙여 넣음 | 인증(서버에는 해시만 저장) |

위치(GPS 경로), 연락처, 기기 식별자, 광고 ID는 읽지 않는다.

## App Store Connect: App Privacy
- Data Used to Track You: 없음
- Data Linked to You: Health & Fitness → Health, Fitness. 용도: App Functionality
- 그 밖의 항목: 수집 안 함(앱 기준. 로그인은 채팅 커넥터의 Google 로그인이며 이메일은 저장하지 않는다)

## Play Console: 데이터 보안
- 수집: 건강 및 피트니스 → 건강 정보, 피트니스 정보. 공유: 아니요(서비스 제공자 Cloudflare는 공유에 해당하지 않음). 처리 목적: 앱 기능
- 전송 중 암호화: 예(HTTPS)
- 삭제 요청 방법: 예. 앱 밖 삭제 URL = `/delete` 페이지(#61)
- 선택 사항 여부: 필수(앱의 핵심 기능)

## Play Console: 건강 앱 신고서(헬스 커넥트)
요청하는 권한은 `app/app.json`의 읽기 7개와 백그라운드 읽기 1개다. 쓰지 않는 권한은 넣지 않는다(`test/app-healthconnect.test.js`가 앱 코드와 일치를 확인).

| 권한 | 범주 | 사유(신청서에 적을 문장) |
|---|---|---|
| READ_STEPS | Activity and fitness | 사용자가 채팅에서 걷기 활동량을 물을 때 일별 걸음 수를 보여 주고 목표 대비 진행을 알려 준다 |
| READ_EXERCISE | Activity and fitness | 운동 종류·시간을 사용자의 훈련 기록과 주간 부하 계산에 쓴다 |
| READ_DISTANCE | Activity and fitness | 운동별 거리로 러닝·자전거 진행을 보여 준다 |
| READ_ACTIVE_CALORIES_BURNED | Energy | 운동별 소모 칼로리를 식단 목표 계산에 쓴다 |
| READ_TOTAL_CALORIES_BURNED | Energy | 활동 칼로리를 기록하지 않는 앱의 운동에서만 대신 쓴다 |
| READ_WEIGHT | Body composition | 체중 변화를 목표(감량·유지·증량)와 비교한다 |
| READ_SLEEP | Sleep management | 수면 시간을 회복 판단에 쓴다 |
| READ_HEALTH_DATA_IN_BACKGROUND | (백그라운드 접근) | 사용자가 켠 자동 동기화(#114)가 앱을 열지 않아도 최근 7일 기록을 주기적으로 보낸다. 토큰을 지우면 멈춘다 |

- 개인정보처리방침: 스토어 등록 정보와 헬스 커넥트 권한 화면에 같은 URL(`/privacy`)

## 한국 법령(개인정보보호법) 체크
- 건강정보는 민감정보: 다른 동의와 분리한 별도 동의 화면(#61 규제 준비)
- 국외 이전 고지(Cloudflare), 보호책임자 연락처, 보유·파기(12개월 비활성 삭제)
