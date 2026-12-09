# 심사 메모 초안 (App Review Notes / Play 앱 액세스)

전제: #61의 `/privacy`·`/terms`·`/delete`가 배포된 뒤에 제출한다. 그 전에는 하단 링크 3개가 404다.

심사용 테스트 계정(#77)에는 최근 7일 안의 걸음·체중·운동 샘플이 기기 건강 앱에 있어야 "보냈습니다" 결과가 나온다. 심사 기기에는 기록이 없을 수 있으므로 아래에 빈 기록일 때의 문구도 적는다.

## App Store (iOS)
This app is the companion of the PT Chris connector for Claude and ChatGPT. It reads steps, sleep, weight and workouts from Apple Health (read-only) and sends them to the user's own PT Chris account.

How to test:
1. Open the app and paste this connection token: `<#77 test account token>`.
2. Tap "지금 동기화" (Sync now) and allow Health access. If the device has health records from the last 7 days, the app shows how many days and workouts were sent; on a device with no records it says there is nothing to send for the last 7 days.
3. The privacy policy, terms and data deletion links are at the bottom of the main screen (scroll down).

The app has no account sign-up: the account is created when the user connects PT Chris in Claude or ChatGPT with Google sign-in, and the chat gives the token. Users delete all data from chat ("delete my data", tool `delete_my_data`) or by the steps on the deletion page. No in-app purchases, no ads, no tracking.

Apple Watch: workouts the user creates in chat are scheduled with WorkoutKit when the app opens (iOS 17+).

## Google Play (Android, 앱 액세스)
This app reads steps, sleep, weight, exercise, distance and calories from Health Connect (read-only; Samsung Health data arrives through Health Connect) and sends them to the user's own PT Chris account.

How to test:
1. Install Health Connect if the device asks (Android 13 and below). Open the app and paste this connection token: `<#77 test account token>`.
2. Tap "지금 동기화" (Sync now). The Health Connect permission screen opens; allow the read permissions. The result line shows the days and workouts sent, or that there is nothing to send for the last 7 days.
3. Automatic sync: after the first successful sync the app keeps sending the last 7 days in the background (background read permission). It stops when the token is removed ("이 기기에서 토큰 지우기").
4. The privacy policy link: in the Health Connect permission screen, the privacy policy entry opens the app's main screen, whose bottom (scroll down) has the privacy policy, terms and data deletion links.
