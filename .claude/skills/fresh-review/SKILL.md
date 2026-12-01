---
name: fresh-review
description: "Review a PR with a brand-new Claude that has never seen the work: new herdr tab, detached worktree at the PR head, adversarial prompt, one verdict comment on the PR, then the tab and worktree are removed. Use for every review request in this repo (first review and every re-review after a push), instead of reviewing in a long-running tab. Says '리뷰 요청', 'PR #N 리뷰', 'fresh review'."
---

# fresh-review

Run on each review request, from the `review-merge` tab (main checkout):

```bash
.claude/skills/fresh-review/run.sh <pr>    # run_in_background; takes 5–40 min
```

- **New reviewer every time.** One run per request. A push after review means a new head SHA, so a new run with a new Claude. The reviewer has none of the author's or the merger's context, which is the point: a long-running tab drifts friendly.
- **What the reviewer does** (prompt in `run.sh`):
  - reads CLAUDE.md, the PR and its issue, and runs `npm test`
  - verifies the PR body's claims
  - runs the built-in `code-review` skill for correctness
  - runs `standards-spec-review` (vendored mattpocock/skills, MIT) to check the code against CLAUDE.md and the issue
  - checks this repo's past misses
  - only then checks that earlier findings are resolved
  - posts **one** Korean PR comment that starts with `<!-- fresh-review:<sha> -->` and `VERDICT: APPROVE|REQUEST_CHANGES`
  - is read-only: it never edits, pushes, merges or deploys
- **Exit codes**
  - `0`: verdict posted. The script prints the comment URL and first lines, closes the tab and removes the worktree.
    - `REQUEST_CHANGES`: tell plan-build via SendMessage, with the comment URL.
    - `APPROVE`: squash merge, then deploy from the latest main per CLAUDE.md.
  - `1`: no verdict. The reviewer is blocked or stalled, and the tab is left open. Read it with `herdr agent read review-<pr>-<sha7> --source recent-unwrapped --lines 120`. Show the user what it is asking. Never approve its prompts yourself, and never resend the prompt blindly.
- **Merge gate.** Merge only on an `APPROVE` whose marker SHA equals the PR's current head (`gh pr view <pr> --json headRefOid`). The merger may still block on its own findings, but it does not override a `REQUEST_CHANGES`.
- **Cleanup check.** `git worktree list` should show no `review-*` entries left behind after exit 0.
