# personal-trainer-chris (M1)

Cloudflare Workers + D1 + KV. M1 범위: D1 스키마, `/ingest/health`, Google 로그인(OAuth) 뼈대. MCP 도구 4개는 M2에서 추가.

## 구조
- `src/index.js` 진입점 (OAuthProvider, `/authorize` `/callback` `/oauth/*` `/ingest/health`, `/mcp`는 자리표시자)
- `src/lib/validate.js` 입력 검증 (건강 수신 + 체성분)
- `src/ingest.js` 토큰(해시) 인증 → 검증 → D1 저장
- `src/auth/` Google OIDC(`scope=openid`만, 이메일 미저장), 사용자 upsert, 동의 화면
- `migrations/0001_init.sql` users, ingest_tokens, consents, health_daily, body_measurements

## 개발
```
npm install
npm test                 # 단위 테스트 38개 (서버 불필요)
npm run db:local         # 로컬 D1 마이그레이션
printf 'GOOGLE_CLIENT_ID=x\nGOOGLE_CLIENT_SECRET=y\n' > .dev.vars
npm run dev              # http://localhost:8787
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
- iPhone 단축어 실기기 검증 (`link_health`로 토큰 발급 → 단축어가 `/ingest/health`로 전송 → `get_health_history` 조회), 잠금 화면 자동 실행 여부
- 보관 기간 삭제 작업 (#3)
