"""Review passes: every registered report is one, with its kind and why it ran.

The task owner derives the passes (tm.review_passes); the portal keeps what asked
for a pass on its report, hands the passes to the client with the task and shows
them on the report page.
"""

import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portal  # noqa: E402
from tests import test_portal_auto_review as base  # noqa: E402
from tests import test_portal_review_feedback as feedback  # noqa: E402

URL, URL2, HEAD, HEAD2, MOVED, ORIGIN = (base.URL, base.URL2, base.HEAD, base.HEAD2, base.MOVED,
                                         base.ORIGIN)
TEXT = "Finding 1 is wrong: the caller holds the lock."


class PassBase(feedback.FeedbackBase):
    def passes(self):
        """(n, kind, why) of each report of the review, as the client gets them."""
        task, = portal._annotate_tasks([self.task(self.tid)], portal.wm.load())
        return [(d["pass"]["n"], d["pass"]["kind"], d["pass"]["why"]) for d in task["review_drafts"]]

    def label(self, url):
        head = next(h for h in self.first["heads"] if h["pr_url"] == url)
        return f"{head['repo']}#{head['pr_number']}"


class PassTests(PassBase):
    def test_the_task_payload_says_which_pass_each_report_is(self):
        self.assertEqual(self.passes(), [(1, "review", "first review")])
        task, = portal._annotate_tasks([self.task(self.tid)], portal.wm.load())
        self.assertEqual(task["review_drafts"][0]["pass"]["of"], 1)
        # Derived for the payload only: the store keeps no pass.
        self.assertNotIn("pass", self.task(self.tid)["review_drafts"][0])

    def test_a_pass_keeps_what_asked_for_it(self):
        portal.start_auto_review(self.tid, why="requested with Review now")
        self.run_queued()
        self.assertEqual(self.passes()[1], (2, "re-review", "requested with Review now"))
        self.assertEqual([d.get("reason") for d in self.task(self.tid)["review_drafts"]],
                         [None, "requested with Review now"])

    def test_new_commits_are_named_by_the_pr_they_moved(self):
        self.github[URL]["head"] = MOVED
        self.heads[URL] = MOVED
        portal.start_auto_review(self.tid)
        self.run_queued()
        self.assertEqual(self.passes()[1], (2, "re-review", f"new commits in {self.label(URL)}"))
        self.assertNotIn("reason", self.task(self.tid)["review_drafts"][1])

    def test_a_pass_run_for_feedback_alone_is_a_revision(self):
        portal.review_feedback(self.tid, "add", TEXT)
        self.run_queued()
        self.assertEqual(self.passes()[1], (2, "revision", "your feedback"))
        self.assertNotIn("reason", self.task(self.tid)["review_drafts"][1])

    def test_a_pass_that_registers_nothing_is_not_a_pass(self):
        self.writes = False
        portal.start_auto_review(self.tid, why="requested with Review now")
        self.run_queued()
        self.assertEqual(self.passes(), [(1, "review", "first review")])


class StartedByTests(PassBase):
    def setUp(self):
        super().setUp()
        prs = [self.github[URL], self.github[URL2]]
        feature = {"key": f"{prs[0]['owner']}/{prs[0]['repo']}#1", "title": prs[0]["title"],
                   "jira": "SW-11", "prs": prs, "related": []}
        patch.object(portal.review_auto, "discover", lambda repos: {
            "viewer": "me", "features": [feature], "errors": []}).start()
        self.settings(auto_review=True, auto_quiet_min=0)

    def scan(self):
        job = self.jobs[portal.start_auto_review_scan()["align_job"]]
        portal.run_auto_review_scan(job)
        return job

    def test_the_scan_hands_its_reason_to_the_pass(self):
        with portal.tm.task_store.transaction() as data:
            portal.tm.find_task(data, self.tid)["review_drafts"][0]["updated_at"] = \
                "2026-01-01T00:00:00+00:00"
        self.discussion[URL] = {"comments": [{"login": "dev", "at": "2026-06-01T00:00:00Z",
                                              "bot": False}]}
        self.github[URL]["updated_at"] = "2099-01-01T00:00:00Z"
        self.scan()
        self.assertEqual(self.queued[-1]["why"], "author comments since the review")
        self.run_queued()
        self.assertEqual(self.passes()[1], (2, "re-review", "author comments since the review"))

    def test_feedback_applied_by_the_scan_is_told_once(self):
        portal.tm.add_review_feedback(self.tid, TEXT)
        self.scan()
        self.assertEqual(self.queued[-1]["why"], "your feedback on the report")
        self.run_queued()
        self.assertEqual(self.passes()[1], (2, "revision", "your feedback"))

    def test_review_now_says_it_was_requested(self):
        request = feedback.handler()
        body = json.dumps({"task_id": self.tid}).encode()
        request.path = "/api/reviews/auto-review"
        request.headers = dict(ORIGIN, **{"Content-Length": str(len(body))})
        request.rfile = io.BytesIO(body)
        request._send = lambda code, text, *args: (code, json.loads(text))
        self.assertEqual(request.do_POST()[0], 200)
        self.assertEqual(self.queued[-1]["why"], "requested with Review now")


class PageTests(PassBase):
    def page(self, draft):
        draft = portal.tm.read_review_draft(self.tid, draft["id"])
        task = self.task(self.tid)
        return portal.render_review_draft(draft, "", portal.review_pass_nav(draft, task))

    def test_the_report_page_says_which_pass_it_is_and_links_its_neighbours(self):
        self.assertIn('<p class="review-meta review-pass"><b>Pass 1 of 1</b> · review: first review</p>',
                      self.page(self.first))
        portal.start_auto_review(self.tid, why="asked <again> & again")
        self.run_queued()
        portal.review_feedback(self.tid, "add", TEXT)
        self.run_queued()
        first, second, third = self.task(self.tid)["review_drafts"]
        link = lambda draft, text: f'<a href="/review-drafts/{self.tid}/{draft["id"]}">{text}</a>'  # noqa: E731
        self.assertIn("<b>Pass 1 of 3</b> · review: first review · " + link(second, "Pass 2 →")
                      + " · " + link(third, "newest") + "</p>", self.page(first))
        self.assertIn("<b>Pass 2 of 3</b> · re-review: asked &lt;again&gt; &amp; again · "
                      + link(first, "← Pass 1") + " · " + link(third, "Pass 3 →"), self.page(second))
        last = self.page(third)
        self.assertIn("<b>Pass 3 of 3</b> · revision: your feedback · " + link(second, "← Pass 2")
                      + "</p>", last)
        self.assertNotIn("newest</a>", last)

    def test_a_report_outside_the_review_s_passes_gets_no_line(self):
        draft = portal.tm.read_review_draft(self.tid, self.first["id"])
        self.assertEqual(portal.review_pass_nav(draft, None), "")
        self.assertEqual(portal.review_pass_nav(dict(draft, id="0" * 32), self.task(self.tid)), "")
        self.assertNotIn("review-pass", portal.render_review_draft(draft))


if __name__ == "__main__":
    unittest.main()
