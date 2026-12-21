import copy
import io
from pathlib import Path
import sys
import tempfile
import unittest
import uuid
from contextlib import redirect_stdout, redirect_stderr
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import tm


class ReviewDraftTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.drafts = self.root / "private" / "drafts"
        self.drafts.mkdir(parents=True)
        for module, name, value in (
            (tm.task_store, "DB_PATH", self.root / "tasks.db"),
            (tm.task_store, "LEGACY", self.root / "no-legacy.json"),
            (tm, "review_drafts_root", lambda: self.drafts),
        ):
            mock = patch.object(module, name, value)
            mock.start()
            self.addCleanup(mock.stop)
        self.url = "https://github.com/example/repo/pull/1"
        self.other = "https://github.com/example/other/pull/1"
        with tm.task_store.transaction() as data:
            data["tasks"] = [
                {"id": "T-001", "title": "Review", "category": "code-review",
                 "status": "in-progress", "notes": ["keep"],
                 "reviews": [{"pr_url": url, "repo": repo, "pr_number": 1,
                              "review_status": "pending", "extra": True}
                             for url, repo in ((self.url, "repo"), (self.other, "other"))]},
                {"id": "T-002", "title": "Other", "category": "development"},
            ]
        self.file = self.drafts / "first.md"
        self.file.write_text("# Review\nA finding.", encoding="utf-8")
        self.sha = "a" * 40

    def attach(self, **kwargs):
        args = dict(ident="T-001", filename=str(self.file), heads={self.url: self.sha})
        args.update(kwargs)
        return tm.attach_review_draft(**args)

    def test_one_task_level_report_covers_several_prs_and_preserves_other_data(self):
        before = tm.load()["tasks"][0]
        draft = self.attach(heads={self.url: self.sha, self.other: "C" * 40})
        task = tm.load()["tasks"][0]
        self.assertEqual(task["status"], before["status"])
        self.assertEqual(task["notes"], before["notes"])
        self.assertEqual(task["reviews"], before["reviews"])
        self.assertEqual(len(task["review_drafts"]), 1)
        stored = task["review_drafts"][0]
        self.assertEqual(stored["id"], draft["id"])
        self.assertEqual(stored["kind"], "report")
        self.assertEqual([(h["repo"], h["head_sha"]) for h in stored["heads"]],
                         [("repo", self.sha), ("other", "c" * 40)])
        read = tm.read_review_draft("T-001", draft["id"])
        self.assertEqual(read["content"], "# Review\nA finding.")
        self.assertEqual(len(read["heads"]), 2)

    def test_refinement_updates_same_id_and_new_pass_keeps_history(self):
        first = self.attach()
        self.file.write_text("Refined", encoding="utf-8")
        with patch.object(tm, "datetime") as clock:
            clock.now.return_value.isoformat.return_value = "2026-10-29T12:00:00+00:00"
            updated = self.attach(heads={self.url: self.sha, self.other: self.sha})
        self.assertEqual(updated["id"], first["id"])
        self.assertEqual(updated["created_at"], first["created_at"])
        self.assertNotEqual(updated["updated_at"], first["updated_at"])
        self.assertEqual(len(updated["heads"]), 2)
        self.assertEqual(tm.read_review_draft("T-001", first["id"])["content"], "Refined")
        second = self.drafts / "second.md"
        second.write_text("Next pass", encoding="utf-8")
        self.attach(filename=str(second), heads={self.url: "b" * 40})
        self.assertEqual(len(tm.load()["tasks"][0]["review_drafts"]), 2)

    def test_invalid_registration_does_not_mutate_store(self):
        original = copy.deepcopy(tm.load())
        cases = [
            {"ident": "T-002"}, {"ident": "unknown"},
            {"heads": {"https://github.com/example/wrong/pull/1": self.sha}},
            {"heads": {self.url: self.sha, "https://github.com/example/wrong/pull/1": self.sha}},
            {"heads": {self.url: "short"}},
            {"heads": {}},
            {"heads": [(self.url, self.sha), (self.url, "b" * 40)]},
            {"filename": str(self.root / "outside.md")},
            {"filename": str(self.drafts / "missing.md")},
        ]
        for args in cases:
            with self.subTest(args=args), self.assertRaises((ValueError, OSError)):
                self.attach(**args)
            self.assertEqual(tm.load(), original)

    def test_escape_and_symlink_are_rejected_on_attach_and_read(self):
        outside = self.root / "outside.md"
        outside.write_text("private other data")
        link = self.drafts / "link.md"
        link.symlink_to(outside)
        with self.assertRaises(ValueError):
            self.attach(filename=str(link))
        registered = self.attach()
        self.file.unlink()
        self.file.symlink_to(outside)
        with self.assertRaises(ValueError):
            tm.read_review_draft("T-001", registered["id"])
        with self.assertRaises(ValueError):
            tm.read_review_draft("T-002", registered["id"])

    def test_missing_oversized_and_invalid_utf8_fail(self):
        registered = self.attach()
        self.file.unlink()
        with self.assertRaises(FileNotFoundError):
            tm.read_review_draft("T-001", registered["id"])
        for content in (b"x" * 2_000_001, b"\xff"):
            self.file.write_bytes(content)
            with self.assertRaises(ValueError):
                self.attach()
        self.file.write_bytes(b"x" * 2_000_000)
        self.attach()

    def test_legacy_single_review_supported(self):
        with tm.task_store.transaction() as data:
            task = data["tasks"][0]
            task["review"] = task.pop("reviews")[0]
        registered = self.attach()
        self.assertEqual(tm.read_review_draft("T-001", registered["id"])["heads"][0]["head_sha"],
                         self.sha)

    def add_legacy(self, index, name, body, sha, updated):
        (self.drafts / name).write_text(body, encoding="utf-8")
        with tm.task_store.transaction() as data:
            data["tasks"][0]["reviews"][index].setdefault("drafts", []).append(
                {"id": uuid.uuid4().hex, "file": name, "head_sha": sha,
                 "created_at": updated, "updated_at": updated})
        return tm.load()["tasks"][0]["reviews"][index]["drafts"][-1]

    def test_legacy_per_pr_attachment_remains_readable(self):
        legacy = self.add_legacy(0, "pr-1-repo.md", "Old", self.sha, "2026-10-01")
        read = tm.read_review_draft("T-001", legacy["id"])
        self.assertEqual(read["kind"], "legacy-pr")
        self.assertEqual(read["heads"][0]["repo"], "repo")
        self.assertEqual(read["content"], "Old")

    def test_combine_builds_one_report_from_latest_per_pr_drafts(self):
        self.add_legacy(0, "a-old.md", "STALE", "1" * 40, "2026-10-01")
        self.add_legacy(0, "a-new.md", "# Repo review\n```sh\n# keep\n```", "2" * 40, "2026-10-02")
        self.add_legacy(1, "b.md", "## Other finding", "3" * 40, "2026-10-03")
        before = copy.deepcopy(tm.load()["tasks"][0]["reviews"])
        files = {p.name: p.read_text() for p in self.drafts.iterdir()}
        combined = tm.combine_legacy_review_drafts("T-001")
        task = tm.load()["tasks"][0]
        self.assertEqual(task["reviews"], before)
        for name, body in files.items():
            self.assertEqual((self.drafts / name).read_text(), body)
        self.assertEqual(combined["kind"], "combined")
        self.assertEqual([h["head_sha"] for h in combined["heads"]], ["2" * 40, "3" * 40])
        content = tm.read_review_draft("T-001", combined["id"])["content"]
        self.assertNotIn("STALE", content)
        self.assertIn("## repo#1", content)
        self.assertIn("## other#1", content)
        self.assertIn("## Repo review", content)
        self.assertIn("### Other finding", content)
        self.assertIn("# keep", content)
        self.assertNotIn("## keep", content)
        self.assertTrue(combined["file"].startswith("T-001-combined-"))

    def test_combine_without_legacy_drafts_fails_cleanly(self):
        original = copy.deepcopy(tm.load())
        with self.assertRaises(ValueError):
            tm.combine_legacy_review_drafts("T-001")
        self.assertEqual(tm.load(), original)
        self.assertEqual([p.name for p in self.drafts.iterdir()], ["first.md"])

    def test_cli_repeated_head_legacy_form_and_errors_are_explicit(self):
        args = ["review-draft", "T-001", "--file", str(self.file),
                "--head", f"{self.url}={self.sha}", "--head", f"{self.other}={self.sha}"]
        with redirect_stdout(io.StringIO()) as output:
            self.assertEqual(tm.main(args), 0)
        self.assertIn('"task_id": "T-001"', output.getvalue())
        self.assertEqual(len(tm.load()["tasks"][0]["review_drafts"][0]["heads"]), 2)
        legacy = ["review-draft", "T-001", "--file", str(self.file),
                  "--pr-url", self.url, "--head-sha", self.sha]
        with redirect_stdout(io.StringIO()):
            self.assertEqual(tm.main(legacy), 0)
        self.assertEqual(len(tm.load()["tasks"][0]["review_drafts"]), 1)
        for bad in (["review-draft", "T-001", "--file", str(self.file)],
                    ["review-draft", "T-001", "--file", str(self.file), "--head", "nosha"],
                    ["review-draft", "T-001", "--file", str(self.file), "--pr-url", self.url]):
            with redirect_stderr(io.StringIO()) as error:
                self.assertEqual(tm.main(bad), 1)
            self.assertIn("draft not attached", error.getvalue())
        self.file.unlink()
        with redirect_stderr(io.StringIO()) as error:
            self.assertEqual(tm.main(args), 1)
        self.assertIn("draft not attached", error.getvalue())



class ReviewFindingsTests(unittest.TestCase):
    """The findings file beside a report, and the record of what was posted from it."""

    setUp = ReviewDraftTests.setUp
    attach = ReviewDraftTests.attach

    def findings(self, prs=None, **top):
        import json
        prs = prs if prs is not None else [
            {"pr_url": self.url, "head_sha": self.sha, "verdict": "request-changes",
             "impact": {"score": 4, "reason": "Shared init path."},
             "findings": [{"id": "F1", "severity": "blocker", "body": "x"},
                          {"id": "F2", "severity": "nit", "body": "y"}]}]
        path = self.drafts / "first.findings.json"
        path.write_text(json.dumps(dict({"schema": 1, "prs": prs}, **top)), encoding="utf-8")
        return path

    def release(self):
        mock = patch.object(tm, "release_task_slot")
        self.addCleanup(mock.stop)
        return mock.start()

    def test_findings_beside_the_report_are_summarized_on_the_attachment(self):
        self.assertNotIn("findings", self.attach())
        path = self.findings()
        draft = self.attach()
        self.assertEqual(draft["findings"]["file"], "first.findings.json")
        self.assertEqual(draft["findings"]["counts"],
                         {"blocker": 1, "suggestion": 0, "nit": 1, "question": 0, "praise": 0})
        self.assertEqual(draft["findings"]["verdicts"], {self.url: "request-changes"})
        self.assertEqual(draft["findings"]["impact"],
                         {self.url: {"score": 4, "reason": "Shared init path."}})
        self.assertEqual(tm.review_findings_path("T-001", draft["id"]), path)
        path.unlink()
        with self.assertRaisesRegex(ValueError, "missing"):
            tm.review_findings_path("T-001", draft["id"])
        self.assertNotIn("findings", self.attach())
        with self.assertRaisesRegex(ValueError, "viewed but not posted"):
            tm.review_findings_path("T-001", draft["id"])

    def test_findings_must_cover_exactly_the_reviewed_prs_and_heads(self):
        original = copy.deepcopy(tm.load())
        good = {"pr_url": self.url, "head_sha": self.sha, "verdict": "comment", "findings": [],
                "impact": {"score": 1, "reason": "Docs only."}}
        cases = {
            "other head": [dict(good, head_sha="b" * 40)],
            "missing pr": [],
            "extra pr": [good, dict(good, pr_url=self.other)],
            "listed twice": [good, good],
            "verdict": [dict(good, verdict="lgtm")],
            "no impact": [{k: v for k, v in good.items() if k != "impact"}],
            "impact score": [dict(good, impact={"score": 0, "reason": "x"})],
            "severity": [dict(good, findings=[{"id": "F", "severity": "major", "body": "x"}])],
            "not objects": ["text"],
        }
        for name, prs in cases.items():
            with self.subTest(name):
                self.findings(prs)
                with self.assertRaisesRegex(ValueError, "first.findings.json"):
                    self.attach()
                self.assertEqual(tm.load(), original)
        self.findings(schema=2)
        with self.assertRaisesRegex(ValueError, "not a valid findings file"):
            self.attach()
        (self.drafts / "first.findings.json").write_text("{", encoding="utf-8")
        with self.assertRaises(ValueError):
            self.attach()

    def test_a_withdrawn_report_leaves_the_review_and_keeps_its_files(self):
        first = self.attach()
        second_file = self.drafts / "second.md"
        second_file.write_text("# Review 2", encoding="utf-8")
        second = self.attach(filename=str(second_file))
        gone = tm.withdraw_review_draft("T-001", second["id"])
        self.assertEqual((gone["id"], gone["task_id"], gone["file"]),
                         (second["id"], "T-001", "second.md"))
        task = tm.load()["tasks"][0]
        self.assertEqual([d["id"] for d in task["review_drafts"]], [first["id"]])
        self.assertTrue(second_file.is_file())
        self.assertEqual(task["notes"], ["keep"])
        with self.assertRaisesRegex(ValueError, "unknown review draft"):
            tm.withdraw_review_draft("T-001", second["id"])
        for ident in ("T-002", "T-999"):
            with self.assertRaises(LookupError):
                tm.withdraw_review_draft(ident, first["id"])

    def test_a_report_that_was_posted_from_or_has_feedback_stays(self):
        first = self.attach()
        tm.add_review_feedback("T-001", "finding 1 is wrong", first["id"])
        with self.assertRaisesRegex(ValueError, "feedback"):
            tm.withdraw_review_draft("T-001", first["id"])
        second_file = self.drafts / "second.md"
        second_file.write_text("# Review 2", encoding="utf-8")
        second = self.attach(filename=str(second_file))
        with patch.object(tm, "settle_review_task", return_value="commented"):
            tm.record_review_post("T-001", second["id"], [{"pr_url": self.url, "event": "COMMENT"}])
        with self.assertRaisesRegex(ValueError, "posted"):
            tm.withdraw_review_draft("T-001", second["id"])
        self.assertEqual(len(tm.load()["tasks"][0]["review_drafts"]), 2)

    def test_a_findings_link_out_of_the_drafts_directory_is_rejected(self):
        outside = self.root / "outside.json"
        outside.write_text("{}")
        (self.drafts / "first.findings.json").symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "inside the private drafts directory"):
            self.attach()

    def test_posted_reviews_set_my_review_and_move_the_task(self):
        release = self.release()
        self.findings()
        draft = self.attach()
        result = tm.record_review_post("T-001", draft["id"], [
            {"pr_url": self.url, "event": "REQUEST_CHANGES", "at": "2026-12-17T10:00:00Z",
             "review_url": "https://github.com/example/repo/pull/1#pullrequestreview-5",
             "head_sha": self.sha, "stale": False, "comments": 2}])
        task = tm.load()["tasks"][0]
        review, other = task["reviews"]
        self.assertEqual(review["review_status"], "changes-requested")
        self.assertEqual(review["my_review"]["event"], "REQUEST_CHANGES")
        self.assertEqual(review["submitted_at"], tm.TODAY)
        self.assertEqual((other["review_status"], other.get("my_review")), ("pending", None))
        self.assertEqual((task["status"], result["overall"]), ("blocked", "waiting-for-author"))
        release.assert_called_once()
        self.assertEqual(task["review_drafts"][0]["posts"][0]["comments"], 2)
        self.assertIn("review posted: request-changes on repo#1", task["notes"][-1])
        self.assertEqual(task["notes"][0], "keep")

    def test_a_plain_comment_keeps_a_recorded_verdict(self):
        self.release()
        draft = self.attach()
        for event, expected in (("APPROVE", "approved"), ("COMMENT", "approved"),
                                ("REQUEST_CHANGES", "changes-requested"),
                                ("COMMENT", "changes-requested")):
            tm.record_review_post("T-001", draft["id"], [{"pr_url": self.url, "event": event}])
            review = tm.load()["tasks"][0]["reviews"][0]
            self.assertEqual((review["review_status"], review["my_review"]["event"]),
                             (expected, event))
        self.assertEqual(len(tm.load()["tasks"][0]["review_drafts"][0]["posts"]), 4)

    def test_a_merged_pr_stays_merged(self):
        self.release()
        draft = self.attach()
        with tm.task_store.transaction() as data:
            data["tasks"][0]["reviews"][0].update(review_status="merged", merged=True)
        tm.record_review_post("T-001", draft["id"], [{"pr_url": self.url, "event": "COMMENT"}])
        self.assertEqual(tm.load()["tasks"][0]["reviews"][0]["review_status"], "merged")

    def test_an_invalid_post_record_changes_nothing(self):
        release = self.release()
        draft = self.attach()
        original = copy.deepcopy(tm.load())
        cases = [
            ("T-001", "0" * 32, [{"pr_url": self.url, "event": "COMMENT"}]),
            ("T-002", draft["id"], [{"pr_url": self.url, "event": "COMMENT"}]),
            ("T-001", draft["id"], []),
            ("T-001", draft["id"], [{"pr_url": self.url, "event": "DISMISS"}]),
            ("T-001", draft["id"], [{"pr_url": self.url, "event": "COMMENT"},
                                    {"pr_url": "https://github.com/example/wrong/pull/1",
                                     "event": "COMMENT"}]),
        ]
        for args in cases:
            with self.subTest(args=args), self.assertRaises(ValueError):
                tm.record_review_post(*args)
            self.assertEqual(tm.load(), original)
        release.assert_not_called()


if __name__ == "__main__":
    unittest.main()
