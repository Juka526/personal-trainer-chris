// HealthKit -> the normalized shape payload.js takes (mapping in healthkit-map.js, which is unit-tested).
import {
  isHealthDataAvailable, queryCategorySamples, queryQuantitySamples, queryStatisticsCollectionForQuantity,
  queryWorkoutSamples, requestAuthorization, WorkoutActivityType,
} from "@kingstinct/react-native-healthkit";
import { fromHealthKit } from "./healthkit-map";
import { syncStart } from "./payload";

const STEPS = "HKQuantityTypeIdentifierStepCount";
const WEIGHT = "HKQuantityTypeIdentifierBodyMass";
const SLEEP = "HKCategoryTypeIdentifierSleepAnalysis";
const WORKOUT = "HKWorkoutTypeIdentifier";
const HEART_RATE = "HKQuantityTypeIdentifierHeartRate";
const DAY_MS = 86400000;
// Also the types HealthKit wakes the app for (background.js, #114).
export const READ_TYPES = [STEPS, WEIGHT, SLEEP, WORKOUT];
// Asked with the button but never a wake-up type: heart rate changes every few seconds while a watch is worn (#125).
const ASK_TYPES = [...READ_TYPES, HEART_RATE];

// iOS never reports a declined read, so the only hint we can give is where to allow it.
export const SOURCE_HINT = "데이터가 비어 있으면: 설정 → 건강 → 데이터 접근 및 기기 → PT Chris에서 읽기를 허용해 주세요.";

// The last `days` local dates, today included. `interactive: false` (automatic sync, #114) never asks for access:
// the button already did, and a sheet can't show while the app is in the background.
export async function readHealth(days, { interactive = true } = {}) {
  if (!isHealthDataAvailable()) throw new Error("이 기기에서는 건강 앱 데이터를 쓸 수 없습니다.");
  // iOS shows the sheet only the first time; it never says what was declined (HealthKit hides read denials),
  // so a declined type just comes back empty.
  if (interactive) await requestAuthorization({ toRead: ASK_TYPES });

  const start = syncStart(days);
  const now = new Date();
  const filter = (from = start) => ({ date: { startDate: from, endDate: now } });

  const [stepStats, sleepSamples, weightSamples, workouts] = await Promise.all([
    queryStatisticsCollectionForQuantity(STEPS, ["cumulativeSum"], start, { day: 1 }, { filter: filter(), unit: "count" }),
    // From a day earlier so the first night is whole; fromHealthKit drops sleep days before `start`.
    queryCategorySamples(SLEEP, { limit: 0, filter: filter(new Date(start.getTime() - DAY_MS)) }),
    queryQuantitySamples(WEIGHT, { limit: 0, unit: "kg", filter: filter() }),
    queryWorkoutSamples({ limit: 0, filter: filter() }),
  ]);
  return fromHealthKit({ stepStats, sleepSamples, weightSamples, workouts }, WorkoutActivityType, start);
}

// Heart rate during one workout (#125 stage 2) -> [{time, bpm}]. A declined read just comes back empty (iOS hides it).
export async function readHeartRate(start, end) {
  const samples = await queryQuantitySamples(HEART_RATE, { limit: 0, unit: "count/min", filter: { date: { startDate: new Date(start), endDate: new Date(end) } } });
  return samples.map((s) => ({ time: s.startDate, bpm: s.quantity }));
}
