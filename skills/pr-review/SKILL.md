---
name: pr-review
description: "Review a GitHub pull request end-to-end with the reviewer's own style and memoir. Use when: reviewing a PR, drafting review comments, doing a code review, reviewing PRs checked out locally in the workspace (e.g. a review workspace the Team Portal prepared), an automatic HSI feature review started by the Team Portal, closing out a review pass, re-reviewing after a force-push/rebase, checking a PR before approving, requesting changes, auditing a code-move/refactor PR, reviewing HW/register/driver code, walking through drafted findings one by one to adjust/polish/reject them, deciding an approve/comment/request-changes verdict."
argument-hint: "PR URL or owner/repo#number, OR 'local' to review checked-out workspace branches; optionally: re-review, walkthrough, draft-only"
---

> **Portal handoff:** For Team Portal/dashboard questions, feature requests,
> UI/API changes, bugs or operations, load
> [portal-maintainer](../portal-maintainer/SKILL.md). Domain records and
> workflows remain owned by this skill; coordinate mixed changes with the maintainer.

# PR Review

Conduct a high-signal code review of a GitHub PR grounded in three things, in priority order:

1. **The review memoir** — kept as an indexed KB under `~/.copilot-private/skills/pr-review/kb/`: the reviewer's accumulated philosophy, always-checks, recurring patterns, approved designs, anti-patterns, and theme-grouped lessons. Load it through `kb.py brief` (Step 0), never by reading the files whole; see [Review KB](#review-kb). `kb.py` screens it for RTL excerpts on every build. Do not copy this private record to the VM.
2. **The reviewer's style** — correctness first, actionable comments, pick battles (3 blockers > 15 nits), respect the author's design, verify every claim against the actual code path.
3. **Your own objective reasoning** — independent technical judgment, checked against the
   architecture record and the RTL where a finding depends on them: `fw-arch`, `hw-arch`,
   `sw-arch` and Neo, as described under [Consult the experts](#consult-the-experts).
   The memoir guides; it doesn't replace fresh analysis of *this* PR.

## Review Modes

- **Remote mode** (default, non-RTL only) — a PR URL or `owner/repo#number` is given. Fetch the diff from GitHub.
- **Local workspace mode** (non-RTL only) — the workspace already has repos checked out to author branches (prepared by the Team Portal for an [automatic review](#automatic-reviews), by taking the review on by hand in the portal's **Reviews** section or assigning it to a workspace in **Workspaces**, or [by hand](#aligning-a-workspace-by-hand)). Compute the diff locally from the working tree and map each repo back to its PR. Use this when the user says "review local", "review the workspace", "review the checked-out branches", or when an in-progress `code-review` task with a `workspace` exists. Local mode gives richer context (full files, build, grep, tests) than `gh pr diff`. **All Hard Rules, drafting and presentation steps are identical** — only diff acquisition (Step 1) differs.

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
- **You never post to GitHub.** Reviews, comments, thread replies and verdicts are posted only by [`scripts/review_post.py`](./scripts/review_post.py), which the Team Portal runs when the user presses **Post comments** or **Post verdict** on the review in the **Reviews** section; that click, on the plan the portal shows, is the approval. Your job ends with the report and its findings file. Never call a `gh`/MCP/API write endpoint for a review, and never run `review_post.py post` yourself; `validate` and `plan` only read and are allowed.
- **NEVER delete or overwrite a pending review** — it may hold the user's own draft comments. Always inspect existing pending reviews first. The posting script refuses a PR on which the user has a pending review.
- **An approval is always the user's own choice.** Recommend approve / comment / request-changes in the report and the findings file; the user picks the verdict per PR in the portal.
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
re-review pass; add `posting` before writing the findings file (Step 4), whose
comment bodies are posted as written. Run it once per PR of a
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

**Always inventory every pre-existing comment before forming new findings — never review a PR as if it were untouched.** Existing threads are first-class review inputs: each one is either resolved, still-open, or stale, and that disposition shapes the verdict. HSI team members review each other's PRs, so expect teammate reviews on any PR: weigh their findings and never duplicate what a teammate already raised.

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
- Before concluding on anything that rests on how the hardware or the architecture behaves, [consult the experts](#consult-the-experts): the IP skill of every IP the diff touches (`pcie-ep-ip`, `d2d-ip`, `su-ip`, `noc-ip`, `psoc-ip`, any other `*-ip`) and Neo for the hardware, `fw-arch`, `hw-arch` and `sw-arch` for the architecture record. Reading the register-field semantics or the owning contract first can flip the conclusion.
- Classify each finding: **blocker** / **suggestion** / **nit** / **question** / **praise**.
- Pick battles: drop nits that don't hurt readability or maintainability. Distinguish PR-introduced from pre-existing issues; defer the latter to their own PR.
- While tracing the code paths, note what depends on the changed code: it decides the PR's [impact score](#impact-score).

### Consult the experts

Every review that touches hardware behavior, an IP's registers or protocol, a boundary
between components, or a documented responsibility checks its findings against the
sources below before they go into the draft. Consult when a finding (or a dropped one) depends on the answer, not
ceremonially for every PR; but a PR on init, reset, a shared interface, a register
sequence or a cross-repo contract almost always has such a finding. Each is read-only.

| Source | Ask it when | How |
|---|---|---|
| **`fw-arch`** — the FW architecture record (`Elmnt-Internal/module.arch.sw.specs`, checkout `~/fw-arch`) | The PR adds or changes an interface between components or repos, moves a responsibility (who owns a register class, a flow, a notification), claims to implement a requirement, or a finding is about where code belongs. Also for terminology the comment should use. | Invoke the `fw-arch` skill with the question and the PR's project. It distinguishes an adopted requirement from a draft or a proposal; keep that distinction in the finding. |
| **The IP skills** — one per hardware block: `pcie-ep-ip`, `d2d-ip`, `su-ip`, `noc-ip`, `psoc-ip`, and any other `*-ip` skill installed under `~/.copilot/skills/` (list them with `ls -d ~/.copilot/skills/*-ip`); `ras-manageability` for RAS, PLDM/MCTP and manageability protocol detail | The diff touches that IP's driver or its registers: a register sequence or field, a reset value, an interrupt or status bit, a PHY, link or protocol state machine, an init ordering, a capability or configuration space, a DT binding for the block. Map the repo to the skill: `ip.pcie.sw.fw.ep` → `pcie-ep-ip`, `ip.d2d.sw.fw` → `d2d-ip`, `ip.su*`/C2C → `su-ip`, `ip.noc.sw.fw` → `noc-ip`, `ip.psoc.*` and `project.*.psoc_*` → `psoc-ip`; a shared-infra or project repo that programs an IP's registers gets that IP's skill too. | Invoke the IP skill with the register, field, flow or symbol in question and the project. It reads the vendor manual or internal spec and asks Neo for RTL where the document is silent. Check the documented semantics (width, access type, reset, side effects, required ordering) against what the code does before drafting the finding; a PR touching two IPs consults both. |
| **`hw-arch`** — chip-wide hardware architecture | The change assumes a system-level hardware behavior: boot and reset ordering, address spaces and isolation, security levels, RAS and error flows, power and thermal, multi-die topology, cross-IP ownership. | Invoke `hw-arch`; it pulls the project (`iridium-prj`, `atlantic-prj`, `atlantic2-prj`) and IP skills it needs for the system picture. For one IP's own registers and protocol, go to that IP skill directly (row above). |
| **`sw-arch`** — the SW architecture workflows and specs | A contract, decision or requirement needs explaining from its sources (`sw-arch-explain`); the PR itself changes a specification document (`sw-arch-review-spec`, `sw-arch-guide-review` for a large spec diff); or the question is a SW-side interface (kernels, serving, memory layout) answered by `swarch-specs` with quoted spec sections. | Invoke the named `sw-arch-*` skill or `swarch-specs`. Spec documents in a PR get the spec review in addition to this skill's code review, in the same report. |
| **Neo** — RTL ground truth, through `~/bin/neo-ask` only ([rtl-vm-policy](../rtl-vm-policy/SKILL.md)) | A finding rests on what the silicon does: a register's reset value and which reset clears it, sticky or write-one-to-clear semantics, whether a status bit is level or latched, interrupt source masking, a field's width or encoding, timing of a ready/done bit, a strap or fuse effect. | `~/bin/neo-ask --chip a1\|a2 "<one precise question naming register/field/signal and the behavior you need>"`. Ask targeted questions, one behavior each. Use only Neo's paraphrased answer and its citation; never request or relay HDL, and never send RTL PR content from this skill. If Neo is unavailable, the finding stays `[unverified]` and the [impact score](#impact-score) goes up one level, as for any part you could not verify. |
| **Morpheus** — how today's firmware works across repos, read through the readers of the ai-toolkit `morpheus` plugin | A finding depends on code outside the diff: who calls a changed function, the other side of an interface, the flow the change sits in, whether a second consumer exists, or what the specs intend for that flow. | `python3 <scripts>/fw_source.py callers\|refs\|flow\|def\|grep ...` for the firmware and `fw_specs.py` beside it for the specs, where `<scripts>` is `~/ai-toolkit/plugins/teams/fw/morpheus/skills/morpheus/scripts` on the VM (an automatic review's prompt gives the directory). Run them from a repo directory of the workspace, not from the workspace root; they only read. |

Rules:
- **Check, then decide.** Form the candidate finding from the code first, then verify the
  premise with the source. A source that contradicts the finding kills it; record that
  under *Dropped / considered* with what was checked.
- **A disagreement between the code and the architecture record is itself a finding.**
  Say which document and clause (requirement id, section) the code departs from. If
  the record is a draft or a proposal, raise it as a question, not a blocker.
- **Keep the architecture's words.** When the record names a concept (an owner, a
  mechanism, a stage), use its term in the comment rather than the PR's local one.
- **Record what was consulted** in the report's `Checked against` line per PR
  (source, document or section, Neo's chip and mirror revision), so the user can
  re-verify. The posted comments still follow [Comment Phrasing](#comment-phrasing):
  own the conclusion, never cite the source in the comment.
- **Never read RTL** to answer any of this yourself; Neo is the only RTL path.

### Impact score

Every PR you review gets an **impact score**, 1 to 5: how much this change can affect
the overall functionality of the project if it is wrong. The user reads it in the
portal to decide whether to review every line themselves, skim, or post your review
as it is, so it must be honest and conservative. It measures what the change
*touches and can break*, not how good the PR is: a clean PR on the boot path is
still high, a sloppy README edit is still 1. Findings and the verdict say how good it is.

| Score | Meaning | Typical changes |
|---|---|---|
| 1 None | No effect on what the product does. | Docs, comments, formatting, CI/tooling, tests only. |
| 2 Low | A corner off the main flows; a mistake stays in that corner. | Debug/diagnostic code, logs, a leaf option behind a flag, an error message. |
| 3 Moderate | Normal operation of one feature or driver; a mistake breaks that feature, not the system. | A driver's internal logic, one feature's flow, a new self-contained feature. |
| 4 High | Code other features depend on; a mistake can break several features or products. | Shared/common code, init and bring-up sequence, interfaces between repos (APIs, register maps, message formats), interrupt/concurrency, reset, power and error-handling paths. |
| 5 Critical | The system may not boot or link up, data or hardware state may be corrupted, or it is hard to take back. | Boot-critical or security-relevant code, flash layout, persistent data, protocol compatibility, a large rework across repos. |

Rules:
- Judge from the code paths the diff changes and who calls them (use the workspace), not from the PR title or size. A two-line change in a shared helper can be a 4.
- Between two levels, take the higher. Raise by one level when you could not verify how the change behaves: no build or test evidence, an area you could not trace, or a part reviewed only through Neo.
- Give the score per PR with a one-line reason that names what is affected ("changes the link-training retry used by every port"), not a restatement of the level.
- Write it in the PR section of the report and in the findings file (`impact`); the portal shows the highest score of the feature's PRs.

### Step 4 — Draft locally
Write **one** report for the whole review task (all its PRs, a section each) under `~/.copilot-private/skills/pr-review/drafts/` using the template below. Include: per-finding file/line anchor, classification, the comment body, and the *why*. Phrase every comment body per [Comment Phrasing](#comment-phrasing). Add a **Dropped/considered** section recording findings you investigated and discarded (with reason) — this preserves reasoning and feeds the memoir later.

**Write the findings file.** Beside the report, write `<report name without .md>.findings.json`
as described in [references/draft-template.md](./references/draft-template.md#findings-file):
per PR the reviewed head SHA, the recommended verdict, the [impact score](#impact-score)
and every finding of the
report (repo-relative path, line, severity, the exact comment body). It is what the
portal posts, word for word, so it must say the same as the report. Check it:

```bash
rtk proxy python3 ~/.copilot/skills/pr-review/scripts/review_post.py validate \
  ~/.copilot-private/skills/pr-review/drafts/T-NNN-SLUG-TIMESTAMP.findings.json
```

A report without a findings file can be read in the portal but not posted.

**Attach before presenting.** When reviewing a tracked task (including an
[automatic review](#automatic-reviews)), register the report once on the task, with one `--head`
per PR it covers (the exact PR URL and the full head SHA reviewed for that PR).
Registration picks up the findings file and fails when it does not cover exactly
these PRs at these heads:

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
portal port if non-default). The review's row in the portal **Reviews** section
then offers **View review**, **Post comments** and **Post verdict**. The legacy `--pr-url/--head-sha` form still works (it attaches a
single-PR report to the task) but do not use it for multi-PR tasks.
Check the command succeeded before claiming the task is linked. Report attachment
failures explicitly; keep the saved file for recovery. Never guess a task when
several match; ask. For an untracked remote review, save normally and report that
there is no task attachment; do not create a task without permission.

### Step 5 — Present the review
Lead with an **Executive summary of the changes** (see below), then show the user the full draft: a **Prior comments** disposition table (each existing thread marked Addressed / Partially / Unaddressed / Won't-fix / Stale, with what the author did and any follow-up to add), findings grouped by severity, a **recommended verdict** (approve / comment / request-changes) with one-line justification, the **impact score** with its reason, and the dropped list. Call out any unaddressed prior comments explicitly — they often gate the verdict. Point the user to the review's row in the portal **Reviews** section for posting. If they want findings changed, dropped or reworded first, update the report and the findings file together, validate and register again. Do nothing on GitHub.

**Executive summary (always include):** a tight, high-level briefing of *what the PR does* — written for a reader who hasn't seen the diff. Keep it to a few sentences plus a short bullet list. Cover:
- **What & why:** the PR's purpose and the problem it solves, in plain language.
- **Scope:** the main areas touched (files/modules/repos), and for multi-repo sets, the per-repo gist.
- **Notable changes:** the few changes that matter most (new behavior, interface/ABI changes, risk areas), not an exhaustive file list.
- **Verdict at a glance:** the recommended verdict and the single biggest reason for it.
This is a summary of the *changes*, separate from and preceding the findings — it orients the reader before the detailed review.

**Interactive option:** if the user wants to refine findings one at a time before seeing the consolidated draft, run the [Walkthrough](#walkthrough) first — it lets them adjust, question, polish, reclassify, or reject each finding. It's the natural next step after a local review is drafted.

### Step 6 — Posting (the user's, in the portal)
Posting is not a step you perform. In the portal **Reviews** section the user presses **Post comments** (the findings as one comment-only review per PR) or **Post verdict** (approve / comment / request changes per PR, preselected to your recommendation; findings not yet posted go with it). The portal first shows what would be posted and what stops it (PR closed, a pending review of the user's, head moved since the review), then runs `review_post.py`. Which severities are posted is a portal setting (Settings › Reviews; praise is off by default). The script records every post in `<report>.posted.json` so no finding is posted twice, backs the posted set up as `T-NNN-submitted-<timestamp>.md` beside the report, and the portal records the user's verdict on the review. To preview without posting: `review_post.py plan <findings file> [--mode verdict]`.

### Step 7 — Update the memoir
After the review, fold genuinely new, reusable lessons into the KB. This is the
only place the memoir is updated.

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
threads from the FW repos (`task-manager/references/fw-repos.txt`), distills them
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

Review PRs from repos already checked out to author branches in the local workspace (see [Review Modes](#review-modes) for who prepares it). This replaces only the diff-acquisition part of Step 1; everything else (read existing review state, analyze, draft, present, memoir) is unchanged.

### Decide fresh vs. re-review automatically (do this first, every time)
Local mode always begins by determining, **per repo/PR and without asking the user**, whether this is a first look or a re-review — invocation with an explicit `re-review` keyword is only a hint, not a precondition. For each review repo, resolve the last-reviewed baseline SHA with the one rule in [Re-Review](#re-review-force-push--rebase) step 1. Then:
- **No baseline found** → **fresh review**: diff the full working branch against the merge-base (below).
- **Baseline found, current head differs** → **re-review**: follow the [Re-Review](#re-review-force-push--rebase) flow (diff `baseline..new-head`, triage only what changed, carry forward still-open prior findings).
- **Baseline found, head identical** → no new code since the last pass: report that and stop (don't redraft), unless the user explicitly asks for a re-read.

Make this decision independently for each repo in a multi-repo task.

### Resolve which repos/branches/PRs to review
1. **Prefer the task store** as the source of truth. Read it with `python3 ~/.copilot/skills/task-manager/tm.py list --category code-review --json`. Do not read stale legacy JSON or edit the database. Pick the in-progress `code-review` task (the one matching the current `workspace`, or ask if several). Each `reviews[]` entry gives `repo`, `branch`, `owner`, `pr_number`, `pr_url`, `author` — this is the local-path-to-PR mapping the findings file needs.
2. **Workspace root:** the task's `workspace` field, else the current `~/projects/<project>/<ws>` root, else cwd. Map repo names to local paths via the workspace manifest (`.repo/manifests/` → `<project name="..." path="...">`). Note the manifest `revision` attribute — that fb/base branch is the diff base, **not** `main`.
3. **Fallback when no store entry exists:** for each repo on a non-base branch, resolve the PR with `gh pr list --head <branch> --repo <owner>/<repo> --json number,url,headRefName`.

### Local preflight: PR recognition and upstream tracking

Before diff acquisition, including re-review and snapshot-restored workspaces, apply the
[PR upstream and VS Code review detection](./references/pr-upstream-detection.md)
checklist. A branch at the exact PR commit can still be unrecognized by the extension when
upstream tracking is missing. Resolve the live PR head repository and `headRefName`, match
that repository to a remote, then set/verify the corresponding remote-tracking branch,
subject to approval gates. Explain why that upstream is correct: it tracks the author's
source branch, not the PR base/diff base or workspace revision; `origin` is not guaranteed,
especially for forks. Never force checkout/pull/reset or fabricate tracking for an
unavailable head merely to make the review view appear. Verify recognition from the
affected extension log separately; if unavailable, report it as unverified. Correct Git
tracking does not guarantee the UI auto-focuses; **Go to Review** can open a recognized PR.
This preflight applies to local review the user follows in VS Code; remote-only review needs
no checkout changes, and an [automatic review](#automatic-reviews) skips it (it never changes
the workspace).

### Acquire the diff locally
For each review repo:
1. **Confirm the checkout matches expectation:** `git -C <path> rev-parse --abbrev-ref HEAD` must equal the expected `branch` (in an [automatic review](#automatic-reviews): the local branch the portal's prompt names). If it doesn't (dirty, detached, or wrong branch), report and skip — never force-checkout or reset.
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
- Step 2 (existing review state) still reads **GitHub** — the user's pending drafts, other reviewers' threads, and posted comments live there. Use the `owner`/`repo`/`pr_number` from the store/`gh` to target the right PR. The findings file always carries the GitHub PR URL and repo-relative paths, never workspace paths.
- Draft one task report under `~/.copilot-private/skills/pr-review/drafts/` as usual; record the local head SHA reviewed per PR (in each PR section and as a `--head` at registration).
- When done, [close out the pass](#closing-out-a-review-pass); the memoir update stays Step 7 here. **Record the reviewed head SHA(s) in the task notes** (e.g. `reviewed @ <repo>:<sha>`), so the next re-review can diff `that-sha .. new-head` without re-deriving the baseline. That note is one of the two baseline records the Re-Review rule reads.

### Aligning a workspace by hand

The portal normally prepares the checkout: an [automatic review](#automatic-reviews), or
assigning the review to a workspace in its **Workspaces** section (PR repos on their PR
branches, everything else on the workspace revision, as a queued action with progress).
Align by hand only when the user asks ("check out the review", "align the workspace"):

1. **Classify first** (Hard Rules): never align a local RTL checkout.
2. **Occupancy.** Check the slot with `tm.py workspaces`; claim a free one with
   `tm.py assign <id> <ws>`. A slot held by another task or an ad-hoc hold is not
   clobbered: report the conflict and let the user decide.
3. **PR repos** go on the PR's real branch name: `git fetch origin <branch>` then
   `git checkout <branch>`; when the remote ref is gone (renamed, force-pushed, fork),
   `git fetch origin pull/<pr>/head:<branch>`. Do not invent `pr-NNN` branches. One PR
   per repo: a second PR of the same repo belongs to its own review.
4. **Every other repo** stays on the workspace revision (manifest/metadata, per-repo
   overrides and pinned tags/SHAs honored), never automatically `main`. Use `wip` for
   multi-repo operations, never raw multi-repo Git loops.
5. **Verify** each PR repo's HEAD against the live PR head, then run the
   [upstream preflight](#local-preflight-pr-recognition-and-upstream-tracking).
6. Mark the pass started with `tm.py review-update <id> in-progress` and report which
   repos are on review branches, which on the workspace revision (name it), and what
   was skipped and why.

**Dedicated review workspaces are disposable.** In a workspace registered with
`purpose: review` (not merely one a review happens to be assigned to), switching between
reviews may discard local changes and local-only commits: no stash, backup or snapshot
is needed, the latest PR heads (force-pushed ones included) take priority over local
branch state, and its Free/Sync (portal, or `tm.py release`) discards local work without
a prompt. Use the `wip` destructive alignment operations with `--yes` from the WIP root.
Review reports, attachments, notes and reviewed-head evidence live outside the checkout
and are never disposable. Occupancy checks, the RTL gate and PR-base/workspace-revision
mismatch warnings still apply.

**Everywhere else:** no destructive resets; a dirty repo or a blocked checkout is skipped
and reported, and any destructive operation needs explicit approval. Save the verified
alignment as a snapshot (`cd <wip_root> && wip scan && wip save review-<task-id>`); the
portal's alignment restores it on the next assignment. A snapshot is never authority
for current PR heads: validate it (non-review repos on the workspace revision, not
`main`) before `wip load review-<task-id> && wip all checkout`, and re-verify heads and
upstream tracking afterwards.

### Closing out a review pass

After the user posted (or decided not to), or when they stop a pass:

1. **Return the workspace.** Free it in the portal's Workspaces section or with
   `tm.py release <id> -n "reviewed @ <repo>:<sha>"` (frees the slot, leaves the status
   alone, records the baseline note). A dedicated review workspace is reset on Free;
   elsewhere return every repo to the workspace revision with `wip all return` after
   confirming its upstream map matches that revision (overrides and pins included),
   skipping and reporting dirty repos. When the review is closing, remove its snapshot:
   `rm -f ~/.wip/saved/review-<task-id>.wip`.
2. **Status.** A verdict posted through the portal is recorded on the review by the
   portal. For anything that happened outside it, `tm.py review-update <id>
   <review_status> [--pr N]`; the task status is derived by `tm.py` (see the
   task-manager skill: comments or changes-requested park the review as `blocked`,
   approval keeps it `in-progress`, only every PR merged makes it `done`). Never mark a
   review `done` after non-approval feedback.
3. **Memoir:** Step 7, once per pass.

## Automatic reviews

The Team Portal reviews HSI feature deliveries on its own: it finds the open, ready PRs
of the HSI repos, bundles the PRs delivered together into one review (`T-NNN`),
prepares a review workspace and starts this skill through `ai-run`, unattended. Its
prompt names the review, the workspace, every PR with its repo path, local branch, base
and **reviewed head**, and the related PRs. Such a run is **local workspace mode,
draft-only**, with these differences. Where they conflict with the rest of this file,
they win.

- **Nobody is there to ask.** Never wait for an answer; decide from this file, or stop
  as described under "No partial report".
- **The workspace is prepared and is not yours to change.** Every repo is synced to the
  latest base and each PR is checked out at exactly its reviewed head, on the local
  branch the prompt names. That list overrides this skill's own expectations: the
  local branch may differ from the PR's branch name (`review/pr-<N>`), and the reviewed
  head is the one in the prompt even if the PR moved on since; do not compare it to the
  live head and do not "catch up". Never fetch, pull, check out, reset, stash, commit
  or modify a file in the workspace, and never run `wip`. Skip the upstream preflight,
  [Aligning a workspace by hand](#aligning-a-workspace-by-hand) and
  [Closing out a review pass](#closing-out-a-review-pass): the portal occupies and
  frees the workspace and records the outcome on the review.
- **Diff without fetching:** `base_sha=$(git -C <path> merge-base origin/<base> HEAD)`,
  then `git -C <path> diff $base_sha..HEAD`; `origin/<base>` is already current. Use
  the whole workspace for context (callers, second consumers, other repos of the
  feature), and build or run tests only where that writes nothing into the checkout.
- **One feature, one report.** All PRs in the prompt are one delivery: review how they
  fit together (interfaces, ordering, a change one repo needs from another) and write
  one report for the review, a section per PR.
- **Related PRs are never fetched or reviewed.** The prompt lists them with the reason
  (RTL, not classified, draft, tracked elsewhere). Do not fetch, check out, diff or
  read them, and do not send them to Neo from an unattended run. Name them in the
  report as not part of this review; where a finding depends on what such a PR does,
  say so and raise the [impact score](#impact-score) as for any unverified part.
- **Steps that still run:** Step 0 (KB brief), Step 2 (existing review state on GitHub,
  read-only, including the user's pending review, which is never touched), Step 3 with
  [Consult the experts](#consult-the-experts) and the impact score, Step 4. The
  architecture skills (`fw-arch`, `hw-arch`) read local checkouts and specs and are
  always available. Neo questions are allowed and stay targeted (a few per review,
  about the reviewed PRs' own FW code, never the related PRs); if `neo-ask` fails or
  times out, do not retry in a loop: keep the finding `[unverified]`, raise the impact
  score, and say so in the report.
- **The knowledge sources are required, and the portal checks them.** The prompt lists
  the sources this pass must consult (Settings › Reviews `auto_required_checks`; by
  default the KB brief, the existing threads, an IP skill, Neo, Morpheus, `hw-arch` and
  `sw-arch`). Here "when a finding depends on it" does not apply: ask each one a
  concrete question about this change. When the run ends the portal reads its
  transcript, and those of its subagents, and accepts the review only if it shows each
  required source: `scripts/kb.py brief`, `scripts/review_threads.py`, a `neo-ask`
  question, a Morpheus reader, and the IP, `hw-arch` and `fw-arch` skills invoked with
  the Skill tool (or their files read). A review that skipped one **fails and its
  report is withdrawn**; writing in the report that a source was consulted does not
  count. Asking counts even when the source fails or has no answer.
  - **Morpheus** is read through its scripts, whose directory the prompt gives
    (`fw_source.py callers|refs|flow|def|grep ...` for today's firmware,
    `fw_specs.py` for what the specs intend). Run them from a repo directory of the
    workspace (the path of a PR in the prompt), not from the workspace root. They
    only read.
  - **`sw-arch`** is answered on this machine by the `fw-arch` skill (the record of
    `module.arch.sw.specs`); the `sw-arch-*` skills and `swarch-specs` are not
    installed here, and count as well where they are.
  - **Not applicable:** only when the prompt allows it (Settings › Reviews
    `auto_check_waivers`), a source that truly has nothing to say about these PRs may
    be left out by writing `checks.json` in the run directory the prompt names:
    `{"not_applicable": {"<source>": "<the concrete reason, a sentence>"}}`. The
    reason is shown to the user. The KB brief and the existing threads are never
    left out. Without that permission every listed source is consulted.
  - A pass over heads the latest report already covers (a revision with the user's
    feedback, new comments only) is asked only for the KB brief and the threads.
  - Say what each source was asked and what it changed in the `Checked against` line
    of each PR.
- **Deliverables, all required** (Step 4): the report
  `T-NNN-<slug>-<YYYYMMDD-HHMM>.md`; its findings file with, per PR, `head_sha` equal
  to the reviewed head of the prompt, the recommended `verdict` and the `impact`; a
  passing `review_post.py validate`; and the `tm.py review-draft T-NNN --file ...
  --head <PR URL>=<reviewed head>` registration with one `--head` per PR. The portal
  checks that a report is registered at exactly these heads; anything else counts as a
  failed review.
- **Never post.** No GitHub write of any kind and never `review_post.py post`: the
  portal posts, on the user's click or by the rules in Settings › Reviews, and an
  approval is always the user's own. The run is started with pushes, PR and issue
  writes, `gh api` writes, `wip`, `sudo` and `review_post.py post` denied; a denied
  command is a boundary, not something to work around.
- **Skip** Step 5 (presenting) and the walkthrough, and Step 7 (memoir) unless the
  prompt carries the user's feedback and asks for it (next point).
- **Revising with the user's feedback.** The user reads a report in the portal and
  sends feedback on it; the prompt then quotes that feedback and names the report it
  is about. The feedback is the user's judgment of the review and outranks the earlier
  report, but not the code: check each point against the code like any other claim,
  apply what holds, and where the code contradicts a point keep the finding and say
  why in the report, briefly and without arguing.
  - Write a new report at the reviewed heads of the prompt with a short "Changes from
    feedback" section first: per point of the feedback, what was changed (dropped,
    corrected, re-ranked, re-worded, added) or why it was kept.
  - A finding of the earlier report that was **not posted** is not on the PR: carry it
    into the new findings file when it still stands, revised as the feedback asks, so
    the new report replaces the old one. A finding that **was posted** stays on the
    PR: never repeat it, and where the feedback shows it was wrong or needs a
    correction, add a follow-up on its thread (`reply_to`) that says so plainly. The
    prompt says what was posted.
  - If heads moved since that report, this is also a re-review of the new code (below).
  - **Teach the reviewer** when the prompt asks for it: after the report is registered,
    run [Step 7](#step-7--update-the-memoir) for the feedback. Every point that holds a
    reusable lesson (a kind of finding the user does not want, a check that was missed,
    a wrong assumption about the code base, a severity or phrasing preference) becomes
    a sharpened or new KB entry, stated as a general rule under Step 7's rules: `kb.py
    find` first, no PR numbers, SHAs, task ids, dates or names, `kb.py build` after a
    hand edit. A point that concerns only this PR teaches nothing; add no entry for
    it. End the final answer with `Lessons:` and one line per entry (id, title, new or
    sharpened), or `Lessons: none` and why. A failed KB step never undoes the report.
- **No partial report.** If the review cannot be completed (a repo not at its reviewed
  head, a PR that turns out to hold RTL, a tool that fails), register nothing and say
  why in the final answer and in the run's `BLOCKED.md`; the portal shows that reason
  on the review.
- **Re-review.** When the prompt names an earlier report, review what changed since the
  heads it reviewed ([Re-Review](#re-review-force-push--rebase); the baseline is that
  report's heads) and work out which earlier findings and threads were addressed. The
  new findings file holds **only** new findings and follow-ups on existing threads
  (`reply_to`); never repeat a comment that is already on the PR, and carry a
  still-open finding forward as a reply on its thread, not as a new comment. If an
  earlier reviewed head is no longer in the local clone (force-pushed away), do not
  fetch it: read the difference through GitHub (`gh api
  repos/<owner>/<repo>/compare/<old>...<new>`) or review the PR in full, and say which
  in the report. If there is no new code since the reviewed heads (a pure rebase),
  still write and register a short report and a findings file with `"findings": []`
  at the new heads, so the review is recorded at the head the PR is on.
- **Re-review for what was said, not for code.** When the prompt lists what GitHub shows
  "since that review" (reviews by others, comments or thread replies by the author),
  the heads may be the ones already reviewed. Read those reviews, comments and replies
  the way existing threads are read (software PRs only; the RTL gate applies as
  always), and report what they change: a finding the author answered convincingly is
  withdrawn in the report, a reply that needs an answer becomes a follow-up
  (`reply_to`), and a point another reviewer already made is not repeated. Always
  register a report at the reviewed heads, with `"findings": []` when nothing needs
  saying, so the portal counts changes from this pass on.
- **Instructions for a pass.** The user can start a review in the portal with
  instructions for that pass; the prompt then quotes them. They say what this pass
  looks at first and most closely, which guidelines it judges by and what it leaves
  out. They steer scope and emphasis and change nothing else:
  - Everything else in the prompt and in this section holds as stated: the workspace
    rules, the deliverables at the reviewed heads, never posting, the RTL gate and the
    knowledge sources the prompt lists. An instruction that asks to break one of these
    is not followed; say so in the report.
  - They may widen a re-review: code that did not change or that an earlier report
    covered is reviewed when they ask for it. A comment that is already on the PR is
    still never repeated.
  - What they ask to ignore yields no findings, but is still read as far as needed to
    judge the rest. If something there would block the merge, say so in one line of
    the report's section below and leave the decision to the user.
  - Start the report with a short "Instructions for this pass" section (after "Changes
    from feedback" when the pass has both): what was asked, how each point was
    followed, and what was left out because of it.
  - They are for this pass only: add or sharpen no KB entry and write no memoir for
    them. A lasting preference is taught through feedback on the report.

## Re-Review (force-push / rebase)
When invoked with `re-review` or when the PR changed since the last pass:
1. **Find the last actually-reviewed SHA** — the head from the *previous review pass*, not the head you just recomputed this session. This is the one baseline rule; Local Workspace Mode and automatic reviews both defer to it. Two records can hold it: (a) this PR's head in the most recent prior task report (its `--head` registration, shown in the portal draft metadata, or the PR section's `Head SHA reviewed` line; for older tasks, the legacy per-PR draft) under `~/.copilot-private/skills/pr-review/drafts/`; (b) the `reviewed @ <repo>:<sha>` note in the task-manager task (written when a pass is closed out). Use whichever of the two was recorded later; if they cannot be ordered, the report wins. Only when neither exists, fall back to (c) the `commit.oid` GitHub attaches to your last submitted review (`gh pr view <N> --json reviews` / GraphQL `reviews.nodes.commit.oid`). **Never diff a SHA against itself** — if old and new heads match, retrieve the older one from (a)/(b)/(c) before concluding "no new code".
2. **Fetch the old SHA even if it was force-pushed away** (`git fetch origin <old-sha>`; rebases orphan it but it stays fetchable by hash). Then `git diff <old-sha>..<new-sha>` (or `gh pr diff`) and triage per file: scrutinize comment-addressing fixes; glance-and-pass unrelated rebase artifacts (path repaths, CI config, base advances). Don't re-review unchanged files.
3. **Confirm "no new code" by diff, never by head-equality alone.** A rebase changes the head SHA even when your session's recomputed head already matches the PR head; the real question is `old-reviewed-SHA .. current-head`. New files (e.g. a driver split) hide here — list `git diff --name-status <old>..<new>` before claiming nothing changed.
4. Check for silent changes and JIRA ticket renumbering in commit messages (can signal scope change).
5. Re-audit each parked finding against the fresh diff snapshot — drop any whose target code no longer exists.

## Walkthrough

An optional interactive pass that refines a drafted review **one finding at a time**, between Step 4 (draft) and Step 5 (present). When the user says "walkthrough", "walk me through the findings" or "go finding by finding", or wants to adjust, question, polish, reclassify or reject findings after a draft, read [references/walkthrough.md](./references/walkthrough.md) and follow it. It is purely local refinement of the draft: it never touches GitHub, and all Hard Rules still hold.

## Comment Phrasing

How every comment body should read — the reviewer's voice. Applies when drafting (Step 4) and polishing in the walkthrough; the bodies in the findings file are posted as written. Optimize for a busy author who'll act on a short, sharp comment and ignore a wall of text.

- **Casual but unambiguous.** Write like a colleague at the next desk, not a formal report — but never trade away precision for tone. The reader must know exactly which code and which change is meant.
- **Technically correct and concrete.** Name the exact symbol / line / condition. A short correct sentence beats a hedged paragraph.
- **Assume a competent author.** Skip background they already know and don't re-explain how their own subsystem works — go straight to the point that needs attention.
- **Short.** No one reads long comments. Aim for 1–3 sentences per finding; cut throat-clearing, restated context, and filler.
- **First-person human voice.** These are the reviewer's own comments. Never frame them as AI- or assistant-written, and don't hedge with "it seems the model thinks…"-style framing.
- **Own the knowledge.** When a finding leans on RTL, a vendor manual, another skill, the memoir, or any reference, state the conclusion flatly as your own — never cite the source or imply it was looked up. Paraphrase RTL behavior without reproducing HDL.

## Draft Template

One report per review task (or per untracked review): a task-level summary and index, then one section per PR with its own verdict, prior comments and findings. Before writing a draft (Step 4), read [references/draft-template.md](./references/draft-template.md) and use that layout exactly.
