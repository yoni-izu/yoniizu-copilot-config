"""Handled reviews: my posted review or a mark by hand, until something newer comes in."""
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import tm

# The reports of these tests are written now: EARLY is before them, the others after.
EARLY, POSTED, LATER = "2026-12-01T10:00:00Z", "2099-01-01T10:00:00Z", "2099-02-01T10:00:00Z"
A, B = "a" * 40, "b" * 40


class ReviewHandledTests(unittest.TestCase):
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
                                                       (self.other, "other", 2))]},
                {"id": "T-002", "title": "Task", "category": "development", "status": "todo"}]

    def task(self):
        return tm.load()["tasks"][0]

    def edit(self, change):
        with tm.task_store.transaction() as data:
            change(data["tasks"][0])

    def handled(self, wake=tm.HANDLED_WAKE_KINDS):
        return tm.review_handled(self.task(), wake)

    def post(self, at=POSTED, head=A, urls=None):
        def change(task):
            for review in task["reviews"]:
                if review["pr_url"] in (urls or (self.url, self.other)):
                    review["my_review"] = {"event": "COMMENT", "at": at, "head_sha": head}
        self.edit(change)

    def mark(self, at=POSTED):
        """Mark by hand, then move the mark to ``at`` so that later looks are later."""
        result = tm.set_review_handled("T-001", True)
        self.edit(lambda task: task["handled_mark"].update(at=at))
        return result

    def look(self, url=None, checked=LATER, **found):
        """Store an ``updates`` record of the PR as a scan at ``checked`` would."""
        def change(task):
            review = next(r for r in task["reviews"] if r["pr_url"] == (url or self.url))
            record = {"since": tm.watch_baseline(task, review)[0], "head": A, "checked_at": checked,
                      "code": False, "reviews": [], "comments": 0, "author": 0, "latest": "",
                      "author_latest": "", "others_latest": ""}
            review["updates"] = dict(record, **found)
        self.edit(change)

    def attach(self, name="first.md", heads=None):
        path = self.drafts / name
        path.write_text("# Review", encoding="utf-8")
        return tm.attach_review_draft("T-001", str(path), heads or {self.url: A, self.other: A})

    def test_a_review_nobody_touched_is_not_handled(self):
        self.assertEqual(self.handled(), {"handled": False, "how": "", "at": "", "back": []})

    def test_my_review_on_every_open_pr_handles_it(self):
        self.post(urls=(self.url,))
        self.assertEqual(self.handled(), {"handled": False, "how": "posted", "at": POSTED, "back": []})
        self.post(at=LATER, urls=(self.other,))
        self.assertEqual(self.handled(), {"handled": True, "how": "posted", "at": LATER, "back": []})

    def test_a_merged_pr_needs_no_review_of_mine(self):
        self.post(urls=(self.url,))
        self.edit(lambda task: task["reviews"][1].update(merged=True))
        self.assertTrue(self.handled()["handled"])

    def test_a_closed_review_is_never_handled(self):
        self.post()
        self.edit(lambda task: task.update(status="done"))
        self.assertFalse(self.handled()["handled"])

    def test_a_newer_pass_brings_a_posted_review_back_until_it_is_posted(self):
        self.post(at=EARLY)
        self.attach()
        result = self.handled()
        self.assertFalse(result["handled"])
        self.assertEqual(result["back"], ["repo#1: a new review pass was written",
                                          "other#2: a new review pass was written"])
        self.post(at="2099-01-01T00:00:00Z")
        self.assertTrue(self.handled()["handled"])

    def test_a_pass_written_in_the_second_of_the_mark_is_not_newer(self):
        self.attach()
        written = self.task()["review_drafts"][0]["updated_at"]
        self.edit(lambda task: task["review_drafts"][0].update(
            updated_at=written[:19] + ".900000+00:00"))
        self.mark(at=written[:19] + "Z")
        self.assertTrue(self.handled()["handled"])

    def test_marking_by_hand_handles_it_without_touching_the_review_status(self):
        result = tm.set_review_handled("T-001", True)
        self.assertEqual((result["handled"], result["how"], result["back"]), (True, "marked", []))
        task = self.task()
        self.assertEqual(task["handled_mark"]["prs"], {self.url: "", self.other: ""})
        self.assertEqual([r["review_status"] for r in task["reviews"]], ["pending", "pending"])
        self.assertEqual(task["status"], "in-progress")
        self.assertIn("review marked handled by hand", task["notes"][-1])

    def test_the_mark_keeps_the_head_last_seen_on_github(self):
        self.attach(heads={self.url: A, self.other: A})
        self.look(head=B, code=True)
        self.edit(lambda task: task.update(auto_review={"heads": {self.other: B}}))
        tm.set_review_handled("T-001", True)
        self.assertEqual(self.task()["handled_mark"]["prs"], {self.url: B, self.other: A})

    def test_only_what_comes_in_after_the_mark_brings_it_back(self):
        self.attach()
        self.look(author=1, latest=EARLY, author_latest=EARLY)
        self.mark()
        self.assertTrue(self.handled()["handled"])
        self.look(author=2, latest=LATER, author_latest=LATER)
        self.assertEqual(self.handled()["back"], ["repo#1: the author commented"])

    def test_reviews_by_others_count_only_when_asked(self):
        self.attach()
        self.mark()
        self.look(reviews=[{"by": "bob", "state": "APPROVED", "at": LATER}], comments=1,
                  latest=LATER, others_latest=LATER)
        self.assertTrue(self.handled()["handled"])
        self.assertEqual(self.handled(("code", "author", "others"))["back"],
                         ["repo#1: others reviewed or commented"])
        self.assertTrue(self.handled(())["handled"])

    def test_an_updates_record_without_per_kind_times_falls_back_to_latest(self):
        self.attach()
        self.mark()
        self.look(author=1, latest=LATER)
        self.edit(lambda task: [task["reviews"][0]["updates"].pop(key)
                                for key in ("author_latest", "others_latest")])
        self.assertEqual(self.handled()["back"], ["repo#1: the author commented"])

    def test_new_commits_seen_after_the_mark_bring_it_back(self):
        self.attach()
        self.look(checked=EARLY)
        self.mark()
        self.look(head=B, code=True, checked=LATER)
        self.assertEqual(self.handled()["back"], ["repo#1: new commits"])
        self.assertTrue(self.handled(("author",))["handled"])

    def test_a_look_from_before_my_review_says_nothing_about_its_head(self):
        self.attach()
        self.look(head=A, checked=EARLY)
        self.post(at="2099-01-01T00:00:00Z", head=B)
        self.assertTrue(self.handled()["handled"])

    def test_a_pr_added_after_the_mark_brings_it_back(self):
        self.mark()
        added = "https://github.com/example/third/pull/3"
        self.edit(lambda task: task["reviews"].append(
            {"pr_url": added, "owner": "example", "repo": "third", "pr_number": 3,
             "review_status": "pending"}))
        self.assertEqual(self.handled()["back"],
                         ["third#3: added since the review was marked handled"])

    def test_needs_my_attention_voids_the_post_and_the_mark_until_a_later_one(self):
        self.post(at=EARLY)
        self.mark(at=EARLY)
        result = tm.set_review_handled("T-001", False)
        self.assertEqual(result, {"handled": False, "how": "", "at": "", "back": []})
        self.assertEqual(self.task()["handled_mark"]["state"], "open")
        self.assertIn("needs my attention", self.task()["notes"][-1])
        self.post(at="2099-01-01T00:00:00Z")
        self.assertEqual(self.handled()["how"], "posted")
        self.assertTrue(self.handled()["handled"])

    def test_a_review_put_aside_without_a_report_is_watched_from_the_mark(self):
        task = self.task()
        self.assertEqual(tm.watch_baseline(task, task["reviews"][0]), ("", ""))
        self.mark(at=EARLY)
        task = self.task()
        self.assertEqual(tm.watch_baseline(task, task["reviews"][0]), (EARLY, ""))
        found = {"head": A, "author": "dev", "reviews": [], "comments": []}
        with patch.object(tm, "_fetch_pr_discussion", return_value=found):
            tm.refresh_review_updates("T-001")
        task = self.task()
        self.assertEqual(task["reviews"][0]["updates"]["since"], EARLY)
        self.assertEqual(task["handled_mark"]["prs"], {self.url: A, self.other: A})
        self.assertEqual(tm.review_updates(task)["kinds"], [])       # not a review: no re-review
        self.assertTrue(self.handled()["handled"])
        found = dict(found, head=B, comments=[{"login": "dev", "at": LATER, "bot": False}])
        with patch.object(tm, "_fetch_pr_discussion", return_value=found):
            tm.refresh_review_updates("T-001")
        self.edit(lambda task: [r["updates"].update(checked_at=LATER) for r in task["reviews"]])
        self.assertEqual(self.handled()["back"],
                         ["repo#1: new commits", "repo#1: the author commented",
                          "other#2: new commits", "other#2: the author commented"])
        self.assertEqual(tm.review_updates(self.task())["kinds"], [])

    def test_the_updates_record_tells_when_the_author_and_others_were_last_heard(self):
        found = {"head": A, "author": "dev",
                 "reviews": [{"login": "bob", "at": "2026-12-02T10:00:00Z", "state": "APPROVED"}],
                 "comments": [{"login": "dev", "at": "2026-12-03T10:00:00Z"},
                              {"login": "carol", "at": "2026-12-02T12:00:00Z"}]}
        updates = tm.pr_updates(EARLY, A, "me", found)
        self.assertEqual((updates["author_latest"], updates["others_latest"], updates["latest"]),
                         ("2026-12-03T10:00:00Z", "2026-12-02T12:00:00Z", "2026-12-03T10:00:00Z"))
        quiet = tm.pr_updates(LATER, A, "me", found)
        self.assertEqual((quiet["author_latest"], quiet["others_latest"]), ("", ""))

    def test_what_cannot_be_marked(self):
        with self.assertRaises(LookupError):
            tm.set_review_handled("T-002", True)
        with self.assertRaises(LookupError):
            tm.set_review_handled("T-999", True)
        self.edit(lambda task: [r.update(merged=True) for r in task["reviews"]])
        with self.assertRaisesRegex(ValueError, "no open PR"):
            tm.set_review_handled("T-001", True)
        self.edit(lambda task: task.update(status="cancelled"))
        with self.assertRaisesRegex(ValueError, "closed"):
            tm.set_review_handled("T-001", True)
        self.assertNotIn("handled_mark", self.task())

    def test_the_cli_marks_and_clears(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), patch.object(sys, "argv", ["tm.py", "review-handled", "T-001"]):
            self.assertEqual(tm.main(), 0)
        self.assertTrue(json.loads(out.getvalue())["handled"])
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), patch.object(
                sys, "argv", ["tm.py", "review-handled", "T-001", "--clear"]):
            self.assertEqual(tm.main(), 0)
        self.assertFalse(json.loads(out.getvalue())["handled"])
        with contextlib.redirect_stderr(err), patch.object(
                sys, "argv", ["tm.py", "review-handled", "T-002"]):
            self.assertEqual(tm.main(), 1)
        self.assertIn("not changed", err.getvalue())


if __name__ == "__main__":
    unittest.main()
