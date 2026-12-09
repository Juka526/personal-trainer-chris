// Server origin, the public pages the app links to, and how a link is opened (Linking is passed in, so this
// file imports nothing from React Native and test/app-release.test.js can run it).
// Stores require the privacy policy inside the app (Apple 5.1.1(i)); Health Connect opens the main screen as the
// permission rationale page, so these links sit on it. The pages themselves are served by the Worker (#61).
export const ORIGIN = "https://personal-trainer-chris.capomatic.workers.dev";

export const LINKS = {
  privacy: { label: "개인정보처리방침", url: `${ORIGIN}/privacy` },
  terms: { label: "이용약관", url: `${ORIGIN}/terms` },
  dataDeletion: { label: "데이터 삭제 방법", url: `${ORIGIN}/delete` },
};

// Opens a page with the given Linking; if it can't, says so with the address to open by hand.
export function openLink(linking, link, report) {
  return Promise.resolve()
    .then(() => linking.openURL(link.url))
    .catch(() => report(`${link.label} 페이지를 열지 못했습니다. 브라우저에서 ${link.url} 을 열어 주세요.`));
}
