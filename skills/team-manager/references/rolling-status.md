# Rolling weekly status pages (A1 + A2)

Restores and replaces the old team-planner "capability 17" (lost during the
team-manager migration). Owner: `team-manager`. `team-weekly` delegates here.

## Hard rule — no write without approval

Never edit, comment on, or save (including "dry-run" saves) any Confluence page
until the lead has approved **that specific draft**. Drafting, reading, and
evidence collection are free. Approval of an earlier draft does not cover a
changed draft.

## Pages

| Project | Page | Space | Milestone the RAG is judged against |
|---|---|---|---|
| A1 (Iridium) | [757335732](https://elementlabs.atlassian.net/wiki/spaces/RPI/pages/757335732) | RPI (`106595877`) | **AQUA_PRE_PROD** — Jira label `AQUA_FW_PRE_PROD_REL`; drop 1 = due ≤ Dec 4, drop 2 = due ≤ end of Dec (split by Jira due date) |
| A2 (Atlantic2) | [1637780367](https://elementlabs.atlassian.net/wiki/spaces/projatl2/pages/1637780367) | projatl2 (`1021411418`) | **RTL freeze per block** — HSI tickets with `Verification Milestone` (`customfield_10833`) = `iridium_2.0`, against each block's date in [RTLF Plan](https://elementlabs.atlassian.net/wiki/spaces/projatl2/pages/1638891613) and its status in [RTLF Tags](https://elementlabs.atlassian.net/wiki/spaces/projatl2/pages/1752957115) |

Audience: Oded (SW division manager), the FW group meeting, the HSI weekly. Oded
reviews these pages. Keep each page to its own project: A2 items never go on the
A1 page, and A1 items never go on the A2 page.

## Style (Oded's rules — open inline comment on the A1 page, 2026-09-07)

> "please don't use AI to generate this report … hard read for humans … there is
> no explanation why the red light is red. What's the impact?"

- Write one or two short, plain sentences per item, the way the lead writes manually. Open with the IP name (`PCIe:`, `SE:`, `D2D:`, `Infra:`).
- **Red** = threatens the milestone date: blocked, no path, or a late external dependency.
  Each Red must state **what** is wrong, **why**, and the **impact** (what slips, or
  what can't be delivered or validated), plus the mitigation if one exists.
- **Yellow** = at risk, with mitigation in motion, or a dependency being tracked.
- **Green** = something delivered or proven this week, in terms a manager understands
  (e.g. "two PCIe endpoints enumerated on Palladium"). Green is **switchable**
  (default ON). When it is off, emit Red and Yellow only.
- Do not include Jira keys, links, PR numbers, sprint names, or "focus" lines. If
  nothing changed, write "Same as last week" rather than padding.
- Keep evidence (Jira keys, PRs, 1:1 quotes) in a private appendix shown only to
  the lead. It is never published.

## Inputs (read-only)

1. **The page's last two entries**, to carry over unresolved Reds and Yellows and
   to avoid repeating stale items.
2. **Jira** (REST `POST /rest/api/3/search/jql` with `nextPageToken`; auth from
   `~/.netrc`; never print it):
   - A1: label `AQUA_FW_PRE_PROD_REL`, projects `IPPCIESW`, `IPSESW`, `IPD2DSW` (plus the related
     `IPPSOCSW` infra blockers).
   - A2: `"Verification Milestone" = "iridium_2.0"` in those projects, plus labels
     `A2_HSI_FW_RTL_FREEZE`, `pcie-plan-freeze`, `FW_HSI_RISK`.
   - Report blocked items, overdue items, and status changes in the last 7 days. About 90% of Jira statuses are
     reliable, so cross-check anything surprising against 1:1 notes and PRs.
3. **Members' 1:1 pages** from the last 2 weeks (`members.confluence_host_url`).
   There are two patterns: per-meeting `Yoni:<Name> - <date>` pages, or one
   "Task Tracker and 1:1 Notes" page. Find them via CQL
   `contributor = <accountId> AND type = page AND lastmodified >= <date>`. Note that `type=live_doc` is
   rejected; use `type=page`.
4. **`team.db` meetings** (`team.py list meeting`) and assignments.
5. **PRs** merged or open in the last 7 days in the domain FW repos (`gh`, read-only). Surface only
   the interesting ones, and use them to confirm the real state behind Jira.
6. **A2 only:** the block statuses (RTLF / Not started / Out) on the RTLF Tags page versus the dates in the RTLF Plan.

## Procedure

1. Gather the inputs per project and per IP. Build the private appendix (item → evidence).
2. Classify the items into Red, Yellow, and Green using the definitions above. For every Red, write out the
   impact explicitly.
3. Show both drafts, plus the appendix, to the lead. Iterate until the lead says "approved".
4. **Only after approval:** publish (see below), read the page back, and report the new version.

## Page format (live docs)

Each entry has a date line (`<time datetime="YYYY-MM-DD"/>`, which is a `<p>` on A1 and an `<h3>` on A2),
followed by panels in this order, each with a one-column table of items:

| Light | A1 macro | A2 macro | Title |
|---|---|---|---|
| Red | `panel` with bgColor `#FFBDAD` | `warning` | **Red Lights** |
| Yellow | `panel` with bgColor `#FFF0B3` | `note` | **Yellow Lights** |
| Green | `tip` | `tip` | **Success and Focus** |

## Publishing (after approval only)

- Both pages are **live docs**. Use the MCP `updateConfluenceContent` tool with a granular
  `insertNodeBefore` targeting the first top-level node's `local-id`, with the
  `snapshotToken` from a fresh read. Never do a full-body replace.
- Call `getContentFormatGuide` before authoring the nodes.
- **Empty-entry guard:** if the newest entry has the same date (or the lead
  says to fill it) and its rows are empty, fill or replace that entry instead of
  stacking a new one.
- **Duplicate guard:** refuse if a non-empty entry with the same `datetime` already exists.
- Afterwards, read the page back and verify the date, one distinctive phrase, and the
  incremented version.
