// Server origin and the public pages the app links to. Pure data: shared by App.js and test/app-release.test.js.
// Stores require the privacy policy inside the app (Apple 5.1.1(i)); Health Connect opens the main screen as the
// permission rationale page, so these links sit on it. The pages themselves are served by the Worker (#61).
export const ORIGIN = "https://personal-trainer-chris.capomatic.workers.dev";

export const LINKS = {
  privacy: { label: "개인정보처리방침", url: `${ORIGIN}/privacy` },
  terms: { label: "이용약관", url: `${ORIGIN}/terms` },
  dataDeletion: { label: "데이터 삭제 방법", url: `${ORIGIN}/delete` },
};
