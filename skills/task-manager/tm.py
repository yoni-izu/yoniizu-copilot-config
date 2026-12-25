#!/usr/bin/env python3
"""task-manager CLI — pure mechanics for the task-manager skill.

Subcommands that mutate / read ~/tasks/tasks.db without any LLM judgment.
See SKILL.md for which actions still require the model.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import sys
import uuid
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

# workspace-manager owns all slot occupancy. tm.py delegates every workspace
# mutation/read to it (imported as a module; also a standalone CLI).
sys.path.insert(0, os.path.expanduser("~/.copilot/skills/workspace-manager"))
import wm  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
import task_store  # noqa: E402
from private_paths import private_root  # noqa: E402

sys.path.insert(0, os.path.expanduser("~/.copilot/skills/rtl-vm-policy"))
import rtl_pr_guard  # noqa: E402

# ----------------------------------------------------------------------------
# Constants & helpers
# ----------------------------------------------------------------------------

# Legacy tasks.json anchor; the canonical store is task_store.DB_PATH. Used for
# path-derived defaults (dashboard output, pid file) under ~/tasks.
STORE = Path(os.path.expanduser("~/tasks/tasks.json"))
PROJECTS_ROOT = Path(os.path.expanduser("~/projects"))
DEFAULT_PROJECT = "iridium"

CATEGORIES = {"development", "code-review", "planning", "testing", "track", "misc"}
PRIORITIES = ["critical", "high", "medium", "low"]
STATUSES = {"backlog", "todo", "in-progress", "blocked", "done", "cancelled"}
COMPLEXITIES = ["trivial", "small", "medium", "large", "epic"]
COMPLEXITY_DEFAULT_COST = {
    "trivial": 0.5,
    "small": 1.5,
    "medium": 4,
    "large": 10,
    "epic": 24,
}
REVIEW_STATUSES = {
    "pending",
    "in-progress",
    "commented",
    "changes-requested",
    "waiting-for-re-review",
    "approved",
    "merged",
}

def today_iso() -> str:
    """Today's date, read at call time: the portal keeps this module loaded for days."""
    return date.today().isoformat()


def now_stamp() -> str:
    """Date and time prefix of notes (``YYYY-MM-DD HH:MM``), read at call time."""
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def __getattr__(name: str) -> str:
    """Keep ``module.TODAY``/``NOW`` for importers, always current."""
    live = {"TODAY": today_iso, "NOW": now_stamp}.get(name)
    if live is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    return live()

# Timestamp for note prefixes: date + time (notes are stored as
# ``YYYY-MM-DD HH:MM: msg``). Date-only fields (created/updated/completed)
# keep using TODAY.


def load() -> dict:
    """Task snapshot from the SQLite store (task_store owns persistence)."""
    return task_store.load()


def save(d: dict) -> None:
    """Three-way merged save; raises task_store.ConflictError on real conflicts."""
    task_store.save(d)


def task_revision(task: dict) -> str:
    return task_store.domain_db.revision(task)


def review_drafts_root() -> Path:
    return private_root() / "skills" / "pr-review" / "drafts"


def _review_draft_path(filename: str) -> Path:
    root = review_drafts_root().resolve()
    path = (root / filename).resolve()
    if not path.is_relative_to(root) or path.suffix.lower() != ".md":
        raise ValueError("review drafts must be Markdown files inside the private drafts directory")
    return path


def _read_review_draft(path: Path) -> str:
    with path.open("rb") as source:
        content = source.read(2_000_001)
    if len(content) > 2_000_000:
        raise ValueError("review draft exceeds the 2 MB limit")
    return content.decode("utf-8")


def _parse_draft_heads(heads) -> list[tuple[str, str]]:
    pairs = list(heads.items()) if isinstance(heads, dict) else list(heads or [])
    if not pairs:
        raise ValueError("at least one reviewed PR head (--head PR_URL=SHA) is required")
    seen: dict[str, str] = {}
    for pr_url, sha in pairs:
        if not re.fullmatch(r"[0-9a-fA-F]{40}|[0-9a-fA-F]{64}", sha or ""):
            raise ValueError("head SHA must be a full Git commit hash")
        if seen.get(pr_url, sha.lower()) != sha.lower():
            raise ValueError(f"conflicting head SHAs for {pr_url}")
        seen[pr_url] = sha.lower()
    return list(seen.items())


REVIEW_FINDING_SEVERITIES = ("blocker", "suggestion", "nit", "question", "praise")
REVIEW_VERDICTS = ("approve", "comment", "request-changes")
# GitHub review event -> the PR review status it leaves behind.
REVIEW_POST_EVENTS = {"COMMENT": "commented", "REQUEST_CHANGES": "changes-requested",
                      "APPROVE": "approved"}


def _review_findings_file(report: Path) -> Path:
    """The findings file a review pass writes beside its report (pr-review owns the format)."""
    path = report.with_name(report.stem + ".findings.json")
    if path.exists() and not path.resolve().is_relative_to(review_drafts_root().resolve()):
        raise ValueError("review findings must be files inside the private drafts directory")
    return path


def _review_findings_summary(report: Path, pairs: list[tuple[str, str]]) -> dict | None:
    """Counts, recommended verdicts and impact of the report's findings file; None without one.

    Only what the task record needs is checked: the file must cover exactly the
    reviewed PRs at the reviewed heads. ``review_post.py validate`` owns the
    full format.
    """
    path = _review_findings_file(report)
    if not path.is_file():
        return None
    try:
        data = json.loads(_read_review_draft(path))
        prs = data["prs"] if data.get("schema") == 1 else None
        heads = {pr["pr_url"]: str(pr["head_sha"]).lower() for pr in prs}
        counts = {severity: 0 for severity in REVIEW_FINDING_SEVERITIES}
        verdicts, impact = {}, {}
        for pr in prs:
            if pr["verdict"] not in REVIEW_VERDICTS:
                raise ValueError("verdict")
            verdicts[pr["pr_url"]] = pr["verdict"]
            score = pr["impact"]["score"]
            if isinstance(score, bool) or not isinstance(score, int) or not 1 <= score <= 5:
                raise ValueError("impact")
            impact[pr["pr_url"]] = {"score": score,
                                    "reason": " ".join(str(pr["impact"]["reason"]).split())[:300]}
            for finding in pr.get("findings") or []:
                counts[finding["severity"]] += 1
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise ValueError(f"{path.name} is not a valid findings file "
                         "(check it with review_post.py validate)") from exc
    if heads != dict(pairs) or len(prs) != len(heads):
        raise ValueError(f"{path.name} must cover exactly the reviewed PRs at the reviewed heads")
    return {"file": str(path.relative_to(review_drafts_root().resolve())),
            "counts": counts, "verdicts": verdicts, "impact": impact}


def attach_review_draft(ident: str, filename: str, heads, kind: str = "report") -> dict:
    """Register one task-level review report covering the PRs in ``heads``.

    ``heads`` maps each reviewed PR URL to the full head SHA reviewed in this
    pass. Re-registering the same file refines that attachment; a new file is a
    new pass. A findings file beside the report (``<report>.findings.json``) is
    summarized on the attachment and makes the report postable. Never changes
    review status.
    """
    pairs = _parse_draft_heads(heads)
    path = _review_draft_path(str(Path(filename).expanduser().absolute()))
    _read_review_draft(path)
    findings = _review_findings_summary(path, pairs)
    relative = str(path.relative_to(review_drafts_root().resolve()))
    now = datetime.now(timezone.utc).isoformat()
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise ValueError("a matching code-review task is required")
        entries = []
        for pr_url, sha in pairs:
            matches = [r for r in pr_entries(task) if r.get("pr_url") == pr_url]
            if len(matches) != 1:
                raise ValueError(f"PR URL must match exactly one PR on the review task: {pr_url}")
            entries.append({"pr_url": pr_url, "repo": matches[0].get("repo", ""),
                            "pr_number": matches[0].get("pr_number"), "head_sha": sha})
            matches[0].pop("updates", None)      # counted from this review on
        drafts = task.setdefault("review_drafts", [])
        draft = next((d for d in drafts if d["file"] == relative), None)
        if draft is None:
            draft = {"id": uuid.uuid4().hex, "file": relative, "created_at": now}
            drafts.append(draft)
        draft.update(kind=kind, heads=entries, updated_at=now)
        if findings:
            draft["findings"] = findings
        else:
            draft.pop("findings", None)
        task["updated"] = today_iso()
        result = dict(draft, task_id=task["id"])
    return result


def review_findings_path(ident: str, draft_id: str) -> Path:
    """The findings file of a registered report, resolved by task and opaque ID."""
    task = next((t for t in load()["tasks"] if t["id"] == ident), None)
    if task is None or task.get("category") != "code-review":
        raise ValueError("unknown review task")
    draft = next((d for d in task.get("review_drafts", []) if d["id"] == draft_id), None)
    if draft is None:
        raise ValueError("unknown review draft")
    if not draft.get("findings"):
        raise ValueError("this review has no findings file; it can be viewed but not posted")
    path = _review_findings_file(_review_draft_path(draft["file"]))
    if not path.is_file():
        raise ValueError("the findings file of this review is missing")
    return path


def record_review_post(ident: str, draft_id: str, posts: list[dict]) -> dict:
    """Record reviews that were posted to GitHub from a registered report.

    ``posts`` holds one entry per posted PR: ``pr_url``, ``event`` (COMMENT,
    REQUEST_CHANGES or APPROVE) and optionally ``at``, ``review_url``,
    ``head_sha``, ``stale`` and ``comments``. Each PR gets ``my_review`` and
    its review status; the task status follows as in ``review-update``. A plain
    comment never downgrades a verdict that is already recorded.
    """
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise ValueError("a matching code-review task is required")
        draft = next((d for d in task.get("review_drafts", []) if d["id"] == draft_id), None)
        if draft is None:
            raise ValueError("unknown review draft")
        if not posts:
            raise ValueError("no posted review to record")
        recorded = []
        for post in posts:
            matches = [r for r in pr_entries(task) if r.get("pr_url") == post.get("pr_url")]
            if len(matches) != 1:
                raise ValueError(f"PR URL must match exactly one PR on the review task: "
                                 f"{post.get('pr_url')}")
            event = post.get("event")
            if event not in REVIEW_POST_EVENTS:
                raise ValueError(f"unknown review event: {event}")
            review = matches[0]
            entry = {"at": post.get("at") or now, "pr_url": review["pr_url"], "event": event,
                     "review_url": post.get("review_url") or "",
                     "head_sha": post.get("head_sha") or "", "stale": bool(post.get("stale")),
                     "comments": int(post.get("comments") or 0)}
            draft.setdefault("posts", []).append(entry)
            review["my_review"] = {key: entry[key] for key in ("event", "at", "review_url", "head_sha")}
            review["submitted_at"] = today_iso()
            keep = event == "COMMENT" and review.get("review_status") in (
                "changes-requested", "approved")
            if not (keep or review.get("review_status") == "merged" or review.get("merged")):
                review["review_status"] = REVIEW_POST_EVENTS[event]
            recorded.append(f"{event.lower().replace('_', '-')} on "
                            f"{review.get('repo', '')}#{review.get('pr_number')}")
        consolidated = settle_review_task(task)
        task["updated"] = today_iso()
        append_note(task, "review posted: " + ", ".join(recorded) + f" (overall: {consolidated})")
        result = {"task_id": task["id"], "status": task["status"], "overall": consolidated,
                  "posts": draft["posts"]}
    return result


def read_review_draft(ident: str, draft_id: str) -> dict:
    """Resolve an attachment by task/opaque ID, never by a browser-supplied path.

    Task-level reports are preferred; legacy per-PR attachments stay readable.
    """
    task = next((t for t in load()["tasks"] if t["id"] == ident), None)
    if task is None or task.get("category") != "code-review":
        raise ValueError("unknown review task")
    for draft in task.get("review_drafts", []):
        if draft["id"] == draft_id:
            path = _review_draft_path(draft["file"])
            return dict(draft, task_id=ident, title=task["title"],
                        content=_read_review_draft(path))
    for review in pr_entries(task):
        for draft in review.get("drafts", []):
            if draft["id"] == draft_id:
                path = _review_draft_path(draft["file"])
                head = {"pr_url": review.get("pr_url"), "repo": review["repo"],
                        "pr_number": review["pr_number"], "head_sha": draft.get("head_sha", "")}
                return dict(draft, task_id=ident, title=task["title"], kind="legacy-pr",
                            heads=[head], content=_read_review_draft(path))
    raise ValueError("unknown review draft")


def _demote_headings(markdown: str) -> str:
    """Nest a document under a PR section: one level deeper, code fences untouched."""
    out, fence = [], None
    for line in markdown.split("\n"):
        marker = re.match(r"\s{0,3}(`{3,}|~{3,})", line)
        if marker and (fence is None or marker.group(1)[0] == fence[0]
                       and len(marker.group(1)) >= len(fence)):
            fence = None if fence else marker.group(1)
        elif fence is None and re.match(r"#{1,5} ", line):
            line = "#" + line
        out.append(line)
    return "\n".join(out)


def combine_legacy_review_drafts(ident: str) -> dict:
    """Write one combined report from each PR's latest legacy per-PR draft.

    Creates a new Markdown file and registers it as a task-level attachment;
    the original per-PR files and attachments are left untouched.
    """
    task = next((t for t in load()["tasks"] if t["id"] == ident), None)
    if task is None or task.get("category") != "code-review":
        raise ValueError("a matching code-review task is required")
    latest = []
    for review in pr_entries(task):
        drafts = sorted(review.get("drafts", []), key=lambda d: d.get("updated_at", ""))
        if drafts:
            latest.append((review, drafts[-1]))
    if not latest:
        raise ValueError("the task has no per-PR drafts to combine")
    stamp = datetime.now().strftime("%Y%m%d-%H%M")
    lines = [f"# Review report: {task['id']} - {task.get('title', '')}", "",
             "Combined from the latest per-PR drafts (originals kept unchanged).", "",
             "| PR | Head reviewed | Saved | Source draft |", "|---|---|---|---|"]
    for review, draft in latest:
        lines.append(f"| [{review['repo']}#{review['pr_number']}]({review.get('pr_url', '')}) "
                     f"| `{draft.get('head_sha', '')[:12]}` | {draft.get('updated_at', '')[:16]} "
                     f"| `{draft['file']}` |")
    for review, draft in latest:
        body = _read_review_draft(_review_draft_path(draft["file"])).rstrip()
        body = _demote_headings(body)
        lines += ["", "---", "", f"## {review['repo']}#{review['pr_number']}", "", body]
    target = review_drafts_root() / f"{task['id']}-combined-{stamp}.md"
    if target.exists():
        raise ValueError(f"{target.name} already exists; retry in a minute")
    target.write_text("\n".join(lines) + "\n", encoding="utf-8")
    heads = [(r["pr_url"], d["head_sha"]) for r, d in latest
             if r.get("pr_url") and d.get("head_sha")]
    try:
        return attach_review_draft(ident, str(target), heads, kind="combined")
    except Exception:
        target.unlink(missing_ok=True)
        raise


def cmd_review_draft(args: argparse.Namespace) -> int:
    try:
        heads = []
        for item in args.head or []:
            url, sep, sha = item.rpartition("=")
            if not sep or not url:
                raise ValueError(f"--head must be PR_URL=SHA, got {item!r}")
            heads.append((url, sha))
        if args.pr_url or args.head_sha:
            if not (args.pr_url and args.head_sha):
                raise ValueError("--pr-url and --head-sha must be given together")
            heads.append((args.pr_url, args.head_sha))
        draft = attach_review_draft(args.id, args.file, heads)
    except (ValueError, OSError) as exc:
        print(f"[tm] draft not attached: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(draft, ensure_ascii=False))
    return 0


def cmd_review_handled(args: argparse.Namespace) -> int:
    try:
        result = set_review_handled(args.id, not args.clear)
    except (LookupError, ValueError) as exc:
        print(f"[tm] not changed: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


def cmd_review_draft_combine(args: argparse.Namespace) -> int:
    try:
        draft = combine_legacy_review_drafts(args.id)
    except (ValueError, OSError) as exc:
        print(f"[tm] drafts not combined: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(draft, ensure_ascii=False))
    return 0


def find_task(d: dict, ident: str) -> dict | None:
    """Find by exact T-NNN ID or by case-insensitive substring of title."""
    ident_l = ident.lower()
    # ID match
    for t in d["tasks"]:
        if t["id"].lower() == ident_l:
            return t
    # Title substring
    matches = [t for t in d["tasks"] if ident_l in t["title"].lower()]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        print(f"[tm] ambiguous match for {ident!r}:", file=sys.stderr)
        for t in matches:
            print(f"  {t['id']}: {t['title']}", file=sys.stderr)
        return None
    return None


def days_since(iso: str) -> int:
    try:
        d0 = datetime.strptime(iso, "%Y-%m-%d").date()
    except ValueError:
        return 0
    return (date.today() - d0).days


def last_worked(t: dict) -> str | None:
    """ISO date the task was most recently worked on.

    Uses the latest of the ``updated`` field and the most recent note's date
    prefix (notes are stored as ``YYYY-MM-DD HH:MM: msg``; legacy notes use
    ``YYYY-MM-DD: msg``). Returns None if unknown.
    """
    candidates: list[str] = []
    upd = t.get("updated")
    if upd:
        candidates.append(upd)
    for note in t.get("notes", []):
        m = re.match(r"(\d{4}-\d{2}-\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?:", note)
        if m:
            candidates.append(m.group(1))
    valid = []
    for c in candidates:
        try:
            valid.append(datetime.strptime(c, "%Y-%m-%d").date())
        except ValueError:
            continue
    if not valid:
        return None
    return max(valid).isoformat()


def last_worked_label(t: dict) -> str:
    """Human-friendly 'days ago' label for the last time the task was worked."""
    iso = last_worked(t)
    if not iso:
        return "—"
    n = days_since(iso)
    return "today" if n == 0 else f"{n}d ago"


def detect_workspace(cwd: str | None = None) -> str | None:
    """Return workspace slot name if cwd is under ~/projects/<project>/<ws>/..."""
    return wm.slot_from_cwd(cwd)


def slot_holder_task(d: dict, slot: str) -> dict | None:
    """Resolve the task currently holding ``slot`` (if a task holds it)."""
    holder = wm.get_holder(slot)
    if holder and holder.get("type") == "task":
        return find_task(d, holder["task_id"])
    return None


def task_slot(task_id: str) -> str | None:
    """Slot a task currently holds, or ``None``."""
    return wm.slot_of_task(task_id)


def release_task_slot(t: dict) -> str | None:
    """Release whatever slot task ``t`` holds. Returns freed slot or ``None``."""
    return wm.release_task(t["id"])


def append_note(t: dict, msg: str) -> None:
    t.setdefault("notes", []).append(f"{now_stamp()}: {msg}")


def pr_entries(t: dict) -> list[dict]:
    """Unified accessor — yields all PR entries whether legacy or list-based."""
    if t.get("reviews"):
        return t["reviews"]
    if t.get("review"):
        return [t["review"]]
    return []


def pr_resolved(p: dict) -> bool:
    """A PR no longer needs review once it is merged or closed-without-merge."""
    return bool(p.get("merged") or p.get("closed"))


def remove_pr_entry(t: dict, p: dict) -> None:
    """Drop a single PR entry from a review task (list- or legacy single-based)."""
    if t.get("reviews"):
        t["reviews"] = [x for x in t["reviews"] if x is not p]
    elif t.get("review") is p:
        t.pop("review", None)


def cancel_if_all_prs_closed(t: dict, source: str) -> bool:
    """Cancel an active review task whose PRs were all closed without merge.

    Drops any lingering closed-without-merge entries first (legacy stubs), then
    cancels the task and frees its slot if no PR is left. Returns True when the
    task was cancelled. Shared by every PR scan so they agree on the rule.
    """
    if t.get("category") != "code-review" or t.get("status") in ("done", "cancelled"):
        return False
    for p in [p for p in pr_entries(t) if p.get("closed") and not p.get("merged")]:
        remove_pr_entry(t, p)
    if pr_entries(t):
        return False
    t["status"] = "cancelled"
    t["updated"] = today_iso()
    release_task_slot(t)
    append_note(t, f"{source}: all PRs closed without merge — cancelled")
    return True


# ----------------------------------------------------------------------------
# Review-status consolidation
# ----------------------------------------------------------------------------
# A code-review task can hold several PRs, each with its own per-PR
# ``review_status`` (merged / approved / changes-requested / commented / …).
# The *task* must expose exactly one overall status. ``consolidate_review_status``
# collapses the per-PR states into that single value using this precedence:
#
#   merged                — every PR merged (whole task landed)
#   approved              — every PR approved-or-merged, but not all merged
#                           (our review is done; some PRs still awaiting merge)
#   waiting-for-author    — at least one PR still carries our feedback
#                           (commented / changes-requested) and is not approved
#                           → the ball is with the author
#   waiting-for-re-review — author bounced it back; the ball is with the reviewer
#   in-progress           — a review is actively underway
#   pending               — nothing started yet
#
# ``waiting-for-author`` is a *consolidated-only* status: it never lives on an
# individual PR (those stay granular as commented / changes-requested).

CONSOLIDATED_REVIEW_STATUSES = [
    "pending",
    "in-progress",
    "waiting-for-re-review",
    "waiting-for-author",
    "approved",
    "merged",
]

# Consolidated review status → generic task status.
REVIEW_CONSOLIDATED_TO_TASK = {
    "pending": "todo",
    "in-progress": "in-progress",
    "waiting-for-author": "blocked",
    "waiting-for-re-review": "todo",
    "approved": "in-progress",   # reviewer done; task stays open until every PR merges
    "merged": "done",
}


def consolidate_review_status(prs: list[dict]) -> str:
    """Collapse per-PR review statuses into one overall task review status."""
    ss = [p.get("review_status") or "pending" for p in prs]
    if not ss:
        return "pending"
    if all(s == "merged" for s in ss):
        return "merged"
    if all(s in ("approved", "merged") for s in ss):
        return "approved"
    if any(s in ("commented", "changes-requested") for s in ss):
        return "waiting-for-author"
    if any(s == "waiting-for-re-review" for s in ss):
        return "waiting-for-re-review"
    if any(s == "in-progress" for s in ss):
        return "in-progress"
    return "pending"


def settle_review_task(t: dict) -> str:
    """Set the task status its PRs' review statuses imply; returns the overall review status.

    The workspace is released whenever the ball is no longer with the reviewer
    (waiting for the author, awaiting re-review, or merged).
    """
    consolidated = consolidate_review_status(pr_entries(t))
    t["status"] = REVIEW_CONSOLIDATED_TO_TASK[consolidated]
    if t["status"] == "done":
        t["completed"] = today_iso()
    if t["status"] in ("done", "blocked", "todo"):
        release_task_slot(t)
    return consolidated


# ----------------------------------------------------------------------------
# GitHub / git helpers (use gh CLI + git ls-remote, no API keys needed)
# ----------------------------------------------------------------------------

PR_URL_RE = re.compile(r"https?://github\.com/([^/]+)/([^/]+)/pull/(\d+)")


def parse_pr_url(url: str) -> tuple[str, str, int]:
    m = PR_URL_RE.search(url)
    if not m:
        raise ValueError(f"not a PR URL: {url}")
    return m.group(1), m.group(2), int(m.group(3))


def gh_pr_json(owner: str, repo: str, num: int, fields: str) -> dict:
    """Run `gh pr view` returning JSON or raise."""
    out = subprocess.run(
        ["gh", "pr", "view", str(num), "-R", f"{owner}/{repo}", "--json", fields],
        capture_output=True, text=True, check=False,
    )
    if out.returncode != 0:
        raise RuntimeError(f"gh pr view failed for {owner}/{repo}#{num}: {out.stderr.strip()}")
    return json.loads(out.stdout)


def resolve_branch(owner: str, repo: str, num: int, fallback_sha: str | None = None) -> str | None:
    """Resolve the PR head branch via gh, or fall back to git ls-remote sha lookup."""
    try:
        data = gh_pr_json(owner, repo, num, "headRefName")
        b = data.get("headRefName")
        if b:
            return b
    except Exception:
        pass
    # Fallback: ls-remote PR head, then match the sha against refs/heads/*
    try:
        ls = subprocess.run(
            ["git", "ls-remote", f"https://github.com/{owner}/{repo}",
             f"refs/pull/{num}/head"],
            capture_output=True, text=True, check=True,
        )
        sha = ls.stdout.split()[0] if ls.stdout.strip() else None
        if not sha:
            return None
        ls2 = subprocess.run(
            ["git", "ls-remote", f"https://github.com/{owner}/{repo}", "refs/heads/*"],
            capture_output=True, text=True, check=True,
        )
        for line in ls2.stdout.splitlines():
            if line.startswith(sha):
                ref = line.split()[1]
                return ref.removeprefix("refs/heads/")
    except subprocess.CalledProcessError:
        pass
    return None


def fetch_pr_details(url: str) -> dict:
    """Return review-intake metadata without fetching the unused PR body."""
    owner, repo, num = parse_pr_url(url)
    fields = "title,author,headRefName,additions,deletions,changedFiles,state,mergedAt,closed"
    try:
        data = gh_pr_json(owner, repo, num, fields)
    except Exception as e:
        # Minimal fallback
        branch = resolve_branch(owner, repo, num)
        return {
            "owner": owner, "repo": repo, "pr_number": num,
            "author": None, "branch": branch,
            "files_changed": None, "additions": None, "deletions": None,
            "title": None, "body": None,
            "_warning": str(e),
        }
    author = (data.get("author") or {}).get("login")
    branch = data.get("headRefName") or resolve_branch(owner, repo, num)
    return {
        "owner": owner, "repo": repo, "pr_number": num,
        "author": author, "branch": branch,
        "files_changed": data.get("changedFiles"),
        "additions": data.get("additions"),
        "deletions": data.get("deletions"),
        "title": data.get("title"),
        "body": "",
        "state": data.get("state"),
        "merged": bool(data.get("mergedAt")),
        "closed": bool(data.get("closed")),
    }


def estimate_review_complexity(files: int | None, lines: int | None) -> tuple[str, float]:
    f = files or 0
    l = lines or 0
    if f < 5 and l < 100:
        return ("trivial", 0.5)
    if f <= 15 and l <= 500:
        return ("small", 1.0)
    if f <= 30 and l <= 1000:
        return ("medium", 2.0)
    return ("large", 3.5)


# ----------------------------------------------------------------------------
# Subcommand: add
# ----------------------------------------------------------------------------

def cmd_add(args: argparse.Namespace) -> int:
    category = args.category or "misc"
    if category not in CATEGORIES:
        print(f"[tm] invalid category: {category}", file=sys.stderr)
        return 2
    if category == "code-review":
        print("[tm] use 'add-review <pr_url>' for code-review tasks", file=sys.stderr)
        return 2

    complexity = args.complexity or "medium"
    cost = args.cost if args.cost is not None else COMPLEXITY_DEFAULT_COST[complexity]

    # Workspace auto-assignment (delegated to workspace-manager)
    ws_name = args.workspace or (None if args.no_workspace else detect_workspace(args.cwd))
    status = "todo"
    notes = [f"{now_stamp()}: initial submission"]
    assigned_ws = None
    skip_reason = None

    if args.backlog:
        status = "backlog"
        ws_name = None
    elif ws_name:
        root = wm.normalize_slot(ws_name)
        holder = wm.get_holder(root)
        rec = wm.record(root)
        if not wm.allows(rec, "development"):
            status = "backlog"
            skip_reason = f"workspace '{root}' is dedicated to {wm.PURPOSES[rec['purpose']]}"
            ws_name = None
        elif holder is None:
            assigned_ws = root
        else:
            status = "backlog"
            skip_reason = f"workspace '{root}' occupied by {wm.holder_summary(holder)}"
            ws_name = None

    with task_store.transaction() as d:
        tid = f"T-{d['next_id']:03d}"
        task = {
            "id": tid,
            "title": args.title,
            "description": args.description or "",
            "category": category,
            "priority": args.priority or "medium",
            "status": status,
            "complexity": complexity,
            "cost_hours": cost,
            "context": args.context or "",
            "jira": args.jira,
            "created": today_iso(),
            "updated": today_iso(),
            "completed": None,
            "notes": notes,
        }
        d["tasks"].append(task)
        d["next_id"] += 1
    if assigned_ws:
        try:
            ok, message, _ = wm.occupy_task(assigned_ws, tid, detail=ws_name)
        except ValueError as error:
            ok, message = False, str(error)
        with task_store.transaction() as data:
            created = find_task(data, tid)
            append_note(created, f"auto-assigned to workspace {assigned_ws}" if ok
                        else f"workspace assignment failed: {message}")
            if not ok:
                created["status"] = "backlog"
        if not ok:
            print(f"[tm] workspace assignment failed: {message}", file=sys.stderr)
            assigned_ws = None
            skip_reason = message
            status = "backlog"

    summary = f"{tid} | {complexity} | {cost}h | status={status}"
    if assigned_ws:
        summary += f" | ws={assigned_ws}"
    elif skip_reason:
        summary += f" | {skip_reason}"
    print(summary)
    return 0


# ----------------------------------------------------------------------------
# Subcommand: add-review
# ----------------------------------------------------------------------------

def cmd_add_review(args: argparse.Namespace) -> int:
    if not args.urls:
        print("[tm] add-review needs at least one PR URL", file=sys.stderr)
        return 2
    today = today_iso()

    reviews = []
    titles = []
    authors = []
    jira_keys = []
    total_files = 0
    total_lines = 0
    warnings = []

    for url in args.urls:
        info = fetch_pr_details(url)
        if "_warning" in info:
            warnings.append(f"{info['owner']}/{info['repo']}#{info['pr_number']}: {info['_warning']}")
        reviews.append({
            "pr_url": url,
            "owner": info["owner"],
            "repo": info["repo"],
            "pr_number": info["pr_number"],
            "author": info["author"],
            "branch": info["branch"],
            "files_changed": info["files_changed"],
            "additions": info["additions"],
            "deletions": info["deletions"],
            "review_status": "pending",
            "submitted_at": None,
            "merged": info.get("merged", False),
            "closed": info.get("closed", False),
        })
        if info.get("title"):
            titles.append(info["title"])
        if info.get("author"):
            authors.append(info["author"])
        if info.get("files_changed"):
            total_files += info["files_changed"]
        total_lines += (info.get("additions") or 0) + (info.get("deletions") or 0)
        # Pull jira from title like "[XXX-123] ..." or "feat(x): [XXX-123] ..."
        key = jira_key_from_title(info.get("title"))
        if key:
            jira_keys.append(key)

    # Title
    if args.title:
        title = args.title
    elif titles:
        first = titles[0]
        if len(first) > 50:
            first = first[:47] + "..."
        title = f"Review: {first}"
    else:
        title = f"Review: PR{'s' if len(reviews) > 1 else ''} " + ",".join(
            f"{r['repo']}#{r['pr_number']}" for r in reviews
        )

    description = args.description or (titles[0] if len(titles) == 1 else
                                       " | ".join(titles[:2]))
    context = args.context or (
        args.urls[0] if len(args.urls) == 1 else "multi-PR review"
    )
    jira = args.jira or (jira_keys[0] if jira_keys else None)

    if args.complexity:
        complexity = args.complexity
        cost = args.cost if args.cost is not None else COMPLEXITY_DEFAULT_COST[complexity]
    else:
        complexity, cost = estimate_review_complexity(total_files, total_lines)
        if args.cost is not None:
            cost = args.cost

    with task_store.transaction() as d:
        tid = f"T-{d['next_id']:03d}"
        task = {
            "id": tid,
            "title": title,
            "description": description,
            "category": "code-review",
            "priority": args.priority or "medium",
            "status": "todo",
            "complexity": complexity,
            "cost_hours": cost,
            "context": context,
            "jira": jira,
            "created": today,
            "updated": today,
            "completed": None,
            "notes": [f"{now_stamp()}: initial submission" +
                      (f" ({len(reviews)} PRs)" if len(reviews) > 1 else "")],
            "reviews": reviews,
        }
        d["tasks"].append(task)
        d["next_id"] += 1

    print(f"{tid} | code-review | {complexity} | {cost}h | {len(reviews)} PR(s)")
    for r in reviews:
        b = r["branch"] or "BRANCH_UNRESOLVED"
        print(f"  {r['repo']}#{r['pr_number']} by {r['author']} | {b} "
              f"| {r['files_changed']} files +{r['additions']}/-{r['deletions']}")
    for w in warnings:
        print(f"  WARN: {w}")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: list / list-reviews
# ----------------------------------------------------------------------------

def _pri_rank(p: str) -> int:
    try:
        return PRIORITIES.index(p)
    except ValueError:
        return 99


def cmd_list(args: argparse.Namespace) -> int:
    d = load()
    tasks = list(d["tasks"])
    if args.status:
        tasks = [t for t in tasks if t.get("status") == args.status]
    else:
        # Default: hide done & cancelled
        tasks = [t for t in tasks if t.get("status") not in ("done", "cancelled")]
    if args.category:
        tasks = [t for t in tasks if t.get("category") == args.category]
    if args.priority:
        tasks = [t for t in tasks if t.get("priority") == args.priority]

    tasks.sort(key=lambda t: (_pri_rank(t.get("priority", "low")),
                              t.get("category", ""), t.get("id", "")))

    if args.json:
        print(json.dumps(tasks, indent=2))
        return 0

    holders = wm.all_holders()
    tid_slot = {h["task_id"]: s for s, h in holders.items() if h.get("type") == "task"}

    rows = [("ID", "Title", "Feature", "Cat", "Pri", "Status", "Cx", "Est", "Age", "Worked", "WS")]
    for t in tasks:
        title = t["title"]
        if len(title) > 50:
            title = title[:47] + "..."
        rows.append((
            t["id"],
            title,
            feature_blurb(t),
            t["category"][:4],
            t["priority"][:4],
            t["status"][:11],
            (t.get("complexity") or "")[:6],
            f"{t.get('cost_hours', 0)}h",
            f"{days_since(t.get('created', today_iso()))}d",
            last_worked_label(t),
            tid_slot.get(t["id"], "—"),
        ))
    _print_table(rows)

    active = sum(1 for t in tasks if t["status"] == "in-progress")
    blocked = sum(1 for t in tasks if t["status"] == "blocked")
    done = sum(1 for t in d["tasks"] if t["status"] == "done")
    total_est = sum(t.get("cost_hours", 0) for t in tasks)
    print(f"\n{active} active | {blocked} blocked | {done} done | total est: {total_est}h remaining")

    if holders:
        parts = []
        for s in sorted(holders):
            h = holders[s]
            parts.append(f"{s} → {h['task_id']}" if h.get("type") == "task"
                         else f"{s} → {h.get('label')} [{h.get('tag', 'other')}]")
        print("Workspaces: " + ", ".join(parts))
    return 0


def cmd_list_reviews(args: argparse.Namespace) -> int:
    d = load()
    rows = [("ID", "PRs", "Repos", "Authors", "Status", "Files", "+/-", "Age", "Worked", "Feature")]
    n = 0
    for t in d["tasks"]:
        if t.get("category") != "code-review":
            continue
        if t.get("status") in ("done", "cancelled"):
            continue
        prs = pr_entries(t)
        if all(pr_resolved(p) for p in prs):
            continue
        n += 1
        repos = ",".join(sorted({p["repo"] for p in prs}))
        authors = ",".join(sorted({p.get("author") or "?" for p in prs}))
        files = sum((p.get("files_changed") or 0) for p in prs)
        add = sum((p.get("additions") or 0) for p in prs)
        dele = sum((p.get("deletions") or 0) for p in prs)
        pr_nums = ",".join(f"#{p['pr_number']}" for p in prs)
        rows.append((
            t["id"], pr_nums, repos, authors, consolidate_review_status(prs),
            str(files), f"+{add}/-{dele}", f"{days_since(t.get('created', today_iso()))}d",
            last_worked_label(t),
            feature_blurb(t),
        ))
    if n == 0:
        print("no active review tasks")
        return 0
    _print_table(rows)
    return 0


def _print_table(rows: list[tuple]) -> None:
    widths = [max(len(str(r[i])) for r in rows) for i in range(len(rows[0]))]
    sep = "| " + " | ".join("-" * w for w in widths) + " |"
    for idx, r in enumerate(rows):
        line = "| " + " | ".join(str(c).ljust(widths[i]) for i, c in enumerate(r)) + " |"
        print(line)
        if idx == 0:
            print(sep)


def feature_blurb(t: dict, maxlen: int = 70) -> str:
    """Short human-readable feature label for a task.

    Prefers the description's first sentence; falls back to the title stripped
    of any leading "Review: " prefix. Returns "" if nothing useful is found.
    """
    desc = (t.get("description") or "").strip()
    if desc:
        # First sentence: split on ". " but keep terse
        first = desc.split(". ", 1)[0]
        # Collapse newlines / repeated whitespace
        first = re.sub(r"\s+", " ", first).strip()
    else:
        title = (t.get("title") or "").strip()
        first = re.sub(r"^Review:\s*", "", title, flags=re.IGNORECASE)
    if len(first) > maxlen:
        first = first[: maxlen - 1].rstrip() + "…"
    return first


# ----------------------------------------------------------------------------
# Subcommand: update / done / block / cancel
# ----------------------------------------------------------------------------

def _set_status(d: dict, ident: str, new_status: str, note: str | None) -> int:
    if new_status not in STATUSES:
        print(f"[tm] invalid status: {new_status}", file=sys.stderr)
        return 2
    t = find_task(d, ident)
    if not t:
        print(f"[tm] task not found: {ident}", file=sys.stderr)
        return 1
    old = t["status"]
    # Code-review tasks are only truly "done" once every PR has merged. Marking
    # one done early means the reviewer is finished → approve the open PRs and keep
    # the task in-progress until the merges actually land.
    if new_status == "done" and t.get("category") == "code-review":
        prs = pr_entries(t)
        if prs and not all(p.get("review_status") == "merged" for p in prs):
            for p in prs:
                if p.get("review_status") != "merged":
                    p["review_status"] = "approved"
                    p["submitted_at"] = today_iso()
            consolidated = consolidate_review_status(prs)
            derived = REVIEW_CONSOLIDATED_TO_TASK[consolidated]
            t["status"] = derived
            t["updated"] = today_iso()
            if derived in ("blocked", "todo"):
                release_task_slot(t)
            append_note(t, note or f"review approved; awaiting merge (overall: {consolidated})")
            save(d)
            print(f"{t['id']} {old} → {derived} (review approved; not merged yet)")
            return 0
    t["status"] = new_status
    t["updated"] = today_iso()
    if new_status == "done":
        t["completed"] = today_iso()
        release_task_slot(t)
    elif new_status == "cancelled":
        release_task_slot(t)
    if note:
        append_note(t, note)
    else:
        append_note(t, f"status: {old} → {new_status}")
    save(d)
    print(f"{t['id']} {old} → {new_status}")
    return 0


def cmd_update(args: argparse.Namespace) -> int:
    d = load()
    return _set_status(d, args.id, args.status, args.note)


def cmd_done(args: argparse.Namespace) -> int:
    d = load()
    return _set_status(d, args.id, "done", args.note)


def cmd_block(args: argparse.Namespace) -> int:
    d = load()
    return _set_status(d, args.id, "blocked", args.note)


def cmd_cancel(args: argparse.Namespace) -> int:
    d = load()
    return _set_status(d, args.id, "cancelled", args.note)


# ----------------------------------------------------------------------------
# Subcommand: assign
# ----------------------------------------------------------------------------

def cmd_assign(args: argparse.Namespace) -> int:
    d = load()
    t = find_task(d, args.id)
    if not t:
        print(f"[tm] task not found: {args.id}", file=sys.stderr)
        return 1
    ws = args.workspace
    ok, msg, displaced = wm.occupy_task(ws, t["id"], detail=ws, force=args.force)
    if not ok:
        print(f"[tm] {msg}. Free the old hold and verify a clean baseline before retrying.", file=sys.stderr)
        return 1
    root = wm.normalize_slot(ws)
    if displaced and displaced.get("type") == "task":
        other = find_task(d, displaced["task_id"])
        if other:
            append_note(other, f"workspace {root} released to {t['id']}")
    elif displaced:
        print(f"[tm] displaced {wm.holder_summary(displaced)}")
    if t["status"] == "todo":
        t["status"] = "in-progress"
    t["updated"] = today_iso()
    append_note(t, f"assigned to workspace {root}")
    save(d)
    print(f"{t['id']} → workspace {root} ({t['status']})")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: release
# ----------------------------------------------------------------------------

def cmd_release(args: argparse.Namespace) -> int:
    """Free a task's workspace slot without forcing a status change.

    Used when you stop working in a workspace but the task itself is not done
    (e.g. review 'stop', switching contexts). Leaves ``status`` untouched.
    """
    d = load()
    t = find_task(d, args.id)
    if not t:
        print(f"[tm] task not found: {args.id}", file=sys.stderr)
        return 1
    prev = release_task_slot(t)
    if not prev:
        print(f"{t['id']} holds no workspace")
        return 0
    t["updated"] = today_iso()
    append_note(t, args.note or f"released workspace {prev}")
    save(d)
    print(f"{t['id']} released workspace {prev} ({t['status']})")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: workspaces
# ----------------------------------------------------------------------------

def cmd_workspaces(args: argparse.Namespace) -> int:
    d = load()
    project = args.project or DEFAULT_PROJECT
    wd = wm.load()
    slots = wm.canonical_slots(project)
    for s in wd["slots"]:
        if s not in slots and wm.get_holder(s, wd):
            slots.append(s)
    rows = [("Workspace", "Holder", "Kind", "Status", "Since")]
    occupied = 0
    for ws in slots:
        holder = wm.get_holder(ws, wd)
        if not holder:
            rows.append((ws, "—", "—", "—", "—"))
            continue
        occupied += 1
        since = holder.get("since") or "—"
        if holder.get("type") == "task":
            t = find_task(d, holder["task_id"])
            hid = holder["task_id"]
            title = (t["title"] if t else "?")
            if len(title) > 40:
                title = title[:37] + "..."
            rows.append((ws, f"{hid} · {title}", "task",
                         (t["status"] if t else "?"), since))
        else:
            label = holder.get("label", "")
            if len(label) > 44:
                label = label[:41] + "..."
            rows.append((ws, label, f"adhoc/{holder.get('tag', 'other')}", "—", since))
    _print_table(rows)
    print(f"\n{occupied} / {len(slots)} workspaces occupied")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: remove
# ----------------------------------------------------------------------------

def edit_task_fields(d: dict, ident: str, *, title: str | None = None,
                     description: str | None = None) -> tuple[bool, str]:
    """Set title/description on a task in snapshot ``d``; other fields untouched."""
    t = find_task(d, ident)
    if not t:
        return False, f"task not found: {ident}"
    changes = []
    if title is not None:
        title = title.strip()
        if not title:
            return False, "title must not be empty"
        if title != t.get("title"):
            t["title"] = title
            changes.append("title")
    if description is not None and description != t.get("description", ""):
        t["description"] = description
        changes.append("description")
    if not changes:
        return False, "no changes"
    t["updated"] = today_iso()
    append_note(t, "edit: " + ", ".join(changes))
    return True, f"{t['id']} updated: " + ", ".join(changes)


def edit_task(ident: str, *, title: str | None = None,
              description: str | None = None) -> tuple[bool, str]:
    """Owner API for title/description edits (CLI and portal route here)."""
    with task_store.transaction() as d:
        ok, msg = edit_task_fields(d, ident, title=title, description=description)
        if ok:
            task_store.save(d)
    return ok, msg


def cmd_edit(args: argparse.Namespace) -> int:
    if args.title is None and args.description is None:
        print("[tm] nothing to edit: pass --title and/or --description", file=sys.stderr)
        return 2
    ok, msg = edit_task(args.id, title=args.title, description=args.description)
    print(msg if ok else f"[tm] {msg}", file=sys.stdout if ok else sys.stderr)
    return 0 if ok else 1


def cmd_remove(args: argparse.Namespace) -> int:
    d = load()
    t = find_task(d, args.id)
    if not t:
        print(f"[tm] task not found: {args.id}", file=sys.stderr)
        return 1
    if not args.yes:
        print(f"[tm] refusing without --yes. Would remove {t['id']}: {t['title']}",
              file=sys.stderr)
        return 1
    d["tasks"] = [x for x in d["tasks"] if x["id"] != t["id"]]
    save(d)
    print(f"removed {t['id']}")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: review-update (manual)
# ----------------------------------------------------------------------------


def cmd_review_update(args: argparse.Namespace) -> int:
    if args.status not in REVIEW_STATUSES:
        print(f"[tm] invalid review status: {args.status}", file=sys.stderr)
        return 2
    d = load()
    t = find_task(d, args.id)
    if not t:
        print(f"[tm] task not found: {args.id}", file=sys.stderr)
        return 1
    prs = pr_entries(t)
    if not prs:
        print(f"[tm] {t['id']} has no PR entries", file=sys.stderr)
        return 1
    # Pick target entry
    if args.pr:
        target = [p for p in prs if p.get("pr_number") == args.pr
                  or p.get("repo") == args.pr]
        if not target:
            print(f"[tm] no PR matching {args.pr} in {t['id']}", file=sys.stderr)
            return 1
        for p in target:
            p["review_status"] = args.status
            if args.status in ("approved", "merged"):
                if args.status == "merged":
                    p["merged"] = True
            if args.status in ("commented", "changes-requested", "approved"):
                p["submitted_at"] = today_iso()
    else:
        # Apply to all entries
        for p in prs:
            p["review_status"] = args.status
            if args.status == "merged":
                p["merged"] = True
            if args.status in ("commented", "changes-requested", "approved"):
                p["submitted_at"] = today_iso()

    # Derive task status from the consolidated review status of ALL PRs
    consolidated = settle_review_task(t)
    t["updated"] = today_iso()
    append_note(t, f"review-update: {args.status}" + (f" on #{args.pr}" if args.pr else " on all PRs")
                + f" (overall: {consolidated})")

    # A code-review task is only ever "done" once every PR has merged; until then
    # it stays tracked (no purge). The merged → done transition is handled above
    # via REVIEW_CONSOLIDATED_TO_TASK, so merged tasks persist as a done record.
    save(d)
    print(f"{t['id']} status={t['status']} overall-review={consolidated} (set {args.status})")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: review-check (purge merged)
# ----------------------------------------------------------------------------

def cmd_review_check(args: argparse.Namespace) -> int:
    d = load()
    completed = []
    updates = []
    keep = []
    for t in d["tasks"]:
        if t.get("category") != "code-review":
            keep.append(t)
            continue
        if t.get("status") in ("done", "cancelled"):
            keep.append(t)
            continue
        if cancel_if_all_prs_closed(t, "review-check"):
            updates.append(f"{t['id']}: all PRs closed → cancelled")
            keep.append(t)
            continue
        prs = pr_entries(t)
        changed = False
        closed_prs = []
        for p in prs:
            if pr_resolved(p):
                continue
            try:
                info = gh_pr_json(p["owner"], p["repo"], p["pr_number"], "state,mergedAt,closed")
            except Exception as e:
                updates.append(f"{t['id']} {p['repo']}#{p['pr_number']}: fetch failed ({e})")
                continue
            merged = bool(info.get("mergedAt"))
            closed = bool(info.get("closed"))
            if merged:
                p["merged"] = True
                p["review_status"] = "merged"
                changed = True
                updates.append(f"{t['id']} {p['repo']}#{p['pr_number']}: merged")
            elif closed:
                # Nothing to review on a closed-without-merge PR — drop it.
                closed_prs.append(p)
                append_note(t, f"{p['repo']}#{p['pr_number']}: closed without merge — removed")
                changed = True
                updates.append(f"{t['id']} {p['repo']}#{p['pr_number']}: closed → removed")
        for p in closed_prs:
            remove_pr_entry(t, p)
        if changed:
            t["updated"] = today_iso()
            # Every PR was closed and removed — nothing left to review.
            if cancel_if_all_prs_closed(t, "review-check"):
                updates.append(f"{t['id']}: all PRs closed → cancelled")
                keep.append(t)
                continue
            prs = pr_entries(t)
            # Re-derive the task status from all PRs. The task only becomes done
            # once every PR has merged; otherwise it stays tracked (not purged).
            consolidated = consolidate_review_status(prs)
            new_status = REVIEW_CONSOLIDATED_TO_TASK[consolidated]
            t["status"] = new_status
            if new_status == "done":
                t["completed"] = today_iso()
                release_task_slot(t)
                completed.append(t["id"])
            elif new_status in ("blocked", "todo"):
                release_task_slot(t)
        keep.append(t)
    d["tasks"] = keep
    save(d)
    for u in updates:
        print(u)
    if completed:
        print("merged → done: " + ", ".join(completed))
    if not updates and not completed:
        print("no changes")
    return 0


# ----------------------------------------------------------------------------
# Portal review scan (dashboard "Scan reviews" button)
# ----------------------------------------------------------------------------
# Now that the whole team reviews, a PR I own can move without me: someone else
# approves it, comments, requests changes, or the author re-pushes. This probes
# every open review PR through `gh` (pure REST, no model/tokens), maps the live
# GitHub state to the per-PR review_status, and re-derives each task's status.
# ----------------------------------------------------------------------------
# Updates since the review
# ----------------------------------------------------------------------------
# What happened on a PR after it was last reviewed here: new commits (the head
# moved), reviews and comments by other people, comments by the author. Read as
# metadata only (who and when) and kept on the PR entry as ``updates``;
# registering a new report of the PR clears it.

REVIEW_UPDATE_KINDS = ("code", "others", "author")
_REVIEW_STATE_TEXT = {"APPROVED": "approved", "CHANGES_REQUESTED": "requested changes",
                      "COMMENTED": "commented", "DISMISSED": "had a review dismissed"}


def _when(stamp) -> datetime | None:
    try:
        at = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
    except ValueError:
        return None
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def review_baseline(t: dict, p: dict) -> tuple[str, str]:
    """(time, head SHA) of the latest review of PR ``p``; ('', '') when never reviewed.

    The last registered report that covers the PR, else the review last posted
    from the portal.
    """
    at, head = "", ""
    for draft in sorted(t.get("review_drafts") or [], key=lambda d: d.get("updated_at") or ""):
        for entry in draft.get("heads") or []:
            if entry.get("pr_url") == p.get("pr_url") and draft.get("updated_at"):
                at, head = draft["updated_at"], entry.get("head_sha") or ""
    mine = p.get("my_review") or {}
    if not at and mine.get("at"):
        at, head = mine["at"], mine.get("head_sha") or ""
    return at, head


def _fetch_pr_discussion(owner: str, repo: str, num: int) -> dict:
    """Who reviewed or commented and when; never a body or a diff hunk."""
    return rtl_pr_guard.discussion_times(owner, repo, num)


def pr_updates(since: str, reviewed_head: str, me: str, seen: dict) -> dict:
    """The ``updates`` record of a PR that was reviewed at ``since`` / ``reviewed_head``.

    ``seen`` is ``rtl_pr_guard.discussion_times``. Bots and my own reviews and
    comments do not count; a reply by the author in a review thread does.
    """
    start, author = _when(since), seen.get("author") or ""

    def later(item: dict) -> bool:
        at = _when(item.get("at"))
        return bool(at and start and at > start and not item.get("bot")
                    and item.get("login") and item["login"] != me)

    reviews = [r for r in seen.get("reviews") or [] if later(r)]
    comments = [c for c in seen.get("comments") or [] if later(c)]
    head = seen.get("head") or ""
    return {
        "since": since, "head": head,
        "checked_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "code": bool(reviewed_head and head and head != reviewed_head),
        "reviews": [{"by": r["login"], "state": r.get("state") or "", "at": r["at"]}
                    for r in reviews if r["login"] != author][-20:],
        "comments": sum(1 for c in comments if c["login"] != author),
        "author": sum(1 for x in reviews + comments if x["login"] == author),
        "latest": max((x["at"] for x in reviews + comments), key=_when, default=""),
        "author_latest": max((x["at"] for x in reviews + comments if x["login"] == author),
                             key=_when, default=""),
        "others_latest": max((x["at"] for x in reviews + comments if x["login"] != author),
                             key=_when, default=""),
    }


def update_kinds(updates: dict | None) -> list[str]:
    """Which of REVIEW_UPDATE_KINDS an ``updates`` record holds."""
    u = updates or {}
    return [kind for kind, hit in (("code", u.get("code")),
                                   ("others", u.get("reviews") or u.get("comments")),
                                   ("author", u.get("author"))) if hit]


def updates_text(updates: dict | None) -> str:
    u, parts = updates or {}, []
    if u.get("code"):
        parts.append("new commits")
    if u.get("reviews"):
        parts.append(", ".join(dict.fromkeys(
            f"{r['by']} {_REVIEW_STATE_TEXT.get(r['state'], 'reviewed')}" for r in u["reviews"])))
    if u.get("comments"):
        parts.append(f"{u['comments']} comment(s) by others")
    if u.get("author"):
        parts.append(f"{u['author']} author comment(s)")
    return " · ".join(parts)


def review_updates(t: dict) -> dict:
    """What changed on a review's open PRs since each was reviewed, as of the last scan.

    ``{"kinds", "latest", "text"}``: the REVIEW_UPDATE_KINDS seen, the time of
    the newest review or comment and one line per changed PR. A record taken
    against an earlier review of the PR is ignored.
    """
    kinds, latest, lines = [], "", []
    for p in pr_entries(t):
        u = p.get("updates") or {}
        if pr_resolved(p) or u.get("since") != review_baseline(t, p)[0]:
            continue
        hit = update_kinds(u)
        if hit:
            kinds += [kind for kind in hit if kind not in kinds]
            latest = max(latest, u.get("latest") or "")
            lines.append(f"{p.get('repo')}#{p.get('pr_number')}: {updates_text(u)}")
    return {"kinds": kinds, "latest": latest, "text": "; ".join(lines)}


def watch_baseline(t: dict, p: dict) -> tuple[str, str]:
    """(time, head SHA) that the ``updates`` of PR ``p`` are counted from.

    Its latest review, else the time it was marked handled by hand: a review
    that was put aside without a report is still watched for what comes next.
    """
    since, head = review_baseline(t, p)
    mark = t.get("handled_mark") or {}
    if not since and mark.get("state") == "handled" and p.get("pr_url") in (mark.get("prs") or {}):
        since, head = mark.get("at") or "", mark["prs"][p["pr_url"]] or ""
    return since, head


def _probe_updates(t: dict, p: dict, me: str | None) -> dict | None:
    """Fresh ``updates`` of PR ``p``; None when it is not watched or cannot be read."""
    since, reviewed = watch_baseline(t, p)
    if not since or not me:
        return None
    try:
        seen = _fetch_pr_discussion(p["owner"], p["repo"], int(p["pr_number"]))
    except Exception:                                            # noqa: BLE001
        return None
    return pr_updates(since, reviewed, me, seen)


def _store_updates(t: dict, p: dict, fresh: dict) -> None:
    """Keep a fresh ``updates`` record; a handled mark without a head learns it here."""
    p["updates"] = fresh
    heads = (t.get("handled_mark") or {}).get("prs") or {}
    if heads.get(p.get("pr_url")) == "" and fresh.get("head"):
        heads[p["pr_url"]] = fresh["head"]


def refresh_review_updates(ident: str) -> dict:
    """Re-read what changed on the open PRs of review ``ident`` since their review.

    GitHub metadata only. Returns ``review_updates`` of the stored result.
    """
    task = next((t for t in load()["tasks"] if t["id"] == ident), None)
    if task is None or task.get("category") != "code-review":
        raise ValueError("unknown review task")
    open_prs = [p for p in pr_entries(task) if p.get("pr_url") and not pr_resolved(p)]
    me = gh_me() if any(watch_baseline(task, p)[0] for p in open_prs) else None
    fresh = {p["pr_url"]: _probe_updates(task, p, me) for p in open_prs}
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None:
            raise ValueError("unknown review task")
        for p in pr_entries(task):
            found = fresh.get(p.get("pr_url"))
            if found is not None and found["since"] == watch_baseline(task, p)[0]:
                _store_updates(task, p, found)
        result = review_updates(task)
    return result


def _fetch_pr_review_state(owner: str, repo: str, num: int) -> tuple[dict, list]:
    """Fetch review decisions and state without review bodies or diff hunks."""
    return rtl_pr_guard.review_state(owner, repo, num)


def _derive_pr_review_status(p: dict, pr: dict, reviews: list) -> tuple[str, str]:
    """Map a PR's live GitHub state to a per-PR review_status + human detail.

    Returns (new_status, detail). ``new_status`` is one of merged / closed /
    approved / changes-requested / commented, or the PR's existing status when
    nothing observable changed. Decision is derived from the latest
    state-changing review per user (GitHub's own rule): a standing
    CHANGES_REQUESTED wins, else any APPROVED, else COMMENTED.
    """
    if pr.get("merged"):
        return "merged", "merged"
    if pr.get("state") == "closed":
        return "closed", "closed without merge"

    latest: dict[str, tuple[str, str]] = {}   # login -> (submitted_at, state)
    commenters: set[str] = set()
    for r in reviews:
        login = (r.get("user") or {}).get("login")
        state = r.get("state")
        if not login:
            continue
        if state == "COMMENTED":
            commenters.add(login)
            continue
        if state in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED"):
            sub = r.get("submitted_at") or ""
            if login not in latest or sub >= latest[login][0]:
                latest[login] = (sub, state)

    approvers = sorted(u for u, (_, st) in latest.items() if st == "APPROVED")
    changers = sorted(u for u, (_, st) in latest.items() if st == "CHANGES_REQUESTED")

    if changers:
        return "changes-requested", f"changes requested by {', '.join(changers)}"
    if approvers:
        return "approved", f"approved by {', '.join(approvers)}"
    if commenters:
        return "commented", f"commented by {', '.join(sorted(commenters))}"
    return p.get("review_status") or "pending", "no change"


def portal_review_scan(progress=None, task_ids=None) -> dict:
    """Re-probe open review PRs and update task statuses from live GitHub.

    Returns a summary: scanned PR count, per-PR change lines, tasks that landed
    (merged→done), and any fetch errors. Mutates and saves the task store.

    ``progress`` (optional) is called as ``progress(i, total, task_id, label,
    status, detail)`` — once with ``status=None`` when a PR is about to be
    fetched, then once with the resolved status ("error"/"nochange"/the new
    review status) — so a caller can stream a live banner.

    ``task_ids`` (optional) restricts the scan to selected task IDs. A selected
    scan must include at least one active review task with an unresolved PR.
    """
    selected_ids = None
    if task_ids is not None:
        if (not isinstance(task_ids, list) or not task_ids
                or any(not isinstance(ident, str) or not ident for ident in task_ids)
                or len(set(task_ids)) != len(task_ids)):
            raise ValueError("task_ids must be a non-empty list of unique task IDs")
        selected_ids = set(task_ids)

    d = load()
    existing_ids = {t["id"] for t in d["tasks"]}
    if selected_ids is not None and not selected_ids.issubset(existing_ids):
        raise ValueError("one or more selected tasks no longer exist; reload before scanning")
    # Tasks whose PRs were all closed earlier (stale stubs) are never probed
    # again, so cancel them up front.
    cancelled: list[str] = [
        t["id"] for t in d["tasks"]
        if (selected_ids is None or t["id"] in selected_ids)
        and cancel_if_all_prs_closed(t, "review-scan")]
    pairs = [(t, p) for t in d["tasks"]
             if selected_ids is None or t["id"] in selected_ids
             if t.get("category") == "code-review"
             and t.get("status") not in ("done", "cancelled")
             for p in pr_entries(t) if not pr_resolved(p)]
    if selected_ids is not None and not pairs and not cancelled:
        raise ValueError("selected tasks have no active review PRs to scan")
    total = len(pairs)
    scanned = 0
    changed: list[str] = []
    completed: list[str] = []
    removed: list[str] = []
    errors: list[str] = []
    updated: list[str] = []
    me: str | None = None
    touched: set[str] = set()
    for t, p in pairs:
        scanned += 1
        label = f"{p['repo']}#{p['pr_number']}"
        if progress:
            progress(scanned, total, t["id"], label, None, "")
        try:
            pr, reviews = _fetch_pr_review_state(
                p["owner"], p["repo"], p["pr_number"])
        except Exception as e:
            msg = str(e).splitlines()[-1][:120]
            errors.append(f"{label}: {msg}")
            if progress:
                progress(scanned, total, t["id"], label, "error", msg)
            continue
        if not pr.get("merged") and pr.get("state") != "closed" and watch_baseline(t, p)[0]:
            me = (gh_me() or "") if me is None else me
            fresh = _probe_updates(t, p, me)
            if fresh is not None:
                before = p.get("updates") or {}
                if update_kinds(fresh) and (update_kinds(fresh), fresh["latest"]) != (
                        update_kinds(before), before.get("latest")):
                    updated.append(f"{t['id']} {label}: {updates_text(fresh)}")
                    if progress:
                        progress(scanned, total, t["id"], label, "updated", updates_text(fresh))
                _store_updates(t, p, fresh)
        old = p.get("review_status")
        new, detail = _derive_pr_review_status(p, pr, reviews)
        if new == "merged":
            p["merged"] = True
            p["review_status"] = "merged"
        elif new == "closed":
            # A closed-without-merge PR has nothing left to review — drop it
            # from the task entirely rather than leaving a resolved stub.
            remove_pr_entry(t, p)
            removed.append(f"{t['id']} {label}: {detail}")
            append_note(t, f"review-scan: {label} closed without merge — removed")
            touched.add(t["id"])
            if progress:
                progress(scanned, total, t["id"], label, new, detail)
            continue
        elif new != old:
            p["review_status"] = new
        else:
            if progress:
                progress(scanned, total, t["id"], label, "nochange", "no change")
            continue  # nothing observable changed for this PR
        changed.append(f"{t['id']} {label}: {detail}")
        append_note(t, f"review-scan: {label} {detail}")
        touched.add(t["id"])
        if progress:
            progress(scanned, total, t["id"], label, new, detail)
    # Re-derive the task status for every task that had a PR change.
    for t in d["tasks"]:
        if t["id"] not in touched:
            continue
        t["updated"] = today_iso()
        # Every PR was closed and removed — nothing left to review, so the task
        # is cancelled rather than reset to an empty "todo".
        if cancel_if_all_prs_closed(t, "review-scan"):
            cancelled.append(t["id"])
            continue
        prs = pr_entries(t)
        if not prs:
            continue
        consolidated = consolidate_review_status(prs)
        new_status = REVIEW_CONSOLIDATED_TO_TASK[consolidated]
        t["status"] = new_status
        if new_status == "done":
            t["completed"] = today_iso()
            release_task_slot(t)
            completed.append(t["id"])
        elif new_status in ("blocked", "todo"):
            release_task_slot(t)
    save(d)
    return {"scanned": scanned, "changed": changed, "removed": removed, "updated": updated,
            "completed": completed, "cancelled": cancelled, "errors": errors}


def apply_task_edits(edits: list[dict]) -> tuple[bool, str]:
    """Apply shared metadata to selected tasks in one owner transaction.

    Bulk edits intentionally exclude workspace and review-status operations:
    those have cross-store or PR-lifecycle side effects and remain per-task
    operations.
    """
    allowed = {"status", "priority", "category", "complexity", "cost_hours"}
    if not isinstance(edits, list) or not edits:
        return False, "select at least one task to edit"

    try:
        with task_store.transaction() as data:
            tasks = {task["id"]: task for task in data["tasks"]}
            seen = set()
            plans = []
            for edit in edits:
                if not isinstance(edit, dict):
                    raise ValueError("each bulk edit must be an object")
                ident = edit.get("id")
                if not isinstance(ident, str) or not ident:
                    raise ValueError("each bulk edit requires a task ID")
                if ident in seen:
                    raise ValueError(f"duplicate task ID: {ident}")
                seen.add(ident)
                task = tasks.get(ident)
                if task is None:
                    raise ValueError(f"task not found: {ident}")
                if edit.get("expected_revision") != task_revision(task):
                    raise ValueError(f"task revision conflict: {ident}; reload before saving")
                payload = {key: value for key, value in edit.items()
                           if key not in ("id", "expected_revision")}
                unknown = set(payload) - allowed
                if unknown:
                    raise ValueError(
                        f"unsupported bulk field(s): {', '.join(sorted(unknown))}")
                if not payload:
                    raise ValueError(f"no fields supplied for task: {ident}")

                normalized = {}
                if "status" in payload:
                    value = payload["status"]
                    if not isinstance(value, str) or value not in STATUSES:
                        raise ValueError(f"invalid status for {ident}: {value}")
                    if (value == "done" and task.get("category") == "code-review"
                            and consolidate_review_status(pr_entries(task)) != "merged"):
                        raise ValueError(
                            f"code-review task {ident} cannot be marked done before all PRs merge")
                    if value in ("done", "cancelled") and task_slot(ident):
                        raise ValueError(
                            f"{ident} occupies a workspace; edit it individually before "
                            f"setting a terminal status")
                    normalized["status"] = value
                if "priority" in payload:
                    value = payload["priority"]
                    if not isinstance(value, str) or value not in PRIORITIES:
                        raise ValueError(f"invalid priority for {ident}: {value}")
                    normalized["priority"] = value
                if "category" in payload:
                    value = payload["category"]
                    if not isinstance(value, str) or value not in CATEGORIES:
                        raise ValueError(f"invalid category for {ident}: {value}")
                    if value == "code-review" and task.get("category") != "code-review":
                        raise ValueError(
                            f"cannot convert {ident} to code-review via bulk edit")
                    if task.get("category") == "code-review" and value != "code-review":
                        raise ValueError(
                            f"cannot drop code-review category from {ident}")
                    normalized["category"] = value
                if "complexity" in payload:
                    value = payload["complexity"]
                    if value == "":
                        value = None
                    if value is not None and (
                            not isinstance(value, str) or value not in COMPLEXITIES):
                        raise ValueError(f"invalid complexity for {ident}: {value}")
                    normalized["complexity"] = value
                if "cost_hours" in payload:
                    try:
                        value = float(payload["cost_hours"])
                    except (TypeError, ValueError):
                        raise ValueError(f"cost_hours must be a number for {ident}") from None
                    if not math.isfinite(value) or value < 0:
                        raise ValueError(
                            f"cost_hours must be a finite non-negative number for {ident}")
                    normalized["cost_hours"] = value

                changes = [
                    f"{key} {task.get(key)} → {value}"
                    for key, value in normalized.items()
                    if task.get(key) != value
                ]
                if changes:
                    plans.append((task, normalized, changes))

            if not plans:
                raise ValueError("no changes")

            for task, normalized, changes in plans:
                for key, value in normalized.items():
                    if task.get(key) != value:
                        task[key] = value
                if normalized.get("status") == "done":
                    task["completed"] = today_iso()
                task["updated"] = today_iso()
                append_note(task, "dashboard bulk edit: " + "; ".join(changes))
    except ValueError as exc:
        return False, str(exc)
    return True, f"updated {len(plans)} task(s)"


# ----------------------------------------------------------------------------
# Subcommand: review-msg (draft review-request message)
# ----------------------------------------------------------------------------

def cmd_review_msg(args: argparse.Namespace) -> int:
    d = load()
    t = find_task(d, args.id)
    if not t or t.get("category") != "code-review":
        print(f"[tm] no code-review task matching {args.id}", file=sys.stderr)
        return 1
    prs = pr_entries(t)
    title = t["title"].removeprefix("Review: ").strip()
    msg = [f"Review request: {title}"]
    if t.get("jira"):
        msg.append(f"Jira: {t['jira']}")
    msg.append("")
    msg.append("PRs:")
    for p in prs:
        msg.append(f"- {p['pr_url']}  ({p['repo']} | branch: {p.get('branch') or '?'} "
                   f"| {p.get('files_changed')} files +{p.get('additions')}/-{p.get('deletions')})")
    if t.get("description"):
        msg.append("")
        msg.append(t["description"])
    print("\n".join(msg))
    return 0


# ----------------------------------------------------------------------------
# Subcommand: scan-reviews (discover PRs that request my review)
# ----------------------------------------------------------------------------

# Repo families excluded from the review queue regardless of mode.
SCAN_EXCLUDE_REPOS = {"ip.infra.sw.manifests"}
# Jira-key prefixes (families) to drop from the scan, e.g. SDK noise.
SCAN_EXCLUDE_JIRA_PREFIXES = ("MODINFSDKSW",)
# Allowlist files (owner/repo per line), kept beside this file.
REPO_LISTS = Path(__file__).resolve().parent / "references"
HSI_REPOS_FILE = REPO_LISTS / "hsi-repos.txt"
FW_REPOS_FILE = REPO_LISTS / "fw-repos.txt"


def jira_key_from_title(title: str | None) -> str | None:
    if not title:
        return None
    m = re.search(r"\[([A-Z][A-Z0-9]+-\d+)\]", title)
    return m.group(1) if m else None


def load_repo_allowlist(path: Path) -> set[str]:
    """Read owner/repo entries from an allowlist file (empty set if missing)."""
    repos: set[str] = set()
    if not path.exists():
        return repos
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        repos.add(line)
    return repos


def gh_me() -> str | None:
    out = subprocess.run(["gh", "api", "user", "--jq", ".login"],
                         capture_output=True, text=True, check=False)
    return out.stdout.strip() or None if out.returncode == 0 else None


def tracked_pr_index(d: dict) -> dict[tuple[str, str, int], str]:
    """Map (owner, repo, pr_number) -> task id for every PR already in the store."""
    idx: dict[tuple[str, str, int], str] = {}
    for t in d["tasks"]:
        for p in pr_entries(t):
            key = (p.get("owner"), p.get("repo"), p.get("pr_number"))
            if all(k is not None for k in key):
                idx[key] = t["id"]
    return idx


# ----------------------------------------------------------------------------
# Automatic feature reviews (driven by the Team Portal's HSI review automation)
# ----------------------------------------------------------------------------

AUTO_REVIEW_STATES = ("queued", "running", "done", "failed", "skipped")
AUTO_REVIEW_LOG = 50


def _stamp() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _feature_pr_entry(pr: dict) -> dict:
    owner, repo, number = parse_pr_url(pr.get("pr_url") or "")
    return {"pr_url": f"https://github.com/{owner}/{repo}/pull/{number}",
            "owner": owner, "repo": repo, "pr_number": number,
            "author": pr.get("author"), "branch": pr.get("branch"),
            "files_changed": pr.get("files_changed"), "additions": pr.get("additions"),
            "deletions": pr.get("deletions"), "review_status": "pending",
            "submitted_at": None, "merged": False, "closed": False}


def ensure_feature_review(prs: list[dict], title: str | None = None, jira: str | None = None,
                          related: list[dict] | None = None, source: str = "auto-hsi") -> dict:
    """Track the open PRs of one feature delivery as ONE review, from metadata the
    caller already holds (no GitHub call).

    The open review that already tracks the first of ``prs`` it finds is reused
    and gains the PRs nobody tracks yet; otherwise a review is created. A PR
    stays where it is tracked, a second unresolved PR of a repo is never added
    (one PR per repo per review), and a review the user closed is left closed.
    Returns ``{"task_id", "created", "added", "closed", "prs"}`` where ``prs``
    are the URLs the review tracks out of the given ones.
    """
    entries = [_feature_pr_entry(pr) for pr in prs]
    if not entries:
        raise ValueError("a feature review needs at least one PR")
    repos = [(e["owner"], e["repo"]) for e in entries]
    if len(set(repos)) != len(repos):
        raise ValueError("a feature review takes one PR per repo")
    titles = [pr.get("title") for pr in prs if pr.get("title")]
    with task_store.transaction() as d:
        index = tracked_pr_index(d)
        owners = [index.get((e["owner"], e["repo"], e["pr_number"])) for e in entries]
        tracking = [find_task(d, tid) for tid in dict.fromkeys(filter(None, owners))]
        task = next((t for t in tracking if t.get("status") not in ("done", "cancelled")), None)
        if task is None and tracking:
            return {"task_id": tracking[0]["id"], "created": False, "added": [], "closed": True,
                    "prs": []}
        created = task is None
        if created:
            first = titles[0] if titles else ", ".join(f"{e['repo']}#{e['pr_number']}" for e in entries)
            files = sum(e["files_changed"] or 0 for e in entries)
            lines = sum((e["additions"] or 0) + (e["deletions"] or 0) for e in entries)
            complexity, cost = estimate_review_complexity(files, lines)
            task = {"id": f"T-{d['next_id']:03d}",
                    "title": title or "Review: " + (first if len(first) <= 50 else first[:47] + "..."),
                    "description": " | ".join(titles[:2]), "category": "code-review",
                    "priority": "medium", "status": "todo", "complexity": complexity,
                    "cost_hours": cost,
                    "context": entries[0]["pr_url"] if len(entries) == 1 else "multi-PR review",
                    "jira": jira or next(filter(None, map(jira_key_from_title, titles)), None),
                    "created": today_iso(), "updated": today_iso(), "completed": None,
                    "notes": [f"{now_stamp()}: tracked by the automatic HSI review ({len(entries)} PR(s))"],
                    "reviews": [], "source": source}
            d["tasks"].append(task)
            d["next_id"] += 1
        added = []
        for entry, owner in zip(entries, owners):
            if owner:
                continue
            if any(p.get("owner") == entry["owner"] and p.get("repo") == entry["repo"]
                   and not pr_resolved(p) for p in pr_entries(task)):
                continue
            task.setdefault("reviews", []).append(entry)
            added.append(entry["pr_url"])
        if added and not created:
            append_note(task, "automatic HSI review: added " + ", ".join(
                f"{parse_pr_url(u)[1]}#{parse_pr_url(u)[2]}" for u in added))
        if related is not None:
            task["related_prs"] = [
                {k: r.get(k) for k in ("pr_url", "repo", "pr_number", "title", "author", "kind",
                                       "reason")} for r in related]
        if added or related is not None:
            task["updated"] = today_iso()
        tracked = {p.get("pr_url") for p in pr_entries(task)}
        return {"task_id": task["id"], "created": created, "added": added, "closed": False,
                "prs": [e["pr_url"] for e in entries if e["pr_url"] in tracked]}


def set_auto_review(ident: str, state: str, detail: str = "", heads: dict | None = None,
                    run: str | None = None, slot: str | None = None,
                    started: bool = False, refund: str = "") -> dict:
    """Record where the automatic review of a review task stands.

    ``heads`` (PR URL -> head SHA the pass covers) restarts the attempt count
    when it differs from the recorded one; ``started`` counts an attempt and
    logs its time (the portal's per-day limit reads the log). ``refund`` takes
    that attempt back when the review itself never ran: "busy" (its workspace
    was taken) or "environment" (the workspace could not be prepared), which
    also counts in ``environment``, the failures in a row that say so.
    """
    if state not in AUTO_REVIEW_STATES:
        raise ValueError(f"auto-review state must be one of {', '.join(AUTO_REVIEW_STATES)}")
    if refund not in ("", "busy", "environment"):
        raise ValueError("refund must be busy or environment")
    with task_store.transaction() as d:
        task = find_task(d, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        auto = dict(task.get("auto_review") or {})
        if state == "queued" and auto.get("state") == "done":
            auto["attempts"] = 0          # the limit is about attempts since the last success
        if heads is not None:
            if heads != auto.get("heads"):
                auto["attempts"] = 0
            auto["heads"] = dict(heads)
        if started:
            auto["attempts"] = int(auto.get("attempts") or 0) + 1
            auto["log"] = ((auto.get("log") or []) + [_stamp()])[-AUTO_REVIEW_LOG:]
        if refund:
            auto["attempts"] = max(0, int(auto.get("attempts") or 0) - 1)
            auto["log"] = (auto.get("log") or [])[:-1]
        if refund == "environment":
            auto["environment"] = int(auto.get("environment") or 0) + 1
        elif state == "done" or (state == "failed" and not refund):
            auto.pop("environment", None)
        if run is not None:
            auto["run"] = run
        if slot is not None:
            auto["slot"] = slot
        auto.update(state=state, detail=(detail or "")[:600], at=_stamp())
        task["auto_review"] = auto
        task["updated"] = today_iso()
        return dict(auto)


def auto_review_starts(day: str | None = None) -> int:
    """Automatic review runs started on ``day`` (ISO date, default today), all reviews."""
    day = day or date.today().isoformat()
    return sum(1 for t in load()["tasks"]
               for at in (t.get("auto_review") or {}).get("log") or [] if str(at).startswith(day))


AUTO_REVIEW_TOKEN_KINDS = ("input", "output", "cache_read", "cache_write")


def add_auto_review_usage(ident: str, run: str, tokens: dict, model: str = "") -> dict:
    """Record the tokens one automatic review run used; returns the review's record.

    ``tokens`` counts ``input``, ``output``, ``cache_read`` and ``cache_write``
    tokens; their sum is the run's total. ``auto_review["tokens"]`` adds up every
    run of the review (the portal's per-feature budget reads it) and
    ``auto_review["usage"]`` keeps the last runs, each with its time (the per-day
    budget reads those). Recording a run again replaces its earlier figures.
    """
    counts = {}
    for kind in AUTO_REVIEW_TOKEN_KINDS:
        value = tokens.get(kind, 0)
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError(f"{kind} tokens must be a non-negative integer")
        counts[kind] = value
    run = str(run or "").strip()
    if not run:
        raise ValueError("the run name is required")
    with task_store.transaction() as d:
        task = find_task(d, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        auto = dict(task.get("auto_review") or {})
        usage = list(auto.get("usage") or [])
        earlier = next((entry for entry in usage if entry.get("run") == run), None)
        entry = dict(counts, run=run, at=_stamp(), total=sum(counts.values()),
                     model=str(model or "")[:64])
        if earlier is not None:
            usage.remove(earlier)
        auto["tokens"] = max(0, int(auto.get("tokens") or 0)
                             - int((earlier or {}).get("total") or 0)) + entry["total"]
        auto["usage"] = (usage + [entry])[-AUTO_REVIEW_LOG:]
        task["auto_review"] = auto
        task["updated"] = today_iso()
        return dict(auto)


def auto_review_tokens(day: str | None = None) -> int:
    """Tokens used by the automatic review runs recorded on ``day`` (default today)."""
    day = day or date.today().isoformat()
    return sum(int(entry.get("total") or 0) for t in load()["tasks"]
               for entry in (t.get("auto_review") or {}).get("usage") or []
               if str(entry.get("at")).startswith(day))


def withdraw_review_draft(ident: str, draft_id: str) -> dict:
    """Take a registered report off the review; its files stay in the drafts directory.

    For a report that must not count as a review pass (the portal withdraws an
    automatic review that skipped its required checks). A report that was posted
    from, or that feedback refers to, is part of the record and stays.
    """
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        drafts = task.get("review_drafts") or []
        draft = next((d for d in drafts if d["id"] == draft_id), None)
        if draft is None:
            raise ValueError("unknown review draft")
        if draft.get("posts"):
            raise ValueError("a report that was posted from cannot be withdrawn")
        if any(draft_id in (item.get("draft_id"), item.get("applied_draft"))
               for item in task.get("review_feedback") or []):
            raise ValueError("a report with feedback on it cannot be withdrawn")
        drafts.remove(draft)
        task["updated"] = today_iso()
        return dict(draft, task_id=task["id"])


# Feedback the user gives on a review report. It waits on the review until a
# review pass that was shown it registers a new report; the portal starts that
# pass and tells pr-review to fold reusable lessons into its memoir.
REVIEW_FEEDBACK_MAX = 4000
REVIEW_FEEDBACK_KEEP = 40


def pending_review_feedback(task: dict) -> list[dict]:
    """Feedback on the review's reports that no review pass has applied yet, oldest first."""
    return [dict(item) for item in task.get("review_feedback") or []
            if item.get("state") == "pending"]


def add_review_feedback(ident: str, text: str, draft_id: str = "") -> dict:
    """Record feedback on a registered report of an open review (the latest by default)."""
    text = "\n".join(line.rstrip() for line in str(text or "").strip().splitlines())
    if not text:
        raise ValueError("feedback is empty")
    if len(text) > REVIEW_FEEDBACK_MAX:
        raise ValueError(f"feedback is limited to {REVIEW_FEEDBACK_MAX} characters")
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        if task.get("status") in ("done", "cancelled"):
            raise ValueError("the review is closed")
        drafts = sorted(task.get("review_drafts") or [], key=lambda d: d.get("updated_at") or "")
        if not drafts:
            raise ValueError("the review has no report to give feedback on yet")
        if draft_id and all(d["id"] != draft_id for d in drafts):
            raise ValueError("unknown review draft")
        item = {"id": uuid.uuid4().hex, "at": _stamp(), "text": text,
                "draft_id": draft_id or drafts[-1]["id"], "state": "pending"}
        items = task.setdefault("review_feedback", [])
        items.append(item)
        # Applied feedback is history: keep the recent part, never drop what still waits.
        extra = len(items) - REVIEW_FEEDBACK_KEEP
        for old in [i for i in items if i.get("state") != "pending"][:max(extra, 0)]:
            items.remove(old)
        task["updated"] = today_iso()
        return dict(item)


def drop_review_feedback(ident: str, feedback_id: str) -> dict:
    """Withdraw feedback that no review pass has applied yet."""
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        items = task.get("review_feedback") or []
        item = next((i for i in items if i.get("id") == feedback_id), None)
        if item is None:
            raise ValueError("unknown feedback")
        if item.get("state") != "pending":
            raise ValueError("this feedback was already applied")
        items.remove(item)
        task["updated"] = today_iso()
        return dict(item)


def settle_review_feedback(ident: str, feedback_ids: list[str], draft_id: str,
                           lessons: list[str] | None = None) -> list[dict]:
    """Mark feedback as applied by the report ``draft_id``; ``lessons`` is what the pass taught."""
    wanted = set(feedback_ids or [])
    taught = [" ".join(str(lesson).split())[:200] for lesson in lessons or []][:20]
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        if all(d["id"] != draft_id for d in task.get("review_drafts") or []):
            raise ValueError("unknown review draft")
        settled = [item for item in task.get("review_feedback") or []
                   if item.get("id") in wanted and item.get("state") == "pending"]
        for item in settled:
            item.update(state="applied", applied_at=_stamp(), applied_draft=draft_id,
                        lessons=list(taught))
        if settled:
            append_note(task, f"review feedback applied ({len(settled)}): revised report registered"
                        + ("; taught the reviewer: " + "; ".join(taught) if taught
                           else "; no reusable lesson recorded"))
            task["updated"] = today_iso()
        return [dict(item) for item in settled]


# Instructions the user gives for the next review pass (what to focus on,
# guidelines, what to leave out). One text per review: it waits on the review
# (``review_instructions``: ``text``, ``at``) until a pass that was shown it
# registers a report, then stays on that report as ``instructions``.
REVIEW_INSTRUCTIONS_MAX = 4000


def clean_review_instructions(text: str) -> str:
    """``text`` as it is stored ('' for none); ValueError when it is too long."""
    text = "\n".join(line.rstrip() for line in str(text or "").strip().splitlines())
    if len(text) > REVIEW_INSTRUCTIONS_MAX:
        raise ValueError(f"instructions are limited to {REVIEW_INSTRUCTIONS_MAX} characters")
    return text


def pending_review_instructions(task: dict) -> str:
    """The instructions waiting for the review's next pass, '' when there are none."""
    return str((task.get("review_instructions") or {}).get("text") or "")


def set_review_instructions(ident: str, text: str) -> str:
    """Keep ``text`` as the instructions for the next pass of an open review; '' withdraws them."""
    text = clean_review_instructions(text)
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        if text and task.get("status") in ("done", "cancelled"):
            raise ValueError("the review is closed")
        if text == pending_review_instructions(task):
            return text
        if text:
            task["review_instructions"] = {"text": text, "at": _stamp()}
        else:
            task.pop("review_instructions", None)
        task["updated"] = today_iso()
        return text


def settle_review_instructions(ident: str, draft_id: str, text: str) -> dict:
    """Record ``text`` as the instructions the pass behind the report ``draft_id`` was given.

    Instructions still waiting are taken off the review when they are the ones
    the pass was shown; a text written since keeps waiting for the next pass.
    """
    text = clean_review_instructions(text)
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        draft = next((d for d in task.get("review_drafts") or [] if d["id"] == draft_id), None)
        if draft is None:
            raise ValueError("unknown review draft")
        if text:
            draft["instructions"] = text
            if pending_review_instructions(task) == text:
                task.pop("review_instructions", None)
            append_note(task, "review pass followed your instructions: "
                        + " ".join(text.split())[:200])
            task["updated"] = today_iso()
        return dict(draft)


# ---- handled reviews ----
# A review is handled while nothing on it waits for me: every open PR got a
# review I posted from the portal or was put aside by hand (the mark), and
# nothing newer came in since. Derived here; only the mark is stored
# (``handled_mark``: ``state`` handled/open, ``at`` and, when handled, ``prs``:
# PR URL -> the head it was put aside at, '' until a scan sees it).
HANDLED_WAKE_KINDS = ("code", "author")     # which REVIEW_UPDATE_KINDS bring a review back
_HANDLED_WAKE_TEXT = {"author": "the author commented", "others": "others reviewed or commented"}


def _handled_point(t: dict, p: dict) -> dict | None:
    """Since when PR ``p`` needs nothing from me: ``{at, head, how}``, None when it does.

    My review posted from the portal or the mark, whichever is later; neither
    counts when it is not newer than an explicit "needs my attention".
    """
    mark = t.get("handled_mark") or {}
    mine = p.get("my_review") or {}
    points = [{"at": mine.get("at"), "head": mine.get("head_sha") or "", "how": "posted"}]
    if mark.get("state") == "handled" and p.get("pr_url") in (mark.get("prs") or {}):
        points.append({"at": mark.get("at"), "head": mark["prs"][p["pr_url"]] or "",
                       "how": "marked"})
    floor = _when(mark.get("at")) if mark.get("state") == "open" else None
    points = [x for x in points if _when(x["at"]) and not (floor and _when(x["at"]) <= floor)]
    return max(points, key=lambda x: _when(x["at"]), default=None)


def _handled_wake(t: dict, p: dict, point: dict, kinds) -> list[str]:
    """What came in on PR ``p`` after ``point``: a review pass, and the ``kinds`` of updates."""
    at, reasons = _when(point["at"]), []
    written = [_when(d.get("updated_at")) for d in t.get("review_drafts") or []
               if any(h.get("pr_url") == p.get("pr_url") for h in d.get("heads") or [])]
    # ``point`` is kept to the second, a report to the microsecond: compare whole seconds.
    if any(when and when.replace(microsecond=0) > at for when in written):
        reasons.append("a new review pass was written")
    u = p.get("updates") or {}
    if u.get("since") != watch_baseline(t, p)[0]:
        return reasons
    looked = _when(u.get("checked_at"))
    if ("code" in kinds and point["head"] and u.get("head") and u["head"] != point["head"]
            and looked and looked > at):
        reasons.append("new commits")
    seen = {"author": u.get("author"), "others": u.get("reviews") or u.get("comments")}
    for kind, text in _HANDLED_WAKE_TEXT.items():
        # Records written before the per-kind times existed only have ``latest``.
        latest = u[f"{kind}_latest"] if f"{kind}_latest" in u else (u.get("latest") or "")
        if kind in kinds and seen[kind] and _when(latest) and _when(latest) > at:
            reasons.append(text)
    return reasons


def review_handled(task: dict, wake=HANDLED_WAKE_KINDS) -> dict:
    """Whether an open review needs nothing from me right now.

    ``{handled, how, at, back}``: ``how`` is ``posted`` (my review is on every
    open PR) or ``marked`` (put aside by hand), ``at`` the latest of those
    moments, ``back`` what came in since, one line per PR. A review with
    ``back`` lines was handled and needs me again; ``wake`` names the
    REVIEW_UPDATE_KINDS that count for it. Known as of the last scan.
    """
    out = {"handled": False, "how": "", "at": "", "back": []}
    open_prs = [p for p in pr_entries(task) if not pr_resolved(p)]
    if task.get("status") in ("done", "cancelled") or not open_prs:
        return out
    marked = (task.get("handled_mark") or {}).get("state") == "handled"
    points, back = [], []
    for p in open_prs:
        label = f"{p.get('repo') or '?'}#{p.get('pr_number')}"
        point = _handled_point(task, p)
        if point is None:
            if marked:
                back.append(f"{label}: added since the review was marked handled")
            continue
        points.append(point)
        back += [f"{label}: {reason}" for reason in _handled_wake(task, p, point, wake)]
    if points:
        out.update(how="marked" if any(x["how"] == "marked" for x in points) else "posted",
                   at=max(points, key=lambda x: _when(x["at"]))["at"])
    out.update(handled=len(points) == len(open_prs) and not back, back=back)
    return out


def set_review_handled(ident: str, handled: bool) -> dict:
    """Put an open review aside as handled by hand, or say it needs me after all.

    The mark keeps the head of every open PR as last seen on GitHub, so that
    only what comes in afterwards brings the review back (``review_handled``).
    Never changes the review status.
    """
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        if task.get("status") in ("done", "cancelled"):
            raise ValueError("the review is closed")
        open_prs = [p for p in pr_entries(task) if p.get("pr_url") and not pr_resolved(p)]
        if not open_prs:
            raise ValueError("the review has no open PR")
        if handled:
            reviewed = (task.get("auto_review") or {}).get("heads") or {}
            heads = {}
            for p in open_prs:
                since, head = watch_baseline(task, p)
                u = p.get("updates") or {}
                heads[p["pr_url"]] = ((u.get("head") if since and u.get("since") == since else "")
                                      or head or reviewed.get(p["pr_url"]) or "")
            task["handled_mark"] = {"state": "handled", "at": now, "prs": heads}
            append_note(task, "review marked handled by hand")
        else:
            task["handled_mark"] = {"state": "open", "at": now}
            append_note(task, "review brought back: it needs my attention")
        task["updated"] = today_iso()
        return review_handled(task)


# ---- review passes ----
# Every registered report of a review is one pass over the feature: the first
# review, a re-review (new commits, or what was said on the PRs since) or a
# revision of the report with the user's feedback. Derived here, never stored;
# only the reason the pass was started for is kept on the report.
REVIEW_PASS_REASON_MAX = 200


def note_review_pass(ident: str, draft_id: str, reason: str) -> dict:
    """Keep why the pass behind the report ``draft_id`` was started (a short phrase)."""
    reason = " ".join(str(reason or "").split())[:REVIEW_PASS_REASON_MAX]
    with task_store.transaction() as data:
        task = find_task(data, ident)
        if task is None or task.get("category") != "code-review":
            raise LookupError(f"{ident} is not a review task")
        draft = next((d for d in task.get("review_drafts") or [] if d["id"] == draft_id), None)
        if draft is None:
            raise ValueError("unknown review draft")
        if reason:
            draft["reason"] = reason
        else:
            draft.pop("reason", None)
        return dict(draft)


def review_passes(task: dict) -> list[dict]:
    """The passes of a review, oldest first: one per registered report.

    Each is ``{id, n, of, kind, why, moved, feedback}``: ``kind`` is ``review``
    (the first), ``re-review`` or ``revision`` (the same heads, revised with the
    user's feedback); ``moved`` names the PRs whose head differs from the one
    last reviewed; ``feedback`` counts the feedback notes the pass applied.
    ``why`` also says when the pass was given the user's instructions (their
    text is ``instructions`` on the report).
    """
    drafts = sorted(task.get("review_drafts") or [], key=lambda d: d.get("created_at") or "")
    applied: dict[str, int] = {}
    for item in task.get("review_feedback") or []:
        if item.get("state") == "applied":
            applied[item.get("applied_draft")] = applied.get(item.get("applied_draft"), 0) + 1
    passes, reviewed = [], {}
    for n, draft in enumerate(drafts, 1):
        heads = {h.get("pr_url"): h for h in draft.get("heads") or []}
        moved = [f"{h.get('repo') or '?'}#{h.get('pr_number')}" for url, h in heads.items()
                 if n > 1 and reviewed.get(url) != h.get("head_sha")]
        notes = applied.get(draft["id"], 0)
        told = ["your instructions"] if draft.get("instructions") else []
        if n == 1:
            kind, why = "review", "; ".join(["first review"] + told)
        else:
            kind = "revision" if notes and not moved else "re-review"
            parts = ([f"new commits in {', '.join(moved)}"] if moved else []) \
                + (["your feedback"] if notes else []) + told \
                + ([draft["reason"]] if draft.get("reason") else [])
            why = "; ".join(parts) or "no new commits"
        passes.append({"id": draft["id"], "n": n, "of": len(drafts), "kind": kind, "why": why,
                       "moved": moved, "feedback": notes})
        reviewed.update({url: h.get("head_sha") for url, h in heads.items()})
    return passes


def cmd_scan_reviews(args: argparse.Namespace) -> int:
    """Discover open PRs that request the user's review and emit a candidate list.

    Mechanical only: queries GitHub, filters noise, dedups against the store,
    and groups by Jira key. The caller drives the checkbox selection
    and calls add-review on the chosen entries.
    """
    me = gh_me()
    cmd = ["gh", "search", "prs", "--review-requested=@me", "--state=open",
           "--json", "repository,number,title,author,url", "--limit", str(args.limit)]
    out = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if out.returncode != 0:
        print(f"[tm] gh search failed: {out.stderr.strip()}", file=sys.stderr)
        return 1
    try:
        raw = json.loads(out.stdout or "[]")
    except json.JSONDecodeError as e:
        print(f"[tm] could not parse gh output: {e}", file=sys.stderr)
        return 1

    # Scope: hsi (default) < fw < all. --all wins, then --fw, else hsi.
    if args.all:
        scope, allow = "all", None
    elif args.fw:
        scope, allow = "fw", load_repo_allowlist(FW_REPOS_FILE)
    else:
        scope, allow = "hsi", load_repo_allowlist(HSI_REPOS_FILE)
    if allow is not None and not allow:
        afile = FW_REPOS_FILE if scope == "fw" else HSI_REPOS_FILE
        print(f"[tm] {scope} allowlist empty/missing; pass --all to scan every repo "
              f"or populate {afile}", file=sys.stderr)
        return 1

    d = load()
    tracked = tracked_pr_index(d)

    candidates = []
    for pr in raw:
        repo_full = (pr.get("repository") or {}).get("nameWithOwner") or ""
        repo_name = (pr.get("repository") or {}).get("name") or ""
        owner = repo_full.split("/")[0] if "/" in repo_full else None
        author = (pr.get("author") or {}).get("login")
        title = pr.get("title")
        num = pr.get("number")
        jira = jira_key_from_title(title)

        # Filters
        if me and author == me:
            continue
        if repo_name in SCAN_EXCLUDE_REPOS:
            continue
        if jira and jira.split("-")[0] in SCAN_EXCLUDE_JIRA_PREFIXES:
            continue
        if allow is not None and repo_full not in allow:
            continue

        candidates.append({
            "owner": owner,
            "repo": repo_name,
            "pr_number": num,
            "url": pr.get("url"),
            "title": title,
            "author": author,
            "jira": jira,
            "tracked": tracked.get((owner, repo_name, num)),
        })

    # Group by Jira key (None keys stay standalone)
    groups: dict[str, list[dict]] = {}
    for c in candidates:
        key = c["jira"] or f"__solo__{c['repo']}#{c['pr_number']}"
        groups.setdefault(key, []).append(c)
    for c in candidates:
        gkey = c["jira"] or ""
        c["group"] = gkey if (gkey and len(groups.get(gkey, [])) > 1) else None

    if args.json:
        print(json.dumps({"me": me, "mode": scope,
                          "candidates": candidates}, indent=2))
        return 0

    # Human table
    mode = {"all": "all repos", "fw": "fw repos", "hsi": "HSI repos"}[scope]
    new_n = sum(1 for c in candidates if not c["tracked"])
    print(f"# scan-reviews ({mode}) — {len(candidates)} requesting review, "
          f"{new_n} new")
    for c in candidates:
        mark = f"[tracked {c['tracked']}]" if c["tracked"] else "[new]"
        grp = f" {{{c['group']}}}" if c["group"] else ""
        print(f"  {mark} {c['repo']}#{c['pr_number']} by {c['author']}{grp}")
        print(f"        {c['title']}")
        print(f"        {c['url']}")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: blocked-scan (check whether the ball has come back on my blocked reviews)
# ----------------------------------------------------------------------------

# Heuristic markers in author replies to a review comment.
_PUSHBACK_MARKERS = (
    "won't fix", "wont fix", "wontfix", "by design", "as-is", " as is",
    "intentional", "not applicable", "disagree", "next step", "future work",
    "out of scope",
)
_ADDRESSED_MARKERS = (
    "done", "fixed", "addressed", "applied", "updated", "resolved",
)


def _reply_pushback(body: str) -> bool:
    b = body.lower()
    return any(m in b for m in _PUSHBACK_MARKERS)


def _reply_addressed(body: str) -> bool:
    b = body.lower().strip()
    # Short "done"/"fixed" tokens are the strongest signal.
    if b in {"done", "done.", "fixed", "fixed."}:
        return True
    return any(m in b.split() for m in _ADDRESSED_MARKERS)


def _classify_pr(state: str, merged: bool, new_commits: int, threads_replied: int) -> str:
    if merged:
        return "merged"
    if state and state.upper() == "CLOSED":
        return "closed"
    if new_commits > 0:
        return "needs_re_review"
    if threads_replied > 0:
        return "replies_only"
    return "no_activity"


def _scan_one_pr(me: str, owner: str, repo: str, num: int, submitted_at: str) -> dict:
    """Return the compact per-PR summary used by blocked-scan."""
    result: dict[str, Any] = {
        "repo": repo, "pr": num,
        "url": f"https://github.com/{owner}/{repo}/pull/{num}",
        "submitted_at": submitted_at,
        "state": None, "mergeable": None, "head": None,
        "new_commits": 0, "recent_commits": [],
        "my_threads": 0, "threads_with_reply": 0, "replies": [],
        "threads_checked": False, "thread_check_reason": None,
        "classification": "unknown", "transitioned": None,
    }
    kind, reason, verified_head = rtl_pr_guard.classify_pr(owner, repo, num)
    try:
        pr = rtl_pr_guard.activity_state(
            owner, repo, num, include_headline=kind == "software",
            expected_head=verified_head if kind == "software" else None,
        )
    except Exception as e:
        result["error"] = str(e)
        return result
    result["state"] = pr.get("state")
    result["mergeable"] = pr.get("mergeable")
    result["head"] = (pr.get("headRefOid") or "")[:8]
    merged = bool(pr.get("mergedAt"))
    commits = pr.get("commits") or []
    new = [c for c in commits if (c.get("committedDate") or "")[:10] > (submitted_at or "")]
    result["new_commits"] = len(new)
    result["recent_commits"] = [
        {"date": (c.get("committedDate") or "")[:10],
         "sha": (c.get("oid") or "")[:8],
         "msg": (c.get("messageHeadline") or "")[:80]}
        for c in commits[-3:]
    ]

    threads = None
    if kind == "software":
        try:
            threads = rtl_pr_guard.review_threads(owner, repo, num, verified_head)
        except rtl_pr_guard.MetadataError as exc:
            result["thread_check_reason"] = str(exc)
    else:
        result["thread_check_reason"] = f"{kind}: {reason}; VM-hosted RTL agent required"
    if threads is not None:
        result["threads_checked"] = True
        for thread in threads:
            msgs = sorted(thread["comments"], key=lambda m: m.get("createdAt") or "")
            if not msgs:
                continue
            head = msgs[0]
            if (head.get("author") or {}).get("login") != me:
                continue
            result["my_threads"] += 1
            later = [m for m in msgs[1:]
                     if (m.get("author") or {}).get("login") != me]
            if later:
                result["threads_with_reply"] += 1
                last = later[-1]
                body = (last.get("body") or "").replace("\r", " ").replace("\n", " ")
                head_body = (head.get("body") or "").replace("\r", " ").replace("\n", " ")
                result["replies"].append({
                    "path": thread.get("path"),
                    "line": thread.get("line") or thread.get("originalLine"),
                    "by": (last.get("author") or {}).get("login"),
                    "date": (last.get("createdAt") or "")[:10],
                    "snippet": body[:140],
                    "my_snippet": head_body[:100],
                    "pushback": _reply_pushback(body),
                    "addressed": _reply_addressed(body),
                })

    result["classification"] = _classify_pr(
        result["state"] or "", merged, result["new_commits"], result["threads_with_reply"])
    if not result["threads_checked"] and result["classification"] == "no_activity":
        result["classification"] = "threads_unchecked"
    return result


def cmd_blocked_scan(args: argparse.Namespace) -> int:
    """For every blocked code-review task, check GitHub for author activity.

    Compact output (~1–3 KB) for a caller to consume instead of
    fetching PRs one-by-one. Optional --update auto-transitions PRs with new
    commits since submission to `waiting-for-re-review`.
    """
    d = load()
    me = gh_me()
    if not me:
        print("[tm] could not determine gh login (gh auth status?)", file=sys.stderr)
        return 1
    tasks = [t for t in d["tasks"]
             if t.get("category") == "code-review" and t.get("status") == "blocked"]
    report: list[dict] = []
    for t in tasks:
        entry = {
            "id": t["id"],
            "title": t.get("title", ""),
            "blocked_days": days_since(t.get("updated") or t.get("created") or today_iso()),
            "prs": [],
        }
        for p in pr_entries(t):
            if pr_resolved(p):
                continue
            summary = _scan_one_pr(
                me, p.get("owner", ""), p.get("repo", ""),
                int(p.get("pr_number") or 0), p.get("submitted_at") or "",
            )
            entry["prs"].append(summary)
        report.append(entry)

    # Apply --update transitions (per-PR to avoid touching quiet PRs on multi-PR tasks)
    if args.update:
        d = load()  # reload for a clean write path
        transitioned: list[tuple[str, str, int]] = []
        for entry in report:
            t = find_task(d, entry["id"])
            if not t:
                continue
            for pr_sum in entry["prs"]:
                if pr_sum["classification"] == "closed":
                    for p in list(pr_entries(t)):
                        if p.get("repo") == pr_sum["repo"] and p.get("pr_number") == pr_sum["pr"]:
                            remove_pr_entry(t, p)
                            pr_sum["transitioned"] = "removed (closed)"
                            append_note(t, f"blocked-scan: {p['repo']}#{p['pr_number']} "
                                           "closed without merge — removed")
                    continue
                if pr_sum["classification"] != "needs_re_review":
                    continue
                for p in pr_entries(t):
                    if p.get("repo") == pr_sum["repo"] and p.get("pr_number") == pr_sum["pr"]:
                        p["review_status"] = "waiting-for-re-review"
                        pr_sum["transitioned"] = "waiting-for-re-review"
                        transitioned.append((t["id"], pr_sum["repo"], pr_sum["pr"]))
            if cancel_if_all_prs_closed(t, "blocked-scan"):
                entry["cancelled"] = True
                continue
            # Derive task status: consolidate all PRs; a bounced-back PR
            # (waiting-for-re-review) moves the ball back to the reviewer.
            prs = pr_entries(t)
            if t.get("status") == "blocked":
                consolidated = consolidate_review_status(prs)
                target = REVIEW_CONSOLIDATED_TO_TASK[consolidated]
                if target != "blocked":
                    t["status"] = target
                    t["updated"] = today_iso()
                    append_note(t, f"blocked-scan: bounced back → {consolidated}")
                    if target == "done":
                        t["completed"] = today_iso()
                        release_task_slot(t)
        save(d)

    if args.json:
        print(json.dumps({"generated_at": now_stamp(), "me": me, "tasks": report}, indent=2))
        return 0

    # Markdown (compact)
    buckets = {"needs_re_review": [], "replies_only": [],
               "no_activity": [], "merged": [], "closed": []}
    for entry in report:
        for pr_sum in entry["prs"]:
            buckets.setdefault(pr_sum["classification"], []).append((entry, pr_sum))

    print(f"# blocked-scan — {today_iso()} ({len(report)} blocked task(s), "
          f"{sum(len(e['prs']) for e in report)} PR(s))")

    def _emit(header: str, items: list[tuple[dict, dict]], icon: str,
              show_replies: bool = True) -> None:
        if not items:
            return
        print(f"\n## {icon} {header} ({len(items)})")
        for entry, pr_sum in items:
            tag = ""
            if pr_sum.get("transitioned"):
                tag = f"  → **{pr_sum['transitioned']}**"
            mergeable = pr_sum.get("mergeable")
            m = f" [{mergeable}]" if mergeable and mergeable != "MERGEABLE" else ""
            print(f"- **{entry['id']}** {pr_sum['repo']}#{pr_sum['pr']} "
                  f"(blocked {entry['blocked_days']}d, "
                  f"+{pr_sum['new_commits']} commits since {pr_sum['submitted_at']}, "
                  f"HEAD {pr_sum['head']}){m}{tag}")
            if not pr_sum.get("threads_checked"):
                print(f"    threads not checked: {pr_sum.get('thread_check_reason') or pr_sum.get('error') or 'unknown'}")
            if show_replies and pr_sum["replies"]:
                addr = sum(1 for r in pr_sum["replies"] if r.get("addressed"))
                push = sum(1 for r in pr_sum["replies"] if r.get("pushback"))
                print(f"    threads: {pr_sum['threads_with_reply']}/{pr_sum['my_threads']} "
                      f"replied — {addr} addressed, {push} pushback")
                for r in pr_sum["replies"][:5]:
                    flag = " ⚠pushback" if r.get("pushback") else \
                           (" ✅addressed" if r.get("addressed") else "")
                    line = r.get("line") or "?"
                    print(f"    - `{r['path']}:{line}` by {r['by']} "
                          f"{r['date']}{flag}: {r['snippet']}")

    _emit("Auto-transition candidates (new commits)", buckets["needs_re_review"], "⚠️")
    _emit("Replies only — needs your call", buckets["replies_only"], "💬")
    _emit("No activity", buckets["no_activity"], "✅", show_replies=False)
    _emit("Thread activity unknown", buckets.get("threads_unchecked", []), "❔", show_replies=False)
    _emit("Unable to assess", buckets.get("unknown", []), "❔", show_replies=False)
    _emit("Merged", buckets["merged"], "🔀", show_replies=False)
    _emit("Closed", buckets["closed"], "❌", show_replies=False)
    cancelled_ids = [e["id"] for e in report if e.get("cancelled")]
    if cancelled_ids:
        print(f"\nall PRs closed → cancelled: {', '.join(cancelled_ids)}")
    return 0


# ----------------------------------------------------------------------------
# Subcommand: re-review
# ----------------------------------------------------------------------------

def cmd_re_review(args: argparse.Namespace) -> int:
    """Given one or more PR URLs:
    - Find existing review task(s) that own those PRs.
    - Add any untracked PRs to the matching task (fetching details from GitHub).
    - Transition each affected task to waiting-for-re-review.
    Reports an error for any URL whose task cannot be identified.
    """
    if not args.urls:
        print("[tm] re-review needs at least one PR URL", file=sys.stderr)
        return 2

    d = load()

    # Build lookup: (owner, repo, pr_number) → task
    pr_to_task: dict[tuple, dict] = {}
    for t in d["tasks"]:
        if t.get("category") != "code-review":
            continue
        for p in pr_entries(t):
            key = (p["owner"].lower(), p["repo"].lower(), int(p["pr_number"]))
            pr_to_task[key] = t

    # Classify each input URL
    task_to_new_urls: dict[str, list[str]] = {}   # task_id → new PR URLs to add
    task_objs: dict[str, dict] = {}
    unmatched: list[str] = []

    for url in args.urls:
        try:
            owner, repo, num = parse_pr_url(url)
        except ValueError as e:
            print(f"[tm] {e}", file=sys.stderr)
            return 2

        key = (owner.lower(), repo.lower(), num)
        task = pr_to_task.get(key)

        if task:
            # Already tracked — just flag the task
            task_objs[task["id"]] = task
            task_to_new_urls.setdefault(task["id"], [])
        else:
            # Not tracked — try to infer which task it belongs to by repo+owner
            candidates = [
                t for t in d["tasks"]
                if t.get("category") == "code-review"
                and t.get("status") not in ("done", "cancelled")
                and any(
                    p["owner"].lower() == owner.lower() or p["repo"].lower() == repo.lower()
                    for p in pr_entries(t)
                )
            ]
            # Prefer a task that shares the same author (fetch quick author info)
            if len(candidates) == 1:
                task = candidates[0]
                task_objs[task["id"]] = task
                task_to_new_urls.setdefault(task["id"], []).append(url)
            elif len(candidates) > 1:
                # Narrow by JIRA key in PR title if possible
                try:
                    info = fetch_pr_details(url)
                    jira_key = jira_key_from_title(info.get("title"))
                except Exception:
                    jira_key = None
                matched = (
                    [c for c in candidates if c.get("jira") == jira_key]
                    if jira_key else []
                )
                if len(matched) == 1:
                    task = matched[0]
                    task_objs[task["id"]] = task
                    task_to_new_urls.setdefault(task["id"], []).append(url)
                else:
                    ids = ", ".join(c["id"] for c in candidates)
                    print(f"[tm] {owner}/{repo}#{num}: ambiguous — matches tasks {ids}; "
                          f"add manually with 'add-review' or specify task ID",
                          file=sys.stderr)
                    unmatched.append(url)
            else:
                print(f"[tm] {owner}/{repo}#{num}: not found in any review task — "
                      f"use 'add-review' to create a new task", file=sys.stderr)
                unmatched.append(url)

    if unmatched and not task_objs:
        return 1

    rc = 0
    for tid, task in task_objs.items():
        prs = pr_entries(task)

        # Add any new PRs
        new_urls = task_to_new_urls.get(tid, [])
        for url in new_urls:
            try:
                info = fetch_pr_details(url)
            except Exception as e:
                print(f"[tm] failed to fetch {url}: {e}", file=sys.stderr)
                rc = 1
                continue
            entry = {
                "pr_url": url,
                "owner": info["owner"],
                "repo": info["repo"],
                "pr_number": info["pr_number"],
                "author": info["author"],
                "branch": info["branch"],
                "files_changed": info["files_changed"],
                "additions": info["additions"],
                "deletions": info["deletions"],
                "review_status": "waiting-for-re-review",
                "submitted_at": None,
                "merged": info.get("merged", False),
            }
            if "reviews" not in task:
                task["reviews"] = prs if prs else []
            task["reviews"].append(entry)
            append_note(task, f"re-review: added {info['repo']}#{info['pr_number']}")
            print(f"  added {info['repo']}#{info['pr_number']} "
                  f"({info['files_changed']} files +{info['additions']}/-{info['deletions']})")

        # Transition all PR entries to waiting-for-re-review
        for p in pr_entries(task):
            p["review_status"] = "waiting-for-re-review"
        task["status"] = "todo"
        release_task_slot(task)
        task["updated"] = today_iso()
        append_note(task, "re-review: waiting-for-re-review on all PRs")
        print(f"{tid} status=todo review_status=waiting-for-re-review "
              f"({len(pr_entries(task))} PR(s))")

    save(d)
    return rc

# ----------------------------------------------------------------------------
# Subcommand: dashboard / serve — the portal runtime lives in
# team-portal/portal.py; these are lazy delegates (legacy CLI).
# ----------------------------------------------------------------------------

def apply_task_edit(ident: str, payload: dict) -> tuple[bool, str]:
    """Apply a constrained set of edits to a task, enforcing store rules.

    Allowed keys: status, priority, category, complexity, cost_hours,
    workspace, review_status, add_note. ``review_status`` applies to every PR
    of a code-review task and re-derives the task status. Returns (ok, message).
    """
    d = load()
    t = find_task(d, ident)
    if not t:
        return False, f"task not found: {ident}"
    if (payload.get("expected_revision") is not None
            and payload["expected_revision"] != task_revision(t)):
        return False, "Task revision conflict; reload before saving"

    changes: list[str] = []

    if "status" in payload:
        new = payload["status"]
        if new not in STATUSES:
            return False, f"invalid status: {new}"
        if new != t["status"]:
            old = t["status"]
            t["status"] = new
            if new == "done":
                t["completed"] = today_iso()
                release_task_slot(t)
            elif new == "cancelled":
                release_task_slot(t)
            changes.append(f"status {old} → {new}")

    if "priority" in payload:
        new = payload["priority"]
        if new not in PRIORITIES:
            return False, f"invalid priority: {new}"
        if new != t.get("priority"):
            changes.append(f"priority {t.get('priority')} → {new}")
            t["priority"] = new

    if "category" in payload:
        new = payload["category"]
        if new not in CATEGORIES:
            return False, f"invalid category: {new}"
        if new == "code-review" and t.get("category") != "code-review":
            return False, "cannot convert a task to code-review via the dashboard"
        if t.get("category") == "code-review" and new != "code-review":
            return False, "cannot drop code-review category (would orphan reviews[])"
        if new != t.get("category"):
            changes.append(f"category {t.get('category')} → {new}")
            t["category"] = new

    if "complexity" in payload:
        new = payload["complexity"] or None
        if new is not None and new not in COMPLEXITIES:
            return False, f"invalid complexity: {new}"
        if new != t.get("complexity"):
            changes.append(f"complexity {t.get('complexity')} → {new}")
            t["complexity"] = new

    if "cost_hours" in payload:
        try:
            new = float(payload["cost_hours"])
        except (TypeError, ValueError):
            return False, "cost_hours must be a number"
        if new != t.get("cost_hours"):
            changes.append(f"cost {t.get('cost_hours')} → {new}")
            t["cost_hours"] = new

    if "workspace" in payload:
        ws = (payload["workspace"] or "").strip()
        cur_slot = task_slot(t["id"])
        if ws == "":
            if cur_slot:
                changes.append(f"workspace {cur_slot} → (cleared)")
                release_task_slot(t)
        else:
            root = wm.normalize_slot(ws)
            if root != cur_slot:
                ok, msg, _ = wm.occupy_task(root, t["id"], detail=ws, force=False)
                if not ok:
                    return False, msg
                if t["status"] == "todo":
                    t["status"] = "in-progress"
                changes.append(f"workspace → {root}")

    if "review_status" in payload:
        new = payload["review_status"]
        if new not in REVIEW_STATUSES:
            return False, f"invalid review status: {new}"
        if t.get("category") != "code-review":
            return False, "review_status only applies to code-review tasks"
        prs = pr_entries(t)
        if not prs:
            return False, "task has no PR entries"
        # Apply to all PRs (mirrors `review-update` without --pr).
        for p in prs:
            p["review_status"] = new
            if new == "merged":
                p["merged"] = True
            if new in ("commented", "changes-requested", "approved"):
                p["submitted_at"] = today_iso()
        # Derive the task status from the consolidated review status of all PRs.
        old_task_status = t.get("status")
        consolidated = settle_review_task(t)
        if t["status"] != old_task_status:
            changes.append(f"status {old_task_status} → {t['status']}")
        changes.append(f"review-status → {new} (overall: {consolidated})")

    note = (payload.get("add_note") or "").strip()
    if note:
        append_note(t, note)

    if not changes and not note:
        return False, "no changes"

    t["updated"] = today_iso()
    if changes:
        append_note(t, "dashboard: " + "; ".join(changes))
    save(d)
    return True, "; ".join(changes) if changes else "note added"



def _portal():
    if __name__ == "__main__":
        sys.modules.setdefault("tm", sys.modules["__main__"])
    pdir = str(Path(__file__).resolve().parents[2] / "team-portal")
    if pdir not in sys.path:
        sys.path.insert(0, pdir)
    import portal
    return portal


def cmd_dashboard(args) -> int:
    return _portal().cmd_dashboard(args)


def cmd_serve(args) -> int:
    return _portal().cmd_serve(args)



# ----------------------------------------------------------------------------
# Argparse wiring
# ----------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="tm", description="task-manager CLI")
    sub = p.add_subparsers(dest="cmd", required=True)

    # add
    a = sub.add_parser("add", help="add a non-review task")
    a.add_argument("title")
    a.add_argument("-d", "--description", default="")
    a.add_argument("-c", "--category", choices=sorted(CATEGORIES - {"code-review"}))
    a.add_argument("-p", "--priority", choices=PRIORITIES)
    a.add_argument("--complexity", choices=COMPLEXITIES)
    a.add_argument("--cost", type=float)
    a.add_argument("--context", default="")
    a.add_argument("--jira")
    a.add_argument("--workspace", help="explicit workspace name")
    a.add_argument("--no-workspace", action="store_true",
                   help="disable auto workspace detection")
    a.add_argument("--backlog", action="store_true",
                   help="force backlog status (someday/maybe)")
    a.add_argument("--cwd", help="override cwd for workspace detection")
    a.set_defaults(func=cmd_add)

    # add-review
    a = sub.add_parser("add-review", help="add a code-review task from one or more PR URLs")
    a.add_argument("urls", nargs="+")
    a.add_argument("-t", "--title")
    a.add_argument("-d", "--description")
    a.add_argument("-p", "--priority", choices=PRIORITIES)
    a.add_argument("--complexity", choices=COMPLEXITIES)
    a.add_argument("--cost", type=float)
    a.add_argument("--context")
    a.add_argument("--jira")
    a.set_defaults(func=cmd_add_review)

    a = sub.add_parser("review-draft",
                       help="attach one private Markdown review report to a review task")
    a.add_argument("id")
    a.add_argument("--file", required=True)
    a.add_argument("--head", action="append", metavar="PR_URL=SHA",
                   help="a PR covered by this report and its reviewed head; repeat per PR")
    a.add_argument("--pr-url", help="legacy single-PR form; use with --head-sha")
    a.add_argument("--head-sha", help="legacy single-PR form; use with --pr-url")
    a.set_defaults(func=cmd_review_draft)

    a = sub.add_parser("review-handled",
                       help="mark an open review handled by hand until something new comes in")
    a.add_argument("id")
    a.add_argument("--clear", action="store_true", help="it needs my attention after all")
    a.set_defaults(func=cmd_review_handled)

    a = sub.add_parser("review-draft-combine",
                       help="build one task report from the latest legacy per-PR drafts")
    a.add_argument("id")
    a.set_defaults(func=cmd_review_draft_combine)

    # list
    a = sub.add_parser("list", help="list tasks")
    a.add_argument("--status", choices=sorted(STATUSES))
    a.add_argument("--category", choices=sorted(CATEGORIES))
    a.add_argument("--priority", choices=PRIORITIES)
    a.add_argument("--json", action="store_true")
    a.set_defaults(func=cmd_list)

    # list-reviews
    a = sub.add_parser("list-reviews", help="list active review tasks")
    a.set_defaults(func=cmd_list_reviews)

    # dashboard
    a = sub.add_parser("dashboard", help="generate a self-contained HTML dashboard of all tasks")
    a.add_argument("-o", "--output", help="output path (default ~/.copilot-private/team-portal/state/dashboard.html)")
    a.set_defaults(func=cmd_dashboard)

    # serve
    a = sub.add_parser("serve", help="serve an editable dashboard on 127.0.0.1")
    a.add_argument("--port", type=int, default=8787)
    a.add_argument("--stop", action="store_true", help="stop a running server and exit")
    a.add_argument("--status", action="store_true", help="report whether a server is running and exit")
    a.set_defaults(func=cmd_serve)

    # update / done / block / cancel
    a = sub.add_parser("update", help="set task status")
    a.add_argument("id")
    a.add_argument("status", choices=sorted(STATUSES))
    a.add_argument("-n", "--note")
    a.set_defaults(func=cmd_update)

    for name, st in [("done", "done"), ("block", "blocked"), ("cancel", "cancelled")]:
        a = sub.add_parser(name, help=f"mark task {st}")
        a.add_argument("id")
        a.add_argument("-n", "--note")
        if name == "done":
            a.set_defaults(func=cmd_done)
        elif name == "block":
            a.set_defaults(func=cmd_block)
        else:
            a.set_defaults(func=cmd_cancel)

    # assign
    a = sub.add_parser("assign", help="assign a task to a workspace")
    a.add_argument("id")
    a.add_argument("workspace")
    a.add_argument("--force", action="store_true",
                   help="legacy flag; held slots must still be freed first")
    a.set_defaults(func=cmd_assign)

    # release
    a = sub.add_parser("release", help="free a task's workspace without changing status")
    a.add_argument("id")
    a.add_argument("-n", "--note")
    a.set_defaults(func=cmd_release)

    # workspaces
    a = sub.add_parser("workspaces", help="show workspace occupancy")
    a.add_argument("--project", default=DEFAULT_PROJECT)
    a.set_defaults(func=cmd_workspaces)

    # edit
    a = sub.add_parser("edit", help="edit a task's title and/or description")
    a.add_argument("id")
    a.add_argument("--title")
    a.add_argument("-d", "--description")
    a.set_defaults(func=cmd_edit)

    # remove
    a = sub.add_parser("remove", help="permanently remove a task (prefer cancel)")
    a.add_argument("id")
    a.add_argument("--yes", action="store_true")
    a.set_defaults(func=cmd_remove)

    # review-update
    a = sub.add_parser("review-update", help="manual review status update")
    a.add_argument("id")
    a.add_argument("status", choices=sorted(REVIEW_STATUSES))
    a.add_argument("--pr", type=int, help="apply only to this PR number")
    a.set_defaults(func=cmd_review_update)

    # review-check
    a = sub.add_parser("review-check", help="poll GitHub for merges; mark fully-merged tasks done")
    a.set_defaults(func=cmd_review_check)

    # review-msg
    a = sub.add_parser("review-msg", help="print a review-request message for a task")
    a.add_argument("id")
    a.set_defaults(func=cmd_review_msg)

    # scan-reviews
    a = sub.add_parser(
        "scan-reviews",
        help="discover open PRs requesting your review (HSI repos by default)",
    )
    a.add_argument("--fw", action="store_true",
                   help="scan the broader FW team repo allowlist instead of HSI only")
    a.add_argument("--all", action="store_true",
                   help="scan every repo, not just an allowlist")
    a.add_argument("--limit", type=int, default=100,
                   help="max PRs to fetch from GitHub (default 100)")
    a.add_argument("--json", action="store_true", help="emit JSON for the skill to consume")
    a.set_defaults(func=cmd_scan_reviews)

    # re-review
    a = sub.add_parser(
        "re-review",
        help="mark PRs for re-review: find their task, add any new PRs, set waiting-for-re-review",
    )
    a.add_argument("urls", nargs="+", metavar="PR_URL")
    a.set_defaults(func=cmd_re_review)

    # blocked-scan
    a = sub.add_parser(
        "blocked-scan",
        help="check every blocked review task for author activity (new commits / thread replies)",
    )
    a.add_argument("--update", action="store_true",
                   help="auto-transition PRs with new commits to waiting-for-re-review")
    a.add_argument("--json", action="store_true",
                   help="emit the compact JSON report instead of markdown")
    a.set_defaults(func=cmd_blocked_scan)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
