# Walkthrough

An optional interactive pass that refines a drafted review **one finding at a time** before anything is presented for submission. Trigger it when the user says "walkthrough", "walk me through the findings", "go finding by finding", or after a local review is drafted and the user wants to adjust, question, polish, reclassify, or reject findings. It sits between Step 4 (draft) and Step 5 (present) and is the natural next step once a local review is done. It is **purely local refinement of the draft** — it never touches GitHub, and all Hard Rules still hold.

### Entering the walkthrough
1. **Locate the draft.** Use the most recent task report under `~/.copilot-private/skills/pr-review/drafts/` (`T-NNN-<slug>-<timestamp>.md`; older tasks may still have per-PR `pr-<N>-<repo>-<timestamp>.md` files). If no draft exists yet, run Steps 0–4 first, then enter the walkthrough. For a multi-repo set, confirm the order and walk one PR section at a time within the same report.
2. **State the lay of the land.** Up front, announce the totals and order, e.g. "12 findings — 3 blockers, 5 suggestions, 3 nits, 1 question. Walking blockers first." Default order is by severity (blockers → suggestions → nits → questions/praise); honor a different order if asked. Carry-forward prior-comment items (from Step 2) are part of the walk.

### Per-finding loop
For each finding, present a compact card and then **wait for the user's decision — never auto-advance past a finding without an explicit choice.**

**Card (keep it to what fits on screen):**
- `[<n>/<total>] [<SEVERITY>] <file>:<line>`
- the comment body as currently drafted
- the one-line *why* / code anchor
- offer to expand on request: the surrounding diff hunk or the full function

**Actions offered each time (the user may combine these or free-type):**
- **keep** — accept as-is; advance.
- **polish / edit** — rewrite the body per [Comment Phrasing](../SKILL.md#comment-phrasing) (tighter, more actionable, better tone). Show the revised text and confirm before saving.
- **reclassify** — change severity (e.g. blocker→suggestion, suggestion→nit, nit→drop).
- **question** — answer it by going back to the *actual code path*: the diff snapshot, the full file, second-consumer greps, or the vendor manual via the relevant IP skill (`pcie-ep-ip`, `su-ip`, `d2d-ip`, `ras-manageability`, …). Re-present the (possibly unchanged) card afterward. Answering a question never silently mutates the finding — any change is a separate, explicit edit.
- **reject / drop** — remove it from Findings and move it to **Dropped / considered** with the user's reason (preserve the reasoning; it feeds the memoir).
- **defer / split** — keep but mark it pre-existing / "post later", or split one finding into two.
- **skip** — park it and revisit at the end.

### Persist as you go
**Write each decision back to the draft file immediately — do not batch.** Edit, reclassify, move-to-dropped, or delete in place so a mid-walkthrough interruption loses nothing. Keep the Findings and Dropped/considered sections consistent after every change.
For a task-linked draft, rerun `tm.py review-draft` with the same file and the
same `--head` list after saving each refinement. It updates the attachment timestamp
without duplicating it; the portal viewer reads the saved file, not a stale copy.

### Closing the walkthrough
1. Resolve any **skipped** findings.
2. **Recompute the recommended verdict** from the survivors (no blockers left → likely approve; an open blocker → request-changes) and refresh the executive summary and counts.
3. Write the refined findings back to the report **and its findings file** (validate and register again), then hand off to **Step 5 (present)**. Posting is the user's, from the portal Reviews section (Step 6); the walkthrough refines findings and never posts.
