"""Automatic HSI reviews: discovery, bundling, the RTL split and when a review is due."""
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import review_auto  # noqa: E402

ORG = "Example"
HSI = f"{ORG}/ip.d2d.sw.fw"
CFG = {"auto_rereview": True, "auto_max_attempts": 2, "auto_quiet_min": 20,
       "auto_rereview_author": True, "auto_rereview_others": False,
       "auto_max_age_days": 30, "auto_skip_bases": ["a1_power_on_branch"]}
NOW = 1_800_000_000.0


def node(repo, number, title="Change", author="dev", branch="feature/x", head=None, base="main",
         draft=False, state="OPEN", body="", bot=False, committed="2026-01-01T00:00:00Z",
         created="2026-01-01T00:00:00Z", updated="2026-01-02T00:00:00Z"):
    return {"number": number, "title": title, "url": f"https://github.com/{ORG}/{repo}/pull/{number}",
            "isDraft": draft, "state": state, "headRefName": branch,
            "headRefOid": head or f"{number:040x}", "baseRefName": base, "body": body,
            "createdAt": created, "updatedAt": updated,
            "additions": 10, "deletions": 2, "changedFiles": 3,
            "author": {"login": author, "__typename": "Bot" if bot else "User"},
            "repository": {"name": repo, "owner": {"login": ORG}},
            "commits": {"nodes": [{"commit": {"committedDate": committed}}]}}


def url(repo, number):
    return f"https://github.com/{ORG}/{repo}/pull/{number}"


class FakeGitHub:
    """Answers the three metadata queries from an in-memory list of PR nodes."""

    def __init__(self, nodes, viewer="me", fail=()):
        self.nodes, self.viewer, self.fail, self.queries = nodes, viewer, set(fail), []

    def __call__(self, query, **variables):
        self.queries.append(variables)
        if "pullRequests(" in query:
            if variables["repo"] in self.fail:
                raise review_auto.DiscoveryError("GitHub request failed: boom")
            mine = [n for n in self.nodes if n["repository"]["name"] == variables["repo"]
                    and n["state"] == "OPEN"]
            return {"viewer": {"login": self.viewer}, "repository": {"pullRequests": {
                "pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": mine}}}
        if "search(" in query:
            words = variables["q"].split()
            hits = [n for n in self.nodes if n["state"] == "OPEN"]
            for word in words:
                if word.startswith("author:"):
                    hits = [n for n in hits if n["author"]["login"] == word[7:]]
                elif word.startswith("head:"):
                    hits = [n for n in hits if n["headRefName"] == word[5:]]
                elif ":" not in word:
                    hits = [n for n in hits if word in n["title"]]
            return {"search": {"nodes": hits}}
        found = next((n for n in self.nodes if n["repository"]["name"] == variables["repo"]
                      and n["number"] == variables["number"]), None)
        return {"repository": {"pullRequest": found}}


def features(nodes, repos=(HSI,), **kw):
    return review_auto.discover(list(repos), FakeGitHub(nodes, **kw))


class DiscoveryTests(unittest.TestCase):
    def test_only_open_ready_prs_of_other_people_seed_a_feature(self):
        found = features([
            node("ip.d2d.sw.fw", 1, "SW-11 ready"),
            node("ip.d2d.sw.fw", 2, "SW-12 draft", draft=True, branch="b2"),
            node("ip.d2d.sw.fw", 3, "SW-13 mine", author="me", branch="b3"),
            node("ip.d2d.sw.fw", 4, "SW-14 bot", author="dependabot[bot]", branch="b4"),
            node("ip.d2d.sw.fw", 5, "SW-15 app", bot=True, branch="b5"),
            node("ip.d2d.sw.fw", 6, "SW-16 closed", state="CLOSED", branch="b6"),
            node("ip.other.sw.fw", 7, "SW-17 elsewhere", branch="b7"),
        ])
        self.assertEqual([f["key"] for f in found["features"]], [f"{ORG}/ip.d2d.sw.fw#1"])
        self.assertEqual((found["viewer"], found["errors"]), ("me", []))
        feature = found["features"][0]
        self.assertEqual((feature["jira"], feature["title"], feature["related"]),
                         ("SW-11", "SW-11 ready", []))
        self.assertEqual(feature["prs"][0]["head"], f"{1:040x}")

    def test_prs_are_bundled_by_jira_key_branch_and_description(self):
        found = features([
            node("ip.d2d.sw.fw", 1, "SW-11 hsi part", branch="feature/a",
                 body=f"Depends on {ORG}/ip.tools.sw#30\nSee also {ORG}/ip.docs.sw#40"),
            node("project.iridium.sw.fw", 10, "SW-11: project part", author="other", branch="zz"),
            node("ip.infra.sw.fw", 20, "infra half", branch="feature/a"),
            node("ip.infra.sw.fw", 21, "unrelated", branch="feature/a", author="other"),
            node("ip.tools.sw", 30, "tools", author="third", branch="t"),
            node("ip.docs.sw", 40, "docs by someone else", author="fourth", branch="d"),
            node("ip.x.sw.fw", 50, "SW-110 near miss", branch="q"),
        ])
        self.assertEqual(len(found["features"]), 1)
        feature = found["features"][0]
        self.assertEqual([pr["pr_url"] for pr in feature["prs"]],
                         [url("ip.d2d.sw.fw", 1), url("ip.infra.sw.fw", 20),
                          url("ip.tools.sw", 30), url("project.iridium.sw.fw", 10)])
        via = {pr["repo"]: pr["via"] for pr in feature["prs"]}
        self.assertEqual(via["project.iridium.sw.fw"], ["Jira SW-11"])
        self.assertEqual(via["ip.infra.sw.fw"], ["branch feature/a"])
        self.assertEqual(via["ip.tools.sw"], ["named in the description"])
        self.assertTrue(feature["prs"][0]["seed"])
        self.assertFalse(any(pr["seed"] for pr in feature["prs"][1:]))

    def test_generic_branches_and_placeholder_keys_do_not_bundle(self):
        found = features([
            node("ip.d2d.sw.fw", 1, "SW-0 cleanup", branch="main"),
            node("ip.infra.sw.fw", 2, "SW-0 other", branch="main"),
        ])
        self.assertEqual([[pr["pr_number"] for pr in f["prs"]] for f in found["features"]], [[1]])
        self.assertEqual(review_auto.jira_key("NOJIRA-5 x"), "")
        self.assertEqual(review_auto.jira_key("fix [HSI-204] and SW-9"), "HSI-204")

    def test_drafts_and_own_prs_of_a_feature_are_listed_not_reviewed(self):
        found = features([
            node("ip.d2d.sw.fw", 1, "SW-11 hsi"),
            node("ip.infra.sw.fw", 2, "SW-11 draft half", draft=True, branch="o"),
            node("ip.se.sw.fw", 3, "SW-11 my half", author="me", branch="p"),
        ])
        feature = found["features"][0]
        self.assertEqual([pr["pr_number"] for pr in feature["prs"]], [1])
        self.assertEqual({r["pr_number"]: (r["kind"], r["reason"]) for r in feature["related"]},
                         {2: ("draft", "draft"), 3: ("software", "your own PR")})

    def test_several_prs_of_one_repo_are_split_into_one_review_each(self):
        found = features([
            node("ip.d2d.sw.fw", 1, "SW-11 part one", branch="a"),
            node("ip.d2d.sw.fw", 2, "SW-11 part two", branch="b"),
            node("ip.infra.sw.fw", 3, "SW-11 shared", branch="c"),
            node("ip.tools.sw", 4, "SW-11 tool a", branch="d"),
            node("ip.tools.sw", 5, "SW-11 tool b", branch="e"),
        ])
        self.assertEqual([[pr["pr_number"] for pr in f["prs"]] for f in found["features"]],
                         [[1, 3], [2, 3]])
        first = found["features"][0]
        self.assertEqual(sorted(r["pr_number"] for r in first["related"]), [2, 4, 5])
        self.assertTrue(all("reviewed separately" in r["reason"] for r in first["related"]))

    def test_two_watched_repos_of_one_feature_are_one_review(self):
        found = features([node("ip.d2d.sw.fw", 1, "SW-11 a"),
                          node("ip.se.sw.fw", 2, "SW-11 b", branch="other")],
                         repos=(HSI, f"{ORG}/ip.se.sw.fw"))
        self.assertEqual([[pr["pr_number"] for pr in f["prs"]] for f in found["features"]], [[1, 2]])

    def test_a_failing_repo_is_reported_and_the_rest_still_scanned(self):
        found = features([node("ip.d2d.sw.fw", 1, "SW-11 a")],
                         repos=(f"{ORG}/ip.se.sw.fw", HSI), fail=("ip.se.sw.fw",))
        self.assertEqual(len(found["features"]), 1)
        self.assertEqual(len(found["errors"]), 1)
        self.assertIn("ip.se.sw.fw", found["errors"][0])

    def test_body_links_only_count_in_the_same_org(self):
        links = review_auto.body_links(
            f"requires https://github.com/{ORG}/a.b/pull/3\nsee Elsewhere/x#4 and {ORG}/c#5", ORG, "dev")
        self.assertEqual(links, [(ORG, "a.b", 3, True), (ORG, "c", 5, False)])


def guard(kinds):
    def classify(owner, repo, number):
        kind = kinds.get(number, "software")
        return kind, f"{kind} by metadata", f"{number + 100:040x}", "f" * 40, []
    return classify


class ClassifyTests(unittest.TestCase):
    def feature(self, *nodes):
        return features(list(nodes))["features"][0]

    def test_software_prs_get_the_gates_head_and_keep_their_base_branch(self):
        result = review_auto.classify(self.feature(node("ip.d2d.sw.fw", 1, "SW-11 a")), guard({}))
        self.assertEqual(result["blocked"], "")
        self.assertEqual((result["prs"][0]["head"], result["prs"][0]["base"]),
                         (f"{101:040x}", "main"))

    def test_a_non_software_sibling_is_only_listed(self):
        feature = self.feature(node("ip.d2d.sw.fw", 1, "SW-11 a"),
                               node("ip.d2d.hw.rtl", 2, "SW-11 rtl", branch="r"))
        result = review_auto.classify(feature, guard({2: "rtl"}))
        self.assertEqual([pr["pr_number"] for pr in result["prs"]], [1])
        self.assertEqual([(r["pr_number"], r["kind"]) for r in result["related"]], [(2, "rtl")])
        self.assertEqual(result["blocked"], "")

    def test_a_watched_pr_that_is_not_software_blocks_the_feature(self):
        feature = self.feature(node("ip.d2d.sw.fw", 1, "SW-11 a"),
                               node("ip.infra.sw.fw", 2, "SW-11 b", branch="r"))
        result = review_auto.classify(feature, guard({1: "unknown"}))
        self.assertEqual([pr["pr_number"] for pr in result["prs"]], [2])
        self.assertIn("review it through Neo", result["blocked"])
        result = review_auto.classify(self.feature(node("ip.d2d.sw.fw", 1, "SW-11 a")),
                                      guard({1: "rtl"}))
        self.assertEqual(result["prs"], [])
        self.assertTrue(result["blocked"])


class RequirementTests(unittest.TestCase):
    def test_project_and_base_come_from_the_prs(self):
        prs = [{"repo": "ip.d2d.sw.fw", "base": "main"}, {"repo": "project.iridium.sw.fw", "base": "main"}]
        self.assertEqual(review_auto.requirement(prs), {"project": "iridium", "revision": "main"})
        self.assertEqual(review_auto.requirement(prs[:1]), {"project": "", "revision": "main"})
        with self.assertRaisesRegex(ValueError, "different base branches"):
            review_auto.requirement([prs[0], {"repo": "ip.x.sw.fw", "base": "release"}])
        with self.assertRaisesRegex(ValueError, "several projects"):
            review_auto.requirement([prs[1], {"repo": "project.atlantic.sw.fw", "base": "main"}])


class PendingTests(unittest.TestCase):
    heads = {"u1": "a" * 40}

    def task(self, reviewed=None, auto=None, status="in-progress"):
        drafts = [{"updated_at": "2026-01-01", "heads": [{"pr_url": u, "head_sha": s}
                                                         for u, s in reviewed.items()]}] if reviewed else []
        return {"id": "T-1", "status": status, "review_drafts": drafts, "auto_review": auto or {}}

    def pending(self, task, heads=None, committed=None, updates=None, **cfg):
        return review_auto.pending(task, heads or self.heads, dict(CFG, **cfg), now=NOW,
                                   committed=committed, updates=updates)

    def test_untracked_and_unreviewed_features_are_due(self):
        self.assertEqual(self.pending(None), ("review", ""))
        self.assertEqual(self.pending(self.task()), ("review", ""))

    def test_reviewed_heads_closed_and_in_flight_reviews_are_left_alone(self):
        self.assertEqual(self.pending(self.task(reviewed=self.heads))[0], "skip")
        self.assertEqual(self.pending(self.task(status="done"))[0], "skip")
        for state in ("queued", "running"):
            self.assertEqual(self.pending(self.task(auto={"state": state}))[0], "skip")

    def test_a_moved_head_is_reviewed_again_unless_switched_off(self):
        task = self.task(reviewed={"u1": "b" * 40})
        self.assertEqual(self.pending(task), ("review", ""))
        verdict, why = self.pending(task, auto_rereview=False)
        self.assertEqual(verdict, "skip")
        self.assertIn("re-review is off", why)
        # A PR added to the feature after the review counts as new code too.
        self.assertEqual(self.pending(self.task(reviewed=self.heads),
                                      {"u1": "a" * 40, "u2": "c" * 40})[0], "review")

    def test_failures_and_skips_at_the_same_heads_are_not_retried_forever(self):
        failed = {"state": "failed", "attempts": 1, "heads": self.heads}
        self.assertEqual(self.pending(self.task(auto=failed))[0], "review")
        self.assertEqual(self.pending(self.task(auto=dict(failed, attempts=2)))[0], "skip")
        self.assertEqual(self.pending(self.task(auto={"state": "skipped", "heads": self.heads}))[0],
                         "skip")
        moved = {"state": "skipped", "heads": {"u1": "9" * 40}}
        self.assertEqual(self.pending(self.task(auto=moved))[0], "review")

    def test_a_fresh_push_waits_for_the_quiet_period(self):
        from datetime import datetime, timezone
        recent = datetime.fromtimestamp(NOW - 300, timezone.utc).isoformat().replace("+00:00", "Z")
        old = datetime.fromtimestamp(NOW - 7200, timezone.utc).isoformat()
        verdict, why = self.pending(None, committed=[old, recent])
        self.assertEqual(verdict, "wait")
        self.assertIn("5 min ago", why)
        self.assertEqual(self.pending(None, committed=[old, "", "garbage"])[0], "review")
        self.assertEqual(self.pending(None, committed=[recent], auto_quiet_min=0)[0], "review")


    def test_activity_since_the_review_asks_for_a_re_review_when_settings_say_so(self):
        task = self.task(reviewed=self.heads)
        author = {"kinds": ["author"], "latest": "2020-01-01T00:00:00Z"}
        others = {"kinds": ["others"], "latest": "2020-01-01T00:00:00Z"}
        self.assertEqual(self.pending(task, updates=author),
                         ("review", "author comments since the review"))
        self.assertEqual(self.pending(task, updates=author, auto_rereview_author=False)[0], "skip")
        self.assertEqual(self.pending(task, updates=others)[0], "skip")
        self.assertEqual(self.pending(task, updates=others, auto_rereview_others=True),
                         ("review", "reviews or comments by others since the review"))
        both = {"kinds": ["code", "others", "author"], "latest": ""}
        self.assertEqual(self.pending(task, updates=both, auto_rereview_others=True)[1],
                         "reviews or comments by others and author comments since the review")
        # Nothing new, or a kind this module does not know, changes nothing.
        self.assertEqual(self.pending(task, updates={"kinds": [], "latest": ""})[0], "skip")
        self.assertEqual(self.pending(task, updates={"kinds": ["code"], "latest": ""})[0], "skip")
        # A moved head stays a plain re-review, whatever was said meanwhile.
        self.assertEqual(self.pending(self.task(reviewed={"u1": "b" * 40}), updates=author),
                         ("review", ""))

    def test_activity_waits_for_the_quiet_period_and_respects_earlier_failures(self):
        from datetime import datetime, timezone
        recent = datetime.fromtimestamp(NOW - 240, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        task = self.task(reviewed=self.heads)
        verdict, why = self.pending(task, updates={"kinds": ["author"], "latest": recent})
        self.assertEqual(verdict, "wait")
        self.assertIn("last comment 4 min ago", why)
        stuck = self.task(reviewed=self.heads,
                          auto={"state": "failed", "attempts": 2, "heads": self.heads})
        self.assertEqual(self.pending(stuck, updates={"kinds": ["author"], "latest": ""})[0], "skip")
        for state in ("queued", "running"):
            busy = self.task(reviewed=self.heads, auto={"state": state})
            self.assertEqual(self.pending(busy, updates={"kinds": ["author"], "latest": ""})[0],
                             "skip")


class IgnoredTests(unittest.TestCase):
    def feature(self, *prs):
        return {"prs": [{"base": base, "created_at": created} for base, created in prs]}

    def stamp(self, days):
        from datetime import datetime, timezone
        return datetime.fromtimestamp(NOW - days * 86400, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def ignored(self, feature, **cfg):
        return review_auto.ignored(feature, dict(CFG, **cfg), now=NOW)

    def test_a_pr_on_a_skipped_branch_leaves_the_feature_out(self):
        kind, why = self.ignored(self.feature(("main", self.stamp(1)),
                                              ("a1_power_on_branch", self.stamp(1))))
        self.assertEqual(kind, "base")
        self.assertIn("a1_power_on_branch", why)
        self.assertEqual(self.ignored(self.feature(("a1_power_on_branch", self.stamp(1))),
                                      auto_skip_bases=[]), ("", ""))

    def test_a_feature_is_old_only_when_every_pr_is_past_the_limit(self):
        kind, why = self.ignored(self.feature(("main", self.stamp(45)), ("main", self.stamp(31))))
        self.assertEqual(kind, "old")
        self.assertIn("31 days ago (limit 30 days)", why)
        self.assertEqual(self.ignored(self.feature(("main", self.stamp(45)),
                                                   ("main", self.stamp(29)))), ("", ""))
        self.assertEqual(self.ignored(self.feature(("main", self.stamp(400))),
                                      auto_max_age_days=0), ("", ""))
        # An unreadable or missing date never hides a feature.
        self.assertEqual(self.ignored(self.feature(("main", ""))), ("", ""))
        self.assertEqual(self.ignored(self.feature(("main", "garbage"))), ("", ""))

    def test_discovery_carries_the_dates_the_filters_need(self):
        found = features([node("ip.d2d.sw.fw", 5, created="2026-03-01T10:00:00Z",
                               updated="2026-03-04T11:00:00Z")])
        pr = found["features"][0]["prs"][0]
        self.assertEqual((pr["created_at"], pr["updated_at"]),
                         ("2026-03-01T10:00:00Z", "2026-03-04T11:00:00Z"))


class CliTests(unittest.TestCase):
    def run_cli(self, argv, replies):
        calls = []

        def api(path, payload=None, timeout=60):
            calls.append((path, payload))
            return replies.pop(0)
        out = io.StringIO()
        with patch.object(review_auto, "_api", api), patch("sys.stdout", out), \
                patch.object(review_auto.time, "sleep", lambda s: None):
            code = review_auto.main(argv)
        return code, out.getvalue(), calls

    def test_switched_off_is_a_clean_no_op(self):
        code, out, calls = self.run_cli([], [{"ok": True, "skipped": "automatic reviews are off"}])
        self.assertEqual((code, calls), (0, [("/api/reviews/auto-run",
                                              {"dry_run": False, "manual": False})]))
        self.assertIn("are off", out)

    def test_it_follows_the_scan_and_prints_its_rows(self):
        job = {"status": "done", "message": "2 open feature(s)",
               "repos": [{"name": "o/r#1", "action": "queued", "detail": "T-7"}]}
        code, out, calls = self.run_cli(["--dry-run"], [{"ok": True, "align_job": "action-1"},
                                                         {"status": "running"}, job])
        self.assertEqual(code, 0)
        self.assertEqual(calls[0][1], {"dry_run": True, "manual": False})
        self.assertEqual(calls[1][0], "/api/align/action-1")
        self.assertIn("o/r#1: queued T-7", out)
        code, _, _ = self.run_cli([], [{"ok": True, "align_job": "a"},
                                      {"status": "error", "message": "gh down"}])
        self.assertEqual(code, 1)

    def test_only_metadata_fields_are_requested(self):
        for query in (review_auto.LIST_QUERY, review_auto.SEARCH_QUERY, review_auto.PR_QUERY):
            for word in ("files(", "patch", "diff", "reviewThreads", "comments("):
                self.assertNotIn(word, query)
        self.assertNotIn("body", review_auto.SEARCH_QUERY)
        self.assertEqual(json.loads(json.dumps(review_auto.GENERIC_BRANCHES, default=sorted)),
                         sorted(review_auto.GENERIC_BRANCHES))


if __name__ == "__main__":
    unittest.main()
