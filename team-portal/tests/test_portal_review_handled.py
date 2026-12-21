"""Handled reviews in the portal: what the Reviews payload says, the "back on"
switches of Settings and the route of the menu's Mark handled / Needs my attention.

The mark and the rule live in tm.py (its own tests cover them); here only the
portal's side. Nothing reaches GitHub: the base fakes every outside call.
"""
import io
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import portal  # noqa: E402
import test_portal_auto_review as base  # noqa: E402
from test_portal_auto_review import HEAD, HEAD2, MOVED, ORIGIN, URL, URL2  # noqa: E402
from test_portal_review_feedback import handler  # noqa: E402

LATER = "2099-01-01T10:00:00Z"


class HandledBase(base.Base):
    def setUp(self):
        super().setUp()
        self.tid = self.add_review(URL, URL2)

    def handled(self):
        task, = portal._annotate_tasks([self.task(self.tid)], portal.wm.load())
        return task["handled"]

    def look(self, **found):
        """What a scan after the mark stores about the first PR."""
        with portal.tm.task_store.transaction() as data:
            task = next(t for t in data["tasks"] if t["id"] == self.tid)
            review = task["reviews"][0]
            review["updates"] = dict(
                {"since": portal.tm.watch_baseline(task, review)[0], "head": HEAD,
                 "checked_at": LATER, "code": False, "reviews": [], "comments": 0, "author": 0,
                 "latest": "", "author_latest": "", "others_latest": ""}, **found)


class PayloadTests(HandledBase):
    def test_a_review_carries_its_handled_state_and_other_tasks_none(self):
        self.assertEqual(self.handled(), {"handled": False, "how": "", "at": "", "back": []})
        portal.tm.set_review_handled(self.tid, True)
        got = self.handled()
        self.assertEqual((got["handled"], got["how"], got["back"]), (True, "marked", []))
        self.assertEqual(got["at"], self.task(self.tid)["handled_mark"]["at"])
        plain, = portal._annotate_tasks([{"id": "T-900", "category": "development"}], portal.wm.load())
        self.assertNotIn("handled", plain)

    def test_my_posted_review_handles_it(self):
        self.write_review(self.tid, {URL: HEAD, URL2: HEAD2})
        with portal.tm.task_store.transaction() as data:
            for review in next(t for t in data["tasks"] if t["id"] == self.tid)["reviews"]:
                review["my_review"] = {"event": "APPROVE", "at": LATER, "head_sha": HEAD}
        self.assertEqual(self.handled(), {"handled": True, "how": "posted", "at": LATER, "back": []})

    def test_settings_choose_what_brings_a_handled_review_back(self):
        self.assertEqual(portal.handled_wake_kinds(), ("code", "author"))
        self.write_review(self.tid, {URL: HEAD, URL2: HEAD2})       # the mark knows the heads
        portal.tm.set_review_handled(self.tid, True)
        self.look(head=MOVED, code=True, author=1, comments=1,
                  reviews=[{"by": "bob", "state": "APPROVED", "at": LATER}],
                  latest=LATER, author_latest=LATER, others_latest=LATER)
        repo = self.task(self.tid)["reviews"][0]["repo"]
        self.assertEqual(self.handled()["back"],
                         [f"{repo}#1: new commits", f"{repo}#1: the author commented"])
        self.settings(handled_back_others=True, handled_back_code=False)
        self.assertEqual(portal.handled_wake_kinds(), ("others", "author"))
        self.assertEqual(self.handled()["back"],
                         [f"{repo}#1: the author commented", f"{repo}#1: others reviewed or commented"])
        self.settings(handled_back_others=False, handled_back_author=False)
        self.assertEqual(portal.handled_wake_kinds(), ())
        self.assertEqual((self.handled()["handled"], self.handled()["back"]), (True, []))

    def test_the_switches_are_validated(self):
        for key in ("handled_back_code", "handled_back_author", "handled_back_others"):
            with self.assertRaises(portal.portal_settings.SettingsError):
                self.settings(**{key: "yes"})
        self.assertEqual(portal.handled_wake_kinds(), ("code", "author"))


class RouteTests(HandledBase):
    def call(self, payload, headers=ORIGIN):
        request = handler()
        body = json.dumps(payload).encode()
        request.path = "/api/reviews/handled"
        request.headers = dict(headers, **{"Content-Length": str(len(body))})
        request.rfile = io.BytesIO(body)
        request._send = lambda code, text, *args: (code, json.loads(text))
        return request.do_POST()

    def test_the_route_marks_and_brings_back(self):
        code, out = self.call({"task_id": self.tid, "handled": True})
        self.assertEqual((code, out["ok"], out["handled"]["handled"], out["handled"]["how"]),
                         (200, True, True, "marked"))
        self.assertEqual(self.task(self.tid)["handled_mark"]["state"], "handled")
        self.assertTrue(self.handled()["handled"])
        code, out = self.call({"task_id": self.tid, "handled": False})
        self.assertEqual((code, out["handled"]), (200, {"handled": False, "how": "", "at": "", "back": []}))
        self.assertEqual(self.task(self.tid)["handled_mark"]["state"], "open")
        # Marking reads nothing from GitHub and starts nothing.
        self.assertEqual((self.discussion_reads, self.queued, self.ws_calls), ([], [], []))

    def test_the_answer_follows_the_settings(self):
        self.call({"task_id": self.tid, "handled": True})
        self.look(reviews=[{"by": "bob", "state": "APPROVED", "at": LATER}],
                  latest=LATER, others_latest=LATER)
        self.settings(handled_back_others=True)
        code, out = self.call({"task_id": self.tid, "handled": False})
        self.assertEqual((code, out["handled"]["handled"]), (200, False))

    def test_bad_requests_change_nothing(self):
        for payload, status, error in (
                ({"task_id": "nope", "handled": True}, 400, "task_id must be a review id"),
                ({"handled": True}, 400, "task_id must be a review id"),
                ({"task_id": self.tid}, 400, "handled must be true or false"),
                ({"task_id": self.tid, "handled": "yes"}, 400, "handled must be true or false"),
                ({"task_id": "T-999", "handled": True}, 404, "T-999"),
        ):
            code, out = self.call(payload)
            self.assertEqual(code, status, payload)
            self.assertIn(error, out["error"])
        code, out = self.call({"task_id": self.tid, "handled": True},
                              dict(ORIGIN, Origin="http://evil.example"))
        self.assertEqual((code, out["error"]), (403, "cross-origin request rejected"))
        self.assertNotIn("handled_mark", self.task(self.tid))

    def test_a_closed_review_is_refused(self):
        with portal.tm.task_store.transaction() as data:
            next(t for t in data["tasks"] if t["id"] == self.tid)["status"] = "done"
        code, out = self.call({"task_id": self.tid, "handled": True})
        self.assertEqual((code, out["error"]), (400, "the review is closed"))


if __name__ == "__main__":
    unittest.main()
