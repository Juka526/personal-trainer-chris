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
  - Uses `trusted-standards-spec-review`, an untracked copy of `origin/main`'s skill, so the PR can neither predate nor rewrite it. The PR's tracked files stay as pushed. run.sh refuses a PR that symlinks `.claude` or `.claude/skills` (its writes must stay inside the worktree). Reads CLAUDE.md, the PR and its issue. Any step it cannot do makes the verdict REQUEST_CHANGES. If there is no issue, the PR body is the spec.
  - Runs `npm test` and verifies the PR body's claims.
  - Runs the built-in `code-review` skill (correctness).
  - Runs that trusted copy of `standards-spec-review` (vendored mattpocock/skills, MIT): CLAUDE.md and spec conformance.
  - Runs two EGM goldfish subagents ([google/elephant-goldfish-model](https://github.com/google/elephant-goldfish-model), Apache-2.0) in parallel: `egm:egm-codebase-details` (spec vs code, claims, missed reuse) and `egm:egm-zoom-out` (scope beyond the spec). Their only input is `.claude/egm-spec.md`, which run.sh writes from the PR title/body and its closing issues, plus the changed files' paths, never the reviewer's own findings. The reviewer keeps only the findings it confirms in code; the rest go under "판단 보류". If EGM is missing, the comment says so and the review goes on (the one step whose absence alone does not mean REQUEST_CHANGES).
  - Checks this repo's past misses. Only then does it check that earlier findings are resolved.
  - Posts **one** Korean PR comment.
    - Line 1 is `<!-- fresh-review:<sha> -->`.
    - Line 2 is exactly `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`. If several verdicts for one SHA are present when run.sh reads the comments, any REQUEST_CHANGES wins (run.sh stops at the first read that finds one).
  - Read-only, best effort. run.sh writes the reviewer worktree's `.claude/settings.local.json` with `disableAllHooks: true` (this session only; the user's RTK hook would otherwise auto-allow rewritten commands and skip the permission system) and a deny list: edits; git commit/push/checkout/switch/reset/restore/merge/rebase/stash/worktree/branch/tag/update-ref/config and git global options (`-C`, `-c`, `-P`, `--no-pager`, `--git-dir`, `--work-tree`); `gh pr merge/review/edit/close/checkout/create`; `gh api`; `gh secret/variable/label`; git cherry-pick/revert/am/apply/clean/fetch/pull/add/rm/mv/notes; `xargs`; `gh issue` writes; `npm run` and its aliases; `npm exec`; `npx`; wrangler. Anything else goes through auto mode's own checks plus the prompt. `gh pr comment --edit-last` cannot be denied without blocking the verdict comment. The reviewer first checks that commits are denied and that hooks are off.
- **Exit codes**
  - `0`: the verdict is posted. The script prints `SHA=<reviewed head>`, the comment URL and the VERDICT line, and the tab and worktree are gone.
    - `REQUEST_CHANGES`: send plan-build the comment URL via SendMessage.
    - `APPROVE`: merge with `gh pr merge <pr> --squash --match-head-commit <the SHA= line run.sh printed>`, so a push that lands after the review makes the merge fail instead of slipping in. Then deploy from the latest main per CLAUDE.md.
  - `1`: no verdict, or gh/herdr did not answer (then nothing was touched). The message says why.
    - Blocked, stalled (20 min idle without a valid verdict) or timed out: the tab stays open. Read it with `herdr agent read review-<pr>-<sha7> --source recent-unwrapped --lines 120` and show the user what it is asking. Never approve its prompts yourself.
    - In every case, rerun the same command once the cause is handled. It keeps waiting on a reviewer that is still working, and replaces one that is idle, done or gone with a new reviewer (an idle one may have skipped steps or never got the prompt). Reviewers left at an older head of the same PR are removed.
  - `2`: setup failed, and nothing is left behind.
- **Cleanup check.** After exit 0, `git worktree list` shows no `review-*` entry.
- **EGM setup (once per Mac).** `claude plugin marketplace add google/elephant-goldfish-model`, then `claude plugin install egm@egm` (user scope, so nothing in the repo changes). Needs Claude Code 2.1.271 or later, where `omitClaudeMd` keeps CLAUDE.md out of the goldfish context. run.sh's `settings.local.json` allows `Read(~/.claude/plugins/cache/egm/**)` so the subagents can read their persona and standard files without a prompt; it is the only allow rule, and no other plugin gets one.
- **Known limit.** Every tab uses the same GitHub account, so the gate cannot tell who wrote a verdict comment. It trusts that only a reviewer writes line 1 `<!-- fresh-review:<sha> -->`. Never write that marker anywhere else.
- **Known limit.** `npm test` runs the PR's own code with your credentials, so a malicious test could post a fake verdict or write outside the worktree. Fine while every PR comes from our own sessions; do not run this on outside contributors' PRs. Likewise `npm ci --ignore-scripts` still reads the PR's `.npmrc` in the dispatcher's shell, and the PR's own `CLAUDE.md`, `.claude/settings.json`, other `.claude/skills` and `.claude/commands` (so a PR could add one named like the steps the prompt invokes), `.claude/agents` and `.mcp.json` load into the reviewer.
