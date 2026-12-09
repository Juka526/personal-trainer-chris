// Automatic sync entry points (#114). Imported by index.js before the app registers, so they exist when the OS
// starts JS in the background without showing the app: expo-task-manager needs the task defined in global scope,
// and HealthKit's queued observer events are handed over once the subscription below is made. While the app
// runs, this was confirmed on a device (2026-12-09). Whether iOS relaunching the app in the background after a reboot
// or termination starts this JS is unconfirmed (#120; the Expo 58 scene concern, expo/expo#52878). A swipe-closed app
// is not relaunched until the user opens it (iOS rule).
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
