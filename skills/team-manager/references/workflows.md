# Team Manager workflows (database-first)

## 1) 1:1 workflow

The 1:1 is a notepad plus one Open Loops list per member
([data contract](data-contract.md#11-notepad-and-open-loops)). Nothing is
recorded or transcribed; paper notes are typed or pasted into the same notepad
afterwards and follow the same flow.

1. **Prep**: read the member's open loops (theirs, mine, blockers, age in
   meetings) and the last recap. Nothing to fill in. The portal can also show
   the member's prep text (read from their Confluence page with GET only, on the
   lead's click, or pasted) and an AI prep digest; both are portal-side derived
   text, see [portal contracts](../../../team-portal/references/portal-contracts.md).
   `one-on-one-prep-ref {id, prep_ref}` records on the draft which prep text the
   lead had (`confluence:<page id>@<version>` or `pasted`).
2. **Start** (`one-on-one-start {member_key, meeting_date?}`): creates the draft,
   or resumes the member's existing draft; there is one draft per member.
3. **Live**: type into the notepad; it is saved with
   `one-on-one-notes {id, notes, base, force?, meeting_date?}` (`base` is the
   hash of the text the edit started from; a mismatch is a stale revision).
   Optional line markers: `>` action for them, `*` action for me, `!` blocker,
   `=` decision, `?` raise next time, `(p)` private. Carried loops are marked
   with `one-on-one-mark {id, loop_id, mark: done|open|dropped, note?}`.
4. **Wrap-up**: the non-private marked lines are the read-back list.
5. **Finish**: `one-on-one-propose {id, loops?, discussed?, marks?}` returns the
   proposals parsed from the markers and a recap draft (`discussed` lines and
   the loops closed by `marks` are included in the draft; `discussed` lines
   that repeat a private line are withheld and counted); the lead edits and
   accepts, then `one-on-one-finish {id, loops, recap, base, marks?}` opens the
   loops, applies the accepted `marks` (`{loop_id, mark: done|open|dropped,
   note?}`), carries the still-open ones and stores the recap. A recap
   containing a private line is rejected. The recap is copy-ready text for Teams
   (`one-on-one-recap-copied {id}` records the copy); nothing is posted anywhere.
   **AI pass (optional, portal)**: on Finish the portal may ask a model without
   any tools for more loops, loop updates and recap lines. Its answer is never
   used as is: `check_ai_result` drops every item that cites no existing note
   line, makes a loop that cites or repeats a private line private, withholds
   such recap lines and flags such loop updates, and offers a Jira key that is
   not literally in the notes only as a suggestion. Everything is a proposal
   until the lead saves; without the AI the marked lines alone are proposed.
6. **Afterwards**: `one-on-one-reopen {id}` turns a finished 1:1 back into the
   draft; `one-on-one-discard {id}` removes a draft that opened no loops.
   Between meetings, `loop-add {member_key, text, kind, owner?, due?, jira_key?,
   private?, note?}` and `loop-set {id, revision, …fields, status?, note?}`
   maintain the list.

All of these are private portal mutations (`POST /api/team`). Jira keys on loops
are references only; Jira is never written.

The old log is converted once with `team.py loops-migrate` (preview) and
`team.py loops-migrate --apply`, with a backup first and the portal stopped.

## 2) Assignment workflow

Use assignments for managerial intent, not as a Jira clone.

- Create: title, owner, outcome, context, optional target date.
- Track: append progress notes and blockers.
- Link: related Jira/task/bug/RAID artifacts via typed references.
- Complete: only when outcome evidence is recorded.

Assignments can represent:
- broad direction (multi-ticket, cross-team)
- concrete short task (including one-Jira-task tracking)

### Tracked 1:1 items

Each log row is a persistent item. Use the member Items tab to filter types,
change lifecycle/priority/ownership/due date, append updates and view its meeting
history. Tasks are one item type and retain their existing assignment lifecycle.
Check Follow up next 1:1 on any row to include it in subsequent new 1:1 drafts
with that member. Clear the flag after discussing it, or mark Done/Cancelled to
stop carrying it. The new occurrence is labelled with its source date and does
not create another task. Historical text remains in the original meeting.

Before a schema upgrade, stop competing writers and take a private backup:

```bash
team.py backup ~/.copilot-private/team-portal/state/backups/team-before-upgrade.db
```

The destination must not already exist. Rehearse the upgrade on a backup copy
before running the owner initializer against the live store.

### Portal single-field and batch edits

Inline task/log editing uses the ordinary revision-checked owner mutations.
The private `portal_mutate("bulk-set", data)` facade accepts:
`entity_type` (`assignment` or `meeting`), `member_key`,
`items` (`[{id, revision}, ...]`), `field` and `value`.
All 1–500 unique items must belong to that member and match current revisions.
Validation and writes use one transaction; a conflict cancels every update.

Assignment fields: category, priority, status, target_date (ISO date or null).
Meeting fields: session_type, meeting_date (required ISO date), title_visibility.
Meeting snapshots are retained before/after edits; finalized sessions become
amended. Notes, visibility of individual entries, titles, refs and other fields
are never overwritten by a batch. Activity observations remain externally owned.

## 3) Metrics workflow

Compute separately:
- features delivered
- bugs closed
- attributes completed
- stories completed

Always attach:
- scope bounds
- freshness timestamp
- coverage statement

Never silently coerce missing coverage to zero.

## 4) Leave workflow

- Post-cutover, leave records start empty.
- Backfill from HR records only.
- Migration must not seed structured leave from legacy notes/tables.

```bash
team.py leave-import hr.csv                     # preview: new/updated/errors/overlaps
team.py leave-import hr.csv --apply             # write (all-or-nothing on row errors)
team.py leave-stats --member <key> [--as-of YYYY-MM-DD]
```

CSV contract (headers case-insensitive; aliases accepted):
- required: `member` (member key, display name, Jira account ID or GitHub handle;
  else `--member-map '{"<csv value>": "<key>"}'`), `start_date`, `end_date`,
  `status` (approved/cancelled/pending/rejected; or `--assume-status`).
- optional: `leave_type` (default vacation), `amount_days`, `requested_at`,
  `approved_at`, `external_ref` (HR request ID — stable identity), `notes`.
- Dates must be ISO unless `--date-format dmy|mdy|dmy-dot` is given (no guessing).

Safety: re-importing the same file is a no-op; rejected rows are skipped; a later
`cancelled` row updates the same record; overlaps are warned; nothing is deleted;
the CSV is backed up to `~/tasks/migration-backups/team/`.
`days_taken_this_year` counts Vacation only; `sick_leave_days_this_year` separately
counts Sick (including input aliases `Sick leave`, `sick_leave`, `sick-leave`).
Both are private, derived employee fields backed by `leave_records`, not
independently editable counters. Other leave types do not enter these totals.

Working-day counts use the employee's `base_country`: Israel excludes Friday
and Saturday; all other known countries exclude Saturday and Sunday. Unknown
country gives unknown totals. HR amounts are capped at the period's working-day
count; missing amounts use that count. Partial-year/as-of periods prorate the HR
amount by working days. Inferred/capped/prorated amounts set the corresponding
`days_estimated` or `sick_leave_days_estimated` flag. Public holidays are not
inferred. Cancelled and pending records do not count.

User-supplied HR calendar snapshots may be transcribed to CSV after approval
status is confirmed. Keep source snapshot/month references in `notes`, use a
stable `external_ref`, and merge continuous cross-month periods. Import only
requested Vacation/Sick entries, ignoring holiday icons, Non Working Day,
Privilege Day and Other. Missing months/types/members remain unknown; totals
describe recorded evidence only, not certified full-year coverage.

## 4b) Evidence backfill workflow

```bash
team.py backfill                       # preview per member + unmapped PR authors
team.py backfill --apply [--confirm-merged]
```

- Re-runs are idempotent; bugs reopened/reassigned and stale *candidate* features are retracted.
- Confirmed/accepted features are never downgraded.
- Add a **new hire** with the onboarding workflow (§4c). `member-add` remains for
  roster corrections/imports only: `team.py member-add <key> --data '{"display_name": "...", "onboarding_date": "YYYY-MM-DD", "employment_type": "full-time", "main_ip_ownership": "..."}'`.
- Map missing identities first: `team.py show <key>` → `team.py member-set <key> --revision <rev> --data '{"github_handle": "..."}'`.

## 4c) Onboarding workflow

```bash
team.py onboard --data '{"member_key":"dana","display_name":"Dana ...","onboarding_date":"2026-12-01",
  "base_country":"Israel","github_handle":"...","jira_account_id":"...","buddy_key":"igal"}'
# review: errors (blocking), gaps (readiness impact), tasks, not_done; exit 3 on errors
team.py onboard --data '<same JSON>' --apply --plan-revision <plan_revision from the preview>
team.py onboarding-status dana [--as-of YYYY-MM-DD]
```

- Required: `member_key`, `display_name`, `onboarding_date`. Readiness fields
  are optional but each gap names what stays unknown. Optional `task_visibility`
  (`private` default, `shared` to show the checklist in Presentation).
- Checklist (dates relative to start): accounts/access and machine/VM/workspace
  slot (−5d), confirm buddy (−3d), day-one welcome and reading list (day 0),
  workspace build+test, identity check + first activity scan and first 1:1
  (+7d), first reviewed contribution (+14d), goals/IP/capacity and onboarding
  retrospective (+30d). Lead-owned steps sit on the lead's task list and appear
  in the new member's Items, like lead-owned 1:1 actions; member-owned steps are
  on the member's list. Without a recorded lead every step goes to the member
  and the preview warns.
- Edit/close steps through the normal assignment/item APIs. Re-running onboarding
  for an existing member is rejected (`member already exists`).
- Portal: private-mode **Add member** → Preview → Register. Any change after a
  preview invalidates it. Progress (`done/total`, overdue, next step) shows on
  the overview and member header; readiness gaps only in Private mode.
- Not automated: access grants, VM allocation (`vm-delegate`), workspace slot
  (`workspace-manager`), Jira/Confluence changes. The historical roster in
  `jira-hsi-planning/private-context.md` is not updated; team.db is the roster.

## 5) Cross-domain link workflow

Each link stores:
- source entity/type
- target `domain/type/id`
- relationship label
- provenance (who/when/source)
- optional check status

Target availability is resolved through owner APIs, not cross-db foreign keys.
