#!/usr/bin/env bash
# One review request = one fresh Claude: new herdr tab + detached worktree at the PR head.
# It posts exactly one verdict comment on the PR; this script waits for it, then closes the tab and removes the worktree.
#   .claude/skills/fresh-review/run.sh <pr-number>
# Exit 0 = verdict posted (printed), 1 = no verdict (tab left open for a human), 2 = bad setup.
set -euo pipefail
PR=${1:?usage: run.sh <pr-number>}
[ "${HERDR_ENV:-}" = 1 ] || { echo "run inside herdr" >&2; exit 2; }
ROOT=$(git rev-parse --path-format=absolute --git-common-dir | sed 's#/\.git$##')

git -C "$ROOT" fetch -q origin main "+pull/$PR/head:refs/remotes/origin/pr/$PR"
SHA=$(git -C "$ROOT" rev-parse "origin/pr/$PR")
NAME="review-$PR-${SHA:0:7}"
WT="$ROOT/.claude/worktrees/$NAME"
MARK="<!-- fresh-review:$SHA -->"

if gh pr view "$PR" --json comments --jq '.comments[].body' | grep -qF "$MARK"; then
  echo "already reviewed at ${SHA:0:7}"; exit 0
fi

git -C "$ROOT" worktree add -q --detach "$WT" "$SHA"
(cd "$WT" && npm ci --silent --no-audit --no-fund)
TAB=$(herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "$WT" --label "$NAME" --no-focus)
TAB_ID=$(jq -r .result.tab.tab_id <<<"$TAB")
PANE=$(jq -r .result.root_pane.pane_id <<<"$TAB")
# ponytail: permission mode fixed to auto (what these sessions run in); make it an arg if that changes.
herdr agent start "$NAME" --kind claude --pane "$PANE" -- --permission-mode auto >/dev/null

# read -d '' (not \$(cat <<EOF)): macOS bash 3.2 misparses apostrophes in a heredoc inside \$(...).
IFS= read -r -d '' PROMPT <<EOF || true
You are an independent reviewer of PR #$PR (head $SHA). You did not write it and owe its author nothing: assume it has bugs until you have checked. Be specific and skeptical; skip praise.
Read-only: never edit files, commit, push, merge, deploy, apply migrations, or touch remote D1. This worktree is the PR head.

1. Read CLAUDE.md, \`gh pr view $PR\`, \`gh pr diff $PR\`, and the issue it references (\`gh issue view <n> --comments\`).
2. Run \`npm test\` here. Verify every factual claim in the PR body yourself (test counts, row counts, "no migration needed", licenses, deploy steps).
3. Use the code-review skill at high effort on PR $PR for correctness bugs (do not post with it).
4. Use the standards-spec-review skill with fixed point origin/main (spec = the referenced issue).
5. Check this repo's past misses: consent text changed without TERMS_VERSION bump; new per-user table not deleted in deleteUser; query not scoped to user_id; write without mcp:write; annotations not matching behavior; expose rules; migration number vs origin/main; loaders that can half-apply (DELETE then failing INSERT); docs claiming more than the source says.
6. Only then read earlier PR comments and check each earlier finding is actually resolved.
7. Post ONE comment with \`gh pr comment $PR --body-file <file>\`, in Korean, starting with these two lines:
$MARK
VERDICT: APPROVE   (or VERDICT: REQUEST_CHANGES if any Critical or Important finding)
Then findings grouped Critical / Important / Minor, each with file:line, the concrete failure scenario, and the fix; then "판단 보류" listing anything you set aside and why.
8. Reply with only the verdict line and the comment URL.
EOF
herdr agent prompt "$NAME" "$PROMPT" --wait --until done --until idle --until blocked --timeout 2400000 >/dev/null || true

BODY=$(gh pr view "$PR" --json comments --jq ".comments[] | select(.body | contains(\"$MARK\")) | .url + \"\n\" + .body" | head -3)
if [ -z "$BODY" ]; then
  echo "no verdict from $NAME. Tab $TAB_ID and worktree $WT left open. Inspect: herdr agent read $NAME --source recent-unwrapped --lines 120" >&2
  exit 1
fi
herdr agent send-keys "$NAME" ctrl+c ctrl+c >/dev/null 2>&1 || true
herdr tab close "$TAB_ID" >/dev/null
git -C "$ROOT" worktree remove --force "$WT"
echo "$BODY"
