// HealthKit -> the normalized shape payload.js takes (mapping in healthkit-map.js, which is unit-tested).
import {
  isHealthDataAvailable, queryCategorySamples, queryQuantitySamples, queryStatisticsCollectionForQuantity,
  queryWorkoutSamples, requestAuthorization, WorkoutActivityType,
} from "@kingstinct/react-native-healthkit";
import { fromHealthKit } from "./healthkit-map";

const STEPS = "HKQuantityTypeIdentifierStepCount";
const WEIGHT = "HKQuantityTypeIdentifierBodyMass";
const SLEEP = "HKCategoryTypeIdentifierSleepAnalysis";
const WORKOUT = "HKWorkoutTypeIdentifier";

export const SOURCE_HINT = "";

// The last `days` local dates, today included.
export async function readHealth(days) {
  if (!isHealthDataAvailable()) throw new Error("이 기기에서는 건강 앱 데이터를 쓸 수 없습니다.");
  // iOS shows the sheet only the first time; it never says what was declined (HealthKit hides read denials),
  // so a declined type just comes back empty.
  await requestAuthorization({ toRead: [STEPS, WEIGHT, SLEEP, WORKOUT] });

  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  const now = new Date();
  const filter = (from = start) => ({ date: { startDate: from, endDate: now } });

  const [stepStats, sleepSamples, weightSamples, workouts] = await Promise.all([
    queryStatisticsCollectionForQuantity(STEPS, ["cumulativeSum"], start, { day: 1 }, { filter: filter(), unit: "count" }),
    // From a day earlier so the first night is whole; nights ending before the window are dropped below.
    queryCategorySamples(SLEEP, { limit: 0, filter: filter(new Date(start.getTime() - 86400000)) }),
    queryQuantitySamples(WEIGHT, { limit: 0, unit: "kg", filter: filter() }),
    queryWorkoutSamples({ limit: 0, filter: filter() }),
  ]);
  return fromHealthKit({
    stepStats,
    sleepSamples: sleepSamples.filter((s) => s.endDate >= start),
    weightSamples,
    workouts,
  }, WorkoutActivityType);
}
