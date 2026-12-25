# Portal and domain ownership

The portal is a client of domain APIs. It must not open domain databases,
allocate domain IDs, parse old JSON/Markdown stores, or reimplement domain rules.
SQLite lives on the controller's local filesystem (the personal VM since 2026-12-17); do not put WAL databases on
NFS or share them between machines without a supported database service.

| Domain | Owner/API | Canonical database |
|---|---|---|
| Tasks and incoming reviews (records, PR entries, `related_prs`, drafts, `auto_review` state) | `task-manager/tm.py`, `task_store.py` | `~/tasks/tasks.db` |
| Team roster, focus, assignments, sessions and activity observations | `team-manager/team_store.py`, `team_portal.py`, `team_activity.py` | `~/tasks/team.db` |
| Bug monitoring and phenomena | `bug-monitor/bm.py`, `bugdb.py`, `bug-triage/ph.py` | `~/tasks/bugs.db` |
| Workspace roster/occupancy | `workspace-manager/wm.py` | `~/tasks/workspaces.db` |
| Outgoing features/PR observations | `pr-monitor/pm.py` | `~/tasks/prs.db` |
| CI-failure sightings and pitfalls (pr-failure-analyzer) | `pr-failure-analyzer/pfa.py` | `~/tasks/pr_failures.db` |
| RAID | `team-planner/rd.py` | `~/tasks/raid.db` |
| Local PLDM tracking (not surfaced in the portal; the job queue lives in the company PLDM portal) | `pldm-job-queue/pjq.py` | `~/tasks/pldm.db` |
| Delegation observations/history | `vm-delegate/vd.py` | `~/tasks/delegation.db` |
| Shared job record format (all runners), `job` CLI | `lib/jobs.py`, `bin/job` (spec `lib/jobs.md`) | `~/.jobs/<id>/` |
| machine-pilot local jobs (runner `pilot` + ad-hoc) and the cache of jobs left by the retired bmcjob (Machines view, read + stop) | `machine-pilot/scripts/pilot_jobs.py` | `~/.jobs/<id>/`, `~/.pilot/bmcjobs-cache/<target>.json` |
| Website maintenance actions and the edit lock of maintenance sessions | `../team-portal/maintenance.py` | `~/.copilot-private/team-portal/state/portal-maintenance.db` |
| Portal action scheduling | `../team-portal/action_queue.py`, `portal.py` | `~/.copilot-private/team-portal/state/action-queue.db` |
| Automations (scheduled jobs: ai via ai-run, shell) and their runs | `../team-portal/automations.py`, `portal.py`; launched by the user crontab tick | `~/.copilot-private/team-portal/state/automations.db` (+ `state/automations/runs/<id>/`, ai records in `~/.ai-run/<name>/`) |
| Daily maintenance brief (derived) | `../team-portal/routine.py` | `~/.copilot-private/team-portal/state/morning-brief.json` |
| Portal settings (routine schedule/behaviour) | `../team-portal/portal_settings.py` via `/api/settings` | `~/.copilot-private/team-portal/state/portal-settings.json` |
| AI runs and daily usage (derived answers, not domain data) | `../team-portal/ai.py`, `portal.py` | `~/.copilot-private/team-portal/state/ai/` (`runs/*.json`, `usage.json`) |
| 1:1 prep text and prep digest (derived, private; the 1:1 itself is team-manager's) | `../team-portal/one_on_one.py`, `portal.py`; Confluence read by `~/.copilot/lib/confluence_reader.py` (GET only) | `~/.copilot-private/team-portal/state/one-on-one/` (`prep-<member>.json`, mode 0600; `ai-homes/` is empty between runs) |
| Automatic HSI reviews (discovery and orchestration only; owns no store) | `../team-portal/review_auto.py`, `portal.py` | none: review state in `tasks.db` via `tm.py`, reports and findings in pr-review's private `drafts/`, run records in `~/.ai-run/hsi-review-<task>_<stamp>/` |

Paths in the API column are relative to `~/.copilot/skills/`.
Use the owning skill's supported CLI/API; never directly mutate SQLite.
`~/.copilot/lib/domain_db.py` supplies common connection, backup and audit
mechanics, not business rules.

All portal source lives under `~/.copilot/team-portal/`: implementation, assets,
tests, these references and the canonical `deploy/` units (`task-dashboard.service`,
`portal-maintenance.service`/`.timer`).
Private runtime state lives under `~/.copilot-private/team-portal/state/`
(journal, PID, static export, migration report, morning brief and recovery
snapshots, including the rotating `backups/daily/`). The skill folder holds only `SKILL.md`. The systemd
user folder has registration symlinks, not other copies of the units. The one
generated file there is `portal-maintenance.timer.d/schedule.conf`, which
`portal_settings.py` owns and rewrites from the Settings schedule. Never edit it
by hand.
Domain-owned code/data and the shared SQLite helper are intentionally external.
`automations.py` owns the Automations section's definitions and run history in
`state/automations.db`. It is deliberately a dumb cron client: the user crontab
runs `automations.py tick` every minute (`install-cron`), which launches due
jobs detached (AI prompts through `~/bin/ai-run`, shell commands under
`setsid`), settles running runs from their `rc` files, enforces timeouts and
prunes history per Settings > Automations. The portal reads and mutates the same
store in-process through the module's functions; it never schedules anything
itself, so runs do not depend on the portal process being up. Nothing is caught
up after downtime.
`review_auto.py` finds the automatic HSI reviews. It only reads GitHub metadata
through `gh api graphql` (titles, authors, branches, heads, the description of a
PR in a watched repo; never a diff, a patch or a review thread), bundles the PRs
of one feature delivery and decides whether a feature is due. It decides nothing
about the store or the workspaces. `portal.py` orchestrates the rest through
owners, and each boundary stays where it was:

- `task-manager` owns the review record: `tm.ensure_feature_review` tracks a
  feature and its related PRs, `tm.set_auto_review` records where the automatic
  review stands, `tm.py review-draft` / `tm.attach_review_draft` register the
  report.
- `workspace-manager` owns the workspaces: the portal picks a free review
  workspace from the roster and syncs, occupies and frees it through the same
  queued workspace actions as the Workspaces buttons.
- `pr-review` owns the review itself: the skill's *Automatic reviews* rules,
  the report, the findings file and `review_post.py`, the only code that posts.
- `rtl-vm-policy`'s `rtl_pr_guard` classifies every PR from source-free
  metadata before anything is fetched; a PR that is not software is listed as
  related and never fetched.
- Claude runs detached through `~/bin/ai-run` with a deny list, in the prepared
  workspace. The portal checks the registered result; it does not trust the
  run's own claim of success.

Run as a script, `review_auto.py` only asks the served portal to scan
(`POST /api/reviews/auto-run`); that is the "Automatic HSI reviews" automation.
`power_schedule.py` owns deadline/retry bookkeeping in private
`state/power-schedule.json`, not machine observations. It reads cached deadlines
through vm-delegate and performs due EC2-only observations through
`vd.portal_machines()`, under the existing VM operation lock. Attempt state is
saved before dispatch so interrupted checks cannot be endlessly replayed across
restarts. There is one scheduler in the managed portal, independent of tabs;
all actual power records remain authoritative in vm-delegate/mctl.
The Overview owns no data. `assets/pulse.js` is a pure module (no DOM, no
fetches) that turns the payloads other sections already serve into the Live
pulse cards, hygiene rules and per-member activity summaries. The page,
`team.js` and the routine all run that one module: the routine's `pulse` step
pipes owner-API payloads into `node assets/pulse.js --snapshot` and stores the
numbers in the morning brief so the page can show deltas. `GET /api/overview`
returns only the brief.
The one narrow exception to "never open domain databases" is the daily
routine's `PRAGMA integrity_check`, which opens `~/tasks/*.db` with
`mode=ro` and never writes; every domain refresh still goes through owner APIs.

## AI, terminal, live link and events

- **AI** (`ai.py`) runs the Copilot CLI headless; the portal is only its scheduler and
  context builder. Context comes from the same payloads the section renders (owner APIs),
  never from direct database reads. AI output is advisory and stored as portal-owned
  derived records; it changes no domain data. Reviews do not run here.
  The two 1:1 passes (`one-on-one`, `one-on-one-digest`) are the strict case: a
  profile without any tools, a throw-away CLI home, no stored prompt or raw
  answer, and an answer that team-manager validates (`check_ai_result`) before
  the lead sees proposals. `lib/confluence_reader.py` is the only Confluence
  access of the portal and can send nothing but GET to `/wiki/api/v2/pages/`.
- **Page and DevOps modules**: `page_template.py` holds the page's static HTML, `devops.py`
  the read-only Grafana, PR-stage and sherlock lookups; `portal.py` renders and routes.
- **Automatic reviews** (`review_auto.py` and the `auto-review` actions in `portal.py`)
  run Claude through `ai-run`, not the Copilot CLI. They write only through owners:
  workspace sync/occupy/free via the workspace actions, review tracking, state and
  draft registration via `tm`, and task notes via `tm`'s transaction. The run itself may
  not post, push or change the checkout (deny list plus the skill's rules). Posting to
  GitHub happens only through the queued `review-post` action: on the user's
  confirmation in Reviews, or without a click for comments and non-approval verdicts
  when Settings › Reviews allows it. An approval is always the user's click.
- **Terminal** (`terminal.py`, `assets/term.js`) is an in-process WebSocket↔pty bridge.
  Workspace terminals resolve owner IDs to local roots or registered remote targets;
  remote access uses `mctl -t <target> term` without auto-start. Separate tmux
  sessions retain state on their respective machines across portal restarts.
- **Live link** (`live_status.py`) is one `mctl jobs-watch` ssh session per target;
  readings still land in `delegation.db` only through `vd.refresh(preprobed=…)`.
- **Domain change watcher** (`domain_watch.py`) checks only stat metadata for the
  tracked `~/tasks/*.db` files and their SQLite WAL files every scan interval
  (Settings > Automatic updates, default two seconds; reconfigured live). It
  never opens owner databases, and coalesces changes before publishing one
  domain event. Domain events are silent and cause only the affected visible
  section to re-read its owner API; other sections refresh when opened.
- **Events** (`events.py`) is an in-memory bus (replay window from Settings, default 200) for notifications and
  domain-change signals; it is not a record and is lost on restart by design.
  `/api/stream` delivers events over SSE, replays within the retained window,
  and asks tabs to resync after a restart or replay gap. `/api/events` remains
  available for compatibility and as a browser fallback.

## Authority

Jira fields, GitHub checks/reviews, PLDM queue execution and remote machine
readings retain their external authority. Local stores retain source IDs and
observation timestamps. A failed refresh does not make an old reading fresh.
`~/.mctl/joblog.jsonl` is an externally produced ingestion source, not a portal
file to rewrite. Remote workspace identity markers and raw machine logs remain
owned by the machine tooling.

JSON and Markdown legacy stores are import/backup/export formats after cutover,
not competing writable sources. Owner APIs preserve narrative Markdown and
unknown legacy fields. Investigation files, meeting archives, planning
guidelines, snapshots and specifications remain documents where appropriate.

## Consistency and recovery

Each owner uses transactions and a versioned schema. Preserve stable task,
workspace, feature, bug and job IDs. Audit mutations transactionally; report
stale/conflicting edits explicitly instead of overwriting intervening changes.
Across databases, use stable typed references, not cross-file foreign keys.

Incoming review PR entries may reference private Markdown draft documents using
task-owner attachment IDs and metadata. `tm.py review-draft` registers them;
`tm.read_review_draft` is the portal's only document resolver. Draft bodies remain
under the private `skills/pr-review/drafts/` directory, not in portal storage or
tracked skills. The portal serves only registered attachments by task/opaque ID.

Posting a review to GitHub has one implementation: `pr-review/scripts/review_post.py`.
It posts exactly what the review's findings file (`<report>.findings.json`, beside the
draft) holds; no model runs at posting time. The portal imports it to show the plan
and runs it as a queued `review-post` action, on the user's confirmation in Reviews or,
for comments and non-approval verdicts of an automatic review, when the automatic
posting settings allow it (never an approval), then records the outcome through `tm.record_review_post`. The posting ledger and the
submitted backup stay in pr-review's private drafts directory; the user's verdict per
PR (`my_review`) and the draft's `posts` stay in the task store.

Physical workspace/job operations cannot be rolled back by a SQL transaction.
Record outcomes, preserve holds on failure, and make interrupted actions
recoverable. Portal locks coordinate HTTP jobs; they do not replace owner
storage concurrency control for independent CLI processes.

The portal's action queue owns execution order and job readings, not domain
records. A resource-aware scheduler runs at most four descriptors concurrently
through existing owner APIs. Conflicting actions retain submission order;
independent actions may bypass a blocked action. Canonical workspace IDs,
remote machine targets and shared owner domains provide exclusive claims.
Batch actions claim their complete resource set atomically. An automatic review
claims only `auto-review:<workspace id>`, because its sync, occupy and free are
separate queued workspace actions with their own claims. Review scans and
task reassignment claim all workspaces because they can release other holds;
automatic PLDM workspace selection and unknown action kinds run exclusively.
Mirror operations also claim their source workspace. Claims are resolved from
owner APIs at dispatch, not accepted from clients or persisted as authority.
Submission is durable before acknowledgement. Pending descriptors resume
after a restart; an interrupted running action is marked failed, never replayed
automatically, because its external side effects may already have occurred.
Domain locks and checkout guards are acquired/rechecked at execution, not while
waiting. Claims remain held until results are persisted, including failures.
Inline mutations (including Team member operations) remain outside this queue
and retain owner validation and locks. Remote workspace jobs additionally take
the existing VM lock to exclude inline machine controls and watchdog probes.
These portal claims do not coordinate independent external CLI operations.

Workspace dedication is owned by `workspace-manager/wm.py`, persisted on roster
records in `workspaces.db`. General is the backward-compatible default; Review,
Development, Build root and Mirror carry owner-defined exclusive-use policies.
The portal renders owner-provided permissions and uses the same assignment APIs;
it does not maintain a second classification cache. Purpose changes in the
portal take a scheduler resource guard so queued/running work cannot race the
metadata write. Workspace operation locks and delegation observations prevent
repurposing while managed dispatches or unverified jobs reserve the checkout.
The owner policy also guards supported `mctl` operations, resolving remote
physical aliases and requiring status reconciliation before dispatch when a
tracked path differs. Independent arbitrary terminal commands remain outside
this application-level enforcement.

Imports must be backed up, repeat-safe and verified against their source.
Common import backups live under `~/tasks/migration-backups/<database>/`.
Do not delete legacy sources or backups after cutover. Restore them only
through an explicit coordinated rollback; blindly reverting code after new DB
writes would discard subsequent work. Use SQLite's backup API for a live DB,
not a copy of only its main file while WAL is active.

## Routing

All personal skills route website feature requests, questions, errors and
operations to `portal-maintainer`. Domain-only work stays with its owner.
For mixed requests the maintainer coordinates owner changes, verifies the
integrated result, and journals what actually happened.
