#!/usr/bin/env bash
# One review request = one fresh Codex run (`codex exec`), with no memory of the work: detached worktree at the PR head,
# Codex sandboxed to that worktree with no network and no MCP servers, apps or plugins; the verdict comment is posted by
# this script (Codex itself cannot reach GitHub).
#   .claude/skills/fresh-review/codex.sh <pr-number>
# Exit 0 = verdict posted. Prints "SHA=<reviewed head>", then the URL and VERDICT line of the verdict that counts for
#          that SHA (any REQUEST_CHANGES wins, same rule as run.sh), so the merge gate is the same as run.sh's.
#      1 = Codex ran but gave no valid verdict line; its raw output path is printed, nothing was posted.
#      2 = setup failed (fetch, PR/issue context, worktree, npm ci, codex exec); nothing was posted.
# CODEX_REVIEW_DRY=1 prints the comment instead of posting it.
set -euo pipefail
PR=${1:?usage: codex.sh <pr-number>}
fail() { echo "$1" >&2; exit 2; }
command -v codex >/dev/null || fail "codex CLI not installed"
ROOT=$(git rev-parse --path-format=absolute --git-common-dir | sed 's#/\.git$##')
git -C "$ROOT" fetch -q origin main "+pull/$PR/head:refs/remotes/origin/pr/$PR" || fail "fetch failed"
SHA=$(git -C "$ROOT" rev-parse "origin/pr/$PR")
MARK="<!-- fresh-review:$SHA -->"
# Per-run names: a second run for the same SHA must not delete the first one's worktree.
CTX=$(mktemp -d "${TMPDIR:-/tmp}/codex-review-$PR-${SHA:0:7}.XXXX")
WT="$ROOT/.claude/worktrees/$(basename "$CTX")"
KEEP=""
cleanup() {
  git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || true
  rm -rf "$WT"; git -C "$ROOT" worktree prune >/dev/null 2>&1 || true
  [ -n "$KEEP" ] || rm -rf "$CTX"
}
trap cleanup EXIT

# Same rule as run.sh's verdict(): comments whose line 1 is MARK and line 2 exactly a verdict; any REQUEST_CHANGES wins,
# else the last APPROVE -> "url\nVERDICT: X". ponytail: duplicated from run.sh (pinned by test/fresh-review.test.js); keep in sync.
Q='[.comments[] | select((.body | split("\n")) as $l | $l[0] == "@MARK@" and (($l[1] // "") | test("^VERDICT: (APPROVE|REQUEST_CHANGES)$")))] | (map(select(.body | split("\n")[1] == "VERDICT: REQUEST_CHANGES")) | last) // last | select(. != null) | .url + "\n" + (.body | split("\n")[1])'
verdict() { gh pr view "$PR" --json comments --jq "${Q//@MARK@/$MARK}"; }

# Codex has no network, so everything it needs from GitHub is fetched here. A fetch failure stops the run: reviewing
# without the issue would silently drop the spec.
PRJ=$(gh pr view "$PR" --json title,body,headRefName,comments) || fail "could not read PR #$PR"
jq -r --arg pr "$PR" '"# PR #\($pr) \(.title)\nbranch: \(.headRefName)\n\n\(.body)\n\n# Earlier PR comments\n" + ([.comments[] | "## \(.author.login) \(.createdAt)\n\(.body)\n"] | join("\n"))' \
  <<<"$PRJ" >"$CTX/pr.md" || fail "could not parse PR #$PR"
# Issue refs from the same PR read: "#n" and full issue URLs (gh issue view takes both).
: >"$CTX/issues.md"
REFS=$(jq -r '.title + " " + .body' <<<"$PRJ" | grep -oE 'https://github\.com/[^/ ]+/[^/ ]+/issues/[0-9]+|#[0-9]+' | sort -u || true)
for ref in $REFS; do
  [ "$ref" = "#$PR" ] && continue
  # A "#n" that is a PR, not an issue, is skipped; any other failure stops the run.
  if ! out=$(gh issue view "${ref#\#}" --comments 2>&1); then
    case "$ref" in "#"*) gh pr view "${ref#\#}" --json number >/dev/null 2>&1 && continue ;; esac
    fail "could not read issue $ref: $out"
  fi
  printf '%s\n\n---\n\n' "$out" >>"$CTX/issues.md"
done
# The standards method comes from origin/main, so the PR can neither predate nor rewrite it.
git -C "$ROOT" show origin/main:.claude/skills/standards-spec-review/SKILL.md >"$CTX/standards.md" || fail "no standards skill on origin/main"

git -C "$ROOT" worktree add -q --detach "$WT" "$SHA" || fail "worktree add failed"
# --ignore-scripts: no PR-controlled lifecycle script runs in this (unsandboxed) shell.
(cd "$WT" && npm ci --silent --ignore-scripts --no-audit --no-fund) || fail "npm ci failed"

# A private CODEX_HOME: same login and model, but none of the user's MCP servers (some have write access to Cloudflare,
# Vercel, ...), plugins or ChatGPT apps, so Codex's only tools are its sandboxed shell and file edits in the worktree.
mkdir -p "$CTX/home"
ln -s "$HOME/.codex/auth.json" "$CTX/home/auth.json"
{ grep -E '^(model|model_reasoning_effort|service_tier) *=' "$HOME/.codex/config.toml" 2>/dev/null || true
  printf '\n[features]\napps = false\n'; } >"$CTX/home/config.toml"

cat >"$CTX/prompt.md" <<EOF
You are an independent reviewer of PR #$PR (head $SHA) in this repository. You did not write it and owe its author nothing: assume it has bugs until you have checked. Be specific and skeptical; skip praise. You run unattended: never ask anything.
Your working directory is a throwaway worktree detached at $SHA. Do not modify tracked files. You have no network: GitHub context is already in files.

Inputs (read all of them):
- $CTX/pr.md: PR title, body and earlier comments (earlier reviews included).
- $CTX/issues.md: the issues the PR references, with comments. The issue is the spec; if the file is empty the PR references no issue and the PR body is the spec.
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
# workspace-write: Codex may run npm test (which writes temp files); shell commands get no network and cannot write
# outside the worktree and temp. ponytail: no timeout (macOS has no coreutils timeout); Ctrl-C the run if it hangs.
if ! CODEX_HOME="$CTX/home" codex exec -s workspace-write -c sandbox_workspace_write.network_access=false \
  -C "$WT" -o "$OUT" - <"$CTX/prompt.md" >"$CTX/codex.log" 2>&1; then
  KEEP=1; fail "codex exec failed; log: $CTX/codex.log"
fi

V=$(head -n 1 "$OUT" 2>/dev/null | tr -d '\r' || true)
case "$V" in
  "VERDICT: APPROVE"|"VERDICT: REQUEST_CHANGES") ;;
  *) KEEP=1; echo "no valid verdict line from codex; output: $OUT" >&2; exit 1 ;;
esac
{ echo "$MARK"; cat "$OUT"; printf '\n\n_reviewer: Codex (%s)_\n' "$(codex --version 2>/dev/null | head -n 1)"; } >"$CTX/body.md"
if [ -n "${CODEX_REVIEW_DRY:-}" ]; then cat "$CTX/body.md"; exit 0; fi
gh pr comment "$PR" --body-file "$CTX/body.md" >/dev/null || { KEEP=1; fail "posting failed; comment: $CTX/body.md"; }
now=$(gh pr view "$PR" --json headRefOid --jq .headRefOid 2>/dev/null || true)
if [ -n "$now" ] && [ "$now" != "$SHA" ]; then echo "note: PR head moved to ${now:0:7} after this review; rerun for the new head" >&2; fi
# Report the verdict that counts for this SHA, not just ours: an earlier REQUEST_CHANGES still blocks the merge.
R=$(verdict) || R=""
[ -n "$R" ] || { sleep 5; R=$(verdict || true); }
[ -n "$R" ] || fail "posted, but could not read back a verdict for ${SHA:0:7}; check PR #$PR by hand"
[ "${R#*$'\n'}" = "$V" ] || echo "note: an earlier verdict for ${SHA:0:7} wins over this one" >&2
printf 'SHA=%s\n%s\n' "$SHA" "$R"
