# Draft Template

One report per review task (or per untracked review). It starts with a task-level
summary and index, followed by one section per PR. GitHub submission stays per PR,
so each PR section has its own verdict, prior comments and findings. A single-PR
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

| PR | Head SHA reviewed | Verdict | Blockers | Findings |
|---|---|---|---|---|
| [<repo>#<N>](<url>) | <sha> | <approve / comment / request-changes / unchanged> | <n> | <n> |

## Cross-PR findings
- <issues that span PRs: interface mismatches, ordering/merge dependencies, duplicated logic> (omit if none)

---

## <repo>#<N> — <PR title>
- PR: <url>
- Head SHA reviewed: <sha>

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
