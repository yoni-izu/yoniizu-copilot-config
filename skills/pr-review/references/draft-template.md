# Draft Template

One report per review task (or per untracked review). It starts with a task-level
summary and index, followed by one section per PR. GitHub posting stays per PR,
so each PR section has its own verdict, prior comments and findings. Every report
comes with a [findings file](#findings-file), which is what gets posted. A single-PR
review uses the same layout with one PR section.

```markdown
# Review report: T-NNN — <task title>
- Drafted: <timestamp>
- Pass: <first look | re-review of <old-sha>..<new-sha> per PR>

## Executive summary
<2-4 sentences: what the change set does and why, in plain language for a reader who hasn't seen the diffs>
- **Scope:** <main areas / modules / repos touched; how the PRs depend on each other (DEPENDS_ON)>
- **Notable changes:** <the few changes that matter most — new behavior, interface/ABI changes, risk areas>
- **Verdict at a glance:** <overall recommendation + the single biggest reason>

| PR | Head SHA reviewed | Verdict | Impact | Blockers | Findings |
|---|---|---|---|---|---|
| [<repo>#<N>](<url>) | <sha> | <approve / comment / request-changes / unchanged> | <1-5> | <n> | <n> |

## Cross-PR findings
- <issues that span PRs: interface mismatches, ordering/merge dependencies, duplicated logic> (omit if none)

---

## <repo>#<N> — <PR title>
- PR: <url>
- Head SHA reviewed: <sha>
- Impact: <1-5>/5 <None | Low | Moderate | High | Critical> — <one line: what is affected if this change is wrong>
- Checked against: <fw-arch <doc/section or requirement id>; hw-arch <spec>; sw-arch <skill/spec>; IP skill <manual section>; Neo (<chip>, mirror <rev>) — or "none needed">

### Recommended verdict: <approve | comment | request-changes>
<one-line justification>

### Prior comments (existing threads)
- [<Addressed | Partially | Unaddressed | Won't-fix | Stale>] <file>:<line> — <commenter>: <one-line gist> — <how the author attended to it / what's still missing / follow-up to add>

### Findings
#### [BLOCKER] <file>:<line>
<comment body — what to change and why>

#### [SUGGESTION] <file>:<line>
...

#### [NIT] / [QUESTION] / [PRAISE] ...

### Dropped / considered
- <finding> — <why dropped (e.g. observability exists; BUILD_ASSERT already present; author tested it)>

---

## <next repo>#<M> — <PR title>
...
```

## Findings file

`<report name without .md>.findings.json`, beside the report. The portal posts from
this file only (through `scripts/review_post.py`), so it holds every finding of the
report with the same wording, and nothing that is not in the report.

```json
{
  "schema": 1,
  "report": "T-NNN-SLUG-TIMESTAMP.md",
  "prs": [
    {
      "pr_url": "https://github.com/OWNER/REPO/pull/N",
      "head_sha": "<full head SHA reviewed>",
      "verdict": "request-changes",
      "impact": {"score": 4, "reason": "<one line: what is affected if this change is wrong>"},
      "summary": "<optional: the text posted as the review body with the verdict>",
      "findings": [
        {"id": "F1", "severity": "blocker", "path": "drivers/foo/bar.c", "line": 120,
         "body": "<comment body, exactly as it should appear on GitHub>"},
        {"id": "F2", "severity": "suggestion", "path": "include/foo.h", "line": 48, "start_line": 41,
         "body": "..."},
        {"id": "F3", "severity": "question", "body": "<about the PR as a whole: no path>"},
        {"id": "R1", "severity": "suggestion", "reply_to": "<review thread node id>",
         "body": "<follow-up posted as a reply in that existing thread>"}
      ]
    }
  ]
}
```

- One `prs` entry per PR section of the report, including a PR with no findings
  (`"findings": []`); the same PR URLs and head SHAs as the `--head` registration.
- `verdict`: `approve`, `comment` or `request-changes`, the section's recommended verdict.
- `impact`: required. `score` 1-5 per the Impact score table in SKILL.md and a one-line
  `reason` (at most 300 characters), the same as the section's `Impact` line. It is shown
  in the portal and never posted.
- `id`: unique in the file, stable across edits of the same pass (`F1`, `F2`, …); it is
  how an already-posted finding is recognised.
- `severity`: `blocker`, `suggestion`, `nit`, `question` or `praise`, matching the report heading.
- `path`: relative to the PR's repository root, as GitHub shows it, never a workspace
  path. `line` is the line in the new file (`"side": "LEFT"` for a removed line, numbered
  as in the old file); `start_line` makes it a range. A line that is not part of the PR
  diff is still valid: the finding is then posted in the review body with its location.
- `reply_to`: the node id of an existing review thread (from the Step 2 GraphQL read);
  use it for a follow-up on a prior comment instead of opening a new thread.
- Leave out findings recorded under **Dropped / considered**.

Check with `review_post.py validate <file>`; it prints the counts per severity and
the verdict and impact per PR.
