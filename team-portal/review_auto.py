#!/usr/bin/env python3
"""Automatic HSI reviews: find open, ready PRs and bundle each feature delivery.

This module only reads GitHub, through ``gh api graphql``, and only metadata
(titles, authors, branches, heads, the description of a PR in a watched repo);
never a diff, a patch or a review thread. It decides nothing about the store or
the workspaces: ``portal.py`` tracks the features through ``tm.py`` and queues
the reviews. Run as a script it asks the served portal to scan now, which is
what the "Automatic HSI reviews" automation does.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

PORTAL = "http://127.0.0.1:8787"
REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$")
JIRA_RE = re.compile(r"\b([A-Z][A-Z0-9]+)-(\d+)\b")
LINK_RE = re.compile(r"(?:https://github\.com/)?([A-Za-z0-9-]+)/([A-Za-z0-9._-]+)"
                     r"(?:/pull/|#)(\d+)")
# A line that names another PR as part of the delivery, whoever wrote that PR.
DEPENDS_RE = re.compile(r"depend|requires?\b|required by|together with|companion|related pr",
                        re.IGNORECASE)
GENERIC_BRANCHES = {"main", "master", "dev", "develop", "development"}
SEARCH_LIMIT = 30

_PR_FIELDS = """number title url isDraft state headRefName headRefOid baseRefName
  createdAt updatedAt additions deletions changedFiles author{login __typename}
  repository{name owner{login}}
  commits(last:1){nodes{commit{committedDate}}}"""
LIST_QUERY = """query($owner:String!,$repo:String!,$cursor:String){
  viewer{login}
  repository(owner:$owner,name:$repo){
    pullRequests(states:OPEN,first:50,after:$cursor,orderBy:{field:CREATED_AT,direction:ASC}){
      pageInfo{hasNextPage endCursor}
      nodes{body %s}}}}""" % _PR_FIELDS
SEARCH_QUERY = """query($q:String!){
  search(query:$q,type:ISSUE,first:%d){nodes{... on PullRequest{%s}}}}""" % (SEARCH_LIMIT, _PR_FIELDS)
PR_QUERY = """query($owner:String!,$repo:String!,$number:Int!){
  repository(owner:$owner,name:$repo){pullRequest(number:$number){%s}}}""" % _PR_FIELDS


class DiscoveryError(RuntimeError):
    pass


def gh_graphql(query: str, **variables) -> dict:
    """One GraphQL read through the gh CLI; DiscoveryError on any failure."""
    args = ["gh", "api", "graphql", "-f", f"query={query}"]
    for name, value in variables.items():
        if value is None:
            continue
        args += ["-F" if isinstance(value, int) else "-f", f"{name}={value}"]
    try:
        out = subprocess.run(args, cwd=Path.home(), capture_output=True, text=True,
                             check=False, timeout=90)
    except (OSError, subprocess.SubprocessError) as exc:
        raise DiscoveryError("GitHub client unavailable") from exc
    if out.returncode:
        raise DiscoveryError("GitHub request failed: " + (out.stderr or "").strip()[:200])
    try:
        payload = json.loads(out.stdout)
    except ValueError as exc:
        raise DiscoveryError("GitHub returned no JSON") from exc
    if payload.get("errors") or not isinstance(payload.get("data"), dict):
        raise DiscoveryError("GitHub returned errors")
    return payload["data"]


def _pr(node: dict, seed: bool = False) -> dict | None:
    """The source-free facts of one PR node (None for anything that is not a PR)."""
    try:
        owner, repo = node["repository"]["owner"]["login"], node["repository"]["name"]
        author = node.get("author") or {}
        commits = (node.get("commits") or {}).get("nodes") or []
        return {"pr_url": f"https://github.com/{owner}/{repo}/pull/{int(node['number'])}",
                "owner": owner, "repo": repo, "pr_number": int(node["number"]),
                "title": node.get("title") or "", "author": author.get("login") or "",
                "bot": author.get("__typename") == "Bot" or (author.get("login") or "").endswith("[bot]"),
                "draft": bool(node.get("isDraft")), "open": node.get("state", "OPEN") == "OPEN",
                "branch": node.get("headRefName") or "", "head": node.get("headRefOid") or "",
                "base": node.get("baseRefName") or "",
                "files_changed": node.get("changedFiles"), "additions": node.get("additions"),
                "deletions": node.get("deletions"),
                "committed_at": commits[-1]["commit"]["committedDate"] if commits else "",
                "created_at": node.get("createdAt") or "", "updated_at": node.get("updatedAt") or "",
                "seed": seed, "via": []}
    except (KeyError, TypeError, ValueError):
        return None


def jira_key(title: str) -> str:
    """The Jira key a title carries ('' for none or a placeholder such as SW-0)."""
    for project, number in JIRA_RE.findall(title or ""):
        if int(number) and project not in {"NOJIRA", "XXX", "TODO"}:
            return f"{project}-{number}"
    return ""


def body_links(body: str, owner: str, author: str) -> list[tuple[str, str, int, bool]]:
    """(owner, repo, number, explicit) of the PRs a description names in ``owner``.

    ``explicit`` marks a dependency line; other mentions only count for a PR of
    the same author, which the caller checks.
    """
    found: dict[tuple[str, str, int], bool] = {}
    for line in (body or "").splitlines():
        for o, repo, number in LINK_RE.findall(line):
            if o.lower() == owner.lower():
                key = (owner, repo, int(number))
                found[key] = found.get(key, False) or bool(DEPENDS_RE.search(line))
    return [(*key, explicit) for key, explicit in found.items()]


def discover(repos: list[str], gh=gh_graphql) -> dict:
    """Open, ready PRs of ``repos`` (not mine, not a bot's) bundled into features.

    A feature is every PR delivered together: the same Jira key in the title,
    the same author and branch in another repo, or a PR the description names.
    Each feature lists ``prs`` (candidates to review, one per repo, watched
    repos first) and ``related`` (shown, never fetched: drafts, my own PRs, a
    repo with several open PRs of the feature). Classification (RTL) is the
    caller's, per PR it means to review.
    """
    seeds: dict[str, dict] = {}
    bodies: dict[str, str] = {}
    viewer, errors = "", []
    for full in repos:
        owner, repo = full.split("/", 1)
        cursor = None
        try:
            while True:
                data = gh(LIST_QUERY, owner=owner, repo=repo, cursor=cursor)
                viewer = (data.get("viewer") or {}).get("login") or viewer
                page = ((data.get("repository") or {}).get("pullRequests")) or {}
                for node in page.get("nodes") or []:
                    node = dict(node, repository={"name": repo, "owner": {"login": owner}})
                    pr = _pr(node, seed=True)
                    if pr and not pr["draft"] and not pr["bot"] and pr["author"] != viewer:
                        seeds[pr["pr_url"]] = pr
                        bodies[pr["pr_url"]] = node.get("body") or ""
                info = page.get("pageInfo") or {}
                if not info.get("hasNextPage"):
                    break
                cursor = info.get("endCursor")
        except DiscoveryError as error:
            errors.append(f"{full}: {error}")

    known = dict(seeds)
    parent = {url: url for url in known}

    def find(url: str) -> str:
        while parent[url] != url:
            parent[url] = parent[parent[url]]
            url = parent[url]
        return url

    def link(seed: dict, node_pr: dict | None, why: str) -> None:
        if not node_pr or not node_pr["open"] or node_pr["pr_url"] == seed["pr_url"]:
            return
        pr = known.setdefault(node_pr["pr_url"], node_pr)
        parent.setdefault(pr["pr_url"], pr["pr_url"])
        if why not in pr["via"]:
            pr["via"].append(why)
        parent[find(pr["pr_url"])] = find(seed["pr_url"])

    searched: dict[str, list[dict]] = {}

    def search(query: str) -> list[dict]:
        if query not in searched:
            try:
                nodes = (gh(SEARCH_QUERY, q=query).get("search") or {}).get("nodes") or []
                searched[query] = [pr for pr in map(_pr, nodes) if pr]
            except DiscoveryError as error:
                errors.append(f"search: {error}")
                searched[query] = []
        return searched[query]

    for seed in list(seeds.values()):
        owner = seed["owner"]
        key = jira_key(seed["title"])
        if key:
            for pr in search(f"org:{owner} is:pr is:open in:title {key}"):
                if jira_key(pr["title"]) == key:
                    link(seed, pr, f"Jira {key}")
        branch = seed["branch"]
        if branch and branch not in GENERIC_BRANCHES and branch != seed["base"]:
            for pr in search(f"org:{owner} is:pr is:open author:{seed['author']} head:{branch}"):
                if pr["branch"] == branch and pr["author"] == seed["author"]:
                    link(seed, pr, f"branch {branch}")
        for o, repo, number, explicit in body_links(bodies[seed["pr_url"]], owner, seed["author"]):
            url = f"https://github.com/{o}/{repo}/pull/{number}"
            pr = known.get(url)
            if pr is None:
                try:
                    pr = pr_facts(o, repo, number, gh)
                except DiscoveryError:
                    pr = None
            if pr and (explicit or pr["author"] == seed["author"]):
                link(seed, pr, "named in the description")

    groups: dict[str, list[dict]] = {}
    for url, pr in known.items():
        groups.setdefault(find(url), []).append(pr)
    features = []
    for members in groups.values():
        members.sort(key=lambda pr: (not pr["seed"], pr["repo"], pr["pr_number"]))
        related, candidates = [], []
        for pr in members:
            why = ("draft" if pr["draft"] else "your own PR" if pr["author"] == viewer
                   else "opened by a bot" if pr["bot"] else "")
            if why:
                related.append(_related(pr, "draft" if pr["draft"] else "software", why))
            else:
                candidates.append(pr)
        by_repo: dict[tuple[str, str], list[dict]] = {}
        for pr in candidates:
            by_repo.setdefault((pr["owner"], pr["repo"]), []).append(pr)
        shared = [prs[0] for prs in by_repo.values() if len(prs) == 1]
        crowded = [pr for prs in by_repo.values() if len(prs) > 1 for pr in prs]
        note = "several open PRs of this feature in the repo; reviewed separately"
        # One review holds one PR per repo: a crowded watched repo yields one
        # feature per PR, and a crowded sibling repo is only listed.
        primaries = [pr for pr in crowded if pr["seed"]]
        for primary in primaries or [None]:
            prs = ([primary] if primary else []) + shared
            if not any(pr["seed"] for pr in prs):
                continue
            others = [_related(pr, "software", note) for pr in crowded if pr is not primary]
            features.append({"key": f"{prs[0]['owner']}/{prs[0]['repo']}#{prs[0]['pr_number']}",
                             "title": prs[0]["title"],
                             "jira": next(filter(None, (jira_key(pr["title"]) for pr in prs)), ""),
                             "prs": prs, "related": related + others})
    features.sort(key=lambda f: (f["prs"][0]["repo"], f["prs"][0]["pr_number"]))
    return {"viewer": viewer, "features": features, "errors": errors}


def pr_facts(owner: str, repo: str, number: int, gh=gh_graphql) -> dict | None:
    """The source-free facts of one PR (None when GitHub does not return it)."""
    node = (gh(PR_QUERY, owner=owner, repo=repo, number=number).get("repository")
            or {}).get("pullRequest")
    return _pr(node) if node else None


def _related(pr: dict, kind: str, reason: str) -> dict:
    return {"pr_url": pr["pr_url"], "repo": pr["repo"], "pr_number": pr["pr_number"],
            "title": pr["title"], "author": pr["author"], "kind": kind, "reason": reason}


def classify(feature: dict, guard) -> dict:
    """Split a feature's candidates by the RTL gate, pinning each software PR's head.

    ``guard`` is ``rtl_pr_guard.classify_pr_details``. Returns ``{"prs",
    "related", "blocked"}``: ``blocked`` says why the feature cannot be reviewed
    here at all (a watched-repo PR that is not plain software).
    """
    prs, related, blocked = [], list(feature["related"]), ""
    for pr in feature["prs"]:
        kind, reason, head, _base, _files = guard(pr["owner"], pr["repo"], pr["pr_number"])
        if kind == "software" and head:
            prs.append(dict(pr, head=head))
            continue
        related.append(_related(pr, kind, reason))
        if pr["seed"] and not blocked:
            blocked = (f"{pr['repo']}#{pr['pr_number']} is not classified as software "
                       f"({reason}); review it through Neo")
    if not prs and not blocked:
        blocked = "no PR of the feature can be reviewed in a workspace"
    return {"prs": prs, "related": related, "blocked": blocked}


def requirement(prs: list[dict]) -> dict:
    """The manifest a workspace needs for ``prs``; ValueError when one cannot host them."""
    projects = {parts[1] for parts in (pr["repo"].split(".") for pr in prs)
                if len(parts) > 2 and parts[0] == "project"}
    bases = {pr["base"] for pr in prs}
    if len(projects) > 1:
        raise ValueError("the PRs span several projects (" + ", ".join(sorted(projects)) + ")")
    if len(bases) != 1:
        raise ValueError("the PRs target different base branches (" + ", ".join(sorted(bases)) + ")")
    return {"project": projects.pop() if projects else "", "revision": bases.pop()}


def _age(stamp: str, now: float) -> float | None:
    """Seconds since an ISO time (None when it cannot be read)."""
    try:
        at = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
    except ValueError:
        return None
    return now - (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).timestamp()


def ignored(feature: dict, cfg: dict, now: float | None = None) -> tuple[str, str]:
    """('base' | 'old' | '', why) for a feature Settings keep out of automatic reviews.

    'base': one of its PRs targets a branch in ``auto_skip_bases``. 'old': every
    PR was opened more than ``auto_max_age_days`` ago (0 = no limit); the caller
    applies it to features that are not tracked yet.
    """
    now = time.time() if now is None else now
    skipped = {pr["base"] for pr in feature["prs"]} & set(cfg["auto_skip_bases"])
    if skipped:
        return "base", "targets " + ", ".join(sorted(skipped))
    limit = cfg["auto_max_age_days"]
    ages = [_age(pr.get("created_at") or "", now) for pr in feature["prs"]]
    if limit and ages and all(age is not None and age > limit * 86400 for age in ages):
        return "old", f"opened {int(min(ages) // 86400)} days ago (limit {limit} days)"
    return "", ""


def order(features: list[dict], tasks: dict[str, dict | None]) -> list[dict]:
    """The features in the order a scan should offer them its few review slots.

    Reviews with waiting feedback come first, then features never reviewed, then
    re-reviews. Within each group the repos take turns, the one whose automatic
    review started longest ago first, so no repo can use up every run.
    ``tasks`` maps a feature key to the review tracking it (or None).
    """
    last: dict[str, str] = {}
    for feature in features:
        repo, task = feature["prs"][0]["repo"], tasks.get(feature["key"]) or {}
        log = (task.get("auto_review") or {}).get("log") or [""]
        last[repo] = max(last.get(repo, ""), str(log[-1]))

    def group(feature: dict) -> int:
        task = tasks.get(feature["key"]) or {}
        if task.get("review_drafts"):
            return 0 if any(item.get("state") == "pending"
                            for item in task.get("review_feedback") or []) else 2
        return 1

    turn: dict[tuple[int, str], int] = {}
    ranked = []
    for index, feature in enumerate(features):
        repo, rank = feature["prs"][0]["repo"], group(feature)
        nth = turn[rank, repo] = turn.get((rank, repo), -1) + 1
        ranked.append((rank, nth, last[repo], index, feature))
    return [row[-1] for row in sorted(ranked, key=lambda row: row[:-1])]


OUTAGE_AFTER = 2


def outage(tasks: list[dict]) -> dict | None:
    """Automatic reviews that keep failing before they start, or None.

    Counts the failures to prepare a workspace since the last review that ran:
    ``{"failures", "since", "cause"}`` from OUTAGE_AFTER in a row.
    """
    ran, failed = "", []
    for task in tasks:
        auto = task.get("auto_review") or {}
        if auto.get("environment"):
            if task.get("status") not in ("done", "cancelled"):
                failed.append(auto)
        elif auto.get("state") in ("done", "failed"):
            ran = max(ran, str(auto.get("at") or ""))
    failed = sorted((a for a in failed if str(a.get("at") or "") > ran),
                    key=lambda a: str(a.get("at") or ""))
    count = sum(int(a["environment"]) for a in failed)
    if count < OUTAGE_AFTER:
        return None
    return {"failures": count, "since": failed[0].get("at") or "",
            "cause": failed[-1].get("detail") or ""}


REREVIEW_SETTINGS = {"others": ("auto_rereview_others", "reviews or comments by others"),
                     "author": ("auto_rereview_author", "author comments")}


def reviewed_heads(task: dict) -> dict[str, str]:
    """PR URL -> head SHA of the latest registered review that covers it."""
    heads: dict[str, str] = {}
    drafts = sorted(task.get("review_drafts") or [], key=lambda d: d.get("updated_at") or "")
    for draft in drafts:
        for entry in draft.get("heads") or []:
            if entry.get("pr_url") and entry.get("head_sha"):
                heads[entry["pr_url"]] = entry["head_sha"]
    return heads


def pending(task: dict | None, heads: dict[str, str], cfg: dict, now: float | None = None,
            committed: list[str] | None = None, updates: dict | None = None,
            feedback: bool = False) -> tuple[str, str]:
    """('review' | 'wait' | 'skip', why) for a feature whose PRs are at ``heads``.

    ``task`` is the review tracking it (None when untracked). 'wait' is
    transient and leaves no record; 'skip' with a reason is worth showing. A
    review that failed too often or was skipped at these heads is left to the
    user ("Review now") until a head moves. ``updates`` is
    ``tm.review_updates`` of the task: with no new commits, a review or a
    comment since the last review still asks for a re-review when Settings say
    so, and 'review' then comes with the reason. ``feedback``: the user's
    feedback on the report is waiting, which asks for a review whatever the
    re-review switches say.
    """
    now = time.time() if now is None else now
    why, activity = "", ""
    if task is not None:
        if task.get("status") in ("done", "cancelled"):
            return "skip", ""
        auto = task.get("auto_review") or {}
        if auto.get("state") in ("queued", "running"):
            return "skip", ""
        done = reviewed_heads(task)
        fresh = {url: sha for url, sha in heads.items() if done.get(url) != sha}
        if not fresh:
            kinds = [REREVIEW_SETTINGS[kind] for kind in (updates or {}).get("kinds") or []
                     if kind in REREVIEW_SETTINGS]
            wanted = [text for setting, text in kinds if cfg[setting]]
            if wanted:
                why, activity = (" and ".join(wanted) + " since the review",
                                 updates.get("latest") or "")
            elif not feedback:
                return "skip", ""
        elif done and not cfg["auto_rereview"] and not feedback:
            return "skip", "new commits since the review; automatic re-review is off"
        if feedback:
            why = "your feedback on the report" + (f"; {why}" if why else "")
        if auto.get("heads") == heads and (
                auto.get("state") == "skipped" or (
                    auto.get("state") == "failed"
                    and int(auto.get("attempts") or 0) >= cfg["auto_max_attempts"])):
            return "skip", ""
    quiet = cfg["auto_quiet_min"] * 60
    for at, what in [(at, "pushed") for at in committed or []] + [(activity, "last comment")]:
        age = _age(at, now) if at else None
        if age is not None and age < quiet:
            return "wait", (f"{what} {int(age // 60)} min ago "
                            f"(quiet period {cfg['auto_quiet_min']} min)")
    return "review", why


# ------------------------------------------------------------------- CLI ----
def _api(path: str, payload: dict | None = None, timeout: int = 60) -> dict:
    data = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(PORTAL + path, data=data,
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read() or b"{}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ask the Team Portal to look for HSI reviews now.")
    parser.add_argument("--dry-run", action="store_true",
                        help="only list what would be reviewed (GitHub reads, nothing queued)")
    parser.add_argument("--manual", action="store_true",
                        help="run even when automatic reviews are switched off in Settings")
    parser.add_argument("--wait", type=int, default=600, help="seconds to wait for the scan")
    args = parser.parse_args(argv)
    try:
        started = _api("/api/reviews/auto-run", {"dry_run": args.dry_run, "manual": args.manual})
        if started.get("skipped"):
            print(started["skipped"])
            return 0
        job_id, end = started["align_job"], time.monotonic() + args.wait
        while True:
            job = _api(f"/api/align/{job_id}")
            if (job.get("status") in ("done", "error", "cancelled", "approval_required")
                    or time.monotonic() > end):
                break
            time.sleep(3)
    except (urllib.error.URLError, OSError, KeyError, ValueError) as error:
        print(f"portal request failed: {error}", file=sys.stderr)
        return 1
    print(job.get("message") or job.get("status") or "no result")
    for row in job.get("repos") or []:
        print(f"  {row.get('name', '')}: {row.get('action', '')} {row.get('detail', '')}".rstrip())
    return 0 if job.get("status") == "done" else 1


if __name__ == "__main__":
    sys.exit(main())
