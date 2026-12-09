# 스토어 출시 (건강 동기화 앱)

2026-12-08 결정: 공개 베타 먼저(TestFlight 공개 링크 + Play 비공개 테스트), 2~3주 뒤 정식 출시.
정책은 2026-12-08에 확인했다. 제출 전에 다시 확인한다.

## 빌드와 업로드 (`app/`에서, Mac)
| 목적 | 명령 |
|---|---|
| 내부 설치(기기 등록 ad hoc, APK) | `eas build -p ios\|android --profile preview` |
| 스토어용 빌드(ipa, aab) | `eas build -p ios\|android --profile production` |
| TestFlight 업로드 | `eas submit -p ios --profile production --latest` |
| Play 내부 테스트 트랙 업로드(초안) | `eas submit -p android --profile production --latest` |

- 빌드 번호는 EAS가 관리한다(`appVersionSource: remote`, `autoIncrement`). 첫 production 빌드 전에 iOS·Android 각각 한 번 `eas build:version:set -p ios|android`로 기존 preview 빌드 번호보다 크게 맞춘다.
- `submit.production`에 iOS 값이 없어서 첫 `eas submit -p ios`는 Apple 로그인과 App Store Connect 앱(`ascAppId`)을 대화형으로 묻는다. App Store Connect에서 앱을 만든 뒤 `ascAppId`를 `eas.json`에 넣으면 다음부터 묻지 않는다.
- Play는 첫 업로드를 Play Console에서 손으로 해야 API 업로드(`eas submit`)가 열린다. 서비스 계정 키(JSON)는 저장소에 넣지 않는다.
- Android 제출은 `internal` 트랙에 `draft`로만 올라간다. 비공개 테스트·프로덕션 승격은 Play Console에서 사람이 한다.

## 막는 것
- [ ] `/privacy`, `/terms`, `/delete` 페이지(#61, `src/site/`). 보호책임자·이메일(`src/site/operator.js`)을 채우고 배포한 뒤에 체크한다. 앱 하단 링크(`app/src/links.js`)가 이 주소를 연다. 페이지가 배포되기 전에는 스토어에 제출하지 않고, 외부 테스터(TestFlight 공개 링크, Play 비공개 테스트)에게도 빌드를 나눠 주지 않는다(그 전 빌드는 링크 3개가 404)
- [ ] 심사용 토큰(#77): 샘플 데이터가 있는 테스트 계정의 `link_health` 토큰을 심사 메모에 적는다
- [ ] Apple 4.2 최소 기능: 오늘 요약 카드(#21) 권장
- [ ] Play: 개인 계정이면 비공개 테스트 12명 × 연속 14일 (2023-11-13 이후 만든 개인 계정. 조직 계정은 면제, D-U-N-S 필요)
- [ ] Play: 타깃 API 36 이상(2026-08-31부터 신규 앱). Expo SDK 58 기본값으로 충족 예상, 첫 aab에서 확인

## 헬스 커넥트 권한 설명 화면
Play는 헬스 커넥트 권한 화면의 "개인정보처리방침" 진입점을 요구한다. `react-native-health-connect` 4.1.3의 config plugin(`app.plugin.js`)이 prebuild 때 `MainActivity`에 `androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE` intent-filter를, Android 14+용으로 `VIEW_PERMISSION_USAGE`를 받는 `ViewPermissionUsageActivity` alias를 넣는다(2026-12-09에 패키지 소스로 확인). 그래서 그 화면은 앱 메인 화면이 되고, 메인 화면 하단(스크롤)에 방침 링크가 있다. `test/app-release.test.js`가 플러그인 등록과 버전 하한을 고정한다. 첫 production aab에서 `AndroidManifest.xml`에 두 항목이 있는지 한 번 확인한다.

## 문서
- [listing.md](listing.md) 스토어 설명·키워드(한국어·영어)
- [privacy-answers.md](privacy-answers.md) App Store 개인정보 라벨, Play 데이터 보안, 헬스 커넥트 신청서 답안
- [review-notes.md](review-notes.md) 심사 메모

출처: [Play 테스트 요건](https://support.google.com/googleplay/android-developer/answer/14151465), [헬스 커넥트 신청](https://developer.android.com/health-and-fitness/guides/health-connect/publish/declare-access), [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/), [Play 타깃 API](https://developer.android.com/google/play/requirements/target-sdk)
