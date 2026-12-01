# personal-trainer-chris

Chat(Claude/ChatGPT)에서 호출하는 개인 트레이너 MCP 서버. Cloudflare Workers + D1 + KV. 사용자는 한국어 설명을 선호한다.

## 구조
- `src/index.js` 진입점. OAuthProvider(요청 origin별 lazy 생성), `/authorize` `/callback` `/oauth/*`, `/ingest/health`, `/mcp`
- `src/mcp/` JSON-RPC 서버(`server.js`), 도구(`tools.js`), 매크로 계산(`macros.js`)
- `src/lib/validate.js` 모든 입력 검증의 단일 출처. 에러 이름은 `invalid_<field>`, `date_required`, `no_metrics`, `invalid_json`
- `src/auth/` Google OIDC(scope=openid만), 사용자 upsert, 동의 화면
- `migrations/` D1 스키마. 변경은 새 번호 파일로 추가, 기존 파일 수정 금지

## 원칙
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현. `npm test`는 서버 없이 돈다(26개)
- 개인정보 최소화: 이메일 저장 안 함, provider+sub만. 토큰은 해시만 저장
- 도구 어노테이션은 실제 동작과 일치: 읽기 전용만 readOnlyHint=true, 삭제는 destructiveHint=true
- 모든 쿼리는 로그인한 user_id로 한정. 쓰기 도구는 `mcp:write` 필요
- 의존성 `@cloudflare/workers-oauth-provider`는 1.4.0 기준. 문서는 `node_modules/.../docs/`에 있고 필요한 부분만 읽을 것

## 미검증 (확인 전까지 가정하지 말 것)
- Google 로그인 end-to-end (실제 자격 증명 필요)
- Claude 무료 계정에서 커넥터 연결 및 도구 호출
- 잠금 화면에서의 Apple Shortcut 자동 실행

## 다음 할 일
1. 배포: README "배포" 1~6단계 (D1, KV, 마이그레이션, Google OAuth 클라이언트, secret, deploy)
2. 배포 주소 `/mcp`를 Claude 커넥터로 추가하고 도구 4개가 보이는지, 무료 계정에서도 되는지 확인
3. M3: ingest 토큰 발급 도구(`link_health`), 보관 기간 삭제 작업
4. M4: 운동/식단 플랜 도구, 한국 음식 영양 DB
