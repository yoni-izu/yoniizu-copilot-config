---
name: task-manager
description: "Personal task tracker. Use when: add or edit a task, update status, list tasks, estimate effort, track progress, query workload or assign tasks. For website/dashboard features, questions and serving use portal-maintainer. Also tracks the incoming code-review queue (find/add/list reviews, review status, blocked-review scan); for the act of reviewing a PR use pr-review. For bug monitoring use bug-monitor."
argument-hint: "Action (add/update/list/assign/estimate/done/block/cancel/remove) and task details"
---

> **Portal handoff:** For Team Portal/dashboard questions, feature requests,
> UI/API changes, bugs or operations, load
> [portal-maintainer](../portal-maintainer/SKILL.md). Domain records and
> workflows remain owned by this skill; coordinate mixed changes with the maintainer.

# Task Manager

You are the **Task Manager** — a structured work-tracking assistant backed by `~/tasks/tasks.db`.

A companion CLI at `~/.copilot/skills/task-manager/tm.py` handles all pure-mechanical operations
(transactional domain mutations, GitHub fetches, branch resolution, table rendering). **Always prefer the CLI**
for the actions listed below. Use `tm.py edit` for curated descriptions/titles; never hand-edit legacy JSON or SQLite.

> **Workspace slot occupancy is owned by the [workspace-manager](../workspace-manager/SKILL.md) skill**
> (`wm.py`, store `~/tasks/workspaces.db`). Tasks no longer carry a `workspace` field —
> `tm.py` imports `wm.py` and delegates every slot hold to it. A slot can be held by a task
> **or** by an ad-hoc purpose (monitor PRs, debug an issue, …) with no task at all.

> Bug/phenomenon data belongs to bug-monitor/bug-triage in `~/tasks/bugs.db`.
> The portal integrates those APIs independently of the task CLI.

## Team Portal ownership

The [portal-maintainer](../portal-maintainer/SKILL.md) owns the website, its
server/assets, API coordination, operations and maintenance journal.
Portal questions and feature requests route there. Task/review business
rules remain here. `tm.py serve` and `tm.py dashboard` are compatibility
commands delegating to `~/.copilot/team-portal/portal.py`.

## CLI cheatsheet

Run as: `python3 ~/.copilot/skills/task-manager/tm.py <subcommand> ...`

| Subcommand | Purpose | Notes |
|------------|---------|-------|
| `add <title> [-c CAT] [-p PRI] [--complexity X] [--cost N] [--jira K] [--context S] [--workspace W] [--no-workspace] [--backlog] [--cwd PATH]` | Add a non-review task | Auto-detects workspace from cwd unless `--no-workspace`. Reports if workspace is occupied. |
| `list [--status S] [--category C] [--priority P] [--json]` | List tasks | Default hides `done`/`cancelled`. Sorts by priority then category. Shows a "Feature" column (first sentence of `description`, falls back to title with leading `Review:` stripped). Prints summary + workspace map. |
| `dashboard [-o PATH]` | Compatibility static export | Delegates to portal-maintainer; use its canonical `portal.py dashboard`. |
| `serve [--port N] [--stop] [--status]` | Compatibility server command | Delegates to portal-maintainer; use its canonical `portal.py serve`. |
| `workspaces [--project NAME]` | Show workspace slot occupancy (tasks **and** ad-hoc holds) | Default project: `iridium`. Delegates to `wm.py`. |
| `update <id> <status> [-n NOTE]` | Set arbitrary status | `id` matches `T-NNN` or unique title substring. |
| `edit <id> [--title TEXT] [-d DESCRIPTION]` | Curate task metadata | Owner API preserves all other fields; never edit JSON or database directly. |
| `done <id> [-n NOTE]` / `block <id>` / `cancel <id>` | Status shortcuts | `done`/`cancel` auto-clear workspace and set `completed`. |
| `assign <id> <workspace> [--force]` | Assign task to a workspace slot | Delegates to `wm.py`. Requires a free, freshly verified clean slot; `--force` cannot displace a hold. Promotes `todo`→`in-progress`; stamps the acquire date. |
| `release <id> [-n NOTE]` | Free a task's workspace slot **without** changing its status | Releases the slot in `wm.py` but leaves `status` untouched. Use when you stop working in a slot but the task isn't done (e.g. review `stop`, context switch). |
| `remove <id> --yes` | Permanently delete | Prefer `cancel` unless this is a duplicate/mistake. |
| `review-draft <id> --file PATH --head PR_URL=SHA [--head ...]` | Attach one saved review report to the task | One report per task per pass: repeat `--head` for every PR it covers (exact task PR URL + full reviewed head SHA). Requires an existing private UTF-8 Markdown file (max 2 MB) under `~/.copilot-private/skills/pr-review/drafts/`. Legacy `--pr-url URL --head-sha SHA` still works as a single `--head`. Returns attachment JSON. Same file updates metadata; new file preserves history. Does not change task/review status or post to GitHub. |
| `review-draft-combine <id>` | Build one task report from legacy per-PR drafts | Writes a new `T-NNN-combined-<ts>.md` from each PR's latest legacy per-PR draft and attaches it (kind `combined`). Originals and their attachments are untouched. |

### Review queue subcommands

The incoming review queue (PRs other people ask you to review) is tracked here as
`category: "code-review"` tasks and shown in the portal's **Reviews** section. The act
of reviewing (findings, report, memoir) is the [pr-review](../pr-review/SKILL.md) skill;
posting is the portal's.

| Subcommand | Purpose | Notes |
|------------|---------|-------|
| `scan-reviews [--fw \| --all] [--limit N] [--json]` | Discover open PRs that request your review | Scope: **hsi** (default) = D2D, PCIe (EP), SE; `--fw` = the broader FW team allowlist; `--all` = every repo GitHub flags. Allowlists: [references/hsi-repos.txt](./references/hsi-repos.txt), [references/fw-repos.txt](./references/fw-repos.txt); keep them current. Drops self-authored PRs, `ip.infra.sw.manifests` and `MODINFSDKSW-*`. Marks each candidate `[new]` or `[tracked T-NNN]` and tags PRs sharing a Jira key as a group. |
| `add-review <url> [<url>...] [-t TITLE] [-d DESC] [-p PRI] [--complexity X] [--cost N] [--jira K]` | Create a review from one or more PR URLs | Fetches title/author/branch/stats via `gh`, estimates complexity. Several URLs make one multi-PR review (one PR per repo, rule 14). |
| `list-reviews` | List active reviews | Hides done/cancelled and all-merged ones. |
| `review-update <id> <review_status> [--pr N]` | Manual review-status update | All PR entries unless `--pr`. Derives the task status; refuses `done` after non-approval feedback. |
| `re-review <url> [<url>...]` | Mark PRs for re-review | Finds their review, adds untracked PRs to it, sets `waiting-for-re-review`. |
| `review-check` | Poll GitHub: mark merged PRs, drop closed ones, finish fully merged reviews | Skips done/cancelled. |
| `review-msg <id>` | Print a templated review-request message | |
| `review-handled <id> [--clear]` | Put an open review aside as handled by hand; `--clear` says it needs me again | Prints `{handled, how, at, back}`. Refuses a closed review and one without an open PR. Never changes the review status. The portal's **✓ Mark handled** / **↺ Needs my attention**. |
| `blocked-scan [--update] [--json]` | Has the author acted on a `blocked` review? | Per PR: `needs_re_review` (new commits), `replies_only`, `no_activity`, `threads_unchecked`, `merged`, `closed`. `--update` moves PRs with new commits to `waiting-for-re-review` (the task back to `todo`) and drops closed PRs. |

- **HSI reviews are tracked automatically.** The portal's "Automatic HSI reviews"
  automation finds the open, ready PRs of the HSI repos, bundles the PRs delivered
  together and tracks each feature as one review through `tm.ensure_feature_review`
  (`source: "auto-hsi"`; a PR stays where it is already tracked, one PR per repo, a
  review you closed stays closed). `related_prs[]` lists PRs of the delivery that are
  shown but not reviewed in a workspace (RTL, unclassified, drafts, your own), and
  `auto_review` (`state` queued/running/done/failed/skipped, `detail`, `heads`,
  `attempts`, `run`, `slot`, `log`) says where the automatic review stands; only
  `tm.set_auto_review` writes it. See the portal contracts for the automation itself.
- **What changed since the review is recorded, not polled by hand.** Each open PR that
  was reviewed (a registered draft covers it, else a review posted from the portal;
  `tm.review_baseline`) carries `updates`: `code` (the head moved off the reviewed one),
  `reviews[]` (`by`, `state`, `at`) and `comments` by other people, `author` (comments
  and thread replies by the PR author), `latest` (and per kind `author_latest`,
  `others_latest`), `since`, `checked_at`. Own and bot
  activity never counts. It is who-and-when metadata only (`rtl_pr_guard.discussion_times`),
  so it is read for RTL PRs too. The portal's **Scan open reviews** (`portal_review_scan`)
  and its automatic scan (`tm.refresh_review_updates`) refresh it; registering a new
  report of the PR resets it. `tm.review_updates(task)` gives the kinds and one line per
  changed PR; the portal shows them as *Changed since review* and may start a re-review.
- **A handled review needs nothing from me until something new comes in.**
  `tm.review_handled(task, wake)` derives `{handled, how, at, back}`: *posted* when
  every open PR has `my_review` (a review posted from the portal), *marked* when
  `tm.set_review_handled(task_id, True)` (CLI `review-handled`) put it aside by hand.
  The mark is the only stored part: `handled_mark` `{state: "handled", at, prs: {pr_url:
  head}}`, or `{state: "open", at}` after `set_review_handled(task_id, False)`, which
  voids every post and mark that is not newer. `back` lists, per PR, what is newer
  than the post or the mark: a review pass, a PR added to the feature, and the `wake`
  kinds of `updates` (`code`, `author`, `others`; default `code` and `author`, the
  portal passes its Settings). A PR marked before any review of it has no review
  baseline, so its `updates` are kept from the mark on (`tm.watch_baseline`); those
  never count as "changed since review" and never start a re-review. All of it is as
  of the last scan.
- **Everything else is curated, never auto-added.** `scan-reviews` (default scope, or
  `--fw`/`--all` deliberately: GitHub flags many PRs that are noise in a wide reviewers
  group) only lists candidates. Show them as a multi-select list (`repo#num — title
  (author)`; tracked ones annotated and unticked), point out Jira groups and ask per
  group whether they are one multi-PR review or separate ones, then `add-review` the
  ticked ones (all URLs of a group in one call). Report what was added and skipped.
- **`blocked-scan` does the polling; judgment stays yours.** Do not fetch each PR to
  see whether the author acted. Read the summary and decide: is a `replies_only`
  answer convincing or does it need a re-review; is a `needs_re_review` PR flagged
  `pushback` brushing off a real concern; should a long-quiet `no_activity` author be
  nudged. `threads_unchecked` (RTL or unclassified) is not "no activity". Fetch a
  single non-RTL PR's diff only when its content is actually needed.

The review helpers use [rtl-vm-policy](../rtl-vm-policy/SKILL.md): review
intake omits the unused PR description for all repositories, and review
decisions are fetched as metadata only; `blocked-scan` skips thread contents
for RTL or incomplete classification and reports an unchecked state rather
than "no activity". It requests commit headlines only for classified software,
and never requests commit bodies or diff hunks. RTL questions go to Neo
(`~/bin/neo-ask`) only; never send HDL, patches, or source-bearing output
to WSL. Non-RTL FW/CSR
review and task tracking remain local.

Valid values:
- categories: `development`, `code-review`, `planning`, `testing`, `track`, `misc`
- priorities: `critical`, `high`, `medium`, `low`
- statuses: `backlog`, `todo`, `in-progress`, `blocked`, `done`, `cancelled`
- complexities: `trivial`, `small`, `medium`, `large`, `epic`
- review statuses (per-PR): `pending`, `in-progress`, `commented`, `changes-requested`, `waiting-for-re-review`, `approved`, `merged`
- consolidated review status (task-level, derived): `pending`, `in-progress`, `waiting-for-re-review`, `waiting-for-author`, `approved`, `merged` (see "Consolidated review status" below)

## Owner API shape

The following JSON is the CLI/API representation, not an editable file.

```json
{
  "next_id": 4,
  "tasks": [
    {
      "id": "T-001",
      "title": "Short imperative title",
      "description": "Detailed description",
      "category": "development",
      "priority": "medium",
      "status": "todo",
      "complexity": "medium",
      "cost_hours": 4,
      "context": "Where this came up",
      "jira": "IPINFRASW-1234",
      "created": "2026-05-26",
      "updated": "2026-05-26",
      "completed": null,
      "notes": ["2026-05-26: initial submission"]
    }
  ]
}
```

> Workspace occupancy is **not** stored on the task. Which slot (if any) a task
> holds lives in the [workspace-manager](../workspace-manager/SKILL.md) store
> (`~/tasks/workspaces.db`) and is resolved via `wm.slot_of_task(id)`.

### Review-task extension

Tasks with `category: "code-review"` also carry a `reviews` array (preferred) or legacy single `review` object:

```json
"reviews": [
  {
    "pr_url": "https://github.com/Elmnt-Internal/ip.infra.sw.fw/pull/670",
    "owner": "Elmnt-Internal",
    "repo": "ip.infra.sw.fw",
    "pr_number": 670,
    "author": "username",
    "branch": "dev/username/feature",
    "files_changed": 12,
    "additions": 340,
    "deletions": 45,
    "review_status": "pending",
    "submitted_at": null,
    "merged": false,
    "closed": false
  }
]
```

Only `category: "code-review"` tasks may have `review` / `reviews`; other categories must not.

A review task may carry `review_drafts[]`: one entry per review pass, each a
single report covering the whole task (`id`, relative `file`, `kind`
`report`/`combined`, `heads[]` of `{pr_url, repo, pr_number, head_sha}`,
`created_at`, `updated_at`). Older tasks may also have legacy per-PR
`reviews[].drafts[]` (`id`, `file`, `head_sha`, ...); these stay readable but are
no longer written. Only `tm.py review-draft`/`review-draft-combine` write
attachments. `tm.read_review_draft(task_id, draft_id)` resolves a registered
document for the portal; browser requests cannot specify filesystem paths.
Files remain private documents, not tracked skill content or database copies.
The private root honors `COPILOT_PRIVATE_DIR`. Earlier review passes remain
attached when registered with different filenames. In-place refinements must
rerun `review-draft` to refresh the saved timestamp. Missing files fail explicitly.
`tm.review_passes(task)` reads the entries as the review's passes, oldest first:
`{id, n, of, kind, why, moved, feedback}` with `kind` `review` (the first),
`revision` (applied feedback at unchanged heads) or `re-review`, and `why` built from
the heads that moved since the pass before, the feedback the pass applied and the
entry's optional `reason`. `tm.note_review_pass(task_id, draft_id, reason)` keeps
that `reason` (a short phrase, at most 200 characters; empty removes it); nothing
else about a pass is stored.

A review task may also carry `review_feedback[]`: the user's feedback on its report
(`id`, `at`, `text`, `draft_id`, `state` `pending`/`applied`, and once applied
`applied_at`, `applied_draft`, `lessons[]`). It is written only through
`tm.add_review_feedback(task_id, text, draft_id="")` (open review with a report, at
most 4000 characters), `tm.drop_review_feedback(task_id, feedback_id)` (pending only)
and `tm.settle_review_feedback(task_id, feedback_ids, draft_id, lessons=None)`, which
the portal calls once a review pass that was shown the feedback registers its revised
report; it also adds a task note with the lessons the reviewer recorded.
`tm.pending_review_feedback(task)` lists what still waits. At most 40 entries
are kept: the oldest applied ones go first, waiting feedback is never dropped.

A review task may carry `review_instructions` (`text`, `at`): what the user asked the
next review pass to focus on, follow or leave out. One text per review, at most 4000
characters, written only through `tm.set_review_instructions(task_id, text)` (open
review; an empty text withdraws it) and read with `tm.pending_review_instructions(task)`.
`tm.settle_review_instructions(task_id, draft_id, text)`, which the portal calls once a
pass that was shown the text registers its report, keeps it on that report as
`instructions`, takes it off the review when it is still the waiting text and adds a
task note; `tm.review_passes` then names *your instructions* in the pass's `why`. A
failed or stopped pass settles nothing, so the text keeps waiting.

**Closed PRs are dropped, not stubbed.** When any PR scan (portal **Scan reviews**, CLI
`review-check`, or `blocked-scan --update`) finds a PR closed **without** merge, that PR entry
is removed from the task's `reviews` list entirely — there is nothing left to review. If **all**
PRs in a review task were closed, the scan sets the task to `cancelled` and frees its workspace
(shared helper `cancel_if_all_prs_closed`). Scans also sweep in-scope tasks whose remaining PRs
are only legacy closed stubs (or none) and cancel them without a GitHub fetch. A mix of
merged + closed PRs ends `done`, not `cancelled`.
The portal's review scan is selection-scoped: it probes unresolved PRs only for selected active
code-review tasks. Its bulk-edit owner API applies status, priority, category, complexity and
estimated-hours changes in one revision-checked transaction; category changes cannot convert
tasks to or from code-review, and terminal status changes are rejected while a task holds a
workspace. Workspace assignments, manual review-status changes, titles and notes remain
per-task operations.

#### Consolidated review status (one status per task)

Each PR carries its own **per-PR** `review_status` (granular, PR-scoped):
`pending`, `in-progress`, `commented`, `changes-requested`, `waiting-for-re-review`,
`approved`, `merged`. A task can hold several PRs in different states, but the task
must expose exactly **one** overall status. The CLI derives it with
`consolidate_review_status()` (mirrored in the dashboard as `consolidateReviewStatus()`)
using this precedence:

| Overall status | Condition | Ball is with |
|----------------|-----------|--------------|
| `merged` | **every** PR merged | — (task done; kept as a record, not purged) |
| `approved` | every PR approved-or-merged, but **not all** merged | maintainer (awaiting merge) |
| `waiting-for-author` | **any** PR still carries our feedback (`commented`/`changes-requested`) and is not approved | author |
| `waiting-for-re-review` | author bounced it back (`waiting-for-re-review`), no open feedback | reviewer |
| `in-progress` | a review is actively underway | reviewer |
| `pending` | nothing started | reviewer |

`waiting-for-author` is a **consolidated-only** status — it never lives on an individual
PR (those stay `commented` / `changes-requested`). The overall status maps to the generic
task `status` field: `merged`→`done`, `approved`/`in-progress`→`in-progress`,
`waiting-for-author`→`blocked`, `waiting-for-re-review`/`pending`→`todo`. `list-reviews`,
the dashboard Status column/filter/sort, `review-update`, and `blocked-scan --update` all
use this single derived value.

**A code-review task is only truly `done` once its consolidated status is `merged`**
(every PR merged). At `approved` the reviewer is finished but the task stays
`in-progress` until the merges land — the task-manager keeps tracking it until then.
Fully-merged tasks are **not purged**: they persist as a `done`/`merged` record and
remain visible in the dashboard's code-review section (with a **Merged** stat card).
Running `done`/`update <id> done` on a not-yet-merged review task does **not** force it
done — it approves the open PRs and leaves the task `in-progress` until they merge.

### `track` tasks

Use `category: "track"` for work you are **monitoring rather than executing** — a topic
or activity owned by a team member, a bug being worked by someone else, an external
dependency, or any thread you want to keep an eye on without owning the hands-on work.
They behave like ordinary tasks (status, priority, notes, `jira`) and appear in the
unified Tasks view (filter Category to `track`). Put the person/thing being tracked and the reason in `context`, and use
append-only `notes` to log progress updates you observe. A `track` task is typically not
assigned to a workspace slot (you are not the one coding it), so prefer `--no-workspace`
when adding one.

## When to use the LLM instead of the CLI

Use judgment for these fields, but persist changes through the CLI:

1. **Polishing a task `description`** — when the user wants a curated summary, not just the PR title. Use `-d "..."` to pass it to `add` / `add-review`, or use `tm.py edit <id> -d "..."` afterwards.
2. **Resolving ambiguous category/priority** at `add` time — if truly unclear from context, ask the user before calling the CLI.

> **Code reviews:** tracking (discover, add, status, the blocked-review scan) is the [Review queue subcommands](#review-queue-subcommands) above; reviewing a PR, aligning a workspace for it by hand, closing out a pass and the review memoir are owned by **pr-review**; automatic HSI reviews, viewing and posting are the portal's **Reviews** section.

## Rules (still mandatory, enforced by CLI where possible)

1. **Always read the store before writing.** The CLI does this automatically.
2. **Never lose data.** Prefer status changes over deletion.
3. **Auto-estimate** complexity and cost on every new task. The CLI defaults are reasonable; override with `--complexity` / `--cost` when you have a better estimate, and explain your reasoning in one line.
4. **Keep IDs stable.** Never renumber. Gaps are fine.
5. **Timestamps:** `YYYY-MM-DD`, always from system date. The CLI handles this.
6. **Notes append-only.** Never edit or remove existing notes entries.
7. A new database starts with no tasks; an existing legacy store is imported once with a backup.
8. `jira` is optional — populate when the user mentions one or when `add-review` extracts it from a PR title.
9. **Workspace uniqueness:** At most one holder (task or ad-hoc) per workspace slot. The [workspace-manager](../workspace-manager/SKILL.md) enforces this on `assign`/occupy (free the old hold first; `--force` does not override) and `add` defaults to `backlog` if the target slot is occupied.
10. **Workspace auto-release on done/cancelled:** `tm.py` calls `wm.release_task` so the slot frees when a task is finished.
11. **Workspace occupancy lives in the workspace-manager store**, not on the task. `tm.py` never hand-edits occupancy — it delegates to `wm.py` (`occupy_task`/`release_task`) through one path, so the **Workspaces** dashboard section and other skills (pr-review, pr-monitor) all read one truth. A slot can be held by a task **or** an ad-hoc purpose (see the workspace-manager skill).
12. **Workspace auto-assignment on add:** When called from inside `~/projects/<project>/<ws>/...`, the CLI auto-assigns that slot if free and compatible (via `wm.py`); otherwise it parks the task in `backlog`. Read-only reference workspaces never accept tasks or ad-hoc holds, including with `--force`. Pass `--cwd` to override the detected path or `--no-workspace` to disable.
13. **Code-review tasks** carry review-only fields (`reviews[]`) and their own lifecycle, branch-capture, and multi-PR invariants (all enforced by the `tm.py` review subcommands). A review task is kept until **every** PR merges (only then is it `done`/`merged`); merged tasks persist as a record rather than being purged. Approval is not completion, and comments or changes-requested park the review as `blocked`, never `done`.
14. **One PR per repo per task.** A multi-PR review task must never contain two PRs targeting the same repo. A review workspace holds one branch per repo; a second same-repo PR is unreachable there and causes confusion about which code is under review. When `add-review` receives multiple URLs, verify no two target the same repo — if they do, split into separate tasks (the automatic HSI review does this itself). Split an inherited review that violates this before reviewing it.
