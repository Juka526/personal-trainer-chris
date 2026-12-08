// Automatic sync entry points (#114). Imported by index.js before the app registers, so they exist when the OS
// starts JS in the background without showing the app (Android's periodic task: expo-task-manager needs the task
// defined in global scope). On iOS, JS runs only while the app process is alive: a background relaunch after the app
// was closed doesn't start JS with the Expo 58 template (#120). HealthKit's queued observer events are handed over
// once the subscription below is made.
import { Platform } from "react-native";
import * as TaskManager from "expo-task-manager";
import * as BackgroundTask from "expo-background-task";
import { runSync, TASK } from "./src/sync-run";
import { READ_TYPES } from "./src/health";

TaskManager.defineTask(TASK, async () => {
  const r = await runSync("periodic").catch(() => ({ code: "error" }));
  // Success: sent, nothing to send, or skipped (locked, recent, another run). Failed: anything else.
  return !r.code || ["ok", "empty"].includes(r.code) ? BackgroundTask.BackgroundTaskResult.Success : BackgroundTask.BackgroundTaskResult.Failed;
});

// iOS: the native observers (configureBackgroundTypes, turned on in sync-run.js enableAuto) wake the app; this
// routes each wake to a sync. Several types often fire together; runSync merges them into one run (+ one rerun).
// subscribe() runs again after enableAuto, so subscriptions made before background delivery was configured move
// onto the native observers (otherwise those observers' events wait for the next launch).
let subs = [];
export function subscribe() {
  if (Platform.OS !== "ios") return;
  const { subscribeToChanges } = require("@kingstinct/react-native-healthkit");
  for (const s of subs) s.remove();
  subs = [];
  for (const type of READ_TYPES) {
    try {
      subs.push(subscribeToChanges(type, () => { runSync("observer").catch(() => {}); }));
    } catch {
      // HealthKit unavailable (iPad): the button shows why
    }
  }
}
subscribe();
