// Local Expo module (#64): schedules workouts on the Apple Watch with WorkoutKit. iOS only; null elsewhere
// and on builds made before this module existed, so callers must check.
import { requireOptionalNativeModule } from "expo-modules-core";

export default requireOptionalNativeModule("PtWatch");
