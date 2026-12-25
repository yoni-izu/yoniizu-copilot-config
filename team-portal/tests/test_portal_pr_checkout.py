"""A PR branch is checked out at the PR's head, and nothing local is lost (real git, temp repos)."""
from __future__ import annotations

import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import portal


class CheckoutTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.origin, self.dev, self.ws = (self.root / n for n in ("origin.git", "dev", "ws"))
        self.git(self.root, "init", "-q", "--bare", "-b", "main", str(self.origin))
        self.git(self.root, "clone", "-q", str(self.origin), str(self.dev))
        self.identity(self.dev)
        self.git(self.dev, "checkout", "-q", "-b", "main")
        self.commit(self.dev, "base")
        self.git(self.dev, "push", "-q", "origin", "main")
        self.git(self.dev, "checkout", "-q", "-b", "feature")
        self.publish("one")
        self.git(self.root, "clone", "-q", str(self.origin), str(self.ws))
        self.identity(self.ws)

    def git(self, cwd, *args):
        return subprocess.run(["git", "-C", str(cwd), *args], check=True, text=True,
                              capture_output=True).stdout.strip()

    def identity(self, repo):
        self.git(repo, "config", "user.email", "tests@example.invalid")
        self.git(repo, "config", "user.name", "Tests")

    def commit(self, repo, text):
        (repo / f"{text}.txt").write_text(text)
        self.git(repo, "add", ".")
        self.git(repo, "commit", "-q", "-m", text)
        return self.git(repo, "rev-parse", "HEAD")

    def publish(self, text=None, *flags):
        if text:
            self.commit(self.dev, text)
        self.git(self.dev, "push", "-q", *flags, "origin", "feature", "+feature:refs/pull/7/head")
        return self.git(self.dev, "rev-parse", "HEAD")

    def head(self):
        return self.git(self.ws, "rev-parse", "HEAD")

    def checkout(self):
        return portal._checkout_pr_branch(self.ws, "feature", 7)

    def test_an_old_local_branch_is_moved_to_the_pr_head(self):
        self.assertTrue(self.checkout()[0])
        self.git(self.ws, "checkout", "-q", "main")
        head = self.publish("two")
        ok, detail = self.checkout()
        self.assertEqual((ok, self.head()), (True, head))
        self.assertIn(head[:12], detail)
        self.assertIsNone(portal._unpushed(self.ws))

    def test_a_rewritten_pr_replaces_its_old_pushed_head(self):
        self.checkout()
        self.git(self.dev, "commit", "-q", "--amend", "-m", "rewritten")
        head = self.publish(None, "--force")
        ok, _ = self.checkout()
        self.assertEqual((ok, self.head()), (True, head))

    def test_local_only_commits_are_kept_and_named(self):
        self.checkout()
        mine = self.commit(self.ws, "mine")
        self.publish("two")
        ok, detail = self.checkout()
        self.assertEqual((ok, self.head()), (True, mine))
        self.assertIn("1 local commit(s) kept; NOT at the head of PR #7", detail)

    def test_an_unreadable_pr_head_is_not_reported_as_checked_out(self):
        self.checkout()
        self.git(self.origin, "update-ref", "-d", "refs/pull/7/head")
        ok, detail = self.checkout()
        self.assertFalse(ok)
        self.assertIn("could not be read", detail)


class PldmTests(unittest.TestCase):
    def test_an_unexpected_error_frees_the_workspace_and_settles_the_job(self):
        for dispatched in (False, True):
            job = {"slot": "two", "held": True, "dispatched": dispatched, "repos": []}
            with patch.object(portal, "_run_pldm_submit", side_effect=RuntimeError("boom")), \
                    patch.object(portal.wm, "release") as release, \
                    patch.object(portal, "ALIGN_LOCK", threading.Lock()), self.assertLogs(level="ERROR"):
                portal.run_pldm_submit(job)
            release.assert_called_once_with("two")
            self.assertEqual((job["status"], job["held"]), ("error", False))
            self.assertEqual("after the build was dispatched" in job["message"], dispatched)


if __name__ == "__main__":
    unittest.main()
