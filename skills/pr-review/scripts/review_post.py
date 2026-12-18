#!/usr/bin/env python3
"""Post a review report's findings to GitHub, deterministically.

A review pass writes its Markdown report and, next to it, a findings file
(`<report>.findings.json`): per PR the reviewed head, the recommended verdict,
the impact assessment (1-5 with a reason; shown to the user, never posted) and
every finding as path, line, side and comment body. This script is the only
thing that turns that file into GitHub reviews. No model runs here; what is
posted is exactly what the file holds.

    review_post.py validate FINDINGS
    review_post.py plan FINDINGS [--mode comments|verdict] [--event PR_URL=EVENT]...
    review_post.py post FINDINGS --mode comments|verdict [--event PR_URL=EVENT]...
                   [--expect PR_URL=HEAD_SHA]... [--allow-stale]

`comments` posts the not-yet-posted findings as one COMMENT review per PR.
`verdict` posts each PR's verdict (the recommended one unless --event names
approve, comment, request-changes or skip) and the not-yet-posted findings ride
along. `plan` only reads GitHub and prints what `post` would do.

Guards: a PR that is not classified as software from source-free metadata, is
not open, or holds a pending review of mine is never posted to. A head that
moved since the review is posted to only with --allow-stale. A finding whose
line is not part of the diff goes into the review body. Every post is recorded
in `<report>.posted.json` (a finding is never posted twice) and backed up as a
`-submitted-` Markdown file beside the report.

Exit status: 0 done, 1 refused or failed, 2 usage or invalid findings file.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "rtl-vm-policy"))
import rtl_pr_guard  # noqa: E402

SCHEMA = 1
SEVERITIES = ("blocker", "suggestion", "nit", "question", "praise")
DEFAULT_SEVERITIES = ("blocker", "suggestion", "nit", "question")
VERDICTS = {"approve": "APPROVE", "comment": "COMMENT", "request-changes": "REQUEST_CHANGES"}
MODES = ("comments", "verdict")
IMPACT_RANGE = (1, 5)
MAX_REASON = 300
MAX_BODY = 60_000
MAX_FILE = 2_000_000
PAGE = 100
MAX_PAGES = 30

_PR_URL = re.compile(r"^https://github\.com/([\w.-]+)/([\w.-]+)/pull/(\d+)$")
_SHA = re.compile(r"^[0-9a-f]{40}$|^[0-9a-f]{64}$")
_ID = re.compile(r"^[A-Za-z0-9._-]{1,40}$")
_HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")
_STATE_QUERY = """
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      state isDraft headRefOid baseRefOid
      author { login }
      reviews(states: PENDING, first: 20) { nodes { author { login } } }
    }
  }
}
"""
_REPLY_MUTATION = """
mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) {
    comment { url }
  }
}
"""


class FindingsError(ValueError):
    """The findings file is missing, unreadable or does not follow the schema."""


class GitHubError(RuntimeError):
    """A GitHub call failed; the message is safe to show."""


# ---------------------------------------------------------------------------
# Findings file
# ---------------------------------------------------------------------------

def sidecar_for(report: Path) -> Path:
    """The findings file that belongs to a Markdown report."""
    return report.with_name(report.stem + ".findings.json")


def ledger_for(findings: Path) -> Path:
    return findings.with_name(findings.name.removesuffix(".findings.json") + ".posted.json")


def _fail(where: str, message: str):
    raise FindingsError(f"{where}: {message}")


def _finding(raw, where: str, seen: set[str]) -> dict:
    if not isinstance(raw, dict):
        _fail(where, "a finding must be an object")
    ident = raw.get("id")
    if not isinstance(ident, str) or not _ID.match(ident):
        _fail(where, "id must be 1-40 characters of letters, digits, '.', '_' or '-'")
    if ident in seen:
        _fail(where, f"duplicate finding id {ident}")
    seen.add(ident)
    where = f"{where} ({ident})"
    severity = raw.get("severity")
    if severity not in SEVERITIES:
        _fail(where, "severity must be one of " + ", ".join(SEVERITIES))
    body = raw.get("body")
    if not isinstance(body, str) or not body.strip() or len(body) > MAX_BODY:
        _fail(where, f"body must be non-empty text of at most {MAX_BODY} characters")
    path, line, start = raw.get("path"), raw.get("line"), raw.get("start_line")
    if path is not None and not rtl_pr_guard.valid_metadata_path(path):
        _fail(where, "path must be a repository-relative file path")
    for name, value in (("line", line), ("start_line", start)):
        if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < 1):
            _fail(where, f"{name} must be a positive integer")
    if line is not None and path is None:
        _fail(where, "line needs a path")
    if start is not None and (line is None or start > line):
        _fail(where, "start_line needs a line at or after it")
    side = raw.get("side", "RIGHT")
    if side not in ("LEFT", "RIGHT"):
        _fail(where, "side must be LEFT or RIGHT")
    reply_to = raw.get("reply_to")
    if reply_to is not None and (not isinstance(reply_to, str) or not reply_to.strip()):
        _fail(where, "reply_to must be a review thread id")
    return {"id": ident, "severity": severity, "body": body.strip(), "path": path, "line": line,
            "start_line": start if start != line else None, "side": side, "reply_to": reply_to}


def parse_findings(data) -> dict:
    """Validate a findings document and return it normalized."""
    if not isinstance(data, dict) or data.get("schema") != SCHEMA:
        _fail("findings", f"schema must be {SCHEMA}")
    prs = data.get("prs")
    if not isinstance(prs, list) or not prs:
        _fail("findings", "prs must be a non-empty list")
    out, urls, ids = [], set(), set()
    for index, raw in enumerate(prs, 1):
        where = f"prs[{index}]"
        if not isinstance(raw, dict):
            _fail(where, "must be an object")
        url = raw.get("pr_url")
        match = _PR_URL.match(url) if isinstance(url, str) else None
        if not match:
            _fail(where, "pr_url must be https://github.com/OWNER/REPO/pull/N")
        if url in urls:
            _fail(where, f"duplicate PR {url}")
        urls.add(url)
        head = raw.get("head_sha")
        if not isinstance(head, str) or not _SHA.match(head.lower()):
            _fail(where, "head_sha must be the full reviewed commit hash")
        verdict = raw.get("verdict")
        if verdict not in VERDICTS:
            _fail(where, "verdict must be approve, comment or request-changes")
        summary = raw.get("summary") or ""
        if not isinstance(summary, str) or len(summary) > MAX_BODY:
            _fail(where, "summary must be text")
        impact = raw.get("impact")
        score = impact.get("score") if isinstance(impact, dict) else None
        reason = impact.get("reason") if isinstance(impact, dict) else None
        if isinstance(score, bool) or not isinstance(score, int) \
                or not IMPACT_RANGE[0] <= score <= IMPACT_RANGE[1]:
            _fail(where, "impact.score must be an integer 1-5")
        if not isinstance(reason, str) or not reason.strip() or len(reason) > MAX_REASON:
            _fail(where, f"impact.reason must be one line of at most {MAX_REASON} characters")
        findings = raw.get("findings", [])
        if not isinstance(findings, list):
            _fail(where, "findings must be a list")
        out.append({
            "pr_url": url, "owner": match.group(1), "repo": match.group(2),
            "number": int(match.group(3)), "head_sha": head.lower(), "verdict": verdict,
            "summary": summary.strip(),
            "impact": {"score": score, "reason": " ".join(reason.split())},
            "findings": [_finding(item, f"{where}.findings[{n}]", ids)
                         for n, item in enumerate(findings, 1)],
        })
    return {"schema": SCHEMA, "report": data.get("report"), "prs": out}


def load_findings(path: Path) -> dict:
    try:
        if path.stat().st_size > MAX_FILE:
            raise FindingsError(f"{path.name}: exceeds the 2 MB limit")
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise FindingsError(f"{path.name}: cannot be read ({exc.strerror or exc})") from exc
    except ValueError as exc:
        raise FindingsError(f"{path.name}: not valid JSON ({exc})") from exc
    return parse_findings(data)


def summarize(findings: dict) -> dict:
    """Counts by severity; the recommended verdict and impact per PR."""
    counts = {severity: 0 for severity in SEVERITIES}
    for pr in findings["prs"]:
        for item in pr["findings"]:
            counts[item["severity"]] += 1
    return {"counts": counts,
            "verdicts": [{"pr_url": pr["pr_url"], "verdict": pr["verdict"],
                          "head_sha": pr["head_sha"], "findings": len(pr["findings"]),
                          "impact": pr["impact"]["score"]}
                         for pr in findings["prs"]]}


def load_ledger(path: Path) -> dict:
    if not path.exists():
        return {"schema": SCHEMA, "posts": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("posts"), list):
            raise ValueError("unexpected layout")
    except (OSError, ValueError) as exc:
        # An unreadable ledger must stop posting: it is what prevents duplicates.
        raise FindingsError(f"{path.name}: posting record cannot be read ({exc})") from exc
    return data


def save_ledger(path: Path, ledger: dict) -> None:
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(ledger, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def posted_ids(ledger: dict, pr_url: str) -> set[str]:
    done: set[str] = set()
    for post in ledger["posts"]:
        if post.get("pr_url") == pr_url:
            for key in ("inline", "in_body", "replies"):
                done.update(post.get(key) or [])
    return done


# ---------------------------------------------------------------------------
# GitHub
# ---------------------------------------------------------------------------

def _gh(args: list[str], payload: str | None = None) -> str:
    try:
        result = subprocess.run(["gh", *args], cwd=Path.home(), input=payload,
                                capture_output=True, text=True, check=False, timeout=90)
    except (OSError, subprocess.SubprocessError) as exc:
        raise GitHubError("GitHub client unavailable") from exc
    if result.returncode:
        detail = ""
        try:
            answer = json.loads(result.stdout)
            parts = [answer.get("message") or ""]
            for error in answer.get("errors") or []:
                parts.append(error if isinstance(error, str) else error.get("message") or "")
            detail = "; ".join(part for part in parts if part)
        except (ValueError, AttributeError):
            detail = (result.stderr or "").strip().splitlines()[-1:] and \
                (result.stderr or "").strip().splitlines()[-1]
        raise GitHubError(detail or "GitHub request failed")
    return result.stdout


class GitHub:
    """The few GitHub calls posting needs; ``run`` is replaceable in tests."""

    def __init__(self, run=_gh, guard=rtl_pr_guard):
        self.run, self.guard = run, guard

    def _json(self, args: list[str], payload: str | None = None):
        try:
            return json.loads(self.run(args, payload))
        except ValueError as exc:
            raise GitHubError("invalid GitHub response") from exc

    def classify(self, owner: str, repo: str, number: int) -> tuple[str, str]:
        kind, reason, _, _, _ = self.guard.classify_pr_details(owner, repo, number)
        return kind, reason

    def state(self, owner: str, repo: str, number: int) -> dict:
        answer = self._json(["api", "graphql", "-f", f"query={_STATE_QUERY}", "-f", f"owner={owner}",
                             "-f", f"repo={repo}", "-F", f"number={number}"])
        try:
            if answer.get("errors"):
                raise KeyError("errors")
            viewer = answer["data"]["viewer"]["login"]
            pr = answer["data"]["repository"]["pullRequest"]
            pending = [node for node in pr["reviews"]["nodes"]
                       if (node.get("author") or {}).get("login") == viewer]
            return {"viewer": viewer, "state": pr["state"], "draft": bool(pr["isDraft"]),
                    "head": pr["headRefOid"], "base": pr["baseRefOid"],
                    "author": (pr.get("author") or {}).get("login"), "pending": len(pending)}
        except (KeyError, TypeError, AttributeError) as exc:
            raise GitHubError("PR state is unavailable") from exc

    def _pages(self, endpoint: str, pick):
        items = []
        for page in range(1, MAX_PAGES + 1):
            chunk = pick(self._json(["api", f"{endpoint}{'&' if '?' in endpoint else '?'}"
                                                 f"per_page={PAGE}&page={page}"]))
            if not isinstance(chunk, list):
                raise GitHubError("invalid GitHub response")
            items.extend(chunk)
            if len(chunk) < PAGE:
                return items
        raise GitHubError("the PR is too large to check")

    def pr_files(self, owner: str, repo: str, number: int) -> list[dict]:
        return self._pages(f"repos/{owner}/{repo}/pulls/{number}/files", lambda answer: answer)

    def pr_commits(self, owner: str, repo: str, number: int) -> set[str]:
        commits = self._pages(f"repos/{owner}/{repo}/pulls/{number}/commits", lambda answer: answer)
        return {commit.get("sha") for commit in commits if isinstance(commit, dict)}

    def compare_files(self, owner: str, repo: str, base: str, head: str) -> list[dict]:
        return self._pages(f"repos/{owner}/{repo}/compare/{base}...{head}",
                           lambda answer: answer.get("files") if isinstance(answer, dict) else None)

    def create_review(self, owner: str, repo: str, number: int, payload: dict) -> dict:
        answer = self._json(["api", "-X", "POST", f"repos/{owner}/{repo}/pulls/{number}/reviews",
                             "--input", "-"], json.dumps(payload))
        if not isinstance(answer, dict) or not answer.get("id"):
            raise GitHubError("GitHub did not confirm the review")
        return {"id": answer["id"], "url": answer.get("html_url") or ""}

    def reply(self, thread: str, body: str) -> str:
        answer = self._json(["api", "graphql", "-f", f"query={_REPLY_MUTATION}",
                             "-f", f"thread={thread}", "-f", f"body={body}"])
        try:
            if answer.get("errors"):
                raise GitHubError("; ".join(e.get("message", "") for e in answer["errors"]) or
                                  "reply was refused")
            return answer["data"]["addPullRequestReviewThreadReply"]["comment"]["url"]
        except (KeyError, TypeError, AttributeError) as exc:
            raise GitHubError("GitHub did not confirm the reply") from exc


def diff_lines(files: list[dict]) -> dict[str, list[dict[str, set[int]]]]:
    """Per changed file, the commentable line numbers of each hunk by side."""
    out: dict[str, list[dict[str, set[int]]]] = {}
    for file in files:
        name = file.get("filename") if isinstance(file, dict) else None
        if not isinstance(name, str):
            continue
        hunks = out.setdefault(name, [])
        old = new = 0
        for line in (file.get("patch") or "").split("\n"):
            header = _HUNK.match(line)
            if header:
                old, new = int(header.group(1)), int(header.group(2))
                hunks.append({"LEFT": set(), "RIGHT": set()})
            elif not hunks or line.startswith("\\"):
                continue
            elif line.startswith("+"):
                hunks[-1]["RIGHT"].add(new)
                new += 1
            elif line.startswith("-"):
                hunks[-1]["LEFT"].add(old)
                old += 1
            else:
                hunks[-1]["RIGHT"].add(new)
                hunks[-1]["LEFT"].add(old)
                old, new = old + 1, new + 1
    return out


def _match_path(path: str, lines: dict) -> str | None:
    """The changed file a finding path names: exact, else one unambiguous suffix match."""
    if path in lines:
        return path
    close = [name for name in lines if name.endswith("/" + path) or path.endswith("/" + name)]
    return close[0] if len(close) == 1 else None


def place(finding: dict, lines: dict | None) -> tuple[dict | None, str]:
    """Return the inline comment for a finding, or (None, why it goes into the body)."""
    if finding["path"] is None:
        return None, "general remark"
    if finding["line"] is None:
        return None, "no line given"
    if lines is None:
        return None, "the reviewed revision is no longer part of the PR"
    name = _match_path(finding["path"], lines)
    if name is None:
        return None, "the file is not part of the PR diff"
    side, line, start = finding["side"], finding["line"], finding["start_line"]
    hunk = next((h for h in lines[name] if line in h[side]), None)
    if hunk is None:
        return None, "the line is not part of the PR diff"
    comment = {"path": name, "line": line, "side": side, "body": finding["body"]}
    if start is not None and start in hunk[side]:
        comment.update(start_line=start, start_side=side)
    return comment, ""


# ---------------------------------------------------------------------------
# Plan and post
# ---------------------------------------------------------------------------

def _where(finding: dict) -> str:
    if finding["path"] is None:
        return ""
    return finding["path"] if finding["line"] is None else f"{finding['path']}:{finding['line']}"


def review_body(summary: str, in_body: list[dict], note: str = "") -> str:
    parts = [summary] if summary else []
    if note and in_body:
        parts.append(note)
    for finding in in_body:
        where = _where(finding)
        parts.append(f"**`{where}`**: {finding['body']}" if where else finding["body"])
    return "\n\n".join(parts)


def plan_pr(pr: dict, ledger: dict, github: GitHub, mode: str, event: str | None,
            severities: tuple[str, ...]) -> dict:
    """What posting would do for one PR. Reads GitHub; posts nothing."""
    label = f"{pr['repo']}#{pr['number']}"
    out = {"pr_url": pr["pr_url"], "label": label, "action": "blocked", "reason": "",
           "head_reviewed": pr["head_sha"], "head_live": None, "stale": False,
           "recommended": pr["verdict"], "event": None, "inline": [], "in_body": [], "replies": [],
           "already_posted": 0, "filtered_out": 0, "warnings": [], "_payload": None}
    if mode == "verdict" and event == "skip":
        return dict(out, action="skip", reason="skipped by choice")
    event = VERDICTS[event or pr["verdict"]] if mode == "verdict" else "COMMENT"
    out["event"] = event
    kind, why = github.classify(pr["owner"], pr["repo"], pr["number"])
    if kind != "software":
        return dict(out, reason=f"not posted: the PR is not classified as software ({why})")
    state = github.state(pr["owner"], pr["repo"], pr["number"])
    out["head_live"] = state["head"]
    if state["state"] != "OPEN":
        return dict(out, reason=f"the PR is {state['state'].lower()}")
    if state["pending"]:
        return dict(out, reason="you have a pending review on this PR; submit or discard it on "
                                "GitHub first")
    if event != "COMMENT" and state["author"] == state["viewer"]:
        return dict(out, reason="GitHub does not accept a verdict on your own PR")
    if state["draft"]:
        out["warnings"].append("the PR is a draft")
    done = posted_ids(ledger, pr["pr_url"])
    chosen = [f for f in pr["findings"] if f["severity"] in severities]
    out["filtered_out"] = len(pr["findings"]) - len(chosen)
    out["already_posted"] = sum(1 for f in chosen if f["id"] in done)
    todo = [f for f in chosen if f["id"] not in done]

    stale = state["head"] != pr["head_sha"]
    out["stale"] = stale
    commit, lines, note = pr["head_sha"], None, ""
    if any(f["path"] and f["line"] and not f["reply_to"] for f in todo):
        if not stale:
            lines = diff_lines(github.pr_files(pr["owner"], pr["repo"], pr["number"]))
        elif pr["head_sha"] in github.pr_commits(pr["owner"], pr["repo"], pr["number"]):
            lines = diff_lines(github.compare_files(pr["owner"], pr["repo"], state["base"],
                                                    pr["head_sha"]))
        else:
            commit = state["head"]
            note = (f"Reviewed at `{pr['head_sha'][:12]}`, before the branch was rewritten; "
                    "line numbers refer to that revision.")
    elif stale and pr["head_sha"] not in github.pr_commits(pr["owner"], pr["repo"], pr["number"]):
        commit = state["head"]
    if stale:
        out["warnings"].append(
            "the PR head moved since the review" + ("" if commit == pr["head_sha"] else
                                                    " and the reviewed commit is no longer in the PR"))

    comments, in_body = [], []
    for finding in todo:
        brief = {"id": finding["id"], "severity": finding["severity"], "where": _where(finding)}
        if finding["reply_to"]:
            out["replies"].append(dict(brief, thread=finding["reply_to"], body=finding["body"]))
            continue
        comment, reason = place(finding, lines)
        if comment:
            comments.append(comment)
            out["inline"].append(brief)
        else:
            in_body.append(finding)
            out["in_body"].append(dict(brief, reason=reason))
    body = review_body(pr["summary"] if mode == "verdict" else "", in_body, note)
    if mode == "comments" and not comments and not in_body and not out["replies"]:
        return dict(out, action="nothing", reason="no finding left to post")
    if event == "REQUEST_CHANGES" and not body and not comments:
        return dict(out, reason="request-changes needs a summary or a finding to post")
    if comments or body or event != "COMMENT":
        out["_payload"] = {"commit_id": commit, "event": event, "body": body, "comments": comments}
    elif not out["replies"]:
        return dict(out, action="nothing", reason="nothing to post")
    out["action"] = "confirm-stale" if stale else "post"
    return out


def build_plan(findings: dict, ledger: dict, github: GitHub, mode: str,
               events: dict[str, str] | None = None,
               severities: tuple[str, ...] = DEFAULT_SEVERITIES) -> dict:
    events = events or {}
    unknown = set(events) - {pr["pr_url"] for pr in findings["prs"]}
    if unknown:
        raise FindingsError("--event names a PR that is not in the findings file: "
                            + ", ".join(sorted(unknown)))
    prs = []
    for pr in findings["prs"]:
        try:
            prs.append(plan_pr(pr, ledger, github, mode, events.get(pr["pr_url"]), severities))
        except GitHubError as exc:
            prs.append({"pr_url": pr["pr_url"], "label": f"{pr['repo']}#{pr['number']}",
                        "action": "blocked", "reason": f"GitHub check failed: {exc}",
                        "head_reviewed": pr["head_sha"], "head_live": None, "stale": False,
                        "recommended": pr["verdict"], "event": None, "inline": [], "in_body": [],
                        "replies": [], "already_posted": 0, "filtered_out": 0, "warnings": [],
                        "_payload": None})
    return {"mode": mode, "severities": list(severities), "prs": prs,
            "postable": sum(1 for pr in prs if pr["action"] in ("post", "confirm-stale")),
            "needs_confirmation": any(pr["action"] == "confirm-stale" for pr in prs)}


def public(plan: dict) -> dict:
    """The plan without the request payloads."""
    return dict(plan, prs=[{k: v for k, v in pr.items() if not k.startswith("_")}
                           for pr in plan["prs"]])


def _backup(findings_path: Path, findings: dict, results: list[dict], stamp: dt.datetime) -> str:
    stem = findings_path.name.removesuffix(".findings.json")
    task = re.match(r"(T-\d+)", stem)
    name = f"{task.group(1) if task else stem}-submitted-{stamp:%Y%m%d-%H%M%S}.md"
    by_url = {pr["pr_url"]: pr for pr in findings["prs"]}
    lines = [f"# Submitted review: {stem}", f"- Posted: {stamp:%Y-%m-%d %H:%M}",
             f"- Source report: {stem}.md", ""]
    for result in results:
        if result["status"] != "posted":
            continue
        pr = by_url[result["pr_url"]]
        index = {f["id"]: f for f in pr["findings"]}
        lines += ["---", "", f"## {result['label']}", f"- PR: {result['pr_url']}",
                  f"- Head SHA reviewed: {pr['head_sha']}", f"- Event: {result['event']}",
                  f"- Review: {result.get('review_url') or 'replies only'}", ""]
        if result.get("body"):
            lines += ["### Review body", result["body"], ""]
        lines.append("### Findings")
        for key, how in (("inline", "inline"), ("in_body", "in the review body"),
                         ("replies", "thread reply")):
            for ident in result[key]:
                finding = index[ident]
                lines += [f"#### [{finding['severity'].upper()}] {_where(finding) or 'general'}",
                          f"<!-- {ident}, posted {how} -->", finding["body"], ""]
    (findings_path.parent / name).write_text("\n".join(lines) + "\n", encoding="utf-8")
    return name


def post(findings_path: Path, github: GitHub, mode: str, events: dict[str, str] | None = None,
         severities: tuple[str, ...] = DEFAULT_SEVERITIES, expect: dict[str, str] | None = None,
         allow_stale: bool = False, now: dt.datetime | None = None) -> dict:
    """Post what the plan allows, PR by PR, recording each post as it lands."""
    findings = load_findings(findings_path)
    ledger_path = ledger_for(findings_path)
    ledger = load_ledger(ledger_path)
    plan = build_plan(findings, ledger, github, mode, events, severities)
    stamp = now or dt.datetime.now()
    results = []
    for pr in plan["prs"]:
        result = {"pr_url": pr["pr_url"], "label": pr["label"], "status": "skipped",
                  "reason": pr["reason"], "event": pr["event"], "stale": pr["stale"],
                  "head_reviewed": pr["head_reviewed"], "head_live": pr["head_live"],
                  "inline": [], "in_body": [], "replies": [], "review_url": "", "errors": []}
        results.append(result)
        if pr["action"] == "blocked":
            result["status"] = "blocked"
            continue
        if pr["action"] not in ("post", "confirm-stale"):
            continue
        wanted = (expect or {}).get(pr["pr_url"])
        if wanted and wanted.lower() != pr["head_live"]:
            result.update(status="blocked", reason="the PR head moved after you confirmed; "
                                                   "review the plan again")
            continue
        if pr["action"] == "confirm-stale" and not allow_stale:
            result.update(status="blocked", reason="the PR head moved since the review; "
                                                   "confirm to post anyway")
            continue
        entry = {"at": stamp.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                 "pr_url": pr["pr_url"], "mode": mode, "event": pr["event"],
                 "head_reviewed": pr["head_reviewed"], "head_at_post": pr["head_live"],
                 "stale": pr["stale"], "inline": [], "in_body": [], "replies": [],
                 "review_id": None, "review_url": ""}
        owner, repo, number = _PR_URL.match(pr["pr_url"]).groups()
        try:
            if pr["_payload"]:
                review = github.create_review(owner, repo, int(number), pr["_payload"])
                entry.update(review_id=review["id"], review_url=review["url"],
                             commit_id=pr["_payload"]["commit_id"],
                             inline=[item["id"] for item in pr["inline"]],
                             in_body=[item["id"] for item in pr["in_body"]])
                result["body"] = pr["_payload"]["body"]
        except GitHubError as exc:
            result.update(status="failed", reason=f"GitHub refused the review: {exc}")
            continue
        for item in pr["replies"]:
            try:
                github.reply(item["thread"], item["body"])
                entry["replies"].append(item["id"])
            except GitHubError as exc:
                result["errors"].append(f"reply {item['id']} failed: {exc}")
        if not (entry["review_id"] or entry["replies"]):
            result.update(status="failed", reason="; ".join(result["errors"]) or "nothing was posted")
            continue
        ledger["posts"].append(entry)
        save_ledger(ledger_path, ledger)
        result.update(status="posted", reason="", review_url=entry["review_url"],
                      inline=entry["inline"], in_body=entry["in_body"], replies=entry["replies"],
                      at=entry["at"])
    posted = [r for r in results if r["status"] == "posted"]
    out = {"mode": mode, "prs": results, "posted": len(posted), "backup": None,
           "ok": bool(posted) and all(r["status"] in ("posted", "skipped") for r in results)}
    if posted:
        try:
            out["backup"] = _backup(findings_path, findings, results, stamp)
        except OSError as exc:
            out["backup_error"] = f"submitted copy was not saved ({exc.strerror or exc})"
    return out


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------

def _pairs(items: list[str] | None, name: str, allowed=None) -> dict[str, str]:
    out = {}
    for item in items or []:
        url, sep, value = item.rpartition("=")
        if not sep or not _PR_URL.match(url) or (allowed and value not in allowed):
            raise FindingsError(f"{name} must be PR_URL=VALUE, got {item!r}")
        out[url] = value
    return out


def main(argv: list[str] | None = None, github: GitHub | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("validate", help="check a findings file").add_argument("findings")
    for name in ("plan", "post"):
        command = sub.add_parser(name, help="show what would be posted" if name == "plan"
                                 else "post to GitHub")
        command.add_argument("findings")
        command.add_argument("--mode", choices=MODES, default="comments", required=name == "post")
        command.add_argument("--event", action="append", metavar="PR_URL=EVENT",
                             help="verdict mode: approve, comment, request-changes or skip")
        command.add_argument("--severity", action="append", choices=SEVERITIES,
                             help="severities to post (default: all but praise)")
    command.add_argument("--expect", action="append", metavar="PR_URL=HEAD_SHA",
                         help="refuse a PR whose live head is not this one")
    command.add_argument("--allow-stale", action="store_true",
                         help="post although the PR head moved since the review")
    args = parser.parse_args(argv)
    path = Path(args.findings).expanduser()
    try:
        if args.command == "validate":
            print(json.dumps(summarize(load_findings(path)), indent=2))
            return 0
        events = _pairs(args.event, "--event", {*VERDICTS, "skip"})
        if events and args.mode != "verdict":
            raise FindingsError("--event only applies to --mode verdict")
        severities = tuple(args.severity or DEFAULT_SEVERITIES)
        github = github or GitHub()
        if args.command == "plan":
            plan = build_plan(load_findings(path), load_ledger(ledger_for(path)), github,
                              args.mode, events, severities)
            print(json.dumps(public(plan), indent=2))
            return 0
        result = post(path, github, args.mode, events, severities,
                      _pairs(args.expect, "--expect"), args.allow_stale)
        print(json.dumps(result, indent=2))
        return 0 if result["ok"] else 1
    except FindingsError as exc:
        print(f"[review-post] {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
