// Fallback for platforms without a health.<platform>.js (web). Android and iOS have their own.
export const SOURCE_HINT = "";
export async function readHealth() {
  throw new Error("이 기기에서는 아직 건강 데이터를 읽을 수 없습니다.");
}
export const READ_TYPES = [];
export async function readHeartRate() {
  return null;
}
