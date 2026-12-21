"""Automatic feature reviews: tracking PR bundles and the auto-review state."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import tm


def pr(repo, number, **extra):
    return dict({"pr_url": f"https://github.com/acme/{repo}/pull/{number}", "author": "dev",
                 "branch": "feat", "title": f"[SW-12] {repo} part", "files_changed": 2,
                 "additions": 10, "deletions": 1}, **extra)


class FeatureReviewTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        for name, value in (("DB_PATH", root / "tasks.db"), ("LEGACY", root / "no-legacy.json")):
            mock = patch.object(tm.task_store, name, value)
            mock.start()
            self.addCleanup(mock.stop)
        self.addCleanup(patch.stopall)
        patch.object(tm.subprocess, "run", side_effect=AssertionError("no GitHub call")).start()

    def task(self, ident):
        return tm.find_task(tm.load(), ident)

    def test_a_bundle_becomes_one_review_and_is_not_tracked_twice(self):
        related = [{"pr_url": "https://github.com/acme/ip.x.hw.rtl/pull/4", "repo": "ip.x.hw.rtl",
                    "pr_number": 4, "title": "rtl", "author": "dev", "kind": "rtl",
                    "reason": "RTL repo", "body": "never stored"}]
        first = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7), pr("ip.infra.sw.fw", 9)],
                                         related=related)
        self.assertEqual((first["created"], first["closed"], len(first["added"])), (True, False, 2))
        task = self.task(first["task_id"])
        self.assertEqual((task["category"], task["status"], task["jira"], task["source"]),
                         ("code-review", "todo", "SW-12", "auto-hsi"))
        self.assertEqual([(r["repo"], r["pr_number"], r["review_status"]) for r in task["reviews"]],
                         [("ip.d2d.sw.fw", 7, "pending"), ("ip.infra.sw.fw", 9, "pending")])
        self.assertEqual(task["related_prs"], [{k: v for k, v in related[0].items() if k != "body"}])
        again = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7), pr("ip.infra.sw.fw", 9)])
        self.assertEqual((again["task_id"], again["created"], again["added"]),
                         (first["task_id"], False, []))
        self.assertEqual(len(tm.load()["tasks"]), 1)

    def test_a_new_sibling_joins_the_open_review_but_never_a_second_pr_of_a_repo(self):
        first = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7)])
        grown = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7), pr("ip.se.sw.fw", 3)])
        self.assertEqual((grown["task_id"], grown["added"]),
                         (first["task_id"], ["https://github.com/acme/ip.se.sw.fw/pull/3"]))
        clash = tm.ensure_feature_review([pr("ip.se.sw.fw", 3), pr("ip.d2d.sw.fw", 8)])
        self.assertEqual((clash["task_id"], clash["added"], clash["prs"]),
                         (first["task_id"], [], ["https://github.com/acme/ip.se.sw.fw/pull/3"]))
        with self.assertRaisesRegex(ValueError, "one PR per repo"):
            tm.ensure_feature_review([pr("ip.d2d.sw.fw", 1), pr("ip.d2d.sw.fw", 2)])
        with self.assertRaises(ValueError):
            tm.ensure_feature_review([{"pr_url": "https://example.com/x"}])

    def test_a_review_the_user_closed_stays_closed(self):
        first = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7)])
        with tm.task_store.transaction() as data:
            tm.find_task(data, first["task_id"])["status"] = "cancelled"
        again = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7), pr("ip.se.sw.fw", 3)])
        self.assertEqual((again["task_id"], again["closed"], again["created"], again["added"]),
                         (first["task_id"], True, False, []))
        self.assertEqual(len(tm.load()["tasks"]), 1)

    def test_auto_review_state_counts_attempts_per_head_and_runs_per_day(self):
        tid = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7)])["task_id"]
        url = "https://github.com/acme/ip.d2d.sw.fw/pull/7"
        tm.set_auto_review(tid, "queued", heads={url: "a" * 40})
        tm.set_auto_review(tid, "running", "in review_01", run="r1", slot="review_01", started=True)
        auto = tm.set_auto_review(tid, "failed", "timed out")
        self.assertEqual((auto["state"], auto["detail"], auto["attempts"], auto["run"], auto["slot"],
                          auto["heads"]), ("failed", "timed out", 1, "r1", "review_01", {url: "a" * 40}))
        tm.set_auto_review(tid, "running", heads={url: "a" * 40}, started=True)
        self.assertEqual(self.task(tid)["auto_review"]["attempts"], 2)
        tm.set_auto_review(tid, "queued", heads={url: "b" * 40})
        self.assertEqual(self.task(tid)["auto_review"]["attempts"], 0)
        self.assertEqual(tm.auto_review_starts(), 2)
        self.assertEqual(tm.auto_review_starts("1999-01-01"), 0)
        with self.assertRaises(ValueError):
            tm.set_auto_review(tid, "posted")
        with self.assertRaises(LookupError):
            tm.set_auto_review("T-999", "queued")

    def test_token_use_adds_up_per_review_and_per_day_and_survives_state_changes(self):
        tid = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7)])["task_id"]
        other = tm.ensure_feature_review([pr("ip.se.sw.fw", 3, branch="other")])["task_id"]
        self.assertEqual(tm.auto_review_tokens(), 0)
        auto = tm.add_auto_review_usage(tid, "r1", {"input": 10, "output": 200, "cache_read": 3000,
                                                    "cache_write": 40000}, "claude-opus-5-5")
        self.assertEqual(auto["tokens"], 43210)
        entry = auto["usage"][0]
        self.assertEqual((entry["run"], entry["total"], entry["model"], entry["cache_read"]),
                         ("r1", 43210, "claude-opus-5-5", 3000))
        self.assertTrue(entry["at"].startswith(tm.date.today().isoformat()))
        tm.add_auto_review_usage(tid, "r2", {"output": 790})
        # The same run recorded again replaces its figures, it is not counted twice.
        auto = tm.add_auto_review_usage(tid, "r1", {"input": 10, "output": 200})
        self.assertEqual((auto["tokens"], [e["run"] for e in auto["usage"]]), (1000, ["r2", "r1"]))
        tm.add_auto_review_usage(other, "r3", {"cache_read": 5000})
        self.assertEqual(tm.auto_review_tokens(), 6000)
        self.assertEqual(tm.auto_review_tokens("1999-01-01"), 0)
        auto = tm.set_auto_review(tid, "queued", heads={"u": "b" * 40})
        self.assertEqual((auto["tokens"], len(auto["usage"])), (1000, 2))
        for bad in ({"input": -1}, {"output": 1.5}, {"cache_read": True}, {"cache_write": "9"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                tm.add_auto_review_usage(tid, "r4", bad)
        with self.assertRaises(ValueError):
            tm.add_auto_review_usage(tid, " ", {"input": 1})
        with self.assertRaises(LookupError):
            tm.add_auto_review_usage("T-999", "r4", {"input": 1})
        self.assertEqual(self.task(tid)["auto_review"]["tokens"], 1000)

    def test_the_total_outlives_the_runs_that_are_kept(self):
        tid = tm.ensure_feature_review([pr("ip.d2d.sw.fw", 7)])["task_id"]
        for n in range(tm.AUTO_REVIEW_LOG + 3):
            auto = tm.add_auto_review_usage(tid, f"r{n}", {"output": 10})
        self.assertEqual((auto["tokens"], len(auto["usage"]), auto["usage"][0]["run"]),
                         (10 * (tm.AUTO_REVIEW_LOG + 3), tm.AUTO_REVIEW_LOG, "r3"))


if __name__ == "__main__":
    unittest.main()
