# 심사 메모 초안 (App Review Notes / Play 앱 액세스)

This app is the companion of the PT Chris connector for Claude and ChatGPT. It reads steps, sleep, weight and workouts from Apple Health (read-only) and sends them to the user's own PT Chris account.

How to test:
1. Open the app and paste this connection token: `<#77 테스트 계정 토큰>` (a test account with sample data).
2. Allow Health access when asked, then tap "지금 동기화" (Sync now). The app shows how many days and workouts were sent.
3. The privacy policy, terms and data deletion links are at the bottom of the screen.

The app has no account sign-up: the account is created when the user connects PT Chris in Claude or ChatGPT with Google sign-in, and the chat gives the token. Users delete all data from chat ("delete my data", tool `delete_my_data`) or by the steps on the deletion page. No in-app purchases, no ads, no tracking.

Apple Watch: workouts the user creates in chat are scheduled with WorkoutKit when the app opens (iOS 17+).
