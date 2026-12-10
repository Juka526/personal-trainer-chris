// Health Connect -> the normalized shape payload.js takes. Samsung Health reaches here once the user turns on
// Health Connect sync inside Samsung Health.
import * as SecureStore from "expo-secure-store";
import {
  aggregateGroupByPeriod, aggregateRecord, ExerciseType, getGrantedPermissions, getSdkStatus, initialize, readRecords, requestPermission,
  SdkAvailabilityStatus,
} from "react-native-health-connect";
import { canSync, hasBackground, hasRead, parseAsked, toRequest, TYPES, workoutTotals } from "./healthconnect-map";
import { LIMITS, localDate, sleepDay, syncStart } from "./payload";

const ASKED_KEY = "hc_asked_types"; // which read types the permission screen already offered (not a secret)
const EXERCISE_NAME = Object.fromEntries(Object.entries(ExerciseType).map(([name, n]) => [n, name]));

export const READ_TYPES = []; // iOS only: the HealthKit types the app is woken for (#114)
export const SOURCE_HINT = "삼성헬스를 쓰면: 삼성헬스 → 설정 → 헬스 커넥트에서 동기화를 켜 주세요.";

const noPermission = (message) => Object.assign(new Error(message), { code: "no_permission" });

// The last `days` local dates, today included. `interactive: false` (automatic sync, #114) never shows the
// permission screen, and needs the background read permission since the app may not be in the foreground.
export async function readHealth(days, { interactive = true } = {}) {
  if ((await getSdkStatus()) !== SdkAvailabilityStatus.SDK_AVAILABLE) {
    throw new Error("헬스 커넥트를 쓸 수 없습니다. Play 스토어에서 헬스 커넥트를 설치하거나 업데이트해 주세요.");
  }
  await initialize();
  // Ask each type once: a user who declined some types shouldn't see the permission screen on every sync, but a
  // type added by a later build (distance, calories: #55) is still offered to users who granted the old ones.
  let granted = await getGrantedPermissions();
  const ask = interactive ? toRequest(granted, parseAsked(await SecureStore.getItemAsync(ASKED_KEY))) : [];
  if (ask.length) {
    granted = [...granted, ...(await requestPermission(ask.map((recordType) => ({ accessType: "read", recordType }))))];
    // Every type has now been granted or offered once; a declined one isn't offered again.
    await SecureStore.setItemAsync(ASKED_KEY, JSON.stringify(TYPES));
  }
  const has = (t) => hasRead(granted, t);
  if (!interactive && !hasBackground(granted)) throw noPermission("헬스 커넥트 백그라운드 읽기 권한이 없습니다.");
  if (!canSync(granted)) {
    throw noPermission("헬스 커넥트 읽기 권한이 없습니다. 다시 눌러 허용하거나, 헬스 커넥트 앱 → 앱 권한 → PT Chris에서 허용해 주세요.");
  }

  const start = syncStart(days);
  const now = new Date().toISOString();
  const timeRangeFilter = { operator: "between", startTime: start.toISOString(), endTime: now };
  const all = async (recordType, from = start) => {
    if (!has(recordType)) return [];
    const out = [];
    let pageToken;
    do {
      const r = await readRecords(recordType, { timeRangeFilter: { operator: "between", startTime: from.toISOString(), endTime: now }, pageToken });
      out.push(...r.records);
      pageToken = r.pageToken;
    } while (pageToken);
    return out;
  };

  // Aggregation, not a sum of records: Health Connect de-duplicates steps written by several apps (phone + watch).
  // Period groups come back in local time ("2026-12-01T00:00"), so the first 10 characters are the local date.
  const steps = has("Steps")
    ? (await aggregateGroupByPeriod({ recordType: "Steps", timeRangeFilter, timeRangeSlicer: { period: "DAYS", length: 1 } }))
        .filter((g) => g.result.dataOrigins?.length) // an empty day comes back as 0; send nothing rather than a fake 0
        .map((g) => ({ date: g.startTime.slice(0, 10), count: g.result.COUNT_TOTAL }))
    : [];
  // Sleep is read from a day earlier so the first night (started before the window) is whole, then only nights
  // ending inside the window are kept; otherwise a partial night would overwrite that date's correct value.
  const [sleep, weights, workouts] = await Promise.all([
    all("SleepSession", new Date(start.getTime() - 86400000)), all("Weight"), all("ExerciseSession"),
  ]);
  // Distance and calories per workout: aggregated over the session's time, so a value written by both the phone
  // and the watch counts once (same reason as steps). Only the newest workouts payload.js will send are aggregated,
  // three requests each, so a longer window (#20 backfill) can't flood Health Connect's rate limit.
  const totalsOf = async (r) => {
    const filter = { timeRangeFilter: { operator: "between", startTime: r.startTime, endTime: r.endTime } };
    const agg = (recordType) => (has(recordType) ? aggregateRecord({ recordType, ...filter }).catch(() => "failed") : undefined);
    const [distance, active, total] = await Promise.all([agg("Distance"), agg("ActiveCaloriesBurned"), agg("TotalCaloriesBurned")]);
    return workoutTotals({ distance, active, total });
  };
  const recent = [...workouts].sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime)).slice(0, LIMITS.maxWorkouts);
  const totals = await Promise.all(recent.map(totalsOf));
  return {
    // The button's read worked, but automatic runs will fail without this (#114): the status line says so.
    ...(interactive && !hasBackground(granted) ? { noBackground: true } : {}),
    steps,
    sleep: sleep.filter((r) => sleepDay(r.endTime) >= localDate(start)).map((r) => ({ start: r.startTime, end: r.endTime })),
    weights: weights.map((r) => ({ time: r.time, kg: r.weight.inKilograms })),
    workouts: recent.map((r, i) => ({
      id: r.metadata?.id, type: EXERCISE_NAME[r.exerciseType] ?? "OTHER_WORKOUT" /* payload.js workoutType() unifies names with iOS */, start: r.startTime, end: r.endTime, source: r.metadata?.dataOrigin,
      ...totals[i],
    })),
  };
}

// Heart rate during one workout (#125 stage 2) -> [{time, bpm}], or null without heart-rate read access. A read that
// throws (e.g. no background permission in an automatic run) ends the heart-rate step; sync-run catches it.
// The SDK and permission check runs once a minute, not once per workout (review of 915fcdb). Only a granted result is
// kept, so heart rate allowed on the permission screen is read in that same run (review of d0e0af5).
let hrGrantedAt = 0;
export async function readHeartRate(start, end) {
  if (Date.now() - hrGrantedAt > 60000) {
    const ok = (await getSdkStatus()) === SdkAvailabilityStatus.SDK_AVAILABLE
      && (await initialize(), hasRead(await getGrantedPermissions(), "HeartRate"));
    if (!ok) return null;
    hrGrantedAt = Date.now();
  }
  const out = [];
  let pageToken;
  do {
    const r = await readRecords("HeartRate", { timeRangeFilter: { operator: "between", startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString() }, pageToken });
    for (const rec of r.records) for (const smp of rec.samples ?? []) out.push({ time: smp.time, bpm: smp.beatsPerMinute });
    pageToken = r.pageToken;
  } while (pageToken);
  return out;
}
