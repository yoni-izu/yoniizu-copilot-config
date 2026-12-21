"""Posting a review: the portal plans and posts only through pr-review's script."""
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portal

HEAD, MOVED, BASE = "a" * 40, "b" * 40, "c" * 40
URL = "https://github.com/example/ip.x.sw.fw/pull/1"
ORIGIN = {"Origin": "http://127.0.0.1:8787", "Host": "127.0.0.1:8787"}
PATCH = "@@ -1,2 +1,3 @@\n ctx\n+new\n ctx2"


class FakeGitHub:
    head, kind, pending = HEAD, "software", 0
    reviews: list = []

    def classify(self, owner, repo, number):
        return self.kind, "metadata"

    def state(self, owner, repo, number):
        return {"viewer": "me", "state": "OPEN", "draft": False, "head": self.head, "base": BASE,
                "author": "dev", "pending": self.pending}

    def pr_files(self, owner, repo, number):
        return [{"filename": "drivers/x.c", "patch": PATCH}]

    def pr_commits(self, owner, repo, number):
        return {HEAD, self.head}

    def compare_files(self, owner, repo, base, head):
        return self.pr_files(owner, repo, 0)

    def create_review(self, owner, repo, number, payload):
        self.reviews.append(payload)
        return {"id": 77, "url": f"{URL}#pullrequestreview-77"}

    def reply(self, thread, body):
        raise AssertionError("no replies in these tests")


class ReviewPostTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.drafts = root / "drafts"
        self.drafts.mkdir()
        FakeGitHub.reviews = []
        FakeGitHub.head, FakeGitHub.kind, FakeGitHub.pending = HEAD, "software", 0
        self.release = patch.object(portal.tm, "release_task_slot").start()
        for module, name, value in (
            (portal.tm.task_store, "DB_PATH", root / "tasks.db"),
            (portal.tm.task_store, "LEGACY", root / "absent.json"),
            (portal.tm, "review_drafts_root", lambda: self.drafts),
            (portal.portal_settings, "SETTINGS_PATH", root / "portal-settings.json"),
            (portal.portal_settings, "DROPIN", root / "schedule.conf"),
            (portal.portal_settings, "systemctl",
             lambda *args, **kw: SimpleNamespace(returncode=0, stdout="", stderr="")),
            (portal.review_post, "GitHub", FakeGitHub),
        ):
            patch.object(module, name, value).start()
        self.addCleanup(patch.stopall)
        with portal.tm.task_store.transaction() as data:
            data["tasks"] = [{"id": "T-001", "title": "Review", "category": "code-review",
                              "status": "in-progress",
                              "reviews": [{"pr_url": URL, "repo": "ip.x.sw.fw", "pr_number": 1,
                                           "review_status": "in-progress"}]}]
        self.report = self.drafts / "T-001-report.md"
        self.report.write_text("# Review report", encoding="utf-8")
        self.sidecar = self.drafts / "T-001-report.findings.json"
        self.sidecar.write_text(json.dumps({"schema": 1, "prs": [{
            "pr_url": URL, "head_sha": HEAD, "verdict": "request-changes", "summary": "Fix it.",
            "impact": {"score": 4, "reason": "Shared init path."},
            "findings": [
                {"id": "F1", "severity": "blocker", "path": "drivers/x.c", "line": 2, "body": "Bug."},
                {"id": "F2", "severity": "praise", "path": "drivers/x.c", "line": 1, "body": "Nice."},
            ]}]}), encoding="utf-8")
        self.draft = portal.tm.attach_review_draft("T-001", str(self.report), {URL: HEAD})
        self.body = {"task_id": "T-001", "draft_id": self.draft["id"], "mode": "comments"}

    def call(self, path, payload, headers=ORIGIN):
        captured = {}

        class CaptureServer:
            def __init__(self, address, handler):
                captured["handler"] = handler
                raise RuntimeError("captured")

        with patch("http.server.ThreadingHTTPServer", CaptureServer), \
                patch.object(portal, "_server_running", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "captured"):
                portal.cmd_serve(SimpleNamespace(status=False, stop=False, port=0))
        handler = object.__new__(captured["handler"])
        body = json.dumps(payload).encode()
        handler.path = path
        handler.headers = dict(headers, **{"Content-Length": str(len(body))})
        handler.rfile = io.BytesIO(body)
        handler._send = lambda code, text, *args: (code, json.loads(text))
        return handler.do_POST()

    def run_job(self, **fields):
        job = dict(portal.review_post_request(dict(self.body, **fields)), kind="review-post",
                   repos=[], message="")
        portal.run_review_post(job)
        return job

    def test_plan_shows_what_would_be_posted_and_posts_nothing(self):
        status, response = self.call("/api/reviews/post-plan", self.body)
        self.assertEqual(status, 200)
        pr = response["plan"]["prs"][0]
        self.assertEqual((pr["action"], pr["event"], pr["head_live"], pr["filtered_out"]),
                         ("post", "COMMENT", HEAD, 1))
        self.assertEqual([item["id"] for item in pr["inline"]], ["F1"])
        self.assertNotIn("_payload", pr)
        self.assertEqual(FakeGitHub.reviews, [])
        self.assertNotIn("posts", portal.tm.load()["tasks"][0]["review_drafts"][0])

    def test_only_a_same_origin_browser_request_is_served(self):
        for headers in ({}, {"Origin": "http://evil.example", "Host": "127.0.0.1:8787"}):
            for path in ("/api/reviews/post-plan", "/api/reviews/post"):
                with self.subTest(path=path, headers=headers), \
                        patch.object(portal, "enqueue_action") as enqueue:
                    status, _ = self.call(path, dict(self.body, expect={URL: HEAD}), headers)
                    self.assertEqual(status, 403)
                    enqueue.assert_not_called()

    def test_invalid_requests_are_rejected_before_any_github_call(self):
        cases = ({"task_id": "../x"}, {"draft_id": "nope"}, {"mode": "approve"},
                 {"events": {URL: "approve"}}, {"mode": "verdict", "events": {URL: "merge"}},
                 {"expect": {URL: "short"}}, {"allow_stale": "yes"}, {"draft_id": "0" * 32})
        with patch.object(FakeGitHub, "classify", side_effect=AssertionError("no GitHub call")):
            for extra in cases:
                with self.subTest(extra):
                    status, response = self.call("/api/reviews/post-plan", dict(self.body, **extra))
                    self.assertEqual(status, 400)
                    self.assertTrue(response["error"])

    def test_a_review_without_findings_file_can_only_be_viewed(self):
        self.sidecar.unlink()
        portal.tm.attach_review_draft("T-001", str(self.report), {URL: HEAD})
        status, response = self.call("/api/reviews/post-plan", self.body)
        self.assertEqual(status, 400)
        self.assertIn("viewed but not posted", response["error"])

    def test_post_is_queued_only_with_the_heads_of_the_confirmed_plan(self):
        with patch.object(portal, "enqueue_action", return_value="action-1") as enqueue:
            status, response = self.call("/api/reviews/post", self.body)
            self.assertEqual(status, 400)
            self.assertIn("confirm the plan first", response["error"])
            enqueue.assert_not_called()
            status, response = self.call("/api/reviews/post", dict(self.body, expect={URL: HEAD}))
        self.assertEqual((status, response), (200, {"ok": True, "align_job": "action-1"}))
        job = enqueue.call_args.args[0]
        self.assertEqual((job["kind"], job["task_id"], job["mode"], job["expect"]),
                         ("review-post", "T-001", "comments", {URL: HEAD}))
        self.assertEqual(job["severities"], ["blocker", "suggestion", "nit", "question"])
        self.assertEqual(job["link"], "review/T-001")
        self.assertEqual(portal.action_resources(job),
                         {"review-post:T-001", "domain:tasks", "workspace:*"})
        self.assertEqual(portal.action_title(job), "Post comments · T-001")

    def test_posting_records_my_review_and_moves_the_review_to_the_author(self):
        job = self.run_job(mode="verdict", expect={URL: HEAD})
        self.assertEqual((job["status"], job["message"]), ("done", "1 review(s) posted"))
        self.assertEqual(job["repos"][0]["action"], "posted")
        self.assertIn("request changes: 1 inline", job["repos"][0]["detail"])
        sent = FakeGitHub.reviews[0]
        self.assertEqual((sent["event"], sent["body"], sent["commit_id"]),
                         ("REQUEST_CHANGES", "Fix it.", HEAD))
        self.assertEqual([c["body"] for c in sent["comments"]], ["Bug."])
        task = portal.tm.load()["tasks"][0]
        review = task["reviews"][0]
        self.assertEqual((review["review_status"], review["my_review"]["event"], task["status"]),
                         ("changes-requested", "REQUEST_CHANGES", "blocked"))
        self.assertEqual(review["my_review"]["review_url"], f"{URL}#pullrequestreview-77")
        self.assertEqual(task["review_drafts"][0]["posts"][0]["comments"], 1)
        self.release.assert_called_once()
        self.assertTrue((self.drafts / "T-001-report.posted.json").exists())
        again = self.run_job(expect={URL: HEAD})
        self.assertEqual((again["status"], len(FakeGitHub.reviews)), ("error", 1))
        self.assertEqual(again["repos"][0]["detail"], "no finding left to post")

    def test_a_moved_head_is_posted_only_when_the_dialog_confirmed_it(self):
        FakeGitHub.head = MOVED
        job = self.run_job(expect={URL: MOVED})
        self.assertEqual((job["status"], FakeGitHub.reviews), ("error", []))
        self.assertIn("confirm to post anyway", job["repos"][0]["detail"])
        self.assertNotIn("my_review", portal.tm.load()["tasks"][0]["reviews"][0])
        job = self.run_job(expect={URL: MOVED}, allow_stale=True)
        self.assertEqual(job["status"], "done")
        self.assertIn("head had moved", job["repos"][0]["detail"])
        self.assertTrue(portal.tm.load()["tasks"][0]["review_drafts"][0]["posts"][0]["stale"])

    def test_a_blocked_pr_posts_and_records_nothing(self):
        for field, value, reason in (("kind", "rtl", "not classified as software"),
                                     ("pending", 1, "pending review")):
            with self.subTest(field):
                setattr(FakeGitHub, field, value)
                job = self.run_job(expect={URL: HEAD})
                setattr(FakeGitHub, field, "software" if field == "kind" else 0)
                self.assertEqual((job["status"], job["repos"][0]["action"]), ("error", "blocked"))
                self.assertIn(reason, job["repos"][0]["detail"])
        self.assertEqual(FakeGitHub.reviews, [])
        self.assertNotIn("posts", portal.tm.load()["tasks"][0]["review_drafts"][0])
        self.release.assert_not_called()

    def test_settings_choose_the_posted_severities(self):
        settings = portal.portal_settings
        reviews = settings.load()["reviews"]
        self.assertEqual({key: value for key, value in reviews.items()
                          if not key.startswith("auto_")},
                         {"post_blocker": True, "post_suggestion": True, "post_nit": True,
                          "post_question": True, "post_praise": False,
                          "impact_full_from": 4, "impact_skim_from": 3,
                          "handled_back_code": True, "handled_back_author": True,
                          "handled_back_others": False})
        # Automatic reviews and automatic posting ship switched off.
        self.assertEqual((reviews["auto_review"], reviews["auto_post_comments"],
                          reviews["auto_post_verdict"]), (False, False, False))
        settings.save({"reviews": {"post_praise": True, "post_blocker": False}},
                      settings.payload(include_status=False)["revision"])
        _, response = self.call("/api/reviews/post-plan", self.body)
        self.assertEqual([item["id"] for item in response["plan"]["prs"][0]["inline"]], ["F2"])
        off = {"post_" + name: False for name in portal.review_post.SEVERITIES}
        settings.save({"reviews": off}, settings.payload(include_status=False)["revision"])
        status, response = self.call("/api/reviews/post-plan", self.body)
        self.assertEqual(status, 400)
        self.assertIn("switched off in Settings", response["error"])
        status, _ = self.call("/api/reviews/post-plan", dict(self.body, mode="verdict"))
        self.assertEqual(status, 200)  # a verdict can still be posted on its own
        with self.assertRaises(settings.SettingsError):
            settings.save({"reviews": {"post_nit": "yes"}},
                          settings.payload(include_status=False)["revision"])

    def test_the_review_carries_its_impact_and_settings_hold_the_attention_thresholds(self):
        findings = portal.tm.load()["tasks"][0]["review_drafts"][0]["findings"]
        self.assertEqual(findings["impact"], {URL: {"score": 4, "reason": "Shared init path."}})
        settings = portal.portal_settings
        payload = settings.payload(include_status=False)
        limits = payload["group_limits"]["reviews"]
        self.assertEqual((limits["impact_full_from"], limits["impact_skim_from"]), ([1, 5], [1, 5]))
        self.assertEqual((limits["auto_concurrency"], limits["auto_max_per_day"],
                          limits["auto_post_max_impact"]), ([1, 4], [0, 100], [1, 5]))
        settings.save({"reviews": {"impact_full_from": 5, "impact_skim_from": 2}}, payload["revision"])
        self.assertEqual((settings.load()["reviews"]["impact_full_from"],
                          settings.load()["reviews"]["impact_skim_from"]), (5, 2))
        for bad in (0, 6, True, "4"):
            with self.subTest(bad), self.assertRaises(settings.SettingsError):
                settings.save({"reviews": {"impact_full_from": bad}},
                              settings.payload(include_status=False)["revision"])


if __name__ == "__main__":
    unittest.main()
