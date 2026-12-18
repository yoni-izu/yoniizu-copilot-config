"""What changed on a PR since it was reviewed: commits, other reviewers, the author."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import tm

BEFORE, AFTER, LATER = "2000-01-01T00:00:00Z", "2099-01-01T00:00:00Z", "2099-02-01T00:00:00Z"
OPEN = ({"merged": False, "state": "open"}, [])


def seen(head="a" * 40, reviews=(), comments=(), author="dev"):
    def item(login, at, state=None, bot=False):
        entry = {"login": login, "at": at, "bot": bot}
        return dict(entry, state=state) if state else entry
    return {"head": head, "author": author,
            "reviews": [item(*r) for r in reviews], "comments": [item(*c) for c in comments]}


class PrUpdatesTests(unittest.TestCase):
    since = "2026-12-01T10:00:00+00:00"

    def updates(self, found, head="a" * 40):
        return tm.pr_updates(self.since, head, "me", found)

    def test_nothing_new_is_an_empty_record(self):
        found = seen(reviews=[("bob", "2026-11-30T10:00:00Z", "APPROVED")],
                     comments=[("dev", "2026-12-01T09:59:59Z")])
        updates = self.updates(found)
        self.assertEqual(tm.update_kinds(updates), [])
        self.assertEqual(tm.updates_text(updates), "")
        self.assertEqual((updates["since"], updates["head"], updates["latest"]),
                         (self.since, "a" * 40, ""))

    def test_commits_other_reviewers_and_the_author_are_told_apart(self):
        found = seen(head="b" * 40,
                     reviews=[("bob", "2026-12-02T10:00:00Z", "CHANGES_REQUESTED"),
                              ("dev", "2026-12-03T10:00:00Z", "COMMENTED"),
                              ("me", "2026-12-04T10:00:00Z", "COMMENTED"),
                              ("ci[bot]", "2026-12-04T11:00:00Z", "COMMENTED", True)],
                     comments=[("carol", "2026-12-02T11:00:00Z"), ("dev", "2026-12-05T10:00:00Z"),
                               ("me", "2026-12-06T10:00:00Z")])
        updates = self.updates(found)
        self.assertEqual(tm.update_kinds(updates), ["code", "others", "author"])
        self.assertEqual(updates["reviews"],
                         [{"by": "bob", "state": "CHANGES_REQUESTED", "at": "2026-12-02T10:00:00Z"}])
        self.assertEqual((updates["comments"], updates["author"]), (1, 2))
        self.assertEqual(updates["latest"], "2026-12-05T10:00:00Z")
        self.assertEqual(tm.updates_text(updates),
                         "new commits · bob requested changes · 1 comment(s) by others · "
                         "2 author comment(s)")

    def test_an_unknown_reviewed_head_never_reads_as_new_commits(self):
        self.assertFalse(self.updates(seen(head="b" * 40), head="")["code"])


class ReviewUpdatesStoreTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.drafts = self.root / "drafts"
        self.drafts.mkdir()
        for module, name, value in (
            (tm.task_store, "DB_PATH", self.root / "tasks.db"),
            (tm.task_store, "LEGACY", self.root / "no-legacy.json"),
            (tm, "review_drafts_root", lambda: self.drafts),
            (tm, "gh_me", lambda: "me"),
        ):
            mock = patch.object(module, name, value)
            mock.start()
            self.addCleanup(mock.stop)
        self.url = "https://github.com/example/repo/pull/1"
        self.other = "https://github.com/example/other/pull/2"
        with tm.task_store.transaction() as data:
            data["tasks"] = [
                {"id": "T-001", "title": "Review", "category": "code-review",
                 "status": "in-progress", "notes": [],
                 "reviews": [{"pr_url": url, "owner": "example", "repo": repo, "pr_number": number,
                              "review_status": "pending"}
                             for url, repo, number in ((self.url, "repo", 1),
                                                       (self.other, "other", 2))]}]
        self.sha = "a" * 40

    def attach(self, name="first.md", sha=None):
        path = self.drafts / name
        path.write_text("# Review", encoding="utf-8")
        return tm.attach_review_draft("T-001", str(path), {self.url: sha or self.sha})

    def task(self):
        return tm.load()["tasks"][0]

    def discussion(self, found):
        return patch.object(tm, "_fetch_pr_discussion", return_value=found)

    def test_the_baseline_is_the_last_report_else_the_posted_review(self):
        task = self.task()
        review, other = task["reviews"]
        self.assertEqual(tm.review_baseline(task, review), ("", ""))
        other["my_review"] = {"at": "2026-12-01T10:00:00Z", "head_sha": "c" * 40}
        self.assertEqual(tm.review_baseline(task, other), ("2026-12-01T10:00:00Z", "c" * 40))
        draft = self.attach()
        task = self.task()
        self.assertEqual(tm.review_baseline(task, task["reviews"][0]),
                         (draft["updated_at"], self.sha))
        self.assertEqual(tm.review_baseline(task, task["reviews"][1]), ("", ""))

    def test_refresh_reads_only_reviewed_prs_and_stores_what_changed(self):
        self.attach()
        found = seen(head="b" * 40, reviews=[("dev", AFTER, "COMMENTED")])
        with self.discussion(found) as fetch:
            result = tm.refresh_review_updates("T-001")
        fetch.assert_called_once_with("example", "repo", 1)
        self.assertEqual(result["kinds"], ["code", "author"])
        self.assertEqual(result["latest"], AFTER)
        self.assertEqual(result["text"], "repo#1: new commits · 1 author comment(s)")
        review, other = self.task()["reviews"]
        self.assertTrue(review["updates"]["code"])
        self.assertNotIn("updates", other)

    def test_a_new_report_starts_the_count_again(self):
        self.attach()
        with self.discussion(seen(comments=[("bob", AFTER)])):
            self.assertEqual(tm.refresh_review_updates("T-001")["kinds"], ["others"])
        self.attach("second.md")
        task = self.task()
        self.assertNotIn("updates", task["reviews"][0])
        self.assertEqual(tm.review_updates(task), {"kinds": [], "latest": "", "text": ""})

    def test_a_record_against_an_earlier_review_and_a_resolved_pr_do_not_count(self):
        self.attach()
        with tm.task_store.transaction() as data:
            review = data["tasks"][0]["reviews"][0]
            review["updates"] = tm.pr_updates("2020-01-01T00:00:00Z", self.sha, "me",
                                              seen(comments=[("bob", AFTER)]))
        self.assertEqual(tm.review_updates(self.task())["kinds"], [])
        with self.discussion(seen(comments=[("bob", AFTER)])):
            tm.refresh_review_updates("T-001")
        self.assertEqual(tm.review_updates(self.task())["kinds"], ["others"])
        with tm.task_store.transaction() as data:
            data["tasks"][0]["reviews"][0]["merged"] = True
        self.assertEqual(tm.review_updates(self.task())["kinds"], [])

    def test_unreadable_github_keeps_the_stored_record(self):
        self.attach()
        with self.discussion(seen(comments=[("bob", AFTER)])):
            tm.refresh_review_updates("T-001")
        with patch.object(tm, "_fetch_pr_discussion", side_effect=RuntimeError("boom")):
            self.assertEqual(tm.refresh_review_updates("T-001")["kinds"], ["others"])
        with self.assertRaises(ValueError):
            tm.refresh_review_updates("T-999")

    def scan(self, found):
        with patch.object(tm, "_fetch_pr_review_state", return_value=OPEN), \
                self.discussion(found) as fetch:
            return tm.portal_review_scan(), fetch

    def test_the_review_scan_records_and_reports_updates_once(self):
        result, fetch = self.scan(seen(comments=[("bob", AFTER)]))
        fetch.assert_not_called()                      # nothing was reviewed yet
        self.assertEqual(result["updated"], [])
        self.attach()
        result, fetch = self.scan(seen(comments=[("bob", AFTER)]))
        fetch.assert_called_once_with("example", "repo", 1)
        self.assertEqual(result["updated"], ["T-001 repo#1: 1 comment(s) by others"])
        self.assertEqual(self.task()["reviews"][0]["updates"]["comments"], 1)
        # The same state again is stored but not announced; more of it is.
        self.assertEqual(self.scan(seen(comments=[("bob", AFTER)]))[0]["updated"], [])
        result, _ = self.scan(seen(comments=[("bob", AFTER), ("dev", LATER)]))
        self.assertEqual(result["updated"],
                         ["T-001 repo#1: 1 comment(s) by others · 1 author comment(s)"])
        self.assertEqual(self.scan(seen(comments=[("bob", BEFORE)]))[0]["updated"], [])
        self.assertEqual(tm.review_updates(self.task())["kinds"], [])

    def test_the_review_scan_survives_an_unreadable_discussion(self):
        self.attach()
        with patch.object(tm, "_fetch_pr_review_state", return_value=OPEN), \
                patch.object(tm, "_fetch_pr_discussion", side_effect=RuntimeError("boom")):
            result = tm.portal_review_scan()
        self.assertEqual((result["scanned"], result["errors"], result["updated"]), (2, [], []))


if __name__ == "__main__":
    unittest.main()
