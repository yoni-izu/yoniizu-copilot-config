# Portal operations

## Hosting (since 2026-12-17)

The portal runs on the **personal EC2 VM** (mctl target `vm`, instance
i-070931bc12a6f30df, login `yoni.izutskiver`, timezone Asia/Jerusalem), not on
WSL. The VM has no lease and user lingering is enabled, so the user units run
with no laptop or SSH session attached. View it through an SSH port forward
(VS Code Remote-SSH forwards 8787 automatically, or `ssh -L 8787:127.0.0.1:8787
"$(mctl -t vm dest)"`) at `http://localhost:8787`; keep the server bound to
localhost. The WSL installation is a frozen legacy copy: its units are masked,
its databases read-only, and `~/.copilot-private/team-portal/state/MOVED-TO-VM.txt`
there says so. The cut-over was done with `deploy/cutover-push.sh` (WSL side);
do not run it again against the live VM. WSL-only features (Windows Terminal
launcher, Windows toast, PowerShell-based events) are inert on the VM. The
`/home/yoniizu -> /home/yoni.izutskiver` symlink keeps WSL-era absolute paths in
the stores resolvable. WSL is being discontinued: the WSL checkouts are no
longer tracked, and the VM is the main working machine. Its workspaces are
tracked without a machine target (`WS-L-…`, shown as **Main VM**), so status
checks, the daily reference sync, review drafts and PLDM workspace selection
run on them directly. `mctl -t vm` from the VM itself still works through the
VM's own key in `authorized_keys`, but workspaces are not tracked through it.

## Entry points

Install the server-control command once (do not overwrite an existing command):

```bash
chmod +x ~/.copilot/team-portal/portalctl
ln -s ~/.copilot/team-portal/portalctl ~/bin/portal
portal restart
portal status
portal logs
portal stop
portal start
```

`portal` controls the existing `task-dashboard.service`; it never launches a
second unmanaged server. Start/restart wait for an active service and an exact
`ok` health response, returning nonzero on failure. Status checks both service
state and HTTP health. Logs shows the last 50 journal entries without a pager.
The readiness loop makes up to 30 attempts with a two-second HTTP timeout
and a one-second interval. The command targets the unit's port 8787.

If the user manager is unavailable, the command prints recovery instructions.
Inspect `systemctl status user@$(id -u).service --no-pager`; if it has failed,
run `sudo systemctl start user@$(id -u).service`, then `portal restart`.
Restoring the user manager may start other enabled user services; it is an
explicit operator action, never an automatic privileged fallback.

Low-level entry points (do not start directly while the managed service runs):

```bash
rtk proxy python3 ~/.copilot/team-portal/portal.py serve --status
rtk proxy python3 ~/.copilot/team-portal/portal.py serve --port 8787
rtk proxy python3 ~/.copilot/team-portal/portal.py dashboard
```

The static export is read-only and self-contained. The editable site is
`http://127.0.0.1:8787`. Keep binding localhost. Legacy `task-manager/tm.py`
`serve`/`dashboard` delegate here. Preserve existing API URLs and hash deep links.
The PID file is `~/.copilot-private/team-portal/state/.dashboard.pid`;
the default static export is `~/.copilot-private/team-portal/state/dashboard.html`.

The managed service remains `task-dashboard.service`, using
`~/.config/systemd/user/task-dashboard.service`, a symlink to the canonical
`~/.copilot/team-portal/deploy/task-dashboard.service`. Do not start a second
server beside it. After editing a unit, run `systemctl --user daemon-reload`.
The unit explicitly includes `~/.local/bin` and `~/bin` in `PATH` so portal
actions can find `octl` and other user-installed tools without a login shell.
After changing this environment, restart the service; daemon-reload alone
does not update the environment of the running process.

All portal implementation and supporting files belong in `team-portal/`, not
in the skill directory. Only `skills/portal-maintainer/SKILL.md` stays there.
Private journal data, generated exports, PID, migration report and backups live
in `~/.copilot-private/team-portal/state/`; never commit them. Shared domain databases,
owner modules, machine logs and `lib/domain_db.py` remain with their owners.
Systemd's service registration and journal are managed by systemd.

Python/owner-module edits require `systemctl --user restart task-dashboard`.
The deadline-driven power scheduler starts/stops with that managed server.
Its private `state/power-schedule.json` holds attempt budgets and deadlines only;
do not delete it to retry a failed EC2 observation. Use **Check VM status** or
wait for a renewed lease. Corrupt/unwritable scheduler state disables reliable
automatic reconciliation and is surfaced on Machines; repair the storage issue
before restarting. Settings > Machines can disable scheduled EC2 checks without
affecting manual controls, job monitoring or lease keepalive.
CSS/JS are loaded from disk with cache-busting; reload the page for asset-only
changes. Verify readiness and check logs if startup fails. Do not mask failures
with an empty dataset or claim a successful deploy from an accepted job alone.
Portal Python dependencies are listed in `team-portal/requirements.txt`; install
them into the portal's private runtime directory with
`python3 -m pip install --target ~/.copilot-private/team-portal/python -r ~/.copilot/team-portal/requirements.txt`.

## Edit lock (maintenance sessions)

Several agent sessions may be asked to maintain the portal at the same time. To
keep them from editing, testing and restarting over each other, a session takes
the edit lock before its first change and releases it after its terminal journal
event (`maintenance.py lock acquire|renew|release|status|break`; the session
rules are in the portal-maintainer skill). The lock is advisory: nothing stops a
process that ignores it. Portal runtime writes (Settings saves, automations, the
daily routine) do not take it.

- **Store:** one row in `edit_lock` of `portal-maintenance.db` (owner session,
  summary, agent PID and its kernel start time, acquired and heartbeat times).
  It is a lease, not a file lock, because a session is many short commands and
  no process lives for its whole duration. Taking it is one `BEGIN IMMEDIATE`
  transaction, so exactly one of several simultaneous sessions wins.
- **Waiting:** `lock acquire` polls every `--poll` seconds (10) for up to
  `--wait` seconds (100), then exits 3 with the holder on stdout; the session
  runs it again. There is no queue: the first poll after a release wins.
- **Stale locks:** the next `acquire` takes over a lock that had no heartbeat
  for the lease (Settings > Maintenance, default 45 min), or for the grace
  (default 10 min) when the holder's agent process no longer exists (PID missing
  or its start time changed). A session resumed in a new process keeps its lock
  by renewing before the grace runs out. `renew`, a repeated `acquire` and every
  CLI `record` by the holder are heartbeats.
- **Lost locks:** a takeover or `lock break` leaves a note in `edit_lock_lost`.
  The former holder's next `renew` or `release` fails with who took the lock and
  why; its `record` is still written (the journal stays complete) with the same
  warning. The note is cleared when that session acquires the lock again.
- **Trace:** `acquire`, `takeover`, `release` and `break` are rows in the
  database's `audit` table (entity `edit_lock`).

```bash
python3 ~/.copilot/team-portal/maintenance.py lock status
python3 ~/.copilot/team-portal/maintenance.py lock break --reason "holder session was abandoned"
sqlite3 ~/.copilot-private/team-portal/state/portal-maintenance.db \
  "SELECT at, entity_id, action, detail FROM audit WHERE entity='edit_lock' ORDER BY id DESC LIMIT 10"
```

`lock status` shows the holder, the seconds since its heartbeat, whether its
process is alive and, once stale, the reason. Break a lock only when the user
asks for it; a stale one needs no break, the next `acquire` takes it.

## Downtime record

The minute tick of `automations.py` (cron) also asks `/health`. From the second minute
without an answer it records a downtime in `state/portal-outages.json` (`since`, `until`),
which the next morning brief reports. It never restarts the portal: a stop may be on purpose.

## History size

`delegation.db` and `prs.db` record in `audit` what each write changed (changed fields, a text
diff), not a copy of the whole state. To go back to an earlier state use the daily snapshot.

## Daily maintenance (timer)

`portal-maintenance.timer` runs `routine.py daily`. The unit default is daily
08:00 (`Persistent=true`: a missed run fires at the next login). The
**Settings** section controls:

- on/off, run time and run days (any subset of Sun–Sat; weekends included by default), by rewriting the drop-in
  `~/.config/systemd/user/portal-maintenance.timer.d/schedule.conf`, then
  daemon-reload and a timer restart or disable
- per-step toggles
- auto-restart
- the retention and activity values below, read from
  `state/portal-settings.json` at each run

Moving the time earlier than now can fire an immediate catch-up run when today's
run has not happened yet. To revert to the unit default, delete the drop-in and
`portal-settings.json`, then run `systemctl --user daemon-reload`. It is a deterministic
script, not an agent, and drives every domain refresh through the running
portal's HTTP API so the action queue, scan locks and owner validation apply.

| Step | What it does |
|------|--------------|
| health | `/health`; if unhealthy **and** no action is queued/running, restarts `task-dashboard` once |
| queue | Reports failed (24 h), approval-pending and >6 h running actions |
| automations | Automation runs that failed or died since the last brief |
| integrity | `PRAGMA integrity_check` on portal DBs and `~/tasks/*.db` opened read-only |
| reviews | `POST /api/review-scan {"scope":"all"}`: state refresh of the reviews already tracked (merged PRs complete their review). It discovers nothing and starts no review; finding new HSI reviews is the "Automatic HSI reviews" automation's |
| prs | `POST /api/pr-scan {"jira_sync":false}` — GitHub only, never transitions Jira |
| bugs | `POST /api/bug-scan` (Jira read) |
| ref_sync | For each **main-VM** workspace with purpose Read-only: `POST /api/ws-sync/<slot>` (the guarded owner Sync, same as the button: local changes are stashed, `octl ws sync`, clean baseline verified). Stashes and failures are listed in the brief's "Reference workspaces" section and mark the step `warn`; remote read-only workspaces are not synced |
| workspaces | `POST /api/ws-refresh` (main-VM workspaces, read-only status) |
| team | Per-member `activity-scan`, then activity summary over the configured window (default 24 h) |
| housekeeping | Snapshots of the portal DBs and of the owners' `tasks`, `team`, `bugs`, `raid`, `workspaces`, `prs`, `pldm` and `pr_failures` DBs (not `delegation.db`: large, and observable again) to `state/backups/daily/YYYY-MM-DD/` (keep N, default 14; other backups untouched), `POST /api/maintenance/queue-retention {"days":N}` (default 90; deletes only `done` and `cancelled` actions), journal `VACUUM`, static export |
| selftest | Portal Python and JS test suites |

Steps are isolated; the run writes `state/morning-brief.json` (Overview
**Morning brief** tile) and one started/terminal journal pair
(component `portal-routine`).

```bash
systemctl --user list-timers portal-maintenance.timer
systemctl --user start portal-maintenance.service      # run now
journalctl --user -u portal-maintenance.service -n 100
rtk proxy python3 ~/.copilot/team-portal/routine.py brief
```

Install/refresh: symlink both units from `team-portal/deploy/` into
`~/.config/systemd/user/`, `systemctl --user daemon-reload`, then
`systemctl --user enable --now portal-maintenance.timer`. User timers only fire
while the user manager runs; without `loginctl enable-linger` a machine that is
logged out at 08:00 runs the routine at the next login.

## Automations (cron tick)

The Automations section schedules nothing by itself. Install the minutely tick
once per host and check it:

```bash
python3 ~/.copilot/team-portal/automations.py install-cron   # adds one crontab line (marker: # team-portal-automations)
python3 ~/.copilot/team-portal/automations.py cron-status
python3 ~/.copilot/team-portal/automations.py list          # definitions, next/last run
python3 ~/.copilot/team-portal/automations.py runs          # recent runs
python3 ~/.copilot/team-portal/automations.py run-now <id|name>
tail -n 50 ~/.copilot-private/team-portal/state/automations/tick.log
```

The tick only prints when it launched, settled or pruned something, so an
empty `tick.log` is normal. AI runs need `~/bin/ai-run`, a standalone
`claude auth login` on the host and tmux (`ai-run doctor`); inspect a run with
`ai-run status <record>` using the record name shown in the Runs table. Shell
runs keep `run.sh`, `output.log` and `rc` under `state/automations/runs/<run id>/`.
Stopping a run from the portal interrupts it (SIGTERM, then SIGKILL; `ai-run
stop` for AI runs) and records rc=130. A run whose process vanished without an
rc is shown as `died`. Changing the host timezone changes when cron schedules
fire; the VM runs Asia/Jerusalem.

### Automatic HSI reviews

The scheduled search for HSI reviews is one **shell** automation named
"Automatic HSI reviews" with the command
`python3 ~/.copilot/team-portal/review_auto.py` (seeded from
`state/automations/seed-hsi-reviews.json`, twice a day at 08:00 and 20:00; change the schedule
in Automations). While Settings › Reviews › automatic reviews is off, each run is
a no-op. The script only posts
`/api/reviews/auto-run` to the served portal, waits for the scan and prints its
rows; the portal does the work
([contract](portal-contracts.md#automatic-hsi-reviews)). It exits 0 when the
scan finished or automatic reviews are off, 1 when the portal could not be
reached or the scan failed.

```bash
python3 ~/.copilot/team-portal/review_auto.py --dry-run   # list what would be reviewed; GitHub reads only, nothing tracked or queued
python3 ~/.copilot/team-portal/review_auto.py --manual    # scan now even when the master switch is off (starts real reviews)
python3 ~/.copilot/team-portal/review_auto.py --wait 900  # seconds to wait for the scan (default 600)
```

Without a flag the script does nothing while Settings › Reviews *Automatic HSI
reviews* is off (it prints why). The master switch and automatic posting ship
off; turn the switch on only after a dry run lists what you expect. Each review
is a detached Claude run started with
`ai-run start -n hsi-review-<task>_<stamp> -m dontAsk --deny <list>`: `--deny`
takes a comma-separated list of tool patterns the run may not use (passed to
Claude as `--disallowedTools`), here pushes, GitHub writes, `wip`, `sudo` and
`review_post.py post`. Inspect a run with `ai-run status <name>` /
`ai-run log <name>`; the name is in the action's review step and in the detail
of a failed review.

## Action queue recovery

User-initiated progress jobs are durably scheduled in
`~/.copilot-private/team-portal/state/action-queue.db`. The managed portal is
the only queue scheduler; do not run a second portal process against that store.
It runs at most four independent actions concurrently, with exclusive resource
claims and FIFO ordering for conflicts. Unknown/dynamic scopes run exclusively.
The **Actions** button and read-only `GET /api/actions` show pending/running
work and the latest 20 results. The database retains older results.

Before deploying, check that no action is running. Stop/restart retains queued
work, which resumes with the same conflict-ordering policy. Every running action interrupted by restart is marked
failed on startup and is never automatically retried. Inspect the affected
owner's status/history and external system before resubmitting; a failed action
may already have performed side effects. Do not repair a queue by editing SQL
or deleting its database. Queue infrastructure/storage failures are logged and
reported in the API/UI, and stop accepting new submissions until repaired.
Tests use temporary queue databases and mock all owner/external operations:

```bash
rtk proxy python3 -m unittest discover \
  -s ~/.copilot/team-portal/tests -p 'test_action_queue.py'
```

Cancelling (**Actions** → select → **Cancel**/**Stop**) is the supported way
to drop queued work; never delete queue rows. Only AI copilot calls can be
stopped while running; for anything else wait for completion, then undo through
the owner. A cancelled machine job (`mctl cancel`) may leave docker containers
on the target; inspect with the vm-delegate skill before re-dispatching.

An `approval_required` workspace return is a completed preflight, not a
successful free. Reopen it from **Actions** to review and confirm; it does not
occupy the worker while awaiting a decision. A queued approved return rechecks
the workspace snapshot and asks again if a non-clean checkout changed.

The same approval flow supports **Force sync** for free, independent
workspaces whose Sync is blocked by checkout issues. It never overrides
occupancy or mirror guards, and it does not release a hold or mirror.

An approved return saves staged, unstaged, and untracked changes in named Git
stashes. The action result and workspace log list each repository, original
branch, and stash commit ID, including on partial failures. After returning to
the original branch, recover a particular stash deliberately with
`rtk proxy git -C <repo> stash apply --index <stash-id>`; inspect
`rtk proxy git -C <repo> stash list` if an interrupted operation did not
finish recording its result. Do not automatically pop or discard the stash.

## Validation

Control-command tests use mocked systemd/HTTP commands and never touch live services:

```bash
bash ~/.copilot/team-portal/tests/test_portalctl.sh
```

Use the smallest relevant tests, with temporary paths/mocked external calls:

```bash
cd ~/.copilot/team-portal && rtk proxy python3 -m unittest \
  $(cd tests && ls test_*.py | sed 's/\.py$//; s/^/tests./')
rtk proxy node --test ~/.copilot/team-portal/tests/*.js
rtk proxy node --check ~/.copilot/team-portal/assets/pulse.js
rtk proxy node --check ~/.copilot/team-portal/assets/portal.js
rtk proxy node --check ~/.copilot/team-portal/assets/term.js
```

AI tests (`tests/test_ai.py`, `tests/test_portal_ai.py`) use fake `copilot` scripts
and a mocked `ai.run_copilot`; they never call the real CLI. Any routine test that
calls `daily()` must stub `ai_brief` (or `routine.http`), otherwise it reaches the live
portal and spends a real AI run. Likewise stub `ref_sync`: unstubbed, it syncs the real
read-only workspaces. And stub `review_learn`: unstubbed, it runs pr-review's real
learning pass (GitHub reads and model runs).

Use package-qualified module names: plain `unittest discover` fails because
`tests/test_review_drafts.py` collides with the same-named module in
`skills/task-manager` once `portal` is imported.

Run affected owner tests as well. Validate served/static rendering, payload
shapes, empty/error states and lost-update behavior. Never run tests against
personal databases. Syntax checks are not substitutes for behavioral tests.

After deployment, read `/health` and the affected read-only API endpoints,
then check the actual page with browser tools. Verify counts and representative
fields against owner APIs without exposing personal content in chat.
Do not click refresh/scan/action buttons during a read-only smoke test.

## AI, terminal, live link and notifications

- **AI runs** show in the Actions dropdown as `Explain …`, `Ask …` or `AI brief`.
  A failed run keeps its error on the run record
  (`GET /api/ai/run/<id>`). The CLI binary is resolved from PATH, then
  `~/.nvm/versions/node/*/bin/copilot`; its directory is prepended to PATH because the
  systemd unit has no nvm. A timed-out run kills the whole process group. Usage resets
  daily (`state/ai/usage.json`); raise the cap or turn AI off in Settings > AI.
- **1:1 AI pass or prep digest failed**: the review screen or the Prep tile
  shows the reason and the marked lines stay usable. Runs show in Actions as
  `1:1 AI pass` / `1:1 prep digest`; the run record holds the error, never
  note text. "the notes changed after the AI pass was started" means the
  notepad was edited while the pass ran: go back to the notes and press Finish
  again. A leftover `state/one-on-one/ai-homes/home-*`
  directory (after a crash) is removed by the next run once it is an hour old.
  **Read prep page** needs the Atlassian credentials of `jira_client` and reads
  only the member's `confluence_host_url` page tree; an HTTP 401/403/404 is
  shown as such. Tests (`tests/test_one_on_one.py`,
  `lib/tests/test_confluence_reader.py`) use a fake opener and a mocked
  `ai.run_copilot`; they never reach Confluence or the CLI.
- **Automatic review stuck or failed**: it shows in Actions as `Review T-…` /
  `Re-review T-…` with six steps (sync, occupy, checkout, review, verify, free);
  the scan shows as `Find HSI reviews`. The reason is on the review's **Automatic
  review** line and in a task note; for a failed Claude run read
  `ai-run log <name>` and `~/.ai-run/<name>/BLOCKED.md`. If it reports "NOT
  released", free the workspace in Workspaces. Reports and findings land in
  `~/.copilot-private/skills/pr-review/drafts/` and are registered on the review.
  **Stop** in Actions ends the Claude run and frees the workspace. A review that
  failed `auto_max_attempts` times, was skipped or was cancelled is not retried
  until a PR head moves; start it by hand with **Review now**. After a portal
  restart, reviews that were in flight are marked failed ("interrupted by a
  portal restart") and their workspace is freed, at start and at the next scan.
- **A feature is never picked up**: run `review_auto.py --dry-run`. *waiting* =
  quiet period or every fitting review workspace busy; *later* = a per-run,
  per-day or concurrency limit; *skipped* = no review workspace deploys the
  PRs' project and base branch, or the review holds a workspace assigned by
  hand; *blocked* = a watched-repo PR is not classified as software (review it
  through Neo).
- **Terminal**: `/term` needs the portal served; pop-ups must be allowed. A closed
  window leaves the remote tmux session `portal` running (`tmux kill-session -t portal`
  on the machine to end it). The `mctl term` subcommand is what runs.
- **Windows Terminal launcher**: needs WSL interop (`/proc/sys/fs/binfmt_misc/WSLInterop`)
  and `wt.exe` under `/mnt/c/Users/*/AppData/Local/Microsoft/WindowsApps/`; it works
  from the systemd user service even though its PATH lacks `/mnt/c`. Each pane runs
  `terminal.py --run <id>`; a pane that prints "launch expired or already used" was
  opened more than 120 s after the launch or replayed. `wsl.exe --exec` skips the
  login profile, so the runner prepends `~/.local/bin` and `~/bin` to PATH; without
  them `mctl` cannot find `octl` ("cannot read the state of i-… (SSO?)"). Leftover files in
  `state/term-launch/` are swept on the next launch. Any failure falls back to the
  browser pop-up; switch the default in Settings › Terminals. Console shell panes use
  tmux sessions `portal-2`…`portal-4` besides `portal`.
- **Live link**: `GET /api/events` → `live.links.<target>.state`
  (`connected` / `reconnecting` / `down`, with `error` and `retry_at`). A restart
  reconnects automatically; the link never starts a stopped VM.
- **Notifications**: the Windows toast requires `powershell.exe` under `/mnt/c`; it fires
  only when no portal tab has polled for 90 s.

## Remote workspace SSH authentication

Remote workspace operations resolve a key-bearing SSH agent through
`vm-delegate/vd.py` before each `mctl workspace` invocation, including the
progress-streaming path. They revalidate rather than reuse a cached
machine-activity probe, so an empty or replaced service-inherited agent can be
bypassed without restarting the portal or importing a login-specific socket into
systemd.
Local workspace operations retain their inherited environment.

This does not load keys or provision credentials. If no agent holds identities,
SSH may still use its configured identity files; a failed SSH connection includes
the missing-agent diagnostic and retains the previous successful workspace
reading. Load the authorized key into an agent and retry. A loaded identity is
not proof that the target accepts it, and failed operations are never
automatically replayed.

## Migration/cutover

1. Verify the local filesystem supports SQLite locking and WAL.
2. Back up code, unit, legacy stores and existing databases. Record hashes,
   counts and schema versions without copying personal content into Git.
3. Stop the portal before migrating live stores. Do not run competing owner
   writers during the cutover.
4. Import through each domain owner. A corrupt input, identity conflict, lost
   narrative, changed payload or orphaned hold blocks cutover.
5. Check repeat-import safety, integrity, IDs and content parity; preserve
   original sources and backup manifests.
6. Update the service entry point, reload/start it and verify readiness,
   endpoints and browser behavior. Journal the actual results and remaining
   caveats.
7. On failure, stop and diagnose. Restore only a verified pre-cutover snapshot,
   or repair forward if new writes have occurred. Never silently reset stores.

Raw evidence and human documents stay files; generated JSON/Markdown exports
are not authoritative edit targets. See the owner CLI's `--help` for supported
export/import commands.

The initial import coordinator is `team-portal/migrate.py`. Rehearse with
`--database-dir <empty-local-directory> --manifest <temporary-report-path>`,
then run with `--database-dir ~/tasks`
only after stopping the service and excluding other writers. It verifies full
task/workspace fields, exact RAID/PR document bytes, PLDM/delegation observations,
repeat import/ingestion, referential holds, source hashes and database integrity.
It writes a private migration manifest to
`~/.copilot-private/team-portal/state/migration-manifest.json`
by default. Rehearsals/tests must pass `--manifest` to avoid touching the live
report. This is an initial-cutover verifier, not
a command to synchronize obsolete legacy files over later database changes.

RAID and PR stores retain lossless Markdown documents inside SQLite with
revision-checked transactions; owner APIs expose structured records. This
preserves original narratives/unknown fields without destructive conversion to
display-only columns. They are canonical databases, not live Markdown mirrors.
