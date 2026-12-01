---
name: fresh-review
description: "Review a PR with a brand-new Claude that has never seen the work: new herdr tab, detached worktree at the PR head, adversarial read-only prompt, one verdict comment on the PR, then the tab and worktree are removed. Use for every review request in this repo (first review and every re-review after a push), instead of reviewing in a long-running tab. Says '리뷰 요청', 'PR #N 리뷰', 'fresh review'."
---

# fresh-review

Run on each review request, from the `review-merge` tab (main checkout):

```bash
.claude/skills/fresh-review/run.sh <pr>    # run_in_background; takes 5–45 min
```

- **A new reviewer every time.** Each request gets its own run. A push after a review means a new head SHA, so the next run starts a new Claude. The reviewer has none of the author's or the merger's context, which is the point: a long-running tab drifts friendly. The dispatcher does not review.
- **What the reviewer does** (prompt in `run.sh`): it runs unattended and never asks the user anything.
  - Reads CLAUDE.md, the PR and its issue. If there is no issue, the PR body is the spec.
  - Runs `npm test` and verifies the PR body's claims.
  - Runs the built-in `code-review` skill (correctness).
  - Runs `standards-spec-review` (vendored mattpocock/skills, MIT): CLAUDE.md and spec conformance.
  - Checks this repo's past misses. Only then does it check that earlier findings are resolved.
  - Posts **one** Korean PR comment.
    - Line 1 is `<!-- fresh-review:<sha> -->`.
    - Line 2 is exactly `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`.
  - Read-only. `--disallowedTools` denies edit, commit, push, `gh pr merge/review/edit/close` and `wrangler`, so text in the PR cannot talk it into acting.
- **Exit codes**
  - `0`: the verdict is posted. The script prints the comment URL and the VERDICT line, and the tab and worktree are gone.
    - `REQUEST_CHANGES`: send plan-build the comment URL via SendMessage.
    - `APPROVE`: merge with `gh pr merge <pr> --squash --match-head-commit <sha from the marker>`, so a push that lands after the review makes the merge fail instead of slipping in. Then deploy from the latest main per CLAUDE.md.
  - `1`: no verdict. The message says why.
    - Blocked or timed out: the tab stays open. Read it with `herdr agent read review-<pr>-<sha7> --source recent-unwrapped --lines 120` and show the user what it is asking. Never approve its prompts yourself.
    - In every case, rerun the same command once the cause is handled. It picks up the live reviewer or starts a new one.
  - `2`: setup failed, and nothing is left behind.
- **Cleanup check.** After exit 0, `git worktree list` shows no `review-*` entry.
