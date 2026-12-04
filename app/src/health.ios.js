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
const DAY_MS = 86400000;

// iOS never reports a declined read, so the only hint we can give is where to allow it.
export const SOURCE_HINT = "데이터가 비어 있으면: 설정 → 건강 → 데이터 접근 및 기기 → PT Chris에서 읽기를 허용해 주세요.";

// The last `days` local dates, today included.
export async function readHealth(days) {
  if (!isHealthDataAvailable()) throw new Error("이 기기에서는 건강 앱 데이터를 쓸 수 없습니다.");
  // iOS shows the sheet only the first time; it never says what was declined (HealthKit hides read denials),
  // so a declined type just comes back empty.
  await requestAuthorization({ toRead: [STEPS, WEIGHT, SLEEP, WORKOUT] });

  const start = syncStart(days);
  const now = new Date();
  const filter = (from = start) => ({ date: { startDate: from, endDate: now } });

  const [stepStats, sleepSamples, weightSamples, workouts] = await Promise.all([
    queryStatisticsCollectionForQuantity(STEPS, ["cumulativeSum"], start, { day: 1 }, { filter: filter(), unit: "count" }),
    // From a day earlier so the first night is whole; fromHealthKit drops nights that ended before `start`.
    queryCategorySamples(SLEEP, { limit: 0, filter: filter(new Date(start.getTime() - DAY_MS)) }),
    queryQuantitySamples(WEIGHT, { limit: 0, unit: "kg", filter: filter() }),
    queryWorkoutSamples({ limit: 0, filter: filter() }),
  ]);
  return fromHealthKit({ stepStats, sleepSamples, weightSamples, workouts }, WorkoutActivityType, start);
}
