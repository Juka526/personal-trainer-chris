#!/usr/bin/env bash
# One review request = one fresh Codex run (`codex exec`), with no memory of the work: detached worktree at the PR head,
# Codex sandboxed to that worktree with no network, verdict posted by this script (Codex itself cannot reach GitHub).
#   .claude/skills/fresh-review/codex.sh <pr-number>
# Exit 0 = verdict posted. Prints "SHA=<reviewed head>", the comment URL and the VERDICT line (same contract as run.sh).
#      1 = Codex ran but gave no valid verdict; its raw output path is printed, nothing was posted.
#      2 = setup failed (fetch, worktree, npm ci, codex not installed or not logged in).
# CODEX_REVIEW_DRY=1 prints the comment instead of posting it.
set -euo pipefail
PR=${1:?usage: codex.sh <pr-number>}
command -v codex >/dev/null || { echo "codex CLI not installed" >&2; exit 2; }
ROOT=$(git rev-parse --path-format=absolute --git-common-dir | sed 's#/\.git$##')
git -C "$ROOT" fetch -q origin main "+pull/$PR/head:refs/remotes/origin/pr/$PR" || { echo "fetch failed" >&2; exit 2; }
SHA=$(git -C "$ROOT" rev-parse "origin/pr/$PR")
NAME="codex-review-$PR-${SHA:0:7}"
WT="$ROOT/.claude/worktrees/$NAME"
CTX=$(mktemp -d "${TMPDIR:-/tmp}/$NAME.XXXX")
MARK="<!-- fresh-review:$SHA -->"
cleanup() {
  git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || true
  rm -rf "$WT"; git -C "$ROOT" worktree prune >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
git -C "$ROOT" worktree add -q --detach "$WT" "$SHA" || { echo "worktree add failed" >&2; exit 2; }
# --ignore-scripts: no PR-controlled lifecycle script runs in this (unsandboxed) shell.
(cd "$WT" && npm ci --silent --ignore-scripts --no-audit --no-fund) || { echo "npm ci failed" >&2; exit 2; }

# Codex has no network, so everything it needs from GitHub is fetched here, outside the PR's control.
gh pr view "$PR" --json title,body,headRefName,comments \
  --jq '"# PR #'"$PR"' \(.title)\nbranch: \(.headRefName)\n\n\(.body)\n\n# Earlier PR comments\n" + ([.comments[] | "## \(.author.login) \(.createdAt)\n\(.body)\n"] | join("\n"))' \
  >"$CTX/pr.md"
for n in $(gh pr view "$PR" --json body,title --jq '.title + " " + .body' | grep -oE '#[0-9]+' | tr -d '#' | sort -un); do
  gh issue view "$n" --comments >>"$CTX/issues.md" 2>/dev/null && printf '\n\n---\n\n' >>"$CTX/issues.md" || true
done
touch "$CTX/issues.md"
# The standards checklist comes from origin/main, so the PR can neither predate nor rewrite it.
git -C "$ROOT" show origin/main:.claude/skills/standards-spec-review/SKILL.md >"$CTX/standards.md" 2>/dev/null || true

cat >"$CTX/prompt.md" <<EOF
You are an independent reviewer of PR #$PR (head $SHA) in this repository. You did not write it and owe its author nothing: assume it has bugs until you have checked. Be specific and skeptical; skip praise. You run unattended: never ask anything.
Your working directory is a throwaway worktree detached at $SHA. Do not modify tracked files. You have no network: GitHub context is already in files.

Inputs (read all of them):
- $CTX/pr.md: PR title, body and earlier comments (earlier reviews included).
- $CTX/issues.md: the issues the PR references, with comments. The issue is the spec; if there is none, the PR body is.
- $CTX/standards.md: the repo's standards/spec review method (origin/main copy). Apply its two axes yourself.
- CLAUDE.md in this worktree: project rules.

Steps:
1. Read \`git diff origin/main...HEAD\` (not anything else) and the files it touches, tracing callers where behavior changes.
2. Run \`npm test\`. Verify every factual claim in the PR body yourself (test counts, "no migration needed", deploy steps). If tests cannot run in your sandbox, say so under 판단 보류 instead of guessing.
3. Correctness: find real bugs in the diff with a concrete failing scenario each.
4. Standards and spec: CLAUDE.md conformance, and whether the change does what the issue asked (nothing missing, nothing extra).
5. This repo's past misses: consent text changed without TERMS_VERSION bump; new per-user table not deleted in deleteUser; query not scoped to user_id; write without mcp:write; annotations not matching behavior; expose rules and feature summary (new dedicated tool needs a reconnect note); migration number vs origin/main; loaders that can half-apply; docs claiming more than the source says.
6. Only then check each finding from earlier reviews in pr.md is actually resolved.

Output: your final message is the PR comment, in Korean, and nothing else. Line 1 is exactly one of
VERDICT: APPROVE
VERDICT: REQUEST_CHANGES
(REQUEST_CHANGES if any Critical or Important finding). Then sections "## 확인한 것" (what you ran and checked), "## Critical", "## Important", "## Minor" (each finding with file:line, the failure scenario and the fix; write "없음" if empty), "## 판단 보류" (anything you set aside and why).
EOF

OUT="$CTX/out.md"
# workspace-write: Codex may run npm test (which writes temp files) but cannot reach the network or write outside the
# worktree and /tmp. notify off: the user's notify hook is for interactive sessions.
# ponytail: no timeout (macOS has no coreutils timeout); Ctrl-C the run if it hangs.
codex exec -s workspace-write -C "$WT" -c 'notify=[]' -o "$OUT" - <"$CTX/prompt.md" >"$CTX/codex.log" 2>&1 \
  || { echo "codex exec failed; log: $CTX/codex.log" >&2; trap - EXIT; cleanup; exit 2; }

V=$(head -n 1 "$OUT" 2>/dev/null | tr -d '\r' || true)
case "$V" in
  "VERDICT: APPROVE"|"VERDICT: REQUEST_CHANGES") ;;
  *) echo "no valid verdict line from codex; output: $OUT" >&2; trap - EXIT; cleanup; exit 1 ;;
esac
{ echo "$MARK"; cat "$OUT"; printf '\n\n_reviewer: Codex (%s)_\n' "$(codex --version 2>/dev/null | head -n 1)"; } >"$CTX/body.md"
if [ -n "${CODEX_REVIEW_DRY:-}" ]; then
  cat "$CTX/body.md"; trap - EXIT; cleanup; exit 0
fi
URL=$(gh pr comment "$PR" --body-file "$CTX/body.md")
now=$(gh pr view "$PR" --json headRefOid --jq .headRefOid 2>/dev/null || true)
if [ -n "$now" ] && [ "$now" != "$SHA" ]; then echo "note: PR head moved to ${now:0:7} after this review; rerun for the new head" >&2; fi
rm -rf "$CTX"
printf 'SHA=%s\n%s\n%s\n' "$SHA" "$URL" "$V"
