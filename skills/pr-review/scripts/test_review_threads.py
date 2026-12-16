import io
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import review_threads


HEAD = "a" * 40


def node(path="drivers/x.c", resolved=True, outdated=False, line=12):
    return {
        "id": "T1", "path": path, "line": line, "originalLine": 7,
        "isResolved": resolved, "isOutdated": outdated, "resolvedBy": {"login": "author"},
        "comments": [{"author": {"login": "rev"}, "createdAt": "2026-01-01T00:00:00Z", "body": "check the mask"}],
    }


class ParseTests(unittest.TestCase):
    def test_accepts_url_and_short_reference(self):
        expected = ("Org", "ip.x.sw.fw", 42)
        self.assertEqual(review_threads.parse_pr("https://github.com/Org/ip.x.sw.fw/pull/42"), expected)
        self.assertEqual(review_threads.parse_pr("https://github.com/Org/ip.x.sw.fw/pull/42/files"), expected)
        self.assertEqual(review_threads.parse_pr("Org/ip.x.sw.fw#42"), expected)

    def test_rejects_other_input(self):
        for ref in ("42", "Org/ip.x.sw.fw", "https://github.com/Org/ip.x.sw.fw/issues/42"):
            with self.subTest(ref=ref), self.assertRaises(ValueError):
                review_threads.parse_pr(ref)


class GateTests(unittest.TestCase):
    def test_non_software_pr_never_requests_thread_text(self):
        for kind in ("rtl", "unknown"):
            with self.subTest(kind=kind), \
                 patch.object(review_threads.rtl_pr_guard, "classify_pr", return_value=(kind, "why", None)), \
                 patch.object(review_threads.rtl_pr_guard, "review_threads") as threads:
                result = review_threads.fetch("org", "repo", 1)
            threads.assert_not_called()
            self.assertFalse(result["threads_checked"])
            self.assertEqual(result["threads"], [])

    def test_thread_on_hdl_path_leaves_pr_unchecked(self):
        error = review_threads.rtl_pr_guard.MetadataError("RTL or unknown path in review-thread metadata")
        with patch.object(review_threads.rtl_pr_guard, "classify_pr", return_value=("software", "ok", HEAD)), \
             patch.object(review_threads.rtl_pr_guard, "review_threads", side_effect=error):
            result = review_threads.fetch("org", "repo", 1)
        self.assertFalse(result["threads_checked"])
        self.assertIn("RTL or unknown path", result["reason"])

    def test_software_pr_returns_normalized_threads(self):
        with patch.object(review_threads.rtl_pr_guard, "classify_pr", return_value=("software", "ok", HEAD)), \
             patch.object(review_threads.rtl_pr_guard, "review_threads",
                          return_value=[node(), node(line=None, resolved=False, outdated=True)]) as threads:
            result = review_threads.fetch("org", "repo", 1)
        threads.assert_called_once_with("org", "repo", 1, HEAD)
        self.assertTrue(result["threads_checked"])
        first, second = result["threads"]
        self.assertEqual((first["path"], first["line"], first["resolved"]), ("drivers/x.c", 12, True))
        self.assertEqual(first["comments"][0], {
            "author": "rev", "created_at": "2026-01-01T00:00:00Z", "body": "check the mask"})
        self.assertEqual((second["line"], second["resolved"], second["outdated"]), (7, False, True))


class CliTests(unittest.TestCase):
    def run_cli(self, result):
        out = io.StringIO()
        with patch.object(review_threads, "fetch", return_value=result), redirect_stdout(out):
            status = review_threads.main(["org/repo#1"])
        return status, out.getvalue()

    def test_unchecked_exits_nonzero_and_says_it_is_not_empty(self):
        status, text = self.run_cli({
            "owner": "org", "repo": "repo", "number": 1, "classification": "rtl",
            "reason": "RTL repository", "head": None, "threads_checked": False, "threads": []})
        self.assertEqual(status, review_threads.EXIT_UNCHECKED)
        self.assertIn("NOT checked", text)
        self.assertIn("not 'no threads'", text)

    def test_checked_prints_thread_location_and_state(self):
        with patch.object(review_threads.rtl_pr_guard, "classify_pr", return_value=("software", "ok", HEAD)), \
             patch.object(review_threads.rtl_pr_guard, "review_threads", return_value=[node()]):
            result = review_threads.fetch("org", "repo", 1)
        status, text = self.run_cli(result)
        self.assertEqual(status, 0)
        self.assertIn("drivers/x.c:12 (resolved)", text)
        self.assertIn("check the mask", text)


if __name__ == "__main__":
    unittest.main()
