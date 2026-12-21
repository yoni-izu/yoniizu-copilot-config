"""Feedback on a review's report: saved through the task owner, shown to the next
review pass, settled when that pass registers the revised report, and turned
into lessons for the reviewer.

Nothing here reaches GitHub, Claude, a real workspace or the real knowledge
base: the review run and the workspace actions are the fakes of the automatic
review tests, and the knowledge base is a temporary directory.
"""
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portal  # noqa: E402
from tests import test_portal_auto_review as base  # noqa: E402

URL, URL2, HEAD, HEAD2, MOVED, ORIGIN = (base.URL, base.URL2, base.HEAD, base.HEAD2, base.MOVED,
                                         base.ORIGIN)
EVIL = {"Origin": "http://evil.example", "Host": "127.0.0.1:8787"}
TEXT = "Finding 1 is wrong:\nthe caller holds the lock"


class FeedbackBase(base.Base):
    def setUp(self):
        super().setUp()
        self.tid = self.add_review(URL, URL2)
        self.heads = {URL: HEAD, URL2: HEAD2}
        self.prompts: list[str] = []
        self.writes = True
        self.kb = [{"GEN-001": ("Old rule", "a")}]     # what each look at the KB returns
        self.kb_reads = 0

        def pin(ws_dir, prs, revision):
            return [dict(p, path=f"src/{p['repo']}", local_branch=p["branch"]) for p in prs]

        def claude(job, name, ws_path, prompt, cfg, cancel, task=None):
            self.prompts.append(prompt)
            if self.writes:
                self.write_review(self.tid, self.heads, name=f"pass{len(self.prompts)}")
            return ""

        def marks():
            self.kb_reads += 1
            return self.kb[min(self.kb_reads, len(self.kb)) - 1]

        patch.object(portal, "_pin_heads", pin).start()
        patch.object(portal, "_claude_review", claude).start()
        patch.object(portal, "_kb_marks", marks).start()
        patch.object(portal.tm, "release_task_slot").start()     # recording a post frees the slot
        self.first = self.write_review(self.tid, self.heads, name="first")

    def run_queued(self):
        job = self.queued[-1]
        job["status"] = "running"
        portal.run_auto_review(job)
        return job

    def feedback(self):
        return self.task(self.tid).get("review_feedback") or []


class FeedbackTests(FeedbackBase):
    def test_feedback_is_saved_and_starts_a_revision_of_the_report(self):
        out = portal.review_feedback(self.tid, "add", TEXT)
        job = self.queued[-1]
        self.assertEqual((out["saved"], out["queued"], out["waiting"], out["job"], out["workspace"]),
                         (True, True, 1, job["id"], "review_01"))
        self.assertEqual((job["kind"], job["title"]), ("auto-review", f"Revise {self.tid} · review_01"))
        item, = self.feedback()
        self.assertEqual((item["state"], item["text"], item["draft_id"]),
                         ("pending", TEXT, self.first["id"]))

    def test_the_run_is_told_the_feedback_what_was_posted_and_to_teach_the_reviewer(self):
        portal.review_feedback(self.tid, "add", TEXT)
        self.run_queued()
        prompt = self.prompts[0]
        for text in ("revision with the user's feedback", "Revising with the user's feedback",
                     str(self.drafts / self.first["file"]), "> Finding 1 is wrong:",
                     "> the caller holds the lock", "Nothing of that report was posted",
                     "The heads have not moved since that report", "**teach the reviewer**",
                     "do Step 7 only for the feedback", "`Lessons:` list",
                     "Never post anything to GitHub"):
            self.assertIn(text, prompt)
        for text in ("This is a **re-review**", "the walkthrough and Step 7 (memoir)"):
            self.assertNotIn(text, prompt)
        # A report that was partly posted and whose PR moved on since.
        latest = self.task(self.tid)["review_drafts"][-1]
        portal.tm.record_review_post(self.tid, latest["id"], [
            {"pr_url": URL, "event": "COMMENT", "comments": 2}])
        self.github[URL] = base.pr(head=MOVED)
        self.heads = {URL: MOVED, URL2: HEAD2}
        portal.review_feedback(self.tid, "add", "Too many style nits")
        self.run_queued()
        prompt = self.prompts[1]
        for text in ("> Too many style nits",
                     "already posted: ip.d2d.sw.fw#1: comment with 2 comment(s)", "(`reply_to`)",
                     "The heads moved since that report, so this is also a re-review",
                     f"reviewed head `{MOVED}`"):
            self.assertIn(text, prompt)
        self.assertNotIn(TEXT.splitlines()[0], prompt)      # applied feedback is not sent again

    def test_a_registered_revision_settles_the_feedback_and_records_what_it_taught(self):
        self.kb = [{"GEN-001": ("Old rule", "a")},
                   {"GEN-001": ("Old rule", "b"), "GEN-002": ("Check the caller's locking", "c")}]
        portal.review_feedback(self.tid, "add", TEXT)
        job = self.run_queued()
        self.assertEqual(job["status"], "done")
        self.assertIn("revised with 1 feedback note(s), 2 lesson(s) for the reviewer", job["message"])
        task = self.task(self.tid)
        item, = task["review_feedback"]
        self.assertEqual((item["state"], item["applied_draft"]),
                         ("applied", task["review_drafts"][-1]["id"]))
        self.assertNotEqual(item["applied_draft"], self.first["id"])
        self.assertEqual(item["lessons"], ["sharpened: Old rule (GEN-001)",
                                           "new: Check the caller's locking (GEN-002)"])
        self.assertEqual(portal.tm.pending_review_feedback(task), [])
        self.assertTrue(any("review feedback applied (1)" in note and "Check the caller's locking"
                            in note for note in task["notes"]))
        self.assertEqual(self.holders, {})                  # the workspace is released as usual

    def test_learning_from_feedback_can_be_switched_off(self):
        self.settings(auto_feedback_teach=False)
        portal.review_feedback(self.tid, "add", TEXT)
        job = self.run_queued()
        prompt = self.prompts[0]
        self.assertIn("> Finding 1 is wrong:", prompt)
        self.assertIn("Do not update the knowledge base for this feedback", prompt)
        self.assertIn("Skip Step 5 (presenting), the walkthrough and Step 7 (memoir)", prompt)
        self.assertNotIn("teach the reviewer", prompt)
        self.assertEqual(self.kb_reads, 0)
        item, = self.feedback()
        self.assertEqual((item["state"], item.get("lessons") or []), ("applied", []))
        self.assertIn("revised with 1 feedback note(s)", job["message"])
        self.assertNotIn("lesson(s)", job["message"])

    def test_learning_from_feedback_is_a_setting_that_ships_on(self):
        store = portal.portal_settings
        self.assertIs(store.load()["reviews"]["auto_feedback_teach"], True)
        with self.assertRaises(store.SettingsError):
            self.settings(auto_feedback_teach="yes")
        self.settings(auto_feedback_teach=False)
        self.assertIs(store.load()["reviews"]["auto_feedback_teach"], False)

    def test_a_pass_that_registers_nothing_keeps_the_feedback_waiting(self):
        self.writes = False
        portal.review_feedback(self.tid, "add", TEXT)
        self.assertEqual(self.run_queued()["status"], "error")
        self.assertEqual([item["state"] for item in self.feedback()], ["pending"])
        self.writes = True
        out = portal.review_feedback(self.tid, "apply")
        self.assertEqual((out["saved"], out["queued"], out["waiting"]), (False, True, 1))
        self.run_queued()
        self.assertIn("> Finding 1 is wrong:", self.prompts[1])
        self.assertEqual([item["state"] for item in self.feedback()], ["applied"])

    def test_feedback_stays_saved_when_no_review_can_start_now(self):
        self.holders.update(review_01="T-500", review_02="T-501")
        out = portal.review_feedback(self.tid, "add", TEXT)
        self.assertEqual((out["saved"], out["queued"], out["waiting"]), (True, False, 1))
        self.assertIn("review_01, review_02", out["reason"])
        self.holders.clear()
        self.holders["review_02"] = self.tid                # taken on by hand
        out = portal.review_feedback(self.tid, "apply")
        self.assertEqual(out["queued"], False)
        self.assertIn("assigned by hand", out["reason"])
        self.assertEqual(self.queued, [])
        self.holders.clear()
        self.assertTrue(portal.review_feedback(self.tid, "apply")["queued"])
        # More feedback while that review waits in the queue rides along with it.
        out = portal.review_feedback(self.tid, "add", "Too many style nits")
        self.assertEqual((out["saved"], out["queued"], out["waiting"]), (True, False, 2))
        self.assertIn("already queued", out["reason"])
        self.assertEqual(len(self.queued), 1)
        self.run_queued()
        self.assertIn("> Too many style nits", self.prompts[0])
        self.assertEqual([item["state"] for item in self.feedback()], ["applied", "applied"])

    def test_feedback_needs_text_and_something_waiting_and_can_be_withdrawn(self):
        with self.assertRaisesRegex(ValueError, "empty"):
            portal.review_feedback(self.tid, "add", "  \n ")
        with self.assertRaisesRegex(ValueError, "no feedback is waiting"):
            portal.review_feedback(self.tid, "apply")
        with self.assertRaisesRegex(ValueError, "add, apply or drop"):
            portal.review_feedback(self.tid, "post")
        with self.assertRaises(LookupError):
            portal.review_feedback("T-999", "add", TEXT)
        self.assertEqual(self.queued, [])
        self.holders.update(review_01="T-500", review_02="T-501")
        portal.review_feedback(self.tid, "add", TEXT)
        ident = self.feedback()[0]["id"]
        self.assertEqual(portal.review_feedback(self.tid, "drop", feedback_id=ident),
                         {"saved": False, "queued": False, "waiting": 0})
        self.assertEqual(self.feedback(), [])
        with self.assertRaisesRegex(ValueError, "unknown feedback"):
            portal.review_feedback(self.tid, "drop", feedback_id=ident)


class PendingTests(unittest.TestCase):
    cfg = {"auto_rereview": False, "auto_rereview_author": True, "auto_rereview_others": False,
           "auto_max_attempts": 2, "auto_quiet_min": 0}

    def pending(self, heads=None, **kw):
        task = dict({"status": "in-progress", "review_drafts": [
            {"updated_at": "2026-01-01T00:00:00Z", "heads": [{"pr_url": URL, "head_sha": HEAD}]}]},
            **kw.pop("task", {}))
        return portal.review_auto.pending(task, heads or {URL: HEAD}, self.cfg, **kw)

    def test_waiting_feedback_asks_for_a_review_whatever_the_re_review_switches_say(self):
        self.assertEqual(self.pending(), ("skip", ""))
        self.assertEqual(self.pending(feedback=True), ("review", "your feedback on the report"))
        self.assertEqual(self.pending({URL: MOVED})[0], "skip")
        self.assertEqual(self.pending({URL: MOVED}, feedback=True),
                         ("review", "your feedback on the report"))
        updates = {"kinds": ["author"], "latest": "2026-01-02T00:00:00Z"}
        self.assertEqual(self.pending(feedback=True, updates=updates),
                         ("review", "your feedback on the report; author comments since the review"))

    def test_it_never_restarts_a_review_in_flight_or_one_that_keeps_failing(self):
        for auto in ({"state": "queued"}, {"state": "running"},
                     {"state": "failed", "attempts": 2, "heads": {URL: HEAD}}):
            self.assertEqual(self.pending(feedback=True, task={"auto_review": auto}), ("skip", ""))
        self.assertEqual(self.pending(feedback=True, task={"status": "done"}), ("skip", ""))


class ScanTests(FeedbackBase):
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

    def test_the_scan_revises_a_reviewed_feature_whose_feedback_still_waits(self):
        self.scan()
        self.assertEqual([job["kind"] for job in self.queued], ["auto-review-scan"])
        portal.tm.add_review_feedback(self.tid, TEXT)        # saved, no review could start
        self.scan()
        review = self.queued[-1]
        self.assertEqual((review["kind"], review["task_id"], review["title"]),
                         ("auto-review", self.tid, f"Revise {self.tid} · review_01"))
        self.run_queued()
        self.assertIn("> Finding 1 is wrong:", self.prompts[0])
        self.assertEqual([item["state"] for item in self.feedback()], ["applied"])


class KnowledgeBaseTests(unittest.TestCase):
    TOPIC = ("---\ntopic: general\ntitle: General\nprefix: GEN\n---\n## Lessons\n"
             "### [GEN-001] Old rule\nText.\n")
    TEAM = "---\ntopic: team\ntitle: Team\nprefix: TM\n---\n## Lessons\n### [TM-001] Precedent\nText.\n"

    def test_new_and_sharpened_entries_are_the_lessons_and_team_topics_are_not(self):
        if portal.review_kb is None:
            self.skipTest("pr-review is not installed")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for folder, text in (("topics", self.TOPIC), ("team", self.TEAM)):
                (root / folder).mkdir()
                (root / folder / "one.md").write_text(text, encoding="utf-8")
            with patch.object(portal.review_kb, "kb_root", lambda explicit=None: root):
                before = portal._kb_marks()
                (root / "topics/one.md").write_text(
                    self.TOPIC.replace("Text.", "Sharper text.")
                    + "### [GEN-002] Check the caller's locking\nBody.\n", encoding="utf-8")
                (root / "team/one.md").write_text(
                    self.TEAM + "### [TM-002] Another precedent\nText.\n", encoding="utf-8")
                after = portal._kb_marks()
        self.assertEqual(sorted(before), ["GEN-001"])
        self.assertEqual(portal._kb_lessons(before, after),
                         ["sharpened: Old rule (GEN-001)", "new: Check the caller's locking (GEN-002)"])
        self.assertEqual(portal._kb_lessons(before, before), [])
        self.assertEqual(portal._kb_lessons(None, after), [])
        with patch.object(portal.review_kb, "kb_root", lambda explicit=None: Path(directory)):
            self.assertIsNone(portal._kb_marks())           # an unreadable KB is not a failure


def handler():
    captured = {}

    class CaptureServer:
        def __init__(self, address, handler_class):
            captured["handler"] = handler_class
            raise RuntimeError("captured")

    with patch("http.server.ThreadingHTTPServer", CaptureServer), \
            patch.object(portal, "_server_running", return_value=None):
        try:
            portal.cmd_serve(SimpleNamespace(status=False, stop=False, port=0))
        except RuntimeError:
            pass
    return object.__new__(captured["handler"])


class RouteTests(FeedbackBase):
    def call(self, payload, headers=ORIGIN):
        request = handler()
        body = json.dumps(payload).encode()
        request.path = "/api/reviews/feedback"
        request.headers = dict(headers, **{"Content-Length": str(len(body))})
        request.rfile = io.BytesIO(body)
        request._send = lambda code, text, *args: (code, json.loads(text))
        return request.do_POST()

    def form(self, body, draft=None, headers=ORIGIN):
        """(status, Location) of a post of the report page's feedback form."""
        request, sent = handler(), {"headers": {}}
        data = body.encode()
        request.path = f"/review-drafts/{self.tid}/{draft or self.first['id']}/feedback"
        request.headers = dict(headers, **{"Content-Length": str(len(data)),
                                           "Content-Type": "application/x-www-form-urlencoded"})
        request.rfile = io.BytesIO(data)
        request._send = lambda code, text, *args: sent.update(code=code)
        request.send_response = lambda code: sent.update(code=code)
        request.send_header = lambda key, value: sent["headers"].update({key: value})
        request.end_headers = lambda: None
        request.do_POST()
        return sent["code"], sent["headers"].get("Location", "")

    def test_the_api_saves_starts_and_withdraws(self):
        status, body = self.call({"task_id": self.tid, "action": "add", "text": TEXT})
        self.assertEqual(status, 200, body)
        self.assertEqual((body["ok"], body["saved"], body["queued"], body["job"]),
                         (True, True, True, self.queued[-1]["id"]))
        status, body = self.call({"task_id": self.tid, "action": "add", "text": "More"})
        self.assertEqual((status, body["saved"], body["queued"]), (200, True, False))
        self.assertIn("already queued", body["reason"])
        ident = self.feedback()[1]["id"]
        status, body = self.call({"task_id": self.tid, "action": "drop", "feedback_id": ident})
        self.assertEqual((status, body["waiting"]), (200, 1))
        self.assertEqual([item["text"] for item in self.feedback()], [TEXT])

    def test_the_api_validates_its_input_and_origin(self):
        ok = {"task_id": self.tid, "action": "add", "text": TEXT}
        for bad in ({}, dict(ok, task_id="../x"), dict(ok, action="post"), dict(ok, text=7),
                    dict(ok, text="  "), dict(ok, draft_id="nope"), dict(ok, draft_id="f" * 32),
                    {"task_id": self.tid, "action": "drop"},
                    {"task_id": self.tid, "action": "drop", "feedback_id": "x"},
                    {"task_id": self.tid, "action": "drop", "feedback_id": "f" * 32},
                    {"task_id": self.tid, "action": "apply"},
                    dict(ok, text="x" * (portal.tm.REVIEW_FEEDBACK_MAX + 1))):
            self.assertEqual(self.call(bad)[0], 400, bad)
        self.assertEqual(self.call(dict(ok, task_id="T-999"))[0], 404)
        self.assertEqual(self.call(ok, EVIL)[0], 403)
        self.assertEqual((self.feedback(), self.queued), ([], []))

    def test_the_report_page_form_saves_and_returns_to_the_page(self):
        page = f"/review-drafts/{self.tid}/{self.first['id']}"
        self.assertEqual(self.form("text=Finding+1+is+wrong%3A%0Athe+caller+holds+the+lock"),
                         (303, f"{page}?fb=queued#feedback"))
        self.assertEqual(self.feedback()[0]["text"], TEXT)
        self.assertEqual(self.queued[-1]["title"], f"Revise {self.tid} · review_01")
        self.assertEqual(self.form("text=More"), (303, f"{page}?fb=saved#feedback"))
        self.assertEqual(self.form("text=++"), (303, f"{page}?fb=empty#feedback"))
        self.assertEqual(self.form(""), (303, f"{page}?fb=empty#feedback"))
        self.assertEqual(self.form("text=" + "x" * (portal.tm.REVIEW_FEEDBACK_MAX + 1)),
                         (303, f"{page}?fb=long#feedback"))
        self.assertEqual(self.form("text=" + "x" * 60000), (303, f"{page}?fb=long#feedback"))
        self.assertEqual(self.form("text=Hello", draft="f" * 32)[1],
                         f"/review-drafts/{self.tid}/{'f' * 32}?fb=error#feedback")
        self.assertEqual(len(self.feedback()), 2)

    def test_the_form_is_same_origin_only(self):
        self.assertEqual(self.form("text=Hello", headers=EVIL), (403, ""))
        self.assertEqual(self.form("text=Hello", headers=dict(ORIGIN, **{"Sec-Fetch-Site":
                                                                          "cross-site"})), (403, ""))
        self.assertEqual((self.feedback(), self.queued), ([], []))
        self.assertEqual(self.form("text=Hello", headers=dict(
            ORIGIN, **{"Sec-Fetch-Site": "same-origin"}))[0], 303)


class PageTests(FeedbackBase):
    def page(self, draft=None, flash=""):
        draft = portal.tm.read_review_draft(self.tid, (draft or self.first)["id"])
        return portal.render_review_draft(
            draft, portal.review_feedback_form(draft, self.task(self.tid), flash))

    def test_the_latest_report_page_carries_the_feedback_form(self):
        html = self.page()
        self.assertIn(f'<form method="post" action="/review-drafts/{self.tid}/'
                      f'{self.first["id"]}/feedback">', html)
        for text in ('<textarea name="text"', f'maxlength="{portal.tm.REVIEW_FEEDBACK_MAX}"',
                     'href="#feedback"', "keeps the reusable lesson", "Nothing is posted to GitHub"):
            self.assertIn(text, html)
        self.assertNotIn("<script", html)
        self.assertNotIn("fb-flash", html.split("</style>")[1])
        self.settings(auto_feedback_teach=False)
        self.assertNotIn("keeps the reusable lesson", self.page())

    def test_waiting_feedback_and_the_outcome_of_a_post_are_shown_escaped(self):
        portal.tm.add_review_feedback(self.tid, "Drop <script>alert(1)</script> finding")
        html = self.page(flash="saved")
        self.assertIn("Drop &lt;script&gt;alert(1)&lt;/script&gt; finding", html)
        self.assertNotIn("<script", html)
        self.assertIn('class="fb-flash fb-warn"', html)
        self.assertIn('class="fb-flash fb-ok"', self.page(flash="queued"))
        self.assertNotIn("fb-flash", self.page(flash="<b>x</b>").split("</style>")[1])

    def test_only_the_latest_report_of_an_open_review_takes_feedback(self):
        second = self.write_review(self.tid, self.heads, name="second")
        old = self.page()
        self.assertNotIn("<form", old)
        self.assertIn(f'/review-drafts/{self.tid}/{second["id"]}#feedback', old)
        self.assertIn("<form", self.page(second))
        with portal.tm.task_store.transaction() as data:
            portal.tm.find_task(data, self.tid)["status"] = "done"
        closed = self.page(second)
        self.assertNotIn("<form", closed)
        self.assertIn("The review is closed", closed)
        draft = dict(portal.tm.read_review_draft(self.tid, second["id"]), kind="legacy-pr")
        self.assertEqual(portal.review_feedback_form(draft, self.task(self.tid)), "")
        self.assertEqual(portal.review_feedback_form(draft, None), "")


if __name__ == "__main__":
    unittest.main()
