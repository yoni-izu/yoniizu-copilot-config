"""Instructions for a review pass: given with Review now / Re-review now, kept on
the review by the task owner until a pass registers a report with them, quoted
to the run and shown on that pass.

Nothing here reaches GitHub, Claude or a real workspace: the review run and the
workspace actions are the fakes of the automatic review tests.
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
from tests.test_portal_review_feedback import EVIL, handler  # noqa: E402

URL, URL2, HEAD, HEAD2, ORIGIN = base.URL, base.URL2, base.HEAD, base.HEAD2, base.ORIGIN
TEXT = "Focus on the locking in the IRQ path.\nIgnore the test changes."


class InstructionsBase(base.Base):
    def setUp(self):
        super().setUp()
        self.tid = self.add_review(URL, URL2)
        self.heads = {URL: HEAD, URL2: HEAD2}
        self.prompts: list[str] = []
        self.writes = True

        def pin(ws_dir, prs, revision):
            return [dict(p, path=f"src/{p['repo']}", local_branch=p["branch"]) for p in prs]

        def claude(job, name, ws_path, prompt, cfg, cancel, task=None):
            self.prompts.append(prompt)
            if self.writes:
                self.write_review(self.tid, self.heads, name=f"pass{len(self.prompts)}")
            return ""

        patch.object(portal, "_pin_heads", pin).start()
        patch.object(portal, "_claude_review", claude).start()

    def run_queued(self):
        job = self.queued[-1]
        job["status"] = "running"
        portal.run_auto_review(job)
        return job

    def waiting(self):
        return portal.tm.pending_review_instructions(self.task(self.tid))


class InstructionsTests(InstructionsBase):
    def test_the_pass_is_shown_the_instructions_and_its_report_keeps_them(self):
        portal.start_auto_review(self.tid, instructions=f"  {TEXT}  \n")
        self.assertEqual(self.waiting(), TEXT)
        job = self.run_queued()
        self.assertEqual(job["status"], "done", job["message"])
        prompt = self.prompts[0]
        self.assertIn("**instructions for this pass**", prompt)
        self.assertIn('"Instructions for a pass"', prompt)
        self.assertIn("> Focus on the locking in the IRQ path.\n> Ignore the test changes.", prompt)
        self.assertIn("do not update the knowledge base for them", prompt)
        self.assertLess(prompt.index("instructions for this pass"),
                        prompt.index("Deliverables, all required"))
        self.assertIn("followed your instructions", job["message"])
        task = self.task(self.tid)
        self.assertEqual((self.waiting(), task["review_drafts"][0]["instructions"]), ("", TEXT))
        self.assertEqual(portal.tm.review_passes(task)[0]["why"],
                         "first review; your instructions")
        # The next pass starts clean.
        portal.start_auto_review(self.tid)
        self.run_queued()
        self.assertNotIn("instructions for this pass", self.prompts[1])
        self.assertNotIn("instructions", self.task(self.tid)["review_drafts"][1])

    def test_a_pass_without_instructions_says_nothing_about_them(self):
        portal.start_auto_review(self.tid, instructions=" \n ")
        job = self.run_queued()
        self.assertNotIn("instructions for this pass", self.prompts[0])
        self.assertNotIn("your instructions", job["message"])
        self.assertNotIn("instructions", self.task(self.tid)["review_drafts"][0])

    def test_instructions_survive_a_failed_pass_and_reach_the_next_one(self):
        self.writes = False
        portal.start_auto_review(self.tid, instructions=TEXT)
        self.assertEqual(self.run_queued()["status"], "error")
        self.assertEqual(self.waiting(), TEXT)
        # A pass started by the scan or by feedback passes none of its own: the waiting ones apply.
        self.writes = True
        portal.start_auto_review(self.tid)
        self.assertEqual(self.run_queued()["status"], "done")
        self.assertIn("> Ignore the test changes.", self.prompts[1])
        self.assertEqual((self.waiting(), self.task(self.tid)["review_drafts"][0]["instructions"]),
                         ("", TEXT))

    def test_a_new_start_replaces_or_withdraws_what_waits(self):
        portal.tm.set_review_instructions(self.tid, "old")
        portal.start_auto_review(self.tid, instructions="new")
        self.assertEqual(self.waiting(), "new")
        self.run_queued()
        portal.tm.set_review_instructions(self.tid, "left over")
        portal.start_auto_review(self.tid, instructions="")
        self.assertEqual(self.waiting(), "")
        self.run_queued()
        self.assertNotIn("instructions for this pass", self.prompts[1])

    def test_a_pass_that_cannot_start_saves_nothing(self):
        with self.assertRaisesRegex(ValueError, "limited"):
            portal.start_auto_review(
                self.tid, instructions="x" * (portal.tm.REVIEW_INSTRUCTIONS_MAX + 1))
        self.holders.update(review_01="T-900", review_02="T-901")
        with self.assertRaises(ValueError):
            portal.start_auto_review(self.tid, instructions=TEXT)
        self.assertEqual((self.waiting(), self.queued), ("", []))

    def test_the_report_page_shows_the_instructions_escaped(self):
        portal.start_auto_review(self.tid, instructions="Skip <b>docs</b>")
        self.run_queued()
        task = self.task(self.tid)
        draft = portal.tm.read_review_draft(self.tid, task["review_drafts"][0]["id"])
        html = portal.review_pass_nav(draft, task)
        self.assertIn("first review; your instructions", html)
        self.assertIn("<b>Your instructions for this pass:</b> Skip &lt;b&gt;docs&lt;/b&gt;", html)


class RouteTests(InstructionsBase):
    def call(self, path, payload, headers=ORIGIN):
        request = handler()
        body = json.dumps(payload).encode()
        request.path = path
        request.headers = dict(headers, **{"Content-Length": str(len(body))})
        request.rfile = io.BytesIO(body)
        request._send = lambda code, text, *args: (code, json.loads(text))
        return request.do_POST()

    def test_review_now_takes_the_instructions(self):
        status, body = self.call("/api/reviews/auto-review",
                                 {"task_id": self.tid, "instructions": TEXT})
        self.assertEqual((status, body["job"]), (200, self.queued[-1]["id"]))
        self.assertEqual(self.waiting(), TEXT)

    def test_review_now_without_the_field_leaves_waiting_instructions_alone(self):
        portal.tm.set_review_instructions(self.tid, TEXT)
        self.assertEqual(self.call("/api/reviews/auto-review", {"task_id": self.tid})[0], 200)
        self.assertEqual(self.waiting(), TEXT)

    def test_review_now_validates_the_instructions(self):
        for bad in (7, ["x"], "x" * (portal.tm.REVIEW_INSTRUCTIONS_MAX + 1)):
            self.assertEqual(self.call("/api/reviews/auto-review",
                                       {"task_id": self.tid, "instructions": bad})[0], 400, bad)
        self.assertEqual(self.call("/api/reviews/auto-review",
                                   {"task_id": self.tid, "instructions": TEXT}, EVIL)[0], 403)
        self.assertEqual((self.waiting(), self.queued), ("", []))

    def test_waiting_instructions_are_kept_and_withdrawn_without_starting_a_review(self):
        path = "/api/reviews/instructions"
        self.assertEqual(self.call(path, {"task_id": self.tid, "text": TEXT}),
                         (200, {"ok": True, "instructions": TEXT}))
        self.assertEqual(self.call(path, {"task_id": self.tid, "text": ""}),
                         (200, {"ok": True, "instructions": ""}))
        self.assertEqual((self.waiting(), self.queued), ("", []))
        for bad in ({}, {"task_id": self.tid}, {"task_id": "../x", "text": ""},
                    {"task_id": self.tid, "text": 7},
                    {"task_id": self.tid, "text": "x" * (portal.tm.REVIEW_INSTRUCTIONS_MAX + 1)}):
            self.assertEqual(self.call(path, bad)[0], 400, bad)
        self.assertEqual(self.call(path, {"task_id": "T-999", "text": TEXT})[0], 404)
        self.assertEqual(self.call(path, {"task_id": self.tid, "text": TEXT}, EVIL)[0], 403)
        # The pass under way was shown its text: it is not changed behind its back.
        portal.start_auto_review(self.tid, instructions=TEXT)
        status, body = self.call(path, {"task_id": self.tid, "text": ""})
        self.assertEqual(status, 400)
        self.assertIn("already queued", body["error"])
        self.assertEqual(self.waiting(), TEXT)


if __name__ == "__main__":
    unittest.main()
