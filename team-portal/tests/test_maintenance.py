import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "maintenance", Path(__file__).resolve().parents[1] / "maintenance.py")
maintenance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(maintenance)
LOCK_LIMITS = maintenance.lock_limits


class MaintenanceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / "maintenance.db"
        replacement = patch.object(maintenance, "DB_PATH", self.path)
        replacement.start()
        self.addCleanup(replacement.stop)

    def test_records_completion_and_audit_without_rewriting_start(self):
        started = maintenance.record("Approved extraction", "started")
        completed = maintenance.record("Verified", "completed", parent=started,
                                       validation="Fixture tests pass")
        rows = maintenance.history()
        self.assertEqual([r["id"] for r in rows], [completed, started])
        self.assertEqual(rows[0]["parent"], started)
        with sqlite3.connect(self.path) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM audit").fetchone()[0], 2)
            with self.assertRaisesRegex(sqlite3.IntegrityError, "append-only"):
                conn.execute("UPDATE actions SET summary='rewritten'")
            with self.assertRaisesRegex(sqlite3.IntegrityError, "append-only"):
                conn.execute("DELETE FROM actions")

    def test_rejects_missing_parent_and_empty_summary(self):
        with self.assertRaises(ValueError):
            maintenance.record("Result", "completed", parent=999)
        with self.assertRaises(ValueError):
            maintenance.record(" ", "started")
        self.assertEqual(maintenance.history(), [])


class EditLockTests(unittest.TestCase):
    LEASE, GRACE = 45 * 60, 10 * 60

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / "maintenance.db"
        self.alive = {}          # pid -> kernel start time of the fake live processes
        for replacement in (
                patch.object(maintenance, "DB_PATH", self.path),
                patch.object(maintenance, "lock_limits", lambda: (self.LEASE, self.GRACE)),
                patch.object(maintenance, "_process_start", lambda pid: self.alive.get(pid)),
                patch.dict(os.environ, {"CLAUDE_CODE_SESSION_ID": "", "CLAUDE_PID": ""})):
            replacement.start()
            self.addCleanup(replacement.stop)

    def audited(self):
        with sqlite3.connect(self.path) as conn:
            return [row[0] for row in conn.execute(
                "SELECT action FROM audit WHERE entity='edit_lock' ORDER BY id")]

    def test_one_holder_at_a_time_and_release_frees_it(self):
        first = maintenance.try_acquire("Change A", "session-a", now=1000)
        self.assertTrue(first["acquired"])
        self.assertEqual(first["holder"]["owner"], "session-a")
        busy = maintenance.try_acquire("Change B", "session-b", now=1010)
        self.assertFalse(busy["acquired"])
        self.assertEqual(busy["holder"]["summary"], "Change A")
        self.assertIsNone(busy["holder"]["stale"])
        maintenance.release("session-a")
        self.assertFalse(maintenance.lock_status()["locked"])
        self.assertTrue(maintenance.try_acquire("Change B", "session-b", now=1020)["acquired"])
        self.assertEqual(self.audited(), ["acquire", "release", "acquire"])

    def test_same_session_reenters_and_refreshes(self):
        maintenance.try_acquire("Change A", "session-a", now=1000)
        again = maintenance.try_acquire("Change A, part 2", "session-a", now=1500)
        self.assertTrue(again["acquired"])
        self.assertNotIn("took_over", again)
        self.assertEqual(again["holder"]["summary"], "Change A, part 2")
        self.assertEqual(maintenance.lock_status(now=1500)["holder"]["idle_s"], 0)
        self.assertEqual(self.audited(), ["acquire"])

    def test_identity_comes_from_the_session_environment(self):
        self.alive[4242] = "777"
        with patch.dict(os.environ, {"CLAUDE_CODE_SESSION_ID": "env-session", "CLAUDE_PID": "4242"}):
            holder = maintenance.try_acquire("Change", now=1000)["holder"]
        self.assertEqual((holder["owner"], holder["pid"], holder["holder_alive"]),
                         ("env-session", 4242, True))
        with self.assertRaisesRegex(ValueError, "--owner"):
            maintenance.try_acquire("Change", now=1000)
        with self.assertRaisesRegex(ValueError, "summary"):
            maintenance.try_acquire(" ", "session-a")

    def test_lease_expiry_makes_the_lock_stale_and_tells_the_old_holder(self):
        maintenance.try_acquire("Change A", "session-a", now=1000)
        maintenance.renew("session-a", now=2000)
        fresh = maintenance.try_acquire("Change B", "session-b", now=2000 + self.LEASE)
        self.assertFalse(fresh["acquired"])
        taken = maintenance.try_acquire("Change B", "session-b", now=2001 + self.LEASE)
        self.assertTrue(taken["acquired"])
        self.assertEqual(taken["took_over"]["owner"], "session-a")
        self.assertIn("lease", taken["took_over"]["reason"])
        for call in (maintenance.renew, maintenance.release):
            with self.assertRaisesRegex(maintenance.LockLost, "session-b"):
                call("session-a")
        self.assertIn("session-b", maintenance.heartbeat("session-a"))
        self.assertEqual(maintenance.lock_status()["holder"]["owner"], "session-b")
        self.assertEqual(self.audited(), ["acquire", "takeover", "acquire"])
        # the old holder may queue up again and gets a clean slate once it holds the lock
        maintenance.release("session-b")
        maintenance.try_acquire("Change A again", "session-a", now=9000)
        self.assertEqual(maintenance.renew("session-a", now=9001)["owner"], "session-a")

    def test_dead_holder_goes_stale_after_the_grace_only(self):
        self.alive[4242] = "777"
        maintenance.try_acquire("Change A", "session-a", pid=4242, now=1000)
        # alive but silent past the grace: still held
        self.assertFalse(
            maintenance.try_acquire("Change B", "session-b", now=1001 + self.GRACE)["acquired"])
        del self.alive[4242]
        status = maintenance.lock_status(now=1000 + self.GRACE)["holder"]
        self.assertEqual((status["holder_alive"], status["stale"]), (False, None))
        taken = maintenance.try_acquire("Change B", "session-b", now=1001 + self.GRACE)
        self.assertTrue(taken["acquired"])
        self.assertIn("is gone", taken["took_over"]["reason"])

    def test_reused_pid_counts_as_dead_and_unknown_process_uses_the_lease(self):
        self.alive[4242] = "777"
        maintenance.try_acquire("Change A", "session-a", pid=4242, now=1000)
        self.alive[4242] = "888"     # same PID, another process
        self.assertTrue(
            maintenance.try_acquire("Change B", "session-b", now=1001 + self.GRACE)["acquired"])
        maintenance.release("session-b")
        # a process that cannot be seen is not recorded, so only the lease applies
        holder = maintenance.try_acquire("Change C", "session-c", pid=5555, now=5000)["holder"]
        self.assertEqual((holder["pid"], holder["holder_alive"]), (None, None))
        self.assertFalse(
            maintenance.try_acquire("Change D", "session-d", now=5001 + self.GRACE)["acquired"])

    def test_resumed_session_keeps_its_lock_with_a_new_process(self):
        self.alive[4242] = "777"
        maintenance.try_acquire("Change A", "session-a", pid=4242, now=1000)
        del self.alive[4242]
        self.alive[4343] = "999"
        maintenance.renew("session-a", pid=4343, now=1300)
        blocked = maintenance.try_acquire("Change B", "session-b", now=1301 + self.GRACE)
        self.assertFalse(blocked["acquired"])
        self.assertEqual(blocked["holder"]["pid"], 4343)

    def test_acquire_waits_until_the_holder_releases(self):
        maintenance.try_acquire("Change A", "session-a")
        waited_for, naps = [], []

        def nap(seconds):
            naps.append(seconds)
            if len(naps) == 2:
                maintenance.release("session-a")

        with patch.object(maintenance.time, "sleep", nap):
            result = maintenance.acquire("Change B", "session-b", wait=60, poll=5,
                                         notify=lambda holder: waited_for.append(holder["owner"]))
        self.assertTrue(result["acquired"])
        self.assertEqual(result["holder"]["owner"], "session-b")
        self.assertEqual((waited_for, len(naps)), (["session-a"], 2))

    def test_acquire_gives_up_after_the_wait(self):
        maintenance.try_acquire("Change A", "session-a")
        clock = iter(range(0, 1000, 4))
        with patch.object(maintenance.time, "sleep") as nap, \
                patch.object(maintenance.time, "monotonic", lambda: next(clock)):
            result = maintenance.acquire("Change B", "session-b", wait=10, poll=5)
        self.assertFalse(result["acquired"])
        self.assertEqual(result["holder"]["owner"], "session-a")
        self.assertTrue(nap.called)
        self.assertEqual(maintenance.lock_status()["holder"]["owner"], "session-a")

    def test_break_drops_the_lock_and_tells_the_holder(self):
        with self.assertRaisesRegex(ValueError, "No edit lock"):
            maintenance.break_lock("nothing held")
        maintenance.try_acquire("Change A", "session-a")
        with self.assertRaisesRegex(ValueError, "reason"):
            maintenance.break_lock(" ")
        self.assertEqual(maintenance.break_lock("user said so")["owner"], "session-a")
        self.assertFalse(maintenance.lock_status()["locked"])
        with self.assertRaisesRegex(maintenance.LockLost, "broken: user said so"):
            maintenance.renew("session-a")
        self.assertEqual(self.audited(), ["acquire", "break"])

    def test_sessions_without_the_lock_are_told_so(self):
        with self.assertRaisesRegex(maintenance.LockError, "not held"):
            maintenance.release("session-a")
        maintenance.try_acquire("Change A", "session-a")
        with self.assertRaisesRegex(maintenance.LockError, "held by session-a"):
            maintenance.renew("session-b")
        self.assertIsNone(maintenance.heartbeat("session-b"))
        self.assertIsNone(maintenance.heartbeat())

    def test_limits_follow_settings_and_fall_back_to_defaults(self):
        import types
        lock_limits = self.enterContext(patch.object(maintenance, "lock_limits",
                                                     LOCK_LIMITS))
        settings = types.ModuleType("portal_settings")
        with patch.dict(sys.modules, {"portal_settings": settings}):
            settings.load = lambda: {"maintenance": {"lock_lease_min": 90,
                                                     "lock_dead_grace_min": 5}}
            self.assertEqual(lock_limits(), (5400.0, 300.0))
            settings.load = lambda: {}
            self.assertEqual(lock_limits(), (2700.0, 600.0))
            settings.load = lambda: 1 / 0
            self.assertEqual(lock_limits(), (2700.0, 600.0))
            maintenance.try_acquire("Change A", "session-a", now=1000)
            self.assertTrue(
                maintenance.try_acquire("Change B", "session-b", now=3701)["acquired"])

    def run_cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with patch.object(maintenance.sys, "argv", ["maintenance.py", *argv]), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = maintenance.main()
            except SystemExit as stop:
                code = stop.code
        return code, out.getvalue(), err.getvalue()

    def test_cli_waits_reports_busy_and_journal_records_renew(self):
        code, out, _ = self.run_cli("lock", "acquire", "--owner", "session-a", "--summary", "Change A")
        self.assertEqual((code, json.loads(out)["acquired"]), (0, True))
        code, out, err = self.run_cli("lock", "acquire", "--owner", "session-b",
                                      "--summary", "Change B", "--wait", "0")
        self.assertEqual(code, maintenance.LOCK_BUSY_EXIT)
        self.assertEqual(json.loads(out)["holder"]["owner"], "session-a")
        with patch.object(maintenance.time, "sleep"):
            code, _, err = self.run_cli("lock", "acquire", "--owner", "session-b",
                                        "--summary", "Change B", "--wait", "0.05", "--poll", "0")
        self.assertEqual(code, maintenance.LOCK_BUSY_EXIT)
        self.assertIn("edits locked by session-a", err)
        with patch.object(maintenance.time, "time", lambda: 5_000_000_000.0):
            code, out, _ = self.run_cli("record", "--status", "started", "--summary", "Step",
                                        "--owner", "session-a")
        self.assertEqual((code, list(json.loads(out))), (0, ["id"]))
        self.assertEqual(maintenance.lock_status(now=5_000_000_000.0)["holder"]["idle_s"], 0)
        maintenance.break_lock("test", "session-b")
        code, out, err = self.run_cli("record", "--status", "started", "--summary", "Late step",
                                      "--owner", "session-a")
        self.assertEqual(code, 0)
        self.assertIn("lost", json.loads(out)["lock"])
        self.assertIn("lost", err)
        code, _, err = self.run_cli("lock", "release", "--owner", "session-a")
        self.assertEqual(code, 1)
        self.assertIn("lost", err)
        code, out, _ = self.run_cli("lock", "status")
        self.assertEqual((code, json.loads(out)["locked"]), (0, False))


if __name__ == "__main__":
    unittest.main()
