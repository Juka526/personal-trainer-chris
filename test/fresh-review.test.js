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

test("codex.sh uses the same verdict filter as run.sh", () => {
  // codex.sh re-reads the verdicts after posting, so a stale REQUEST_CHANGES still blocks the merge (review of PR #111).
  const codexQ = /^Q='(.*)'$/m.exec(readFileSync(".claude/skills/fresh-review/codex.sh", "utf8"))?.[1];
  assert.equal(codexQ, Q);
});
