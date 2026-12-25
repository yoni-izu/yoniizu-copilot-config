"""ai.py: CLI argv safety, event parsing, compaction, budget and the runner."""
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import time
import threading
import unittest
import unittest.mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai  # noqa: E402


def pairs(argv, flag):
    return [argv[i + 1] for i, a in enumerate(argv) if a == flag]


class ArgvTests(unittest.TestCase):
    def test_read_profile_denies_writes_and_mcp_without_reads(self):
        argv = ai.build_argv("q", model="fusion", profile="read", allow_reads=False, binary="/x/copilot")
        self.assertEqual(argv[:3], ["/x/copilot", "-p", "q"])
        deny = pairs(argv, "--deny-tool")
        for rule in ("shell", "write", "GitHub", "workiq", "atlassian-mcp-server"):
            self.assertIn(rule, deny)
        self.assertIn("--disable-builtin-mcps", argv)
        self.assertIn("--no-custom-instructions", argv)
        self.assertEqual(pairs(argv, "--allow-tool"), [])
        self.assertEqual(pairs(argv, "--model"), ["fusion"])

    def test_read_profile_with_reads_allows_only_read_tools(self):
        argv = ai.build_argv("q", model="m", profile="read", allow_reads=True, binary="c")
        allow = pairs(argv, "--allow-tool")
        self.assertIn("github-mcp-server", allow)
        self.assertIn("atlassian-mcp-server(getJiraIssue)", allow)
        self.assertNotIn("--disable-builtin-mcps", argv)
        deny = pairs(argv, "--deny-tool")
        for tool in ai.ATLASSIAN_WRITES:
            self.assertIn(f"atlassian-mcp-server({tool})", deny)
        self.assertIn("GitHub", deny)


    def test_resume_validated(self):
        sid = "12345678-1234-1234-1234-123456789abc"
        argv = ai.build_argv("q", model="m", profile="read", allow_reads=False, resume=sid, binary="c")
        self.assertEqual(pairs(argv, "--resume"), [sid])
        with self.assertRaises(ai.AIError):
            ai.build_argv("q", model="m", profile="read", allow_reads=False,
                          resume="x; rm -rf /", binary="c")


class ParseTests(unittest.TestCase):
    def test_last_assistant_message_and_usage(self):
        lines = [json.dumps(x) for x in (
            {"type": "session.start", "data": {"sessionId": "s1"}},
            {"type": "session.auto_mode_resolved", "data": {"chosenModel": "gpt-x"}},
            {"type": "assistant.message", "data": {"content": "thinking", "toolRequests": [{}]}},
            {"type": "assistant.message", "data": {"content": "final"}},
            {"type": "session.usage_checkpoint", "data": {"totalNanoAiu": 42}},
            {"type": "result", "sessionId": "s2", "exitCode": 0, "usage": {"premiumRequests": 1.5}},
        )] + ["not json", "{broken"]
        out = ai.parse_events(lines)
        self.assertEqual(out["answer"], "final")
        self.assertEqual(out["session_id"], "s2")
        self.assertEqual(out["model"], "gpt-x")
        self.assertEqual(out["premium"], 1.5)
        self.assertEqual(out["nano_aiu"], 42)
        self.assertEqual(out["tools"], 1)

    def test_progress_text(self):
        self.assertEqual(ai.progress_text({"type": "tool.execution_start",
                                           "data": {"toolName": "view"}}), "using view")
        self.assertIsNone(ai.progress_text({"type": "other"}))


class CompactTests(unittest.TestCase):
    def test_small_is_untouched(self):
        text, cut = ai.compact({"a": [1, 2]}, 1000)
        self.assertFalse(cut)
        self.assertEqual(json.loads(text), {"a": [1, 2]})

    def test_large_is_shrunk_within_budget(self):
        data = {"rows": [{"t": "x" * 500, "n": i} for i in range(500)]}
        text, cut = ai.compact(data, 5000)
        self.assertTrue(cut)
        self.assertLessEqual(len(text), 5000)


class StoreTests(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.store = ai.Store(Path(d.name))

    def test_runs_cut_off_by_a_restart_are_closed(self):
        self.store.save({"id": "ai-" + "a" * 32, "status": "running"})
        self.store.save({"id": "ai-" + "b" * 32, "status": "done"})
        self.assertEqual(self.store.settle_interrupted(), 1)
        states = {path.stem[3]: json.loads(path.read_text()) for path in self.store.runs.glob("*.json")}
        self.assertEqual((states["a"]["status"], states["b"]["status"]), ("error", "done"))
        self.assertIn("restart", states["a"]["error"])

    def test_cap(self):
        self.store.reserve(2)
        self.store.reserve(2)
        with self.assertRaises(ai.CapReached):
            self.store.reserve(2)
        self.assertEqual(self.store.usage()["runs"], 2)
        with self.assertRaises(ai.CapReached):
            ai.Store(self.store.root / "other").reserve(0)

    def test_runs_and_ids(self):
        run = self.store.save(ai.new_run("explain", section="vm"))
        self.assertRegex(run["id"], ai.RUN_ID_RE)
        self.assertEqual(self.store.get(run["id"])["section"], "vm")
        self.assertIsNone(self.store.get("../../etc/passwd"))
        self.store.save(ai.new_run("ask", section="raid", question="q"))
        self.assertEqual([r["section"] for r in self.store.recent(section="raid")], ["raid"])
        self.store.add_premium(1.25)
        self.assertEqual(self.store.usage()["premium"], 1.25)
        with self.assertRaises(ValueError):
            ai.new_run("bogus")


class RunnerTests(unittest.TestCase):
    def fake(self, body):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        path = Path(d.name) / "copilot"
        path.write_text("#!/bin/sh\n" + body)
        path.chmod(path.stat().st_mode | stat.S_IXUSR)
        return str(path)

    def test_success_streams_events(self):
        events = [{"type": "tool.execution_start", "data": {"toolName": "view"}},
                  {"type": "assistant.message", "data": {"content": "hello"}},
                  {"type": "result", "sessionId": "s", "exitCode": 0}]
        script = "".join(f"echo '{json.dumps(e)}'\n" for e in events)
        seen = []
        out = ai.run_copilot([self.fake(script)], cwd=None, timeout=20, on_line=seen.append)
        self.assertEqual(out["answer"], "hello")
        self.assertEqual(out["error"], "")
        self.assertEqual(out["rc"], 0)
        self.assertEqual(len(seen), 3)

    def test_failure_reports_stderr(self):
        out = ai.run_copilot([self.fake("echo boom >&2\nexit 3\n")], cwd=None, timeout=20)
        self.assertEqual(out["error"], "boom")
        self.assertEqual(out["rc"], 3)

    def test_timeout_kills_group(self):
        start = time.monotonic()
        out = ai.run_copilot([self.fake("sleep 30 &\nsleep 30\n")], cwd=None, timeout=1)
        self.assertLess(time.monotonic() - start, 15)
        self.assertIn("timed out", out["error"])

    def test_cancel_kills_group_and_reports_cancelled(self):
        cancel = threading.Event()
        threading.Timer(0.5, cancel.set).start()
        start = time.monotonic()
        out = ai.run_copilot([self.fake("sleep 30 &\nsleep 30\n")], cwd=None, timeout=60,
                             cancel=cancel)
        self.assertLess(time.monotonic() - start, 15)
        self.assertEqual(out["error"], ai.CANCELLED_ERROR)

    def test_cancel_set_before_start_never_spawns(self):
        cancel = threading.Event()
        cancel.set()
        with unittest.mock.patch.object(ai.subprocess, "Popen",
                                        side_effect=AssertionError("spawned")):
            out = ai.run_copilot(["/bin/false"], cwd=None, timeout=5, cancel=cancel)
        self.assertEqual(out["error"], ai.CANCELLED_ERROR)
        self.assertEqual(out["answer"], "")

    def test_no_answer(self):
        out = ai.run_copilot([self.fake("exit 0\n")], cwd=None, timeout=20,
                             env=dict(os.environ))
        self.assertEqual(out["error"], "the model returned no answer")


if __name__ == "__main__":
    unittest.main()
