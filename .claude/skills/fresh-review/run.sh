#!/usr/bin/env bash
# One review request = one fresh Claude: new herdr tab + detached worktree at the PR head.
# The reviewer posts one verdict comment; this script waits for that comment (not for the agent's state,
# which goes idle while it waits on background agents), then closes the tab and removes the worktree.
#   .claude/skills/fresh-review/run.sh <pr-number>
# Exit 0 = verdict posted: prints the comment URL and the VERDICT line; tab and worktree are gone.
#      1 = no verdict (reviewer blocked, gone, or timed out). Blocked/timeout leave the tab open for a human;
#          rerun the same command afterwards: it resumes waiting on the live reviewer, or starts a new one.
#      2 = setup failed; nothing is left behind.
set -euo pipefail
PR=${1:?usage: run.sh <pr-number>}
{ [ "${HERDR_ENV:-}" = 1 ] && [ -n "${HERDR_WORKSPACE_ID:-}" ]; } || { echo "run inside herdr" >&2; exit 2; }
ROOT=$(git rev-parse --path-format=absolute --git-common-dir | sed 's#/\.git$##')
git -C "$ROOT" fetch -q origin main "+pull/$PR/head:refs/remotes/origin/pr/$PR"
SHA=$(git -C "$ROOT" rev-parse "origin/pr/$PR")
NAME="review-$PR-${SHA:0:7}"
WT="$ROOT/.claude/worktrees/$NAME"
MARK="<!-- fresh-review:$SHA -->"
TIMEOUT_S=${REVIEW_TIMEOUT_S:-2700}
TAB_ID=""

# The last comment whose first line is MARK and second line exactly a verdict -> "url\nVERDICT: X", else nothing.
# Filtered inside jq: piping gh into grep/head under pipefail can kill gh with SIGPIPE.
Q='[.comments[] | select((.body | split("\n")) as $l | $l[0] == "@MARK@" and (($l[1] // "") | test("^VERDICT: (APPROVE|REQUEST_CHANGES)$")))] | last | select(. != null) | .url + "\n" + (.body | split("\n")[1])'
verdict() { gh pr view "$PR" --json comments --jq "${Q//@MARK@/$MARK}"; }
agent() { herdr agent get "$NAME" 2>/dev/null | jq -r ".result.agent.$1 // empty" || true; }
cleanup() {
  local tab=${TAB_ID:-$(agent tab_id)}
  if [ -n "$tab" ]; then
    herdr agent send-keys "$NAME" ctrl+c ctrl+c >/dev/null 2>&1 || true
    herdr tab close "$tab" >/dev/null 2>&1 || true
  fi
  if [ -d "$WT" ]; then git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || true; fi
}
finish() { cleanup; printf '%s\n' "$1"; exit 0; }

V=$(verdict); [ -n "$V" ] && finish "$V"

if [ -z "$(agent tab_id)" ]; then
  cleanup # a worktree left by an earlier failed run
  trap 'echo "setup failed; cleaned up" >&2; cleanup; exit 2' ERR
  git -C "$ROOT" worktree add -q --detach "$WT" "$SHA"
  # --ignore-scripts: no PR-controlled lifecycle script runs in the dispatcher's shell.
  (cd "$WT" && npm ci --silent --ignore-scripts --no-audit --no-fund)
  TAB=$(herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "$WT" --label "$NAME" --no-focus)
  TAB_ID=$(jq -r .result.tab.tab_id <<<"$TAB")
  PANE=$(jq -r .result.root_pane.pane_id <<<"$TAB")
  # Read-only beyond the prompt: the reviewer reads author-controlled text, so deny the dangerous commands outright.
  # ponytail: permission mode fixed to auto (what these sessions run in); make it an arg if that changes.
  herdr agent start "$NAME" --kind claude --pane "$PANE" -- --permission-mode auto --disallowedTools \
    Edit NotebookEdit "Bash(git push:*)" "Bash(git commit:*)" "Bash(git reset:*)" "Bash(git checkout:*)" \
    "Bash(gh pr merge:*)" "Bash(gh pr review:*)" "Bash(gh pr edit:*)" "Bash(gh pr close:*)" \
    "Bash(wrangler:*)" "Bash(npx wrangler:*)" "Bash(./node_modules/.bin/wrangler:*)" >/dev/null

  IFS= read -r -d '' PROMPT <<EOF || true
You are an independent reviewer of PR #$PR (head $SHA). You did not write it and owe its author nothing: assume it has bugs until you have checked. Be specific and skeptical; skip praise.
You run unattended: never ask the user anything, and do not end your turn until step 7 is done. If a skill or agent runs in the background, wait for it in the foreground.
Read-only: never edit files, commit, push, merge, deploy, apply migrations, or touch remote D1. This worktree is the PR head.

1. Read CLAUDE.md, \`gh pr view $PR\`, \`gh pr diff $PR\`, and the issue it references (\`gh issue view <n> --comments\`). If it references none, the PR body is the spec.
2. Run \`npm test\` here. Verify every factual claim in the PR body yourself (test counts, row counts, "no migration needed", licenses, deploy steps).
3. Use the code-review skill at high effort on PR $PR for correctness bugs (do not post with it).
4. Use the standards-spec-review skill with fixed point origin/main and the spec from step 1.
5. Check this repo's past misses: consent text changed without TERMS_VERSION bump; new per-user table not deleted in deleteUser; query not scoped to user_id; write without mcp:write; annotations not matching behavior; expose rules and feature summary; migration number vs origin/main; loaders that can half-apply (DELETE then failing INSERT); docs claiming more than the source says.
6. Only then read earlier PR comments and check each earlier finding is actually resolved.
7. Post ONE comment with \`gh pr comment $PR --body-file <file>\`, in Korean. Line 1 is exactly:
$MARK
Line 2 is exactly one of \`VERDICT: APPROVE\` or \`VERDICT: REQUEST_CHANGES\` (REQUEST_CHANGES if any Critical or Important finding), with nothing else on the line.
Then findings grouped Critical / Important / Minor, each with file:line, the concrete failure scenario, and the fix; then "판단 보류" listing anything you set aside and why.
8. Reply with only the verdict line and the comment URL.
EOF
  # A prompt sent while Claude is still loading is silently dropped, so confirm the reviewer started working.
  started=""
  for _ in 1 2 3; do
    if herdr agent prompt "$NAME" "$PROMPT" --wait --until working --until blocked --timeout 30000 >/dev/null 2>&1 \
      || [ "$(agent agent_status)" = working ]; then started=1; break; fi
    sleep 10
  done
  [ -n "$started" ] || { echo "reviewer $NAME never started working" >&2; false; }
  trap - ERR
fi

deadline=$((SECONDS + TIMEOUT_S))
while [ "$SECONDS" -lt "$deadline" ]; do
  V=$(verdict || true); [ -n "$V" ] && finish "$V"
  case "$(agent agent_status)" in
    blocked) echo "reviewer $NAME is blocked; tab left open. Read: herdr agent read $NAME --source recent-unwrapped --lines 120" >&2; exit 1 ;;
    "") echo "reviewer $NAME exited without a verdict; rerun to start a new one" >&2; TAB_ID=""; cleanup; exit 1 ;;
  esac
  sleep 30
done
echo "no verdict from $NAME after ${TIMEOUT_S}s; tab left open. Read: herdr agent read $NAME --source recent-unwrapped --lines 120" >&2
exit 1
