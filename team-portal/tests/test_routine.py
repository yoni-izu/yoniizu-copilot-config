"""Daily maintenance routine: isolated steps, safe restart, rotation, brief shape."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import routine


NOW = datetime(2026, 11, 12, 8, 0, tzinfo=timezone.utc)


class RoutineTests(unittest.TestCase):
    def setUp(self):
        for name in ("portal_outages", "runs", "list_all"):     # never the live history
            quiet = patch.object(routine.automations, name, return_value=[])
            quiet.start()
            self.addCleanup(quiet.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        state = self.root / "state"
        state.mkdir()
        for name in routine.PORTAL_DBS:
            with sqlite3.connect(state / name) as conn:
                conn.execute("CREATE TABLE t(x)")
        owners = self.root / "tasks"
        owners.mkdir()
        with sqlite3.connect(owners / "tasks.db") as conn:
            conn.execute("CREATE TABLE t(x)")
        for name, value in (("STATE_DIR", state), ("BRIEF_PATH", state / "morning-brief.json"),
                            ("SNAPSHOT_DIR", state / "backups" / "daily"),
                            ("OWNER_DB_DIR", owners)):
            patcher = patch.object(routine, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        settings_patch = patch.object(routine.portal_settings, "SETTINGS_PATH",
                                      state / "portal-settings.json")
        settings_patch.start()
        self.addCleanup(settings_patch.stop)
        self.state = state

    def test_failed_step_is_isolated_and_marks_run_failed(self):
        r = routine.Routine(NOW)
        r.run_step("a", "A", lambda: "fine")
        r.run_step("b", "B", lambda: (_ for _ in ()).throw(RuntimeError("boom")))
        r.run_step("c", "C", lambda: (_ for _ in ()).throw(routine.StepWarning("hmm")))
        self.assertEqual([s["status"] for s in r.steps], ["ok", "failed", "warn"])
        self.assertIn("boom", r.steps[1]["summary"])
        self.assertEqual(r.brief()["run"]["status"], "failed")

    def test_downtime_and_failed_automations_reach_the_brief(self):
        r = routine.Routine(NOW)
        down = [{"since": "2026-11-11T21:00:00+00:00", "until": "2026-11-12T06:00:00+00:00"},
                {"since": "2026-11-01T21:00:00+00:00", "until": "2026-11-01T22:00:00+00:00"}]
        stamp = NOW.timestamp()
        runs = [{"automation_id": "A-1", "status": "failed", "started_ts": stamp - 60},
                {"automation_id": "A-1", "status": "passed", "started_ts": stamp - 120},
                {"automation_id": "A-1", "status": "died", "started_ts": stamp - 5 * 86400}]
        with patch.object(routine, "healthy", return_value=True), \
                patch.object(routine.automations, "portal_outages", return_value=down), \
                patch.object(routine.automations, "runs", return_value=runs), \
                patch.object(routine.automations, "list_all",
                             return_value=[{"id": "A-1", "name": "Reviews"}]):
            r.run_step("health", "Health", r.health)
            r.run_step("automations", "Automations", r.automations)
        self.assertEqual([s["status"] for s in r.steps], ["warn", "warn"])
        self.assertEqual(len(r.sections[0]["items"]), 1)
        self.assertIn("1 of 2 run(s) failed", r.sections[1]["summary"])
        self.assertIn("Reviews: failed", r.sections[1]["items"][0]["text"])

    def test_failures_are_listed_by_cause(self):
        failed = [{"kind": "auto-review", "slot": f"Review T-28{n}",
                   "message": f"sync of review_0{n} failed: not declared: /home/x/review_0{n}/fw/zstd"}
                  for n in (1, 2, 3)] + [{"kind": "pr-scan", "message": "GitHub said 502"}]
        lines = routine.failure_lines(failed)
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith("3 failures, 1 cause: auto-review Review T-281"))
        self.assertEqual(lines[1], "pr-scan : GitHub said 502")

    def test_the_owners_stores_are_copied_too(self):
        text = routine.snapshot_portal_dbs("2026-11-12")
        self.assertTrue((self.state / "backups/daily/2026-11-12/tasks.db").is_file())
        self.assertIn("4 database snapshot(s)", text)

    def test_brief_shape_and_section_order(self):
        r = routine.Routine(NOW)
        r.run_step("a", "A", lambda: "fine")
        r.section("ok1", "Fine", "ok", "all good")
        r.section("bad1", "Bad", "bad", "broken", [{"text": "x", "link": {"k": "pr", "id": 1}}])
        r.section("warn1", "Warn", "warn", "hmm")
        brief = r.brief()
        self.assertEqual(brief["schema"], 1)
        self.assertEqual(brief["run"]["status"], "ok")
        self.assertEqual([s["id"] for s in brief["sections"]], ["bad1", "warn1", "ok1"])
        json.dumps(brief)

    def test_health_restart_skipped_while_action_running(self):
        with patch.object(routine, "healthy", return_value=False), \
                patch.object(routine, "running_actions", return_value=[{"status": "running"}]), \
                patch.object(routine.subprocess, "run") as run:
            with self.assertRaisesRegex(routine.StepWarning, "restart skipped"):
                routine.Routine(NOW).health()
        run.assert_not_called()

    def test_health_never_restarts_when_auto_restart_off(self):
        cfg = routine.portal_settings.validate({"routine": {"auto_restart": False}})
        with patch.object(routine, "healthy", return_value=False), \
                patch.object(routine, "running_actions", return_value=[]), \
                patch.object(routine.subprocess, "run") as run:
            with self.assertRaisesRegex(RuntimeError, "automatic restart is off"):
                routine.Routine(NOW, cfg).health()
        run.assert_not_called()

    def test_disabled_steps_are_marked_off_and_do_not_degrade_run(self):
        cfg = routine.portal_settings.validate(
            {"routine": {"steps": {"bugs": False, "team": False}}})
        r = routine.Routine(NOW, cfg)
        called = []
        for name in ("health", "queue", "integrity", "reviews", "prs", "bugs", "ref_sync", "workspaces",
                     "team", "review_learn", "housekeeping", "ai_brief", "selftest"):
            setattr(r, name, (lambda n: lambda: called.append(n) or "fine")(name))
        brief = r.daily()
        status = {s["id"]: s["status"] for s in brief["steps"]}
        self.assertEqual(status["bugs"], "off")
        self.assertEqual(status["team"], "off")
        self.assertNotIn("bugs", called)
        self.assertIn("prs", called)
        self.assertEqual(brief["run"]["status"], "ok")

    def test_ai_brief_paragraph_success_and_cap_warning(self):
        r = routine.Routine(NOW)
        r.steps = [{"id": "prs", "status": "ok", "summary": "fine", "extra": "x"}]
        posted = {}

        def http(method, path, body=None, **kw):
            posted.update(body)
            return 200, {"job": "j1", "run_id": "ai-1"}
        run = {"id": "ai-1", "answer": "All quiet.", "answer_html": "<p>All quiet.</p>", "model": "m"}
        with patch.object(routine, "http", http), \
                patch.object(routine, "wait_job", return_value={"status": "done"}), \
                patch.object(routine, "api", return_value=run):
            self.assertIn("m", r.ai_brief())
        self.assertEqual(posted["kind"], "brief")
        self.assertEqual(posted["context"]["steps"], [{"id": "prs", "status": "ok", "summary": "fine"}])
        self.assertEqual(r.brief()["ai"]["text"], "All quiet.")
        r2 = routine.Routine(NOW)
        with patch.object(routine, "http", return_value=(429, {"error": "daily AI cap reached"})):
            with self.assertRaisesRegex(routine.StepWarning, "cap"):
                r2.ai_brief()
        self.assertNotIn("ai", r2.brief())

    def test_ai_step_off_in_settings_never_calls_portal(self):
        cfg = routine.portal_settings.validate({"routine": {"steps": {"ai": False}}})
        r = routine.Routine(NOW, cfg)
        for name in ("health", "queue", "integrity", "reviews", "prs", "bugs", "ref_sync", "workspaces",
                     "team", "review_learn", "housekeeping", "pulse_snapshot", "selftest"):
            setattr(r, name, lambda: "fine")
        with patch.object(routine, "http", side_effect=AssertionError("called")):
            brief = r.daily()
        self.assertEqual({s["id"]: s["status"] for s in brief["steps"]}["ai"], "off")

    def test_housekeeping_uses_configured_keep_and_retention(self):
        cfg = routine.portal_settings.validate(
            {"routine": {"snapshot_keep": 3, "queue_retention_days": 30}})
        calls = []
        with patch.object(routine, "snapshot_portal_dbs", side_effect=lambda d, k: calls.append(k) or "snap"), \
                patch.object(routine, "api", side_effect=lambda m, p, b=None, **kw: calls.append(b) or {}), \
                patch.object(routine.maintenance, "DB_PATH", self.state / "portal-maintenance.db"), \
                patch.object(routine.subprocess, "run", return_value=Mock(returncode=0)):
            routine.Routine(NOW, cfg).housekeeping()
        self.assertEqual(calls, [3, {"days": 30}])

    def test_health_restarts_idle_unhealthy_portal_once(self):
        with patch.object(routine, "healthy", side_effect=[False, True]), \
                patch.object(routine, "running_actions", return_value=[]), \
                patch.object(routine.time, "sleep"), \
                patch.object(routine.subprocess, "run") as run:
            r = routine.Routine(NOW)
            with self.assertRaisesRegex(routine.StepWarning, "restarted"):
                r.health()
        run.assert_called_once()
        self.assertIn(routine.SERVICE, run.call_args.args[0])

    def test_health_ok_does_nothing(self):
        with patch.object(routine, "healthy", return_value=True), \
                patch.object(routine.subprocess, "run") as run:
            self.assertEqual(routine.Routine(NOW).health(), "portal healthy")
        run.assert_not_called()

    def test_integrity_checks_portal_and_owner_dbs_read_only(self):
        self.assertEqual(routine.Routine(NOW).integrity(), "4 database(s) ok")
        (self.root / "tasks" / "broken.db").write_bytes(b"not a database" * 100)
        r = routine.Routine(NOW)
        with self.assertRaisesRegex(RuntimeError, "broken.db"):
            r.integrity()
        self.assertEqual(r.sections[0]["tone"], "bad")

    def test_snapshots_rotate_daily_dir_only(self):
        cutover = self.state / "backups" / "portal-cutover-keep"
        cutover.mkdir(parents=True)
        for day in range(1, 17):
            routine.snapshot_portal_dbs(f"2026-11-{day:02d}", keep=14)
        days = sorted(p.name for p in routine.SNAPSHOT_DIR.iterdir())
        self.assertEqual(len(days), 14)
        self.assertEqual(days[0], "2026-11-03")
        self.assertTrue(cutover.is_dir())
        with sqlite3.connect(routine.SNAPSHOT_DIR / "2026-11-16" / "action-queue.db") as conn:
            self.assertEqual(conn.execute("SELECT name FROM sqlite_master").fetchone()[0], "t")

    def test_prs_runs_scan_without_jira_and_lists_blocked_features(self):
        calls = []

        def api(method, path, body=None, **kw):
            calls.append((method, path, body))
            if path == "/api/pr-scan":
                return {"job": "j1"}
            return {"features": [
                {"id": 7, "name": "Feat", "complete": False,
                 "blocked": [{"status": "ci-fail"}, {"status": "needs-rebase"}]},
                {"id": 8, "name": "Done", "complete": True, "blocked": [{"status": "ci-fail"}]},
                {"id": 9, "name": "Green", "complete": False, "blocked": []}]}

        with patch.object(routine, "api", side_effect=api), \
                patch.object(routine, "wait_job", return_value={"status": "done", "message": "ok"}):
            r = routine.Routine(NOW)
            r.prs()
        self.assertIn(("POST", "/api/pr-scan", {"jira_sync": False}), calls)
        section = r.sections[0]
        self.assertEqual(section["tone"], "warn")
        self.assertEqual(len(section["items"]), 1)
        self.assertEqual(section["items"][0]["link"], {"k": "pr", "id": 7})
        self.assertIn("CI failing", section["items"][0]["text"])

    def test_reviews_refreshes_tracked_reviews_and_leaves_discovery_to_the_automation(self):
        def api(method, path, body=None, **kw):
            self.assertEqual((path, body), ("/api/review-scan", {"scope": "all"}))
            return {"align_job": "r1"}

        with patch.object(routine, "api", side_effect=api), \
                patch.object(routine, "wait_job", return_value={
                    "status": "done", "message": "2 PR(s) checked",
                    "result": {"completed": ["T-3"]}}), \
                patch.object(routine.subprocess, "run") as run:
            r = routine.Routine(NOW)
            self.assertEqual(r.reviews(), "2 PR(s) checked")
        run.assert_not_called()   # no review discovery here any more
        section = r.sections[0]
        self.assertEqual(section["tone"], "ok")
        self.assertEqual(section["items"], [{"text": "T-3 merged \u2192 done",
                                             "link": {"k": "task", "id": "T-3"}}])
        with patch.object(routine, "api", side_effect=api), \
                patch.object(routine, "wait_job", return_value={
                    "status": "error", "message": "gh failed", "result": {}}):
            r = routine.Routine(NOW)
            with self.assertRaises(routine.StepWarning):
                r.reviews()
        self.assertEqual(r.sections[0]["tone"], "bad")

    def test_team_scans_each_member_and_summarises_recent_activity(self):
        roster = {"members": [{"member_key": "m1", "display_name": "Ann"},
                              {"member_key": "m2", "display_name": "Bob"}],
                  "activity": {"members": {
                      "m1": {"observations": [
                          {"kind": "pr", "observed_at": "2026-11-12T01:00:00+00:00"},
                          {"kind": "pr", "observed_at": "2026-11-11T09:00:00+00:00"},
                          {"kind": "jira", "observed_at": "2026-11-01T00:00:00+00:00"}]},
                      "m2": {"observations": []}}}}
        scans = []

        def api(method, path, body=None, **kw):
            self.assertEqual(kw.get("headers"), {"X-Team-Private": "1"})
            if method == "POST":
                scans.append(body["data"]["member_key"])
                return {"result": {"status": "ok"}}
            return roster

        with patch.object(routine, "api", side_effect=api):
            r = routine.Routine(NOW)
            summary = r.team()
        self.assertEqual(scans, ["m1", "m2"])
        self.assertIn("quiet: Bob", summary)
        self.assertEqual(r.sections[0]["items"][0], {"text": "Ann: 2 pr",
                                                      "link": {"k": "member", "id": "m1"}})

    def test_team_partial_scan_reports_failing_source_and_kind(self):
        roster = {"members": [{"member_key": "m1", "display_name": "Ann"}],
                  "activity": {"members": {}}}

        def api(method, path, body=None, **kw):
            if method == "POST":
                return {"result": {"status": "partial", "errors": [
                    {"source": "jira", "kind": "missing-identity", "message": "x"}]}}
            return roster

        with patch.object(routine, "api", side_effect=api):
            r = routine.Routine(NOW)
            with self.assertRaises(routine.StepWarning):
                r.team()
        texts = [i["text"] for i in r.sections[0]["items"]]
        self.assertIn("Scan problem \u2014 Ann: partial (jira: missing-identity)", texts)

    def test_daily_skips_portal_steps_when_portal_down_and_journals(self):
        with patch.object(routine, "healthy", return_value=False), \
                patch.object(routine, "running_actions", return_value=None), \
                patch.object(routine.subprocess, "run",
                             side_effect=subprocess.CalledProcessError(1, "systemctl")), \
                patch.object(routine, "api", side_effect=RuntimeError("down")), \
                patch.object(routine.Routine, "selftest", return_value="ok"), \
                patch.object(routine.maintenance, "record", side_effect=[41, 42]) as record:
            self.assertEqual(routine.run_daily(), 1)
        brief = json.loads(routine.BRIEF_PATH.read_text())
        statuses = {s["id"]: s["status"] for s in brief["steps"]}
        self.assertEqual(statuses["health"], "failed")
        self.assertEqual(statuses["prs"], "skipped")
        self.assertEqual(statuses["selftest"], "ok")
        self.assertEqual(brief["run"]["journal_id"], 41)
        terminal = record.call_args_list[1]
        self.assertEqual(terminal.kwargs["parent"], 41)
        self.assertEqual(terminal.args[1], "failed")

    def _ref_roster(self):
        return {"roster": [
            {"slot": "ref", "label": "Ref", "purpose": "read-only", "target": None},
            {"slot": "ref2", "label": "Ref2", "purpose": "read-only", "target": ""},
            {"slot": "WS-R-x", "label": "far", "purpose": "read-only", "target": "vm"},
            {"slot": "one", "label": "one", "purpose": "general", "target": None},
            {"slot": "rv", "label": "rv", "purpose": "review", "target": None}]}

    def test_ref_sync_syncs_only_local_read_only_through_owner_sync(self):
        posted = []

        def http(method, path, body=None, **kw):
            posted.append((method, path, body))
            return 200, {"ok": True, "align_job": "j-" + path.rsplit("/", 1)[1]}
        jobs = {"j-ref": {"status": "done", "warnings": ["octl sync may rebase"]},
                "j-ref2": {"status": "done"}}
        r = routine.Routine(NOW)
        with patch.object(routine, "api", return_value=self._ref_roster()), \
                patch.object(routine, "http", http), \
                patch.object(routine, "wait_job", side_effect=lambda j, **k: jobs[j]) as wait:
            summary = r.ref_sync()
        self.assertEqual(posted, [("POST", "/api/ws-sync/ref", {}), ("POST", "/api/ws-sync/ref2", {})])
        self.assertEqual(wait.call_args.kwargs["timeout"], routine.REF_SYNC_TIMEOUT)
        self.assertEqual(summary, "2 of 2 reference workspace(s) synced")
        self.assertEqual((r.sections[0]["id"], r.sections[0]["tone"]), ("ref_sync", "ok"))

    def test_ref_sync_reports_stash_error_and_refusal_without_stopping(self):
        responses = {"/api/ws-sync/ref": (200, {"align_job": "j1"}),
                     "/api/ws-sync/ref2": (409, {"error": "workspace busy"})}
        roster = self._ref_roster()
        roster["roster"].append({"slot": "ref3", "label": "Ref3", "purpose": "read-only"})
        responses["/api/ws-sync/ref3"] = (200, {"align_job": "j3"})
        jobs = {"j1": {"status": "done", "stashes": [{"path": "fw/ip/mng", "oid": "abcdef0123456"}]},
                "j3": {"status": "error", "message": "octl ws sync failed"}}
        r = routine.Routine(NOW)
        with patch.object(routine, "api", return_value=roster), \
                patch.object(routine, "http", side_effect=lambda m, p, *a, **k: responses[p]), \
                patch.object(routine, "wait_job", side_effect=lambda j, **k: jobs[j]):
            with self.assertRaisesRegex(routine.StepWarning, "1 of 3 .* 2 failed .* 1 stashed"):
                r.ref_sync()
        section = r.sections[0]
        self.assertEqual(section["tone"], "bad")
        texts = [i["text"] for i in section["items"]]
        self.assertIn("Ref: local changes stashed before sync: fw/ip/mng (abcdef0123)", texts)
        self.assertIn("Ref2: sync not run: workspace busy", texts)
        self.assertIn("Ref3: octl ws sync failed", texts)

    def test_ref_sync_without_reference_workspaces_does_nothing(self):
        r = routine.Routine(NOW)
        with patch.object(routine, "api", return_value={"roster": []}), \
                patch.object(routine, "http", side_effect=AssertionError("posted")):
            self.assertEqual(r.ref_sync(), "no read-only workspace on the main VM")

    def test_ref_sync_runs_before_workspaces_and_defaults_on_for_old_settings(self):
        cfg = routine.portal_settings.validate({"routine": {"steps": {"team": False}}})
        self.assertTrue(cfg["routine"]["steps"]["ref_sync"])
        r = routine.Routine(NOW, cfg)
        for name in ("health", "queue", "integrity", "reviews", "prs", "bugs", "ref_sync",
                     "workspaces", "team", "review_learn", "housekeeping", "pulse_snapshot", "ai_brief", "selftest"):
            setattr(r, name, lambda: "fine")
        order = [s["id"] for s in r.daily()["steps"]]
        self.assertEqual(order.index("ref_sync") + 1, order.index("workspaces"))
        off = routine.portal_settings.validate({"routine": {"steps": {"ref_sync": False}}})
        r = routine.Routine(NOW, off)
        for name in ("health", "queue", "integrity", "reviews", "prs", "bugs", "workspaces",
                     "team", "review_learn", "housekeeping", "pulse_snapshot", "ai_brief", "selftest"):
            setattr(r, name, lambda: "fine")
        r.ref_sync = Mock(side_effect=AssertionError("ran"))
        status = {s["id"]: s["status"] for s in r.daily()["steps"]}
        self.assertEqual(status["ref_sync"], "off")

    def learn_result(self, failed=0, retry=0, recall_threads=40):
        return json.dumps({
            "harvest": {"harvested": 18, "skipped": 2, "retry": retry},
            "calibrate": {"after": {"threads": recall_threads, "line": 4, "file": 6, "none": 30, "recall": 0.25},
                          "before": {"threads": 0, "line": 0, "file": 0, "none": 0, "recall": None},
                          "drafted_prs": 155},
            "distill": {"batches": 2, "threads": 140, "lessons": 21, "failed": failed, "premium_requests": 2.0,
                        "backlog_batches": 7, "rendered": 33}})

    def test_review_learn_runs_the_owner_cli_with_the_configured_cap_and_reports_it(self):
        cfg = routine.portal_settings.validate({"routine": {"review_learn_batches": 3}})
        r = routine.Routine(NOW, cfg)
        done = subprocess.CompletedProcess([], 0, stdout="progress\n" + self.learn_result() + "\n", stderr="")
        with patch.object(routine.subprocess, "run", return_value=done) as run:
            summary = r.review_learn()
        command = run.call_args.args[0]
        self.assertEqual(command[1:], [str(routine.REVIEW_LEARN), "--json", "daily", "--limit", "100",
                                       "--max-batches", "3"])
        self.assertEqual(summary, "18 PR(s) read \u00b7 140 thread(s) distilled into 21 lesson(s) \u00b7 "
                                  "33 team precedent(s) in the KB \u00b7 backlog 7 batch(es) \u00b7 recall 25% of 40")
        self.assertEqual((r.sections[0]["id"], r.sections[0]["tone"]), ("review_learn", "ok"))

    def test_review_learn_warns_on_refused_batches_and_fails_on_a_cli_error(self):
        r = routine.Routine(NOW)
        refused = subprocess.CompletedProcess([], 0, stdout=self.learn_result(failed=1, recall_threads=0), stderr="")
        broken = subprocess.CompletedProcess([], 2, stdout="", stderr="review_learn: KB not found")
        with patch.object(routine.subprocess, "run", side_effect=[refused, broken]):
            r.run_step("review_learn", "Review learning", r.review_learn)
            r.run_step("review_learn", "Review learning", r.review_learn)
        self.assertEqual([s["status"] for s in r.steps], ["warn", "failed"])
        self.assertIn("1 distill batch(es) refused", r.steps[0]["summary"])
        self.assertNotIn("recall", r.steps[0]["summary"])
        self.assertIn("KB not found", r.steps[1]["summary"])
        self.assertEqual(r.sections[0]["tone"], "warn")

    def test_review_learn_defaults_on_for_old_settings_and_can_be_turned_off(self):
        old = routine.portal_settings.validate({"routine": {"steps": {"team": False}}})
        self.assertTrue(old["routine"]["steps"]["review_learn"])
        self.assertEqual(old["routine"]["review_learn_batches"], 6)
        off = routine.portal_settings.validate({"routine": {"steps": {"review_learn": False}}})
        r = routine.Routine(NOW, off)
        for name in ("health", "queue", "integrity", "reviews", "prs", "bugs", "ref_sync", "workspaces",
                     "team", "housekeeping", "pulse_snapshot", "ai_brief", "selftest"):
            setattr(r, name, lambda: "fine")
        r.review_learn = Mock(side_effect=AssertionError("ran"))
        brief = r.daily()
        self.assertEqual({s["id"]: s["status"] for s in brief["steps"]}["review_learn"], "off")
        self.assertEqual(brief["run"]["status"], "ok")
        for bad in (0, 21, True, "6"):
            with self.assertRaises(routine.portal_settings.SettingsError):
                routine.portal_settings.validate({"routine": {"review_learn_batches": bad}})

    def test_housekeeping_calls_retention_endpoint(self):
        journal = self.state / "portal-maintenance.db"
        export = subprocess.CompletedProcess([], 0, "", "")
        with patch.object(routine, "api", return_value={"removed": 3, "remaining": 4}) as api, \
                patch.object(routine.maintenance, "DB_PATH", journal), \
                patch.object(routine.subprocess, "run", return_value=export):
            summary = routine.Routine(NOW).housekeeping()
        api.assert_called_once_with("POST", "/api/maintenance/queue-retention",
                                    {"days": 90})
        self.assertIn("removed 3", summary)


    def _pulse_api(self, fail=()):
        payloads = {"/api/tasks": {"tasks": [{"id": "T-1", "status": "todo", "category": "development"}],
                                   "workspaces": {"slots": {}, "roster": []}},
                    "/api/raid": {"rows": [{"rag": "red", "type": "Risk"}]},
                    "/api/actions": {"actions": []}}
        def fake(method, path, *a, **k):
            self.assertEqual(method, "GET")       # the snapshot never mutates
            if path in fail:
                raise RuntimeError("down")
            return payloads.get(path, {})
        return fake

    def test_pulse_snapshot_records_values_in_the_brief(self):
        if not routine.find_node():
            self.skipTest("node unavailable")
        r = routine.Routine(NOW)
        with patch.object(routine, "api", side_effect=self._pulse_api()):
            r.run_step("pulse", "Pulse snapshot", r.pulse_snapshot)
        self.assertEqual(r.steps[-1]["status"], "ok", r.steps[-1])
        values = r.brief()["pulse"]["values"]
        self.assertEqual(values["tasks"], 1)
        self.assertEqual(values["raid.hot"], 1)

    def test_pulse_snapshot_warns_on_missing_source_or_node(self):
        if routine.find_node():
            r = routine.Routine(NOW)
            with patch.object(routine, "api", side_effect=self._pulse_api(fail=("/api/bugs",))):
                r.run_step("pulse", "Pulse snapshot", r.pulse_snapshot)
            self.assertEqual(r.steps[-1]["status"], "warn")
            self.assertIn("unavailable: bugs", r.steps[-1]["summary"])
            self.assertIn("pulse", r.brief())
        r = routine.Routine(NOW)
        with patch.object(routine, "find_node", return_value=None), \
                patch.object(routine, "api") as api:
            r.run_step("pulse", "Pulse snapshot", r.pulse_snapshot)
        api.assert_not_called()
        self.assertEqual(r.steps[-1]["status"], "warn")
        self.assertNotIn("pulse", r.brief())


if __name__ == "__main__":
    unittest.main()
