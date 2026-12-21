"""Feedback on a review report: recorded, pending until a pass applies it, then history."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import tm

URL = "https://github.com/example/repo/pull/1"


class ReviewFeedbackTests(unittest.TestCase):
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
        ):
            mock = patch.object(module, name, value)
            mock.start()
            self.addCleanup(mock.stop)
        with tm.task_store.transaction() as data:
            data["tasks"] = [
                {"id": "T-001", "title": "Review", "category": "code-review",
                 "status": "in-progress", "notes": [],
                 "reviews": [{"pr_url": URL, "owner": "example", "repo": "repo", "pr_number": 1,
                              "review_status": "pending"}]},
                {"id": "T-002", "title": "Work", "category": "development", "status": "todo",
                 "notes": []}]

    def attach(self, name="first.md", sha="a" * 40):
        path = self.drafts / name
        path.write_text("# Review", encoding="utf-8")
        return tm.attach_review_draft("T-001", str(path), {URL: sha})

    def task(self):
        return tm.load()["tasks"][0]

    def test_feedback_needs_an_open_review_with_a_report_and_some_text(self):
        with self.assertRaisesRegex(ValueError, "no report"):
            tm.add_review_feedback("T-001", "drop the nits")
        draft = self.attach()
        for text, why in (("  \n ", "empty"), ("x" * (tm.REVIEW_FEEDBACK_MAX + 1), "limited")):
            with self.assertRaisesRegex(ValueError, why):
                tm.add_review_feedback("T-001", text)
        with self.assertRaisesRegex(ValueError, "unknown review draft"):
            tm.add_review_feedback("T-001", "ok", "f" * 32)
        for ident in ("T-002", "T-999"):
            with self.assertRaises(LookupError):
                tm.add_review_feedback(ident, "ok")
        item = tm.add_review_feedback("T-001", "  finding 2 is wrong:  \n the lock is held \n")
        self.assertEqual((item["text"], item["draft_id"], item["state"]),
                         ("finding 2 is wrong:\n the lock is held", draft["id"], "pending"))
        self.assertEqual(tm.pending_review_feedback(self.task()), [item])
        with tm.task_store.transaction() as data:
            data["tasks"][0]["status"] = "done"
        with self.assertRaisesRegex(ValueError, "closed"):
            tm.add_review_feedback("T-001", "late")

    def test_a_pass_settles_the_feedback_it_was_shown_and_records_what_it_taught(self):
        self.attach()
        first = tm.add_review_feedback("T-001", "drop the nits")
        second = tm.add_review_feedback("T-001", "check the error path too")
        revised = self.attach("second.md")
        late = tm.add_review_feedback("T-001", "arrived while the pass ran")
        with self.assertRaisesRegex(ValueError, "unknown review draft"):
            tm.settle_review_feedback("T-001", [first["id"]], "f" * 32)
        settled = tm.settle_review_feedback(
            "T-001", [first["id"], second["id"]], revised["id"],
            ["CC-031 Nits are not worth a comment   on a fix PR (new)"])
        self.assertEqual([item["id"] for item in settled], [first["id"], second["id"]])
        self.assertEqual({item["applied_draft"] for item in settled}, {revised["id"]})
        self.assertEqual(settled[0]["lessons"],
                         ["CC-031 Nits are not worth a comment on a fix PR (new)"])
        self.assertEqual([item["id"] for item in tm.pending_review_feedback(self.task())],
                         [late["id"]])
        self.assertIn("taught the reviewer: CC-031", str(self.task()["notes"][-1]))
        # Settling again changes nothing; a pass that taught nothing says so.
        self.assertEqual(tm.settle_review_feedback("T-001", [first["id"]], revised["id"]), [])
        tm.settle_review_feedback("T-001", [late["id"]], revised["id"])
        self.assertIn("no reusable lesson", str(self.task()["notes"][-1]))

    def test_pending_feedback_can_be_withdrawn_and_applied_history_is_bounded(self):
        draft = self.attach()
        item = tm.add_review_feedback("T-001", "never mind")
        self.assertEqual(tm.drop_review_feedback("T-001", item["id"])["id"], item["id"])
        self.assertEqual(self.task().get("review_feedback"), [])
        with self.assertRaisesRegex(ValueError, "unknown feedback"):
            tm.drop_review_feedback("T-001", item["id"])
        applied = tm.add_review_feedback("T-001", "applied")
        tm.settle_review_feedback("T-001", [applied["id"]], draft["id"])
        with self.assertRaisesRegex(ValueError, "already applied"):
            tm.drop_review_feedback("T-001", applied["id"])
        with patch.object(tm, "REVIEW_FEEDBACK_KEEP", 3):
            for number in range(4):
                tm.add_review_feedback("T-001", f"pending {number}")
        items = self.task()["review_feedback"]
        self.assertEqual([item["text"] for item in items],
                         [f"pending {number}" for number in range(4)])

    def test_every_registered_report_is_a_pass_with_its_kind_and_reason(self):
        self.assertEqual(tm.review_passes(self.task()), [])
        first = self.attach()
        self.assertEqual(tm.review_passes(self.task()), [
            {"id": first["id"], "n": 1, "of": 1, "kind": "review", "why": "first review",
             "moved": [], "feedback": 0}])
        second = self.attach("second.md", "b" * 40)             # the author pushed
        note = tm.add_review_feedback("T-001", "drop the nits")
        third = self.attach("third.md", "b" * 40)               # same head, revised
        tm.settle_review_feedback("T-001", [note["id"]], third["id"])
        fourth = self.attach("fourth.md", "b" * 40)             # nothing new in the code
        tm.note_review_pass("T-001", fourth["id"], "  author comments   since the review ")
        self.attach("first.md")                                 # refining a report is no new pass
        passes = tm.review_passes(self.task())
        self.assertEqual([(p["id"], p["n"], p["of"], p["kind"], p["why"]) for p in passes], [
            (first["id"], 1, 4, "review", "first review"),
            (second["id"], 2, 4, "re-review", "new commits in repo#1"),
            (third["id"], 3, 4, "revision", "your feedback"),
            (fourth["id"], 4, 4, "re-review", "author comments since the review")])
        self.assertEqual([(p["moved"], p["feedback"]) for p in passes][1:],
                         [(["repo#1"], 0), ([], 1), ([], 0)])
        self.assertEqual(self.task()["review_drafts"][3]["reason"],
                         "author comments since the review")
        tm.note_review_pass("T-001", fourth["id"], "")
        self.assertNotIn("reason", self.task()["review_drafts"][3])
        self.assertEqual(tm.review_passes(self.task())[3]["why"], "no new commits")
        with self.assertRaisesRegex(ValueError, "unknown review draft"):
            tm.note_review_pass("T-001", "f" * 32, "x")
        with self.assertRaises(LookupError):
            tm.note_review_pass("T-002", first["id"], "x")

    def test_instructions_wait_on_the_review_until_a_pass_registers_a_report_with_them(self):
        self.assertEqual(tm.pending_review_instructions(self.task()), "")
        with self.assertRaisesRegex(ValueError, "limited"):
            tm.set_review_instructions("T-001", "x" * (tm.REVIEW_INSTRUCTIONS_MAX + 1))
        for ident in ("T-002", "T-999"):
            with self.assertRaises(LookupError):
                tm.set_review_instructions(ident, "ok")
        # A first review takes instructions too: no report is needed.
        text = tm.set_review_instructions("T-001", "  focus on the locking:  \n ignore the tests \n")
        self.assertEqual(text, "focus on the locking:\n ignore the tests")
        self.assertEqual(tm.pending_review_instructions(self.task()), text)
        first = self.attach()
        with self.assertRaisesRegex(ValueError, "unknown review draft"):
            tm.settle_review_instructions("T-001", "f" * 32, text)
        self.assertEqual(tm.settle_review_instructions("T-001", first["id"], text)["instructions"],
                         text)
        self.assertNotIn("review_instructions", self.task())
        self.assertIn("followed your instructions: focus on the locking: ignore the tests",
                      str(self.task()["notes"][-1]))
        self.assertEqual(tm.review_passes(self.task())[0]["why"],
                         "first review; your instructions")
        # A text written while the pass ran keeps waiting; a pass without one records nothing.
        tm.set_review_instructions("T-001", "skip the docs")
        second = self.attach("second.md", "b" * 40)
        tm.settle_review_instructions("T-001", second["id"], "an older text")
        self.assertEqual(tm.pending_review_instructions(self.task()), "skip the docs")
        self.assertEqual(tm.review_passes(self.task())[1]["why"],
                         "new commits in repo#1; your instructions")
        third = self.attach("third.md", "b" * 40)
        self.assertNotIn("instructions", tm.settle_review_instructions("T-001", third["id"], ""))
        self.assertEqual(tm.pending_review_instructions(self.task()), "skip the docs")
        # Withdrawn with an empty text; a closed review takes none, but can still drop them.
        self.assertEqual(tm.set_review_instructions("T-001", " \n"), "")
        self.assertNotIn("review_instructions", self.task())
        with tm.task_store.transaction() as data:
            data["tasks"][0]["status"] = "done"
        with self.assertRaisesRegex(ValueError, "closed"):
            tm.set_review_instructions("T-001", "late")
        self.assertEqual(tm.set_review_instructions("T-001", ""), "")


if __name__ == "__main__":
    unittest.main()
