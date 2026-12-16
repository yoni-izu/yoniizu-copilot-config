#!/usr/bin/env python3
"""Gated fetch of a pull request's inline review threads.

The PR is classified from source-free metadata first. Thread text is returned
only for a PR classified as software whose every thread sits on a non-HDL
path; diff hunks are never requested. Anything else is reported as unchecked,
so the caller can route it to Neo instead of reading it locally.

    review_threads.py https://github.com/OWNER/REPO/pull/N
    review_threads.py OWNER/REPO#N --json

Exit status: 0 threads checked, 3 threads not checked, 2 usage error.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "rtl-vm-policy"))
import rtl_pr_guard  # noqa: E402

EXIT_UNCHECKED = 3
_PR_URL = re.compile(r"^https://github\.com/([\w.-]+)/([\w.-]+)/pull/(\d+)(?:[/?#].*)?$")
_PR_REF = re.compile(r"^([\w.-]+)/([\w.-]+)#(\d+)$")


def parse_pr(ref: str) -> tuple[str, str, int]:
    """Return (owner, repo, number) for a PR URL or an OWNER/REPO#N reference."""
    match = _PR_URL.match(ref.strip()) or _PR_REF.match(ref.strip())
    if not match:
        raise ValueError(f"not a PR URL or OWNER/REPO#N reference: {ref!r}")
    return match.group(1), match.group(2), int(match.group(3))


def _thread(node: dict) -> dict:
    comments = []
    for comment in node.get("comments") or []:
        comments.append({
            "author": (comment.get("author") or {}).get("login"),
            "created_at": comment.get("createdAt"),
            "body": comment.get("body") or "",
        })
    line = node.get("line")
    return {
        "id": node.get("id"),
        "path": node.get("path"),
        "line": line if line is not None else node.get("originalLine"),
        "resolved": bool(node.get("isResolved")),
        "outdated": bool(node.get("isOutdated")),
        "resolved_by": (node.get("resolvedBy") or {}).get("login"),
        "comments": comments,
    }


def fetch(owner: str, repo: str, number: int, guard=rtl_pr_guard) -> dict:
    """Classify the PR, then return its threads only when the gate allows it."""
    kind, reason, head = guard.classify_pr(owner, repo, number)
    result = {
        "owner": owner, "repo": repo, "number": number,
        "classification": kind, "reason": reason, "head": head,
        "threads_checked": False, "threads": [],
    }
    if kind != "software" or not head:
        return result
    try:
        nodes = guard.review_threads(owner, repo, number, head)
    except guard.MetadataError as exc:
        result["reason"] = str(exc)
        return result
    result["threads_checked"] = True
    result["threads"] = [_thread(node) for node in nodes]
    return result


def render(result: dict) -> str:
    """Compact text for an agent to read; one block per thread."""
    name = f"{result['owner']}/{result['repo']}#{result['number']}"
    if not result["threads_checked"]:
        return (
            f"{name}: threads NOT checked ({result['classification']}: {result['reason']}).\n"
            "This is not 'no threads'. Ask Neo (~/bin/neo-ask) or report the prerequisite."
        )
    threads = result["threads"]
    lines = [f"{name} @ {result['head'][:12]}: {len(threads)} inline thread(s)"]
    for index, thread in enumerate(threads, 1):
        state = "resolved" if thread["resolved"] else "open"
        if thread["outdated"]:
            state += ", outdated"
        where = thread["path"] if thread["line"] is None else f"{thread['path']}:{thread['line']}"
        lines.append(f"\n[{index}] {where} ({state})")
        for comment in thread["comments"]:
            body = comment["body"].strip().replace("\r\n", "\n")
            lines.append(f"  {comment['author'] or 'unknown'} ({comment['created_at']}):")
            lines.extend(f"    {text}" for text in body.split("\n"))
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("pr", help="PR URL or OWNER/REPO#N")
    parser.add_argument("--json", action="store_true", help="emit JSON instead of text")
    args = parser.parse_args(argv)
    try:
        owner, repo, number = parse_pr(args.pr)
    except ValueError as exc:
        parser.error(str(exc))
    result = fetch(owner, repo, number)
    print(json.dumps(result, indent=2) if args.json else render(result))
    return 0 if result["threads_checked"] else EXIT_UNCHECKED


if __name__ == "__main__":
    sys.exit(main())
