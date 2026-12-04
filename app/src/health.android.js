// Health Connect -> the normalized shape payload.js takes. Samsung Health reaches here once the user turns on
// Health Connect sync inside Samsung Health.
import {
  aggregateGroupByPeriod, ExerciseType, getGrantedPermissions, getSdkStatus, initialize, readRecords, requestPermission, SdkAvailabilityStatus,
} from "react-native-health-connect";
import { localDate, sleepDay, syncStart } from "./payload";

const TYPES = ["Steps", "SleepSession", "Weight", "ExerciseSession"];
const EXERCISE_NAME = Object.fromEntries(Object.entries(ExerciseType).map(([name, n]) => [n, name]));

export const SOURCE_HINT = "삼성헬스를 쓰면: 삼성헬스 → 설정 → 헬스 커넥트에서 동기화를 켜 주세요.";

// The last `days` local dates, today included.
export async function readHealth(days) {
  if ((await getSdkStatus()) !== SdkAvailabilityStatus.SDK_AVAILABLE) {
    throw new Error("헬스 커넥트를 쓸 수 없습니다. Play 스토어에서 헬스 커넥트를 설치하거나 업데이트해 주세요.");
  }
  await initialize();
  // Ask only once: a user who declined some types shouldn't see the permission screen on every sync.
  let granted = await getGrantedPermissions();
  const has = (t) => granted.some((g) => g.accessType === "read" && g.recordType === t);
  if (!granted.length) granted = await requestPermission(TYPES.map((recordType) => ({ accessType: "read", recordType })));
  if (!TYPES.some(has)) throw new Error("헬스 커넥트 읽기 권한이 없습니다. 권한을 허용한 뒤 다시 눌러 주세요.");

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
  return {
    steps,
    sleep: sleep.filter((r) => sleepDay(r.endTime) >= localDate(start)).map((r) => ({ start: r.startTime, end: r.endTime })),
    weights: weights.map((r) => ({ time: r.time, kg: r.weight.inKilograms })),
    workouts: workouts.map((r) => ({
      id: r.metadata?.id, type: EXERCISE_NAME[r.exerciseType] ?? "OTHER_WORKOUT" /* payload.js workoutType() unifies names with iOS */, start: r.startTime, end: r.endTime, source: r.metadata?.dataOrigin,
    })),
  };
}
