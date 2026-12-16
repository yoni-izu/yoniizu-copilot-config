---
name: pr-review
description: "Review a GitHub pull request end-to-end with the reviewer's own style and memoir. Use when: reviewing a PR, drafting review comments, doing a code review, reviewing PRs checked out locally in the workspace (e.g. after review-mgr start), re-reviewing after a force-push/rebase, checking a PR before approving, requesting changes, auditing a code-move/refactor PR, reviewing HW/register/driver code, walking through drafted findings one by one to adjust/polish/reject them, deciding an approve/comment/request-changes verdict."
argument-hint: "PR URL or owner/repo#number, OR 'local' to review checked-out workspace branches; optionally: re-review, walkthrough, draft-only, submit"
---

> **Portal handoff:** For Team Portal/dashboard questions, feature requests,
> UI/API changes, bugs or operations, load
> [portal-maintainer](../portal-maintainer/SKILL.md). Domain records and
> workflows remain owned by this skill; coordinate mixed changes with the maintainer.

# PR Review

Conduct a high-signal code review of a GitHub PR grounded in three things, in priority order:

1. **The review memoir** — kept as an indexed KB under `~/.copilot-private/skills/pr-review/kb/`: the reviewer's accumulated philosophy, always-checks, recurring patterns, approved designs, anti-patterns, and theme-grouped lessons. Load it through `kb.py brief` (Step 0), never by reading the files whole; see [Review KB](#review-kb). `kb.py` screens it for RTL excerpts on every build. Do not copy this private record to the VM.
2. **The reviewer's style** — correctness first, actionable comments, pick battles (3 blockers > 15 nits), respect the author's design, verify every claim against the actual code path.
3. **Your own objective reasoning** — independent technical judgment. The memoir guides; it doesn't replace fresh analysis of *this* PR.

## Review Modes

- **Remote mode** (default, non-RTL only) — a PR URL or `owner/repo#number` is given. Fetch the diff from GitHub.
- **Local workspace mode** (non-RTL only) — the workspace already has repos checked out to author branches (typically via `review-mgr start`). Compute the diff locally from the working tree and map each repo back to its PR. Use this when the user says "review local", "review the workspace", "review the checked-out branches", or when an in-progress `code-review` task with a `workspace` exists. Local mode gives richer context (full files, build, grep, tests) than `gh pr diff`. **All Hard Rules, drafting, approval, and submission steps are identical** — only diff acquisition (Step 1) differs.

## Hard Rules (never violate)

- **Classify every PR and sibling before acquiring content.** Use repo identity
  and changed-file **metadata**, not diff or comment endpoints that return
  `diff_hunk`, to detect RTL repos and HDL files in mixed repos. For any RTL
  content, follow [rtl-vm-policy](../rtl-vm-policy/SKILL.md): ask Neo
  (`~/bin/neo-ask "Review <repo>#<pr>, head branch <b>, base <base>: …"`), which
  fetches the PR ref into its own mirror and returns only paraphrased findings and
  citations. No local checkout, `gh pr diff`, content/search/compare API, raw
  review-thread response, HDL excerpt, patch, or source-bearing log to WSL.
  Treat unknown classification as RTL until resolved. If Neo is
  unavailable, report the prerequisite and do not claim a complete review. Keep
  FW/CSR software review behavior unchanged.
- **Local review alignment: only repos belonging to the reviewed PRs go on PR branches. Every other repo must stay on the workspace revision, never automatically on `main`.** Resolve the workspace revision from its manifest/metadata, honoring per-repo revision overrides. Preserve pinned tags/SHAs. Use `wip` for multi-repo alignment, skip dirty repos, and verify the resulting branch/revision map. Validate saved review snapshots before restoring them; repair snapshots that recorded unrelated repos on `main`. Cross-repo evidence must come from the matching workspace revision.
- **NEVER post reviews, comments, replies, or a verdict to GitHub without explicit user approval.** Draft locally, present for approval, submit only when told.
- **NEVER delete or overwrite a pending review** — it may hold the user's own draft comments. Always inspect existing pending reviews first.
- **NEVER auto-submit a verdict.** Recommend approve / comment / request-changes; the user decides and triggers submission.
- Draft files live under `~/.copilot-private/skills/pr-review/drafts/`. **One report per review pass, never one file per PR**: a tracked review task gets a single `T-NNN-<slug>-<YYYYMMDD-HHMM>.md` covering every PR in the task (one section per PR, see [Draft Template](#draft-template)); an untracked single-PR review uses `pr-<N>-<repo>-<YYYYMMDD-HHMM>.md`.

## Tooling

For non-RTL content, prefer the `gh` CLI in a terminal (`gh pr view`, `gh pr diff`,
`gh pr view --json commits,files,reviews`, `gh api graphql` for pending drafts).
Fall back to the GitHub MCP tools when `gh` is unavailable. For RTL, only
source-free metadata may be fetched locally; Neo (`neo-ask`) handles content.

## Workflow

The steps below run locally only for positively classified non-RTL PRs and
siblings whose free-text content is known safe. RTL or unknown content goes
to Neo (`neo-ask`) only; do not treat an unknown result as software.

### Step 0 — Load the KB brief
Never read the whole KB. As soon as Step 1 has the changed paths and the diff,
save them to temporary files and run:

```bash
python3 ~/.copilot/skills/pr-review/scripts/kb.py brief \
  --paths-file <changed-paths.txt> --diff <pr.diff> --repo <owner>/<repo> [--phase drafting,code-move]
```

The brief holds the core philosophy, the full text of the entries whose
identifiers appear in the diff, and the titles of every other applicable entry.
Read any title that looks relevant with `kb.py show <ID>...`. Phases: `drafting`
(default); add `code-move` for a move/refactor PR; use `re-review` for a
re-review pass and `posting` right before Step 6. Run it once per PR of a
multi-PR task. For an RTL PR there is no local diff: pass the changed paths only.
If `kb.py` exits with an error, report it and go on without the KB rather than
reading its files directly; a lint error can mean an RTL excerpt got in.

### Step 1 — Fetch and understand the PR

**Remote mode:**
1. Resolve the PR (URL or `owner/repo#number`).
2. Pull metadata: title, description, author, base branch, state, mergeable, CI status.
3. **Get the canonical commit list** with `gh pr view <N> --json commits` — do NOT rely on `git log origin/main..HEAD` (may include sibling PRs' commits).
4. **Snapshot the final diff** with `gh pr diff <N>` and treat that snapshot as the source of truth for all findings. Re-pull right before posting (squash/force-push/revert during the review window erases code findings target).
5. Read the changed files for context — not just the hunks. For pure code-move/refactor PRs, hash-compare blobs instead of reading (run the Step 0 brief with `--phase code-move`).

**Local workspace mode:** see [Local Workspace Mode](#local-workspace-mode) below for diff acquisition, then continue with Step 2 unchanged.

### Step 2 — Read existing review state first

**Always inventory every pre-existing comment before forming new findings — never review a PR as if it were untouched.** Existing threads are first-class review inputs: each one is either resolved, still-open, or stale, and that disposition shapes the verdict.

1. **Author's own pending drafts:** fetch via GraphQL `pullRequest.reviews(states: PENDING)` (or `gh api graphql`). Many findings may already be drafted in the author's words — focus on the gaps.
2. **All prior review comments and threads** (yours, other reviewers', and bots
   like Copilot/CI): run
   `python3 ~/.copilot/skills/pr-review/scripts/review_threads.py <PR URL>`
   (`--json` for structured output). It classifies the PR from source-free
   metadata and prints thread text only when every changed file and every
   thread path is software; it never requests diff hunks. Exit status 3 means
   the threads were **not checked** (RTL, renamed files or incomplete
   metadata). That is not "no threads": ask Neo (`neo-ask`) and relay
   paraphrased facts, or report the prerequisite.
   Never use the raw REST review-comments endpoint, which returns diff hunks
   before any local `--jq` filtering.
3. **For each existing comment/thread, determine whether the author attended to it.** This is mandatory, not optional:
   - **Map the thread to its code anchor** and check the *current* diff snapshot (from Step 1) for a change that addresses it. A resolved/outdated thread whose target lines changed is likely handled; an unresolved thread on still-unchanged code is likely open.
   - **Cross-check the commit history** (`gh pr view <N> --json commits`, `git log`) for a fix commit referencing the comment, and read the author's reply on the thread.
   - Classify each prior thread as: **Addressed** (code changed or convincingly answered), **Partially addressed** (some but not all of the ask), **Unaddressed** (no change, no reply, still valid), **Acknowledged-won't-fix** (author declined with rationale), or **Stale/moot** (target code removed).
   - For **Unaddressed** or **Partially addressed** threads that you still agree with, carry them forward as findings (re-anchored to current lines) so they aren't silently lost. For ones you now disagree with, note them in the Dropped/considered section with the reason.
   - **Decide if anything should be added** to an existing thread: a follow-up nudge, a clarification, or a note that a fix is incomplete. Prefer replying on the existing thread over opening a duplicate.
4. **Existing pending review by the user:** inspect it; never clobber it.

### Step 3 — Analyze and form findings
Apply the KB brief plus independent reasoning; `kb.py find <symbol>` looks up what the KB says about an identifier or pattern met in the diff. For each candidate finding:
- Verify the claim against the actual code path — don't flag on suspicion.
- Pull the vendor manual for unfamiliar HW/register code: invoke the relevant IP skill (`pcie-ep-ip`, `su-ip`, `d2d-ip`, `ras-manageability`, etc.). Reading the register-field semantics first can flip the conclusion.
- Classify each finding: **blocker** / **suggestion** / **nit** / **question** / **praise**.
- Pick battles: drop nits that don't hurt readability or maintainability. Distinguish PR-introduced from pre-existing issues; defer the latter to their own PR.

### Step 4 — Draft locally
Write **one** report for the whole review task (all its PRs, a section each) under `~/.copilot-private/skills/pr-review/drafts/` using the template below. Include: per-finding file/line anchor, classification, the comment body, and the *why*. Phrase every comment body per [Comment Phrasing](#comment-phrasing). Add a **Dropped/considered** section recording findings you investigated and discarded (with reason) — this preserves reasoning and feeds the memoir later.

**Attach before presenting.** When reviewing a tracked task (including `review-mgr
start` and `pre-review`), register the report once on the task, with one `--head`
per PR it covers (the exact PR URL and the full head SHA reviewed for that PR):

```bash
rtk proxy python3 ~/.copilot/skills/task-manager/tm.py review-draft T-NNN \
  --file ~/.copilot-private/skills/pr-review/drafts/T-NNN-SLUG-TIMESTAMP.md \
  --head https://github.com/OWNER/REPO/pull/N=FULL_REVIEWED_HEAD_SHA \
  --head https://github.com/OWNER/OTHER/pull/M=FULL_REVIEWED_HEAD_SHA
```

Use the SHAs actually reviewed, not newly fetched heads. One file per task/pass;
use a unique filename for a new pass so earlier reports survive. A re-review pass
that only covers some PRs lists just those `--head`s and says in its summary which
PRs were unchanged. The command returns the attachment `id` and `task_id`; link
the result as `http://127.0.0.1:8787/review-drafts/<task_id>/<id>` (use the actual
portal port if non-default). The portal task exposes one **Open review draft**
button per task. The legacy `--pr-url/--head-sha` form still works (it attaches a
single-PR report to the task) but do not use it for multi-PR tasks.
Check the command succeeded before claiming the task is linked. Report attachment
failures explicitly; keep the saved file for recovery. Never guess a task when
several match; ask. For an untracked remote review, save normally and report that
there is no task attachment; do not create a task without permission.

### Step 5 — Present for approval
Lead with an **Executive summary of the changes** (see below), then show the user the full draft: a **Prior comments** disposition table (each existing thread marked Addressed / Partially / Unaddressed / Won't-fix / Stale, with what the author did and any follow-up to add), findings grouped by severity, a **recommended verdict** (approve / comment / request-changes) with one-line justification, and the dropped list. Call out any unaddressed prior comments explicitly — they often gate the verdict. Ask which comments to post and whether to submit the verdict. Do nothing on GitHub yet.

**Executive summary (always include):** a tight, high-level briefing of *what the PR does* — written for a reader who hasn't seen the diff. Keep it to a few sentences plus a short bullet list. Cover:
- **What & why:** the PR's purpose and the problem it solves, in plain language.
- **Scope:** the main areas touched (files/modules/repos), and for multi-repo sets, the per-repo gist.
- **Notable changes:** the few changes that matter most (new behavior, interface/ABI changes, risk areas), not an exhaustive file list.
- **Verdict at a glance:** the recommended verdict and the single biggest reason for it.
This is a summary of the *changes*, separate from and preceding the findings — it orients the reader before the detailed review.

**Interactive option:** if the user wants to refine findings one at a time before seeing the consolidated draft, run the [Walkthrough](#walkthrough) first — it lets them adjust, question, polish, reclassify, or reject each finding. It's the natural next step after a local review is drafted.

### Step 6 — Submit only what's approved
On explicit approval, post the approved comments and (if instructed) the verdict via `gh`/MCP. Back up the submitted set under `~/.copilot-private/skills/pr-review/drafts/` (e.g. `T-NNN-submitted-<timestamp>.md`, one file per task with a section per PR submitted).

### Step 7 — Update the memoir
After the review, fold genuinely new, reusable lessons into the KB. This is the
only place the memoir is updated; `review-mgr done` hands off to it.

1. For each lesson, `kb.py find` the existing entries on the subject first.
2. If an entry already covers it, sharpen or extend that entry in its topic file
   in place. Otherwise add one:
   `kb.py add --topic <topic> --section Lessons --title "<the rule, stated>"`
   with the entry text on stdin (`--section "Always check"` for a new recurring check).
3. Keep entries tight and principle-first: a title that states the rule, then
   the reason and how to check it. Capture posted and dropped findings, drop
   reasoning and process insights. No PR numbers, SHAs, branch names, line
   numbers, task ids, dates or author names.
4. Run `kb.py build` after any hand edit. It lints (including the RTL screen)
   and regenerates `INDEX.md`; fix what it reports as an error.

Never append a per-review log, and never write into `kb/team/`: that folder is
generated from colleague reviews.

## Review KB

The memoir lives under `~/.copilot-private/skills/pr-review/kb/`. It is private:
never copy it into this repository or to the VM.

| Path | Holds |
|---|---|
| `core.md` | Review philosophy. Always part of the brief. |
| `topics/<topic>.md` | My own lessons, one file per theme, with "Always check" and "Lessons" sections. |
| `team/<topic>.md` | Precedents distilled from colleague reviews. Generated; leads to verify against the code, never rules, never edited by hand. |
| `INDEX.md` | Generated list of every entry, for browsing. A review loads the brief, not this file. |

Every entry has a stable id (`HW-012`), a title that states the rule, and its
text. `~/.copilot/skills/pr-review/scripts/kb.py` is how a review reads and
writes the KB:

| Command | Use |
|---|---|
| `brief --paths-file F --diff D --repo R [--phase P]` | Step 0: core, phase topics, entries matched to the diff, titles of the rest. |
| `show <ID>...` | Read entries in full. |
| `find <term>...` | Search ids, titles, identifiers and text (`--full` prints the matches). |
| `add --topic T --section S --title "..."` | Step 7: append an entry (text on stdin) and rebuild. |
| `build` / `lint` / `stats` | Regenerate the index; check for RTL excerpts, leftover provenance, long and near-duplicate entries; sizes. |

`memoir.md` beside the KB is the pre-split original, kept as a backup. Do not
read or update it.

## Learning from colleague reviews

`~/.copilot/skills/pr-review/scripts/review_learn.py` reads settled review
threads from the FW repos (`review-mgr/references/fw-repos.txt`), distills them
into **team precedents** under `kb/team/`, and measures my drafts against what
colleagues caught. Its store is private: `~/.copilot-private/skills/pr-review/learn.db`.

| Command | Does |
|---|---|
| `daily` | The unattended pass: `harvest`, `calibrate`, `distill`. |
| `harvest [--days N]` | Reads the threads of merged and closed PRs through the same RTL gate as `review_threads.py`. No model. A PR with an HDL file or a renamed file is recorded as skipped, never read. |
| `calibrate` | Scores my drafts against the colleague findings that led to a code change on the same PRs; `stats` prints the recall. |
| `distill [--max-batches N]` | A headless model run with no tools turns undistilled threads into precedents; about one premium request per batch of roughly 70 threads. |
| `precedents list [--all]` / `show` / `reject` / `pin` / `restore <ID>` | Inspect and prune. A rejected precedent is remembered and never comes back. |
| `stats` | What the store holds, the distill backlog and the recall. |

Rules for using precedents in a review:

- A precedent is a lead. Verify it against this PR's code like any other claim
  before it becomes a finding, and phrase the finding as my own
  ([Comment Phrasing](#comment-phrasing)).
- Never copy a precedent into `kb/topics/`. If it proved right in a review I
  ran, Step 7 records the lesson in my words.
- When the user calls a precedent wrong or noise, run `precedents reject <ID>`.
- A precedent is shown only with two or more distinct reviewers behind it, a
  calibration miss, or a pin. The brief lists only those from the repositories
  under review.
- Reviewer names stay in the store. Never put them in a draft, the KB or a
  report, and never rank colleagues.

## Local Workspace Mode

Review PRs from repos already checked out to author branches in the local workspace (typically left by `review-mgr start`). This replaces only the diff-acquisition part of Step 1; everything else (read existing review state, analyze, draft, present, submit, memoir) is unchanged.

### Decide fresh vs. re-review automatically (do this first, every time)
Local mode always begins by determining, **per repo/PR and without asking the user**, whether this is a first look or a re-review — invocation with an explicit `re-review` keyword is only a hint, not a precondition. For each review repo, resolve the last-reviewed baseline SHA with the one rule in [Re-Review](#re-review-force-push--rebase) step 1. Then:
- **No baseline found** → **fresh review**: diff the full working branch against the merge-base (below).
- **Baseline found, current head differs** → **re-review**: follow the [Re-Review](#re-review-force-push--rebase) flow (diff `baseline..new-head`, triage only what changed, carry forward still-open prior findings).
- **Baseline found, head identical** → no new code since the last pass: report that and stop (don't redraft), unless the user explicitly asks for a re-read.

Make this decision independently for each repo in a multi-repo task.

### Resolve which repos/branches/PRs to review
1. **Prefer the review-mgr task store** as the source of truth. Read it with `python3 ~/.copilot/skills/task-manager/tm.py list --category code-review --json`. Do not read stale legacy JSON or edit the database. Pick the in-progress `code-review` task (the one matching the current `workspace`, or ask if several). Each `reviews[]` entry gives `repo`, `branch`, `owner`, `pr_number`, `pr_url`, `author` — this is the local-path-to-PR mapping needed for posting later.
2. **Workspace root:** the task's `workspace` field, else the current `~/projects/<project>/<ws>` root, else cwd. Map repo names to local paths via the workspace manifest (`.repo/manifests/` → `<project name="..." path="...">`). Note the manifest `revision` attribute — that fb/base branch is the diff base, **not** `main`.
3. **Fallback when no store entry exists:** for each repo on a non-base branch, resolve the PR with `gh pr list --head <branch> --repo <owner>/<repo> --json number,url,headRefName`.

### Local preflight: PR recognition and upstream tracking

Before diff acquisition, including re-review and snapshot-restored workspaces, apply
review-mgr's [PR upstream and VS Code review detection](../review-mgr/SKILL.md#pr-upstream-and-vs-code-review-detection)
checklist. A branch at the exact PR commit can still be unrecognized by the extension when
upstream tracking is missing. Resolve the live PR head repository and `headRefName`, match
that repository to a remote, then set/verify the corresponding remote-tracking branch,
subject to approval gates. Explain why that upstream is correct: it tracks the author's
source branch, not the PR base/diff base or workspace revision; `origin` is not guaranteed,
especially for forks. Never force checkout/pull/reset or fabricate tracking for an
unavailable head merely to make the review view appear. Verify recognition from the
affected extension log separately; if unavailable, report it as unverified. Correct Git
tracking does not guarantee the UI auto-focuses; **Go to Review** can open a recognized PR.
This preflight applies to local review only; remote-only review needs no checkout changes.

### Acquire the diff locally
For each review repo:
1. **Confirm the checkout matches expectation:** `git -C <path> rev-parse --abbrev-ref HEAD` must equal the expected `branch`. If it doesn't (dirty, detached, or wrong branch), report and skip — never force-checkout or reset.
2. **Compute the true diff against the merge-base**, so unrelated base advances don't pollute the diff:
   ```bash
   git -C <path> fetch origin <base>            # base = manifest revision / PR base branch
   base_sha=$(git -C <path> merge-base origin/<base> HEAD)
   git -C <path> diff $base_sha..HEAD           # diff snapshot (source of truth)
   git -C <path> log --oneline $base_sha..HEAD  # commit list
   ```
   Cross-check the local head against the PR head SHA (`gh pr view <N> --json headRefOid`) so you're reviewing what's actually on the PR. If they differ, the local branch is stale — `git pull` or warn before proceeding.
3. **Exploit local context:** read full files, `grep`/build/run tests as needed. This is the main advantage over remote mode — use it for second-consumer greps, `BUILD_ASSERT` checks, and verifying claims against the real code path.
4. **For HSI repos, consult the matching `*-ip` skill for code correctness.** When the repo under review is an HSI IP (PCIe EP, PCIe PHY, SE, D2D, …), read the relevant skill (`pcie-ep-ip`, `su-ip`, `d2d-ip`, `ras-manageability`, …) and validate register fields, sequences, and reset/value semantics against its spec/RTL before flagging — the field semantics can flip a finding.

### Continue with the standard flow
- Step 2 (existing review state) and Step 6 (submission) still hit **GitHub** — the author's pending drafts, other reviewers' threads, and posted comments live there. Use the `owner`/`repo`/`pr_number` from the store/`gh` to target the right PR.
- Draft one task report under `~/.copilot-private/skills/pr-review/drafts/` as usual; record the local head SHA reviewed per PR (in each PR section and as a `--head` at registration).
- When done, prefer `review-mgr done <id> <outcome>` so the review task status flows through the review-queue lifecycle; the memoir update stays Step 7 here. **Record the reviewed head SHA(s) in the task notes** (e.g. `reviewed @ <repo>:<sha>`), so the next re-review can diff `that-sha .. new-head` without re-deriving the baseline. That note is one of the two baseline records the Re-Review rule reads.

## Re-Review (force-push / rebase)
When invoked with `re-review` or when the PR changed since the last pass:
1. **Find the last actually-reviewed SHA** — the head from the *previous review pass*, not the head you just recomputed this session. This is the one baseline rule; Local Workspace Mode and `review-mgr` both defer to it. Two records can hold it: (a) this PR's head in the most recent prior task report (its `--head` registration, shown in the portal draft metadata, or the PR section's `Head SHA reviewed` line; for older tasks, the legacy per-PR draft) under `~/.copilot-private/skills/pr-review/drafts/`; (b) the `reviewed @ <repo>:<sha>` note in the task-manager task (written by `review-mgr done`). Use whichever of the two was recorded later; if they cannot be ordered, the report wins. Only when neither exists, fall back to (c) the `commit.oid` GitHub attaches to your last submitted review (`gh pr view <N> --json reviews` / GraphQL `reviews.nodes.commit.oid`). **Never diff a SHA against itself** — if old and new heads match, retrieve the older one from (a)/(b)/(c) before concluding "no new code".
2. **Fetch the old SHA even if it was force-pushed away** (`git fetch origin <old-sha>`; rebases orphan it but it stays fetchable by hash). Then `git diff <old-sha>..<new-sha>` (or `gh pr diff`) and triage per file: scrutinize comment-addressing fixes; glance-and-pass unrelated rebase artifacts (path repaths, CI config, base advances). Don't re-review unchanged files.
3. **Confirm "no new code" by diff, never by head-equality alone.** A rebase changes the head SHA even when your session's recomputed head already matches the PR head; the real question is `old-reviewed-SHA .. current-head`. New files (e.g. a driver split) hide here — list `git diff --name-status <old>..<new>` before claiming nothing changed.
4. Check for silent changes and JIRA ticket renumbering in commit messages (can signal scope change).
5. Re-audit each parked finding against the fresh diff snapshot — drop any whose target code no longer exists.

## Walkthrough

An optional interactive pass that refines a drafted review **one finding at a time**, between Step 4 (draft) and Step 5 (present). When the user says "walkthrough", "walk me through the findings" or "go finding by finding", or wants to adjust, question, polish, reclassify or reject findings after a draft, read [references/walkthrough.md](./references/walkthrough.md) and follow it. It is purely local refinement of the draft: it never touches GitHub, and all Hard Rules still hold.

## Comment Phrasing

How every comment body should read — the reviewer's voice. Applies when drafting (Step 4), polishing in the walkthrough, and anything posted at Step 6. Optimize for a busy author who'll act on a short, sharp comment and ignore a wall of text.

- **Casual but unambiguous.** Write like a colleague at the next desk, not a formal report — but never trade away precision for tone. The reader must know exactly which code and which change is meant.
- **Technically correct and concrete.** Name the exact symbol / line / condition. A short correct sentence beats a hedged paragraph.
- **Assume a competent author.** Skip background they already know and don't re-explain how their own subsystem works — go straight to the point that needs attention.
- **Short.** No one reads long comments. Aim for 1–3 sentences per finding; cut throat-clearing, restated context, and filler.
- **First-person human voice.** These are the reviewer's own comments. Never frame them as AI- or assistant-written, and don't hedge with "it seems the model thinks…"-style framing.
- **Own the knowledge.** When a finding leans on RTL, a vendor manual, another skill, the memoir, or any reference, state the conclusion flatly as your own — never cite the source or imply it was looked up. Paraphrase RTL behavior without reproducing HDL.

## Draft Template

One report per review task (or per untracked review): a task-level summary and index, then one section per PR with its own verdict, prior comments and findings. Before writing a draft (Step 4), read [references/draft-template.md](./references/draft-template.md) and use that layout exactly.
