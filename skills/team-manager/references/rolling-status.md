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

## Style

Oded's open inline comment on the A1 page (2026-09-07):

> "please don't use AI to generate this report … hard read for humans … there is
> no explanation why the red light is red. What's the impact?"

### The lead's rules (restated 2026-12-20, after being given several times — apply them without being reminded)

The page is for **upper management**. It is an executive summary: a reader with
no context must understand from one item exactly what is happening and what the
risk is.

- **One item = one or two sentences, mostly one.** That sentence carries three
  things: the **background** (what this capability is and which plan it serves),
  the **issue** (what is wrong or at risk, and what it costs the plan), and
  **how we are working to solve it**. An item that needs a second item, the
  appendix, or last week's entry to be understood is not finished.
- **Write at the level of functionality and plan impact**, not mechanism. Say
  what the product can or cannot do and what that does to the milestone, the
  release, or the customer. Leave out register, signal, macro and file names,
  timeouts, test IDs, setup names, tool names, branch and image names. Use an
  internal block name only when the plan itself is expressed in it.
- **No noise.** Leave out anything internal to the team or between the lead and
  a team member: who owns what, who is waiting for whom, review and CI state,
  PR hygiene, tickets in the wrong status, slipped due dates as such, missing
  1:1 notes, people's workload or availability, debugging steps tried. If an
  item would not change what upper management knows, decides, or expects, it
  does not go on the page.
- **No Jira tickets**: no keys, no links, no PR numbers, no sprint names, no
  "focus" lines. If nothing changed, write "Same as last week" rather than padding.
- **Keep sentences short** (lead, 2026-12-20: "the sentences are very long …
  keep sentence length to a minimum without losing your intended meaning").
  Cut every word that carries no meaning. Do not chain clauses with "; … and …
  so … but" to force everything into one sentence: two short sentences beat one
  long one. Working target: about 20 words a sentence, and nothing a reader has
  to re-read.
- Few items. A short page that is fully understood beats a complete one. Merge
  related findings into one item about the capability they affect.
- **Never invent the "how we solve it" part.** If the evidence shows no
  mitigation or plan, leave a marked gap in the draft and ask the lead.

Example — same fact, wrong and right (illustrative wording; the facts in a real
item must come from the evidence):

> ✗ "PCIe: PPW/PEP/PDMA freeze on 26 Dec; interrupt connectivity not started and
> unassigned, MSI delivery not testable, drain route undefined."
>
> ✓ "PCIe: the host-facing blocks freeze on 26 Dec with three functions unproven
> on emulation: interrupts to the host, MSI, and stopping host traffic to the
> far dies. A bug found later needs a post-freeze fix; MSI waits for a new
> emulation model and the other two are being closed first."

### Lights

- Open each item with the IP name (`PCIe:`, `SE:`, `D2D:`, `Infra:`).
- **Red** = threatens the milestone date: blocked, no path, or a late external dependency.
  Each Red must state **what** is wrong, **why**, and the **impact** (what slips, or
  what can't be delivered or validated), plus the mitigation if one exists.
- **Yellow** = at risk, with mitigation in motion, or a dependency being tracked.
- **Green** = something delivered or proven this week, in terms a manager understands
  (e.g. "two PCIe endpoints enumerated on Palladium"). Green is **switchable**
  (default ON). When it is off, emit Red and Yellow only.

### Before showing a draft — check every item

1. Could someone outside the team repeat this item correctly after one read?
2. Does it say background, issue (with plan impact), and what we are doing?
3. Is there any word a division manager would have to look up?
4. Is anything in it about the team's inner workings rather than the product or the plan?

Rewrite or drop any item that fails.

### Private appendix

When showing a draft to the lead, put a **private line under every item** (lead's
request, 2026-12-20): the internals behind it and the sources it rests on (Jira
keys with owner and status, 1:1 page and date, PRs), plus how strong the evidence
is. Mark any item the lead may not know about — e.g. bugs filed by QA or another
team, or tickets auto-assigned to the lead — and do not classify such an item Red
before the lead has seen it. These lines are stripped before publishing.

Keep evidence (Jira keys, PRs, 1:1 quotes) and everything filtered out as noise
(team-internal findings, discrepancies, follow-ups for the lead) in a private
appendix shown only to the lead. It is never published.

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
2. Filter first: team-internal findings and anything between the lead and a member go to the
   appendix only. Classify what remains into Red, Yellow, and Green using the definitions above,
   merging related findings into one item per capability. For every Red, write out the impact explicitly.
3. Write each item as background + issue + what we are doing, at management level, and run the
   per-item check in *Style* before showing anything.
4. Show both drafts, plus the appendix, to the lead. Iterate until the lead says "approved".
5. **Only after approval:** publish (see below), read the page back, and report the new version.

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
