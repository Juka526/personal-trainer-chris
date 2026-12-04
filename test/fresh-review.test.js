import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

// The merge gate trusts run.sh's jq filter to find the reviewer's verdict, so pin what it accepts.
const Q = /^Q='(.*)'$/m.exec(readFileSync(".claude/skills/fresh-review/run.sh", "utf8"))[1];
const MARK = "<!-- fresh-review:abc123 -->";
// System jq here; run.sh runs the same filter through `gh --jq` (gojq). The filter sticks to features both share.
const hasJq = (() => { try { execFileSync("jq", ["--version"]); return true; } catch { return false; } })();
const verdict = (bodies) =>
  execFileSync("jq", ["-r", Q.replaceAll("@MARK@", MARK)], {
    input: JSON.stringify({ comments: bodies.map((body, i) => ({ url: `u${i}`, body })) }),
  }).toString().trim();

test("fresh-review verdict filter", { skip: !hasJq && "jq not installed" }, () => {
  assert.equal(verdict([`${MARK}\nVERDICT: APPROVE\nbody`]), "u0\nVERDICT: APPROVE");
  assert.equal(verdict([`${MARK}\nVERDICT: REQUEST_CHANGES`, `${MARK}\nVERDICT: APPROVE`]), "u0\nVERDICT: REQUEST_CHANGES", "any REQUEST_CHANGES wins");
  assert.equal(verdict([`${MARK}\nVERDICT: APPROVE`, `${MARK}\nVERDICT: APPROVE`]), "u1\nVERDICT: APPROVE", "otherwise the last APPROVE");
  assert.equal(verdict([`quoting ${MARK}\nVERDICT: APPROVE`]), "", "marker must be line 1");
  assert.equal(verdict([`${MARK}\nVERDICT: APPROVE   (or VERDICT: REQUEST_CHANGES)`]), "", "copied template is not a verdict");
  assert.equal(verdict([`${MARK}\n**VERDICT: APPROVE**`]), "", "decorated line is not a verdict");
  assert.equal(verdict([`<!-- fresh-review:other -->\nVERDICT: APPROVE`]), "", "other SHA");
});

// EGM (google/elephant-goldfish-model) goldfish reviewers read the PR's spec from a file the dispatcher writes.
const RUN = readFileSync(".claude/skills/fresh-review/run.sh", "utf8");
const jqVar = (name) => /^[A-Z_]+='(.*)'$/m.exec(RUN.split("\n").find((l) => l.startsWith(`${name}=`)) ?? "")?.[1];
const jq = (filter, input) => execFileSync("jq", ["-r", filter], { input: JSON.stringify(input) }).toString();

test("fresh-review EGM spec: PR title/body, then each closing issue", { skip: !hasJq && "jq not installed" }, () => {
  const pr = { number: 7, title: "식단 기록", body: "Closes #5\n\n## 무엇", closingIssuesReferences: [{ number: 5 }, { number: 9 }] };
  assert.equal(jq(jqVar("SPEC_PR"), pr), "# PR #7: 식단 기록\n\nCloses #5\n\n## 무엇\n");
  assert.equal(jq(jqVar("SPEC_ISSUES"), pr), "5\n9\n");
  assert.equal(jq(jqVar("SPEC_ISSUES"), { ...pr, closingIssuesReferences: [] }), "", "no issue: the PR body is the spec");
  assert.equal(jq(jqVar("SPEC_ISSUE"), { number: 5, title: "M4", body: "결정 필요" }), "\n# Issue #5: M4\n\n결정 필요\n");
  assert.equal(jq(jqVar("SPEC_PR"), { ...pr, body: "" }), "# PR #7: 식단 기록\n\n\n", "empty body");
});

test("fresh-review EGM: reviewer gets the goldfish step and read access to the plugin only", () => {
  assert.match(RUN, /"Read\(~\/\.claude\/plugins\/cache\/egm\/\*\*\)"/, "allow reads of the EGM plugin cache");
  assert.doesNotMatch(RUN, /"Read\(~\/\.claude\/plugins\/\*\*\)"/, "not every installed plugin");
  for (const a of ["egm:egm-codebase-details", "egm:egm-zoom-out"]) assert.ok(RUN.includes(a), a);
  assert.match(RUN, /rm -f "\$SPEC"/, "never write the spec through a symlink the PR committed");
});
