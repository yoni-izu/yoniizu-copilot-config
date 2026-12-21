---
name: team-manager
description: "Unified team-record and planning owner. Use when: 1:1 lifecycle, team-member records, managerial assignments, peer/stakeholder feedback, planning reports, leave (HR-backed), delivery metrics, and on-demand Confluence summary export."
argument-hint: "Examples: prep/start/end 1:1, log assignment for <member>, show member profile, milestone brief, team metrics for current sprint, export summary to Confluence."
---

> **Portal handoff:** For Team Portal/dashboard feature requests, UI/API changes,
> bugs, serving, restart, or maintenance operations, load
> [portal-maintainer](../portal-maintainer/SKILL.md). Domain records remain owned
> by this skill; coordinate cross-domain needs through owner APIs.

# Team Manager — Unified 1:1 + Planning + Member Records

This skill is the unified owner replacing legacy `one-on-one` and `team-planner`.

## Source of truth

- Canonical storage: `~/tasks/team.db` (owner API/CLI).
- Legacy Markdown (for example [members/](/home/yoniizu/team-planner/members)) is historical input/audit evidence only.
- Confluence pages are export targets, not primary records.

## Scope

1. **Member records**
   - identifiers, personal-space URLs, goals, onboarding date, birthday fields, IP ownership.
2. **1:1 lifecycle**
   - a plain notepad per meeting plus one Open Loops list per member: prep from
     the open loops, live notes with optional line markers, proposals and a
     copy-ready recap after the meeting, history. Notes are always private and
     lines marked `(p)` never reach the recap. No recording or transcription.
     An optional AI pass may propose more loops, loop updates and recap lines;
     its answer is validated by code (`check_ai_result`) and nothing is saved
     before the lead accepts it.
     See [workflows.md](references/workflows.md#1-11-workflow) and the
     [data contract](references/data-contract.md#11-notepad-and-open-loops).
3. **Managerial assignments**
   - nuanced directions/outcomes beyond literal Jira tracking; may reference a single Jira ticket.
4. **Feedback and roadblocks**
   - delivered feedback, peer/stakeholder feedback, engineer-raised blockers.
5. **Planning outputs**
   - milestone/sprint status, forecasting, risk framing, team and manager briefs.
6. **Delivery metrics**
   - separate counts for features, bugs, attributes, stories with evidence and scope coverage.
7. **Typed cross-database references**
   - links to tasks/bugs/RAID/PR and other owned domains with provenance.
8. **Onboarding**
   - registering a new member with a reviewed intake, a dated first-month
     checklist, buddy assignment, readiness gaps and progress tracking.

## Onboarding a new member

Use `team_onboarding.py` through `team.py onboard` or the portal's private
**Add member** dialog — never a bare `member-add` for a new hire.

1. **Preview** (no writes): validates the intake, detects key/GitHub/Jira
   identity conflicts, and returns the exact member record, checklist tasks,
   readiness gaps and a `plan_revision`.
2. **Register** with that `plan_revision`: member, 11 checklist assignments
   (`kind='onboarding'`, ids `asg-onb-<member>-<step>`), their tracked items on
   the new member's page and `onboarding-of`/`onboarding-buddy` refs are written
   in one transaction; a changed plan is rejected.
3. **Track**: `team.py onboarding-status <member>` / portal header progress;
   close readiness gaps later via Edit profile (`member-set`).

Missing readiness fields (role, employment type, country, Jira ID, GitHub
handle, IP, buddy) never block registration; their impact stays visible and the
dependent views report unknown. Registration grants no accounts, access or
machines and calls no external system — those are checklist requests. Leave
stays unknown until an HR import. See
[workflows.md](references/workflows.md#4c-onboarding-workflow).

## Skill boundaries

| Concern | Owner |
|---|---|
| Team records, assignments, 1:1 history, planning summaries, metrics | **`team-manager`** |
| Jira reads/writes and issue mechanics | `jira-hsi-planning` |
| Personal task tracker | `task-manager` |
| RAID database operations | `team-planner/rd.py` owner API (called, not duplicated) |
| Bug/phenomenon ownership | `bug-monitor` / `bug-triage` |
| Team portal implementation and operations | `portal-maintainer` |

## Data policy

1. Database-first: write and read through owner API/CLI only.
2. Keep private data private by default outside member logs; new member-log
   visibility controls default to Presentation, including Personal. Shared
   payloads remain filtered by each entry's saved visibility.
3. Unknown values remain unknown (never auto-zero or invented).
4. Do not duplicate external authorities (Jira/GitHub/RAID/task DB); store typed references and observed facts.
5. Use append-only event notes for timeline/provenance.

## Leave policy

- Structured leave starts empty after migration.
- Do **not** import historical leave tables from legacy Markdown.
- Backfill leave only from HR-authoritative records via `team.py leave-import <csv>`
  (preview by default; `--apply` to write). See [workflows.md](references/workflows.md#4-leave-workflow).
- With no HR import, leave stats report **unknown** (`null`), never zero.
- HR calendar snapshots supplied by the user may be transcribed to the owner
  CSV importer after confirming approval status. Retain snapshot/month provenance;
  import only explicitly requested categories (Vacation and Sick for this workflow),
  not holiday icons, Non Working Day, Privilege Day or Other. Merge continuous
  periods across month boundaries; missing snapshots are not evidence of zero leave.
- Count working days using `members.base_country`: Israel excludes Friday and
  Saturday; every other known country excludes Saturday and Sunday. Apply this
  rule to both Vacation and Sick; never charge excluded days. Missing country
  means unknown totals, not an assumed calendar. Do not infer public holidays.
- Store Sick as `leave_records.leave_type='sick'`, separate from `vacation`.
  The private employee leave field `sick_leave_days_this_year` is derived from
  those database records; `days_taken_this_year` counts Vacation only. Do not
  maintain duplicate mutable annual counters or expose sickness in shared payloads.

## Evidence backfill

`team.py backfill` (preview by default; `--apply` to write) derives metric evidence
from owner databases, read-only:
- `~/tasks/bugs.db` closed bugs → `issue_completions` (Bug) matched by Jira account ID.
- `~/tasks/tasks.db` review tasks → `feature_sets` candidates matched by GitHub handle,
  grouped by the task's Jira key (else per task).
Every derived row gets an `evidence-of` typed ref back to its source. Features stay
`candidate` unless confirmed (`set feature … confirmation_state`) or `--confirm-merged`
is passed; only confirmed/accepted delivered features count.

## Metrics semantics

- Keep these metrics **separate**:
  - Features delivered
  - Bugs closed
  - Attributes completed (literal Jira issue type)
  - Stories completed (literal Jira issue type)
- Supported scopes:
  - total (all recorded)
  - selected quarter
  - last closed sprint
  - current sprint
- Include coverage/freshness metadata with each metric output.

## Feature grouping

Feature/PR-set candidates may be formed from:
- explicit curated sets
- dependency-linked PR groups
- PR titles mentioning the same Jira key

Ambiguous multi-key cases must stay unconfirmed until explicitly resolved.

## Confluence behavior

- Confluence export is **on demand**, never silent background sync.
- Summaries are previewed/approved before push.
- Record export provenance (source revision, page ID/version, audience).
- Local database remains canonical even when a page is edited externally.

## Rolling weekly status pages (A1 + A2)

**Trigger:** "rolling status", "weekly status page", "red/yellow/green", "RAG for
Oded", "update the A1/A2 status page".

There are two pages, each judged against its own project's milestone:
- A1 (page 757335732) is judged against AQUA_PRE_PROD.
- A2 (page 1637780367) is judged against RTL freeze per block.

The page is for upper management — an executive summary (rules from Oded and the lead):
- Each item is one or two sentences, mostly one, and stands alone: the
  background, the issue with its impact on the plan, and how we are solving it.
- Sentences are short: no filler words, no long chained clauses.
- Write at the level of functionality and plan impact, in words upper
  management understands; no implementation detail.
- No noise: nothing internal to the team or between the lead and a member
  (ownership, reviews, CI, ticket hygiene, people's availability).
- Human-readable; no Jira keys, links, PR numbers or sprint names.
- Every Red states what, why, and the impact.
- Green is switchable and on by default.

Evidence and everything filtered out go in a private appendix. **Never write to Confluence until the lead
approves the specific draft.** Full procedure, inputs, page format, and the
live-doc publishing path are in
[rolling-status.md](references/rolling-status.md).

## Legacy compatibility

`one-on-one` and `team-planner` remain as compatibility wrappers that route here.
