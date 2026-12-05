---
name: fresh-review
description: "Review a PR with a brand-new reviewer that has never seen the work. Default: one `codex exec` run (codex.sh) sandboxed in a detached worktree with no network, verdict posted by the script. Fallback: a brand-new Claude in a new herdr tab, detached worktree at the PR head, adversarial read-only prompt, one verdict comment on the PR, then the tab and worktree are removed. Use for every review request in this repo (first review and every re-review after a push), instead of reviewing in a long-running tab. Says '리뷰 요청', 'PR #N 리뷰', 'fresh review'."
---

# fresh-review

Run on each review request, from the `review-merge` tab (main checkout):

```bash
.claude/skills/fresh-review/codex.sh <pr>  # default: Codex reviewer; run_in_background
.claude/skills/fresh-review/run.sh <pr>    # fallback when Codex is unavailable: new Claude tab; 5–45 min
```

## Codex reviewer (`codex.sh`, default)
- One `codex exec` run per request, in its own detached worktree at the PR head (`.claude/worktrees/codex-review-<pr>-<sha7>.XXXX`, unique per run so a second run never deletes the first one's), removed when the script ends.
- Isolation:
  - Shell commands run in sandbox `workspace-write` with network off: `npm test` works, but nothing can reach GitHub, push, merge or deploy, and writes stay in the worktree and temp.
  - A private `CODEX_HOME` reuses the login (`auth.json` symlink) and model settings, but loads none of the user's MCP servers (Cloudflare, Vercel, …), plugins or ChatGPT apps. So Codex has no tool that writes outside the sandbox. Checked with a tool listing: only built-ins (shell, file edits, web search, image view, sub-agents).
- The script fetches the PR body, earlier comments, every referenced issue and `origin/main`'s `standards-spec-review` into a temp folder for Codex to read. If the PR or a referenced issue cannot be read, it stops with exit 2 instead of reviewing without the spec. A `#n` that is a PR is skipped.
- It posts Codex's final message as the comment: line 1 `<!-- fresh-review:<sha> -->` (added by the script), line 2 the verdict, a last line naming Codex.
- Then it re-reads all verdicts for that SHA with run.sh's filter (any REQUEST_CHANGES wins; `test/fresh-review.test.js` pins that both scripts use the same filter) and prints `SHA=`, that URL and VERDICT line. So the merge gate is the same as run.sh's.
- Exit codes: 0 = posted. 1 = Codex gave no valid verdict line (nothing posted; output path printed). 2 = setup, context, `codex exec` or posting failed.
- `CODEX_REVIEW_DRY=1` prints the comment instead of posting it.
- Known limit: `npm ci --ignore-scripts` still runs in the dispatcher's shell, and `npm test` runs PR code (inside Codex's sandbox). Fine for our own sessions' PRs, not for outside contributors. No timeout (macOS has no `timeout`): Ctrl-C a hung run.

## Claude reviewer (`run.sh`, fallback)

- **A new reviewer every time.** Each request gets its own run. A push after a review means a new head SHA, so the next run starts a new Claude. The reviewer has none of the author's or the merger's context, which is the point: a long-running tab drifts friendly. The dispatcher does not review.
- **What the reviewer does** (prompt in `run.sh`): it runs unattended and never asks the user anything.
  - Uses `trusted-standards-spec-review`, an untracked copy of `origin/main`'s skill, so the PR can neither predate nor rewrite it. The PR's tracked files stay as pushed. run.sh refuses a PR that symlinks `.claude` or `.claude/skills` (its writes must stay inside the worktree). Reads CLAUDE.md, the PR and its issue. Any step it cannot do makes the verdict REQUEST_CHANGES. If there is no issue, the PR body is the spec.
  - Runs `npm test` and verifies the PR body's claims.
  - Runs the built-in `code-review` skill (correctness).
  - Runs that trusted copy of `standards-spec-review` (vendored mattpocock/skills, MIT): CLAUDE.md and spec conformance.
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
- **Known limit.** Every tab uses the same GitHub account, so the gate cannot tell who wrote a verdict comment. It trusts that only a reviewer writes line 1 `<!-- fresh-review:<sha> -->`. Never write that marker anywhere else.
- **Known limit.** `npm test` runs the PR's own code with your credentials, so a malicious test could post a fake verdict or write outside the worktree. Fine while every PR comes from our own sessions; do not run this on outside contributors' PRs. Likewise `npm ci --ignore-scripts` still reads the PR's `.npmrc` in the dispatcher's shell, and the PR's own `CLAUDE.md`, `.claude/settings.json`, other `.claude/skills` and `.claude/commands` (so a PR could add one named like the steps the prompt invokes), `.claude/agents` and `.mcp.json` load into the reviewer.
