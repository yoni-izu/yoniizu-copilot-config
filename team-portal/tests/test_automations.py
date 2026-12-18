"""Automations: cron parsing, store, launching, tick, portal routes and settings.

Everything runs against temporary state: the module paths are patched, ai-run
is a fake script, and the HTTP handler is captured without a live server.
"""
from __future__ import annotations

from datetime import datetime
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import automations as A  # noqa: E402

FAKE_AI_RUN = """#!/usr/bin/env bash
# fake ai-run: records argv, creates the run record, exits 0
cmd=$1; shift
case $cmd in
  start)
    all=("$@"); name=""
    while [ $# -gt 0 ]; do case $1 in -n) name=$2; shift 2;; *) shift;; esac; done
    mkdir -p "$AI_RUN_HOME/$name"; printf '%s\\n' "${all[@]}" > "$AI_RUN_HOME/$name/argv"
    echo "fake output" > "$AI_RUN_HOME/$name/output.log"
    echo "# report" > "$AI_RUN_HOME/$name/report.md"
    [ -n "${FAKE_AI_RC:-}" ] && echo "$FAKE_AI_RC" > "$AI_RUN_HOME/$name/rc"
    echo "started $name"; exit 0 ;;
  stop) name=$1; mkdir -p "$AI_RUN_HOME/$name"; echo 130 > "$AI_RUN_HOME/$name/rc"; exit 0 ;;
  *) exit 0 ;;
esac
"""


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.ai_home = root / "ai-run"
        self.ai_home.mkdir()
        fake = root / "ai-run-bin"
        fake.write_text(FAKE_AI_RUN)
        fake.chmod(0o700)
        self.work = root / "work"
        self.work.mkdir()
        patches = [
            patch.object(A, "DB_PATH", root / "state" / "automations.db"),
            patch.object(A, "RUNS_DIR", root / "state" / "automations" / "runs"),
            patch.object(A, "AI_RUN_HOME", self.ai_home),
            patch.dict(os.environ, {"AI_RUN_BIN": str(fake), "AI_RUN_HOME": str(self.ai_home)}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        os.environ.pop("FAKE_AI_RC", None)

    def shell(self, name="echo", command="echo hi", schedule="manual", **kw):
        return A.create({"name": name, "kind": "shell", "schedule": schedule,
                         "workdir": str(self.work), "command": command, **kw})

    def ai(self, name="brief", schedule="manual", **kw):
        return A.create({"name": name, "kind": "ai", "schedule": schedule,
                         "workdir": str(self.work), "prompt": "do the thing", **kw})


class CronTests(unittest.TestCase):
    def test_matches(self):
        self.assertTrue(A.cron_matches("0 9 * * *", datetime(2026, 12, 17, 9, 0)))
        self.assertFalse(A.cron_matches("0 9 * * *", datetime(2026, 12, 17, 9, 1)))
        self.assertTrue(A.cron_matches("*/15 * * * *", datetime(2026, 12, 17, 9, 45)))
        self.assertTrue(A.cron_matches("0 8 * * Sun-Thu", datetime(2026, 12, 17, 8, 0)))  # Thu
        self.assertFalse(A.cron_matches("0 8 * * Sun-Thu", datetime(2026, 12, 18, 8, 0)))  # Fri
        self.assertTrue(A.cron_matches("0 8 * * 7", datetime(2026, 12, 20, 8, 0)))  # 7 = Sunday
        # both day fields restricted: either matches (Vixie semantics)
        self.assertTrue(A.cron_matches("0 0 15 * Mon", datetime(2026, 12, 15, 0, 0)))
        self.assertTrue(A.cron_matches("0 0 15 * Mon", datetime(2026, 12, 14, 0, 0)))
        self.assertFalse(A.cron_matches("0 0 15 * Mon", datetime(2026, 12, 16, 0, 0)))

    def test_next_run(self):
        self.assertEqual(A.next_run("0 9 * * *", datetime(2026, 12, 17, 9, 0)),
                         datetime(2026, 12, 18, 9, 0))
        self.assertEqual(A.next_run("0 8 * * Sun-Thu", datetime(2026, 12, 18, 10, 0)),
                         datetime(2026, 12, 20, 8, 0))
        self.assertEqual(A.next_run("15 3 1 1 *", datetime(2026, 12, 17, 0, 0)),
                         datetime(2027, 1, 1, 3, 15))
        self.assertEqual(A.next_run("*/20 * * * *", datetime(2026, 12, 17, 9, 0)),
                         datetime(2026, 12, 17, 9, 20))
        self.assertIsNone(A.next_run("manual", datetime(2026, 12, 17)))

    def test_rejects_bad_expressions(self):
        for bad in ("* * *", "60 * * * *", "a b c d e", "*/0 * * * *", "5/2 * * * *", "1-60 * * * *"):
            with self.assertRaises(A.AutomationError, msg=bad):
                A.parse_cron(bad)

    def test_describe(self):
        self.assertEqual(A.describe_schedule("0 9 * * *"), "daily at 09:00")
        self.assertEqual(A.describe_schedule("30 7 * * Sun-Thu"), "Sun-Thu at 07:30")
        self.assertEqual(A.describe_schedule("*/5 * * * *"), "every 5 min")
        self.assertEqual(A.describe_schedule("manual"), "manual")


class StoreTests(Base):
    def test_create_validate_update_delete(self):
        a = self.shell()
        self.assertTrue(a["id"].startswith("A-"))
        self.assertEqual(A.get(a["id"])["command"], "echo hi")
        self.assertEqual(A.get("echo")["id"], a["id"])
        with self.assertRaisesRegex(A.AutomationError, "already exists"):
            self.shell()
        with self.assertRaisesRegex(A.AutomationError, "needs a prompt"):
            A.create({"name": "x", "kind": "ai", "schedule": "manual", "workdir": str(self.work)})
        with self.assertRaisesRegex(A.AutomationError, "five fields"):
            self.shell(name="bad", schedule="nope")
        with self.assertRaisesRegex(A.AutomationError, "workdir"):
            A.create({"name": "y", "kind": "shell", "schedule": "manual", "workdir": "/nope/x",
                      "command": "true"})
        with self.assertRaisesRegex(A.AutomationError, "timeout_s"):
            self.shell(name="t", timeout_s=5)
        with self.assertRaisesRegex(A.AutomationError, "unknown field"):
            A.create({"name": "z", "kind": "shell", "schedule": "manual", "workdir": str(self.work),
                      "command": "true", "bogus": 1})
        b = A.update(a["id"], {"schedule": "0 9 * * *", "enabled": False})
        self.assertEqual((b["schedule"], b["enabled"]), ("0 9 * * *", 0))
        self.assertEqual(A.set_enabled(a["id"], True)["enabled"], 1)
        A.delete(a["id"])
        with self.assertRaises(A.AutomationError):
            A.get(a["id"])

    def test_shell_run_lifecycle_and_output(self):
        a = self.shell(command="echo hello; echo oops >&2; exit 3")
        run = A.launch(a["id"], trigger="manual")
        self.assertEqual(run["status"], "running")
        for _ in range(40):
            if A.reconcile():
                break
            time.sleep(0.1)
        run = A.get_run(run["id"])
        self.assertEqual((run["status"], run["rc"]), ("failed", 3))
        text = A.run_text(run["id"])
        self.assertIn("hello", text["log"])
        self.assertIn("oops", text["log"])
        self.assertEqual(text["report"], "")

    def test_shell_stop_marks_cancelled(self):
        a = self.shell(name="sleeper", command="sleep 30")
        run = A.launch(a["id"])
        stopped = A.stop_run(run["id"])
        self.assertEqual((stopped["status"], stopped["rc"]), ("cancelled", 130))
        with self.assertRaisesRegex(A.AutomationError, "already running"):
            A.launch(self.shell(name="s2", command="sleep 30")["id"])
            A.launch("s2")

    def test_ai_run_argv_and_settle(self):
        a = self.ai(mode="acceptEdits", model="sonnet")
        run = A.launch(a["id"], trigger="schedule")
        self.assertEqual(run["kind"], "ai")
        argv = (self.ai_home / run["record"] / "argv").read_text().rstrip("\n").split("\n")
        self.assertIn("acceptEdits", argv)
        self.assertIn("sonnet", argv)
        self.assertIn(str(self.work), argv)
        prompt_file = argv[argv.index("-f") + 1] if "-f" in argv else ""
        self.assertTrue(prompt_file and Path(prompt_file).read_text() == "do the thing")
        # no rc yet and no tmux session: reconcile marks it died
        changed = A.reconcile()
        self.assertEqual(changed[0]["status"], "died")
        # a second run that writes rc=0 settles as passed
        os.environ["FAKE_AI_RC"] = "0"
        run2 = A.launch(a["id"])
        self.assertEqual(A.reconcile()[0]["status"], "passed")
        self.assertIn("report", A.run_text(run2["id"])["report"])

    def test_ai_timeout_stops_run(self):
        a = self.ai(name="slow", timeout_s=60)
        run = A.launch(a["id"])
        with patch.object(A, "_tmux_alive", return_value=True):
            late = datetime.fromtimestamp(run["started_ts"] + 120).astimezone()
            changed = A.reconcile(late)
        self.assertEqual(changed[0]["status"], "cancelled")
        self.assertEqual(A.get_run(run["id"])["note"], "timed out after 60s")

    def test_tick_launches_once_per_minute_and_respects_settings(self):
        a = self.shell(name="minutely", command="true", schedule="* * * * *")
        now = datetime(2026, 12, 17, 10, 30, 5).astimezone()
        settings = {"enabled": True, "max_concurrent": 2, "retention_days": 30}
        first = A.tick(now, settings)
        self.assertEqual([x["id"] for x in first["launched"]], [a["id"]])
        again = A.tick(now, settings)
        self.assertEqual(again["launched"], [])
        off = A.tick(datetime(2026, 12, 17, 10, 31, 0).astimezone(), {"enabled": False})
        self.assertEqual(off["launched"], [])
        self.assertIn("disabled", off["skipped"][0]["reason"])
        A.update(a["id"], {"enabled": False})
        self.assertEqual(A.tick(datetime(2026, 12, 17, 10, 32).astimezone(), settings)["launched"], [])

    def test_tick_concurrency_cap(self):
        self.shell(name="a", command="sleep 20", schedule="* * * * *")
        self.shell(name="b", command="sleep 20", schedule="* * * * *")
        res = A.tick(datetime(2026, 12, 17, 10, 40).astimezone(),
                     {"enabled": True, "max_concurrent": 1})
        self.assertEqual(len(res["launched"]), 1)
        self.assertEqual(res["skipped"][0]["reason"], "max concurrent runs reached")
        for r in A.runs():
            A.stop_run(r["id"])

    def test_prune_and_payload(self):
        a = self.shell(command="true", schedule="0 9 * * *")
        run = A.launch(a["id"])
        for _ in range(40):
            if A.reconcile():
                break
            time.sleep(0.1)
        p = A.payload(settings={"enabled": True})
        self.assertEqual(len(p["automations"]), 1)
        self.assertEqual(p["automations"][0]["last_run"]["status"], "passed")
        self.assertEqual(p["automations"][0]["schedule_text"], "daily at 09:00")
        self.assertTrue(p["automations"][0]["next_run"])
        self.assertEqual(p["runs"][0]["id"], run["id"])
        self.assertIn("duration_s", p["runs"][0])
        with A.transaction(A.DB_PATH, A.SCHEMA) as conn:
            conn.execute("UPDATE runs SET started_ts=started_ts-40*86400")
        self.assertEqual(A.prune(30), 1)
        self.assertEqual(A.runs(), [])
        self.assertEqual(A.prune(0), 0)

    def test_delete_refuses_while_running(self):
        a = self.shell(name="busy", command="sleep 30")
        run = A.launch(a["id"])
        with self.assertRaisesRegex(A.AutomationError, "running"):
            A.delete(a["id"])
        A.stop_run(run["id"])
        A.delete(a["id"])


class SettingsGroupTests(unittest.TestCase):
    def test_defaults_and_ranges(self):
        import portal_settings as ps
        self.assertEqual(ps.DEFAULTS["automations"],
                         {"enabled": True, "max_concurrent": 2, "retention_days": 30,
                          "history_limit": 100})
        good = json.loads(json.dumps(ps.DEFAULTS))
        good["automations"]["max_concurrent"] = 4
        ps.validate(good)
        bad = json.loads(json.dumps(ps.DEFAULTS))
        bad["automations"]["max_concurrent"] = 99
        with self.assertRaises(ps.SettingsError):
            ps.validate(bad)


class RouteTests(Base):
    def setUp(self):
        super().setUp()
        import portal
        self.portal = portal
        captured = {}

        class CaptureServer:
            def __init__(self, address, handler):
                captured["handler"] = handler
                raise RuntimeError("captured")

        with patch("http.server.ThreadingHTTPServer", CaptureServer), \
                patch.object(portal, "_server_running", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "captured"):
                portal.cmd_serve(SimpleNamespace(status=False, stop=False, port=0))
        self.handler_cls = captured["handler"]
        # Definition changes are journaled; keep the real maintenance journal out of tests.
        journal = patch.object(portal.maintenance, "record")
        journal.start()
        self.addCleanup(journal.stop)

    def call(self, method, path, body=None, headers=None):
        handler = object.__new__(self.handler_cls)
        raw = json.dumps(body or {}).encode()
        handler.path = path
        handler.headers = {"Content-Length": str(len(raw)), **(headers or {})}
        handler.rfile = io.BytesIO(raw)
        handler._send = lambda code, text, *args: (code, json.loads(text))
        return handler.do_POST() if method == "POST" else handler.do_GET()

    def test_get_payload_shape(self):
        status, body = self.call("GET", "/api/automations")
        self.assertEqual(status, 200)
        for key in ("automations", "runs", "now", "enabled", "cron_installed", "ai_run"):
            self.assertIn(key, body)

    def test_create_run_stop_delete_via_routes(self):
        status, body = self.call("POST", "/api/automations", {
            "action": "create", "data": {"name": "route echo", "kind": "shell", "schedule": "manual",
                                         "workdir": str(self.work), "command": "sleep 20"}})
        self.assertEqual(status, 200, body)
        ident = body["payload"]["automations"][0]["id"]
        status, body = self.call("POST", "/api/automations", {"action": "run", "id": ident})
        self.assertEqual(status, 200, body)
        run_id = body["payload"]["runs"][0]["id"]
        self.assertEqual(body["payload"]["automations"][0]["running"], True)
        status, body = self.call("POST", "/api/automations/log", {"run_id": run_id, "lines": 50})
        self.assertEqual(status, 200)
        self.assertIn("log", body)
        status, body = self.call("POST", "/api/automations", {"action": "delete", "id": ident})
        self.assertEqual(status, 400)  # still running
        status, body = self.call("POST", "/api/automations", {"action": "stop", "run_id": run_id})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["payload"]["runs"][0]["status"], "cancelled")
        status, body = self.call("POST", "/api/automations", {"action": "disable", "id": ident})
        self.assertEqual(body["payload"]["automations"][0]["enabled"], False)
        status, body = self.call("POST", "/api/automations", {"action": "delete", "id": ident})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["payload"]["automations"], [])

    def test_validation_and_origin(self):
        status, body = self.call("POST", "/api/automations", {"action": "explode"})
        self.assertEqual(status, 400)
        status, body = self.call("POST", "/api/automations", {"action": "create", "data": {
            "name": "bad", "kind": "shell", "schedule": "x", "workdir": str(self.work), "command": "true"}})
        self.assertEqual(status, 400)
        self.assertIn("five fields", body["error"])
        status, body = self.call("POST", "/api/automations", {"action": "run", "id": "A-nope"},
                                 headers={"Origin": "http://evil.example", "Host": "h"})
        self.assertEqual(status, 403)


if __name__ == "__main__":
    unittest.main()
