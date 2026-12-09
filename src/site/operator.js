// Who runs the service, shown on every public page (#61). Values the user has not decided yet stay null:
// the pages show them as "지정 예정" and test/site.test.js keeps a todo until they are filled.
export const SITE = {
  service: "PT Chris",
  operator: "카포마틱", // 2026-12-04 decision: run under the existing business
  privacyOfficer: null, // name (or title) of the 개인정보 보호책임자
  email: null, // public contact / privacy email
  effectiveDate: "2026-12-10", // privacy policy and terms take effect; bump with each change
};
