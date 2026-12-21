"""Portal settings: validation, revision checks, timer drop-in apply and rollback."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portal_settings as ps


def ok(*args, **kw):
    return SimpleNamespace(returncode=0, stdout="", stderr="")


class SettingsTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.dropin = root / "systemd" / "portal-maintenance.timer.d" / "schedule.conf"
        for name, value in (("SETTINGS_PATH", root / "state" / "portal-settings.json"),
                            ("BRIEF_PATH", root / "state" / "morning-brief.json"),
                            ("DROPIN", self.dropin)):
            patcher = patch.object(ps, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.calls = []
        patcher = patch.object(ps, "systemctl",
                               side_effect=lambda *a, **kw: self.calls.append(a) or ok())
        patcher.start()
        self.addCleanup(patcher.stop)

    def rev(self):
        return ps.payload(include_status=False)["revision"]

    def test_defaults_when_no_file(self):
        self.assertEqual(ps.load(), ps.DEFAULTS)
        self.assertEqual(ps.load()["routine"]["time"], "08:00")
        self.assertNotIn("interactive_daily_cap", ps.load()["ai"])

    def test_validation_rejects_bad_values(self):
        for bad in ({"routine": {"time": "8:00"}}, {"routine": {"time": "24:00"}},
                    {"routine": {"enabled": "yes"}}, {"routine": {"snapshot_keep": 0}},
                    {"routine": {"queue_retention_days": 3}}, {"routine": {"bogus": 1}},
                    {"routine": {"steps": {"health": False}}}, {"other": {}},
                    {"routine": {"activity_window_hours": True}}, [],
                    {"routine": {"days": []}}, {"routine": {"days": ["Mon", "Mon"]}},
                    {"routine": {"days": ["Monday"]}}, {"routine": {"days": "Mon"}},
                    {"routine": {"weekdays_only": True}},
                    {"reviews": {"auto_repos": ["not a repo"]}},
                    {"reviews": {"auto_repos": []}},
                    {"reviews": {"auto_skip_bases": ["bad branch"]}},
                    {"reviews": {"auto_skip_bases": ["a", "a"]}},
                    {"reviews": {"auto_skip_bases": "main"}},
                    {"reviews": {"auto_max_age_days": -1}},
                    {"reviews": {"auto_max_age_days": 3651}},
                    {"reviews": {"auto_rereview_others": 1}},
                    {"reviews": {"auto_concurrency": 0}},
                    {"reviews": {"auto_max_per_day": 101}},
                    {"reviews": {"auto_timeout_s": 60}},
                    {"reviews": {"auto_post_max_impact": 6}},
                    {"reviews": {"auto_post_verdict": "approve"}},
                    {"reviews": {"auto_review": "yes"}},
                    {"reviews": {"handled_back_code": 1}},
                    {"reviews": {"handled_back_author": "on"}},
                    {"reviews": {"handled_back_others": None}},
                    {"reviews": {"auto_required_checks": ["kb", "kb"]}},
                    {"reviews": {"auto_required_checks": ["memory"]}},
                    {"reviews": {"auto_required_checks": "kb"}},
                    {"reviews": {"auto_required_checks": [["kb"]]}},
                    {"reviews": {"auto_check_waivers": "yes"}},
                    {"reviews": {"auto_budget_feature_ktok": -1}},
                    {"reviews": {"auto_budget_day_ktok": 10_000_001}},
                    {"reviews": {"auto_budget_day_ktok": 1.5}}):
            with self.assertRaises(ps.SettingsError, msg=bad):
                ps.save(bad, self.rev())
        self.assertFalse(ps.SETTINGS_PATH.exists())

    def test_notification_status_updates_apply_without_touching_timer(self):
        self.assertTrue(ps.load()["notify"]["status_updates"])
        for value in ("yes", 1, None):
            with self.assertRaises(ps.SettingsError):
                ps.validate({"notify": {"status_updates": value}})
        self.dropin.parent.mkdir(parents=True)
        self.dropin.write_text("x")
        ps.save({"notify": {"status_updates": False}}, self.rev())
        self.assertFalse(ps.load()["notify"]["status_updates"])
        self.assertTrue(ps.load()["notify"]["queue"])
        self.assertEqual(self.calls, [])

    def test_live_updates_validated_and_saved_without_touching_timer(self):
        for bad in ({"scan_interval_s": 0}, {"quiet_ms": 10001}, {"tasks": "yes"},
                    {"replay_events": 49}, {"unknown": True}):
            with self.assertRaises(ps.SettingsError):
                ps.validate({"live_updates": bad})
        self.dropin.parent.mkdir(parents=True)
        self.dropin.write_text("x")
        result = ps.save({"live_updates": {"enabled": False, "poll_interval_s": 30}}, self.rev())
        self.assertEqual(sorted(result["changed"]), ["live_updates.enabled: true -> false",
                                                     "live_updates.poll_interval_s: 5 -> 30"])
        self.assertEqual(self.calls, [])
        self.assertFalse(ps.load()["live_updates"]["enabled"])
        self.assertTrue(ps.load()["live_updates"]["tasks"])

    def test_maintenance_lock_settings_validated_and_saved_without_touching_timer(self):
        self.assertEqual(ps.load()["maintenance"],
                         {"lock_lease_min": 45, "lock_dead_grace_min": 10})
        for bad in ({"lock_lease_min": 4}, {"lock_lease_min": 481}, {"lock_lease_min": "45"},
                    {"lock_dead_grace_min": 0}, {"lock_dead_grace_min": 121},
                    {"lock_dead_grace_min": 46},                       # above the default lease
                    {"lock_lease_min": 9},                             # below the default grace
                    {"lock_lease_min": 20, "lock_dead_grace_min": 21}, {"unknown": 1}):
            with self.assertRaises(ps.SettingsError, msg=bad):
                ps.validate({"maintenance": bad})
        self.dropin.parent.mkdir(parents=True)
        self.dropin.write_text("x")
        result = ps.save({"maintenance": {"lock_lease_min": 90, "lock_dead_grace_min": 90}},
                         self.rev())
        self.assertEqual(sorted(result["changed"]),
                         ["maintenance.lock_dead_grace_min: 10 -> 90",
                          "maintenance.lock_lease_min: 45 -> 90"])
        self.assertEqual(self.calls, [])
        self.assertEqual(ps.payload(include_status=False)["group_limits"]["maintenance"],
                         {"lock_lease_min": [5, 480], "lock_dead_grace_min": [1, 120]})

    def test_one_on_one_settings_validated_and_saved(self):
        self.assertEqual(ps.load()["one_on_one"], {
            "cadence_days": 14, "stale_carry": 3, "ai_pass": True, "ai_model": "",
            "prep_digest": True, "confluence_fetch": True})
        for bad in ({"cadence_days": 0}, {"cadence_days": 91}, {"cadence_days": "14"},
                    {"stale_carry": 0}, {"stale_carry": 21}, {"stale_carry": True},
                    {"ai_pass": "yes"}, {"prep_digest": 1}, {"confluence_fetch": None},
                    {"ai_model": "Bad Model"}, {"ai_model": 5}, {"ai_model": "x" * 65},
                    {"unknown": 1}):
            with self.assertRaises(ps.SettingsError, msg=bad):
                ps.validate({"one_on_one": bad})
        self.dropin.parent.mkdir(parents=True)
        self.dropin.write_text("x")
        result = ps.save({"one_on_one": {"cadence_days": 7, "stale_carry": 2}}, self.rev())
        self.assertEqual(sorted(result["changed"]),
                         ["one_on_one.cadence_days: 14 -> 7", "one_on_one.stale_carry: 3 -> 2"])
        ps.save({"one_on_one": {"ai_pass": False, "ai_model": "gpt-6-luna", "prep_digest": False,
                                "confluence_fetch": False}}, self.rev())
        self.assertEqual(ps.load()["one_on_one"], {
            "cadence_days": 7, "stale_carry": 2, "ai_pass": False, "ai_model": "gpt-6-luna",
            "prep_digest": False, "confluence_fetch": False})
        self.assertEqual(ps.validate({"one_on_one": {"ai_model": ""}})["one_on_one"]["ai_model"], "")
        self.assertEqual(self.calls, [])
        self.assertEqual(ps.payload(include_status=False)["group_limits"]["one_on_one"],
                         {"cadence_days": [1, 90], "stale_carry": [1, 20]})

    def test_power_schedule_settings_validated_without_touching_timer(self):
        for bad in ({"power_checks": "yes"}, {"power_grace_s": -1},
                    {"power_grace_s": 301}, {"power_retry_s": 4},
                    {"power_retry_s": 301}, {"power_retry_limit": -1},
                    {"power_retry_limit": 11}, {"power_retry_limit": True}):
            with self.assertRaises(ps.SettingsError):
                ps.validate({"machines": bad})
        self.assertTrue(ps.load()["machines"]["power_checks"])
        self.dropin.parent.mkdir(parents=True)
        self.dropin.write_text("x")
        ps.save({"machines": {"power_checks": False, "power_grace_s": 0,
                              "power_retry_s": 10, "power_retry_limit": 0}}, self.rev())
        self.assertFalse(ps.load()["machines"]["power_checks"])
        self.assertEqual(ps.load()["machines"]["power_retry_limit"], 0)
        self.assertEqual(self.calls, [])

    def test_terminal_settings_and_presets_validated(self):
        self.assertEqual(ps.load()["terminals"]["launcher"], "windows_terminal")
        pane = {"kind": "shell", "target": "vm", "session": "portal"}
        for bad in ({"launcher": "xterm"}, {"wt_window": "a b"}, {"wt_distro": "-d"},
                    {"max_sessions": 7}, {"idle_close_min": 481}, {"uart_shared_confirm": 1},
                    {"presets": [{"name": "x", "layout": "diag", "panes": [pane]}]},
                    {"presets": [{"name": "x", "panes": []}]},
                    {"presets": [{"name": "x", "panes": [{"kind": "shell", "target": "vm;rm"}]}]},
                    {"presets": [{"name": "x", "panes": [{"kind": "bmc", "target": "vm", "console": "a"}]}]},
                    {"presets": [{"name": "x", "panes": [{"kind": "uart"}]}]},
                    {"presets": [{"name": "x", "panes": [pane]}, {"name": "x", "panes": [pane]}]}):
            with self.assertRaises(ps.SettingsError, msg=bad):
                ps.validate({"terminals": bad})
        presets = [{"name": "srv12 OAMs", "layout": "grid",
                    "panes": [{"kind": "uart", "target": "srv12", "console": "bmc2200"}, pane]}]
        self.dropin.parent.mkdir(parents=True)
        self.dropin.write_text("x")
        ps.save({"terminals": {"launcher": "browser", "presets": presets}}, self.rev())
        saved = ps.load()["terminals"]
        self.assertEqual(saved["launcher"], "browser")
        self.assertEqual(saved["presets"], presets)
        ps.save({"terminals": {"presets": []}}, self.rev())
        self.assertEqual(ps.load()["terminals"]["presets"], [])
        self.assertEqual(self.calls, [])

    def test_time_change_writes_dropin_and_rearms_timer(self):
        result = ps.save({"routine": {"time": "06:30",
                                      "days": ["Thu", "Sun", "Mon", "Tue", "Wed"]}}, self.rev())
        self.assertIn("routine.time: \"08:00\" -> \"06:30\"", result["changed"])
        self.assertIn("OnCalendar=\nOnCalendar=Sun,Mon,Tue,Wed,Thu *-*-* 06:30:00\n",
                      self.dropin.read_text())
        self.assertEqual(self.calls, [("daemon-reload",), ("enable", ps.TIMER), ("restart", ps.TIMER)])
        self.assertEqual(ps.load()["routine"]["time"], "06:30")
        self.assertEqual(result["revision"], self.rev())

    def test_days_default_to_every_day_and_weekend_runs_can_be_restored(self):
        self.assertEqual(ps.on_calendar(ps.load()["routine"]), "*-*-* 08:00:00")
        ps.save({"routine": {"days": ["Sat"]}}, self.rev())
        self.assertIn("OnCalendar=Sat *-*-* 08:00:00\n", self.dropin.read_text())
        ps.save({"routine": {"days": list(reversed(ps.WEEK_DAYS))}}, self.rev())
        self.assertEqual(ps.load()["routine"]["days"], list(ps.WEEK_DAYS))
        self.assertIn("OnCalendar=*-*-* 08:00:00\n", self.dropin.read_text())

    def test_disable_turns_timer_off(self):
        ps.save({"routine": {"enabled": False}}, self.rev())
        self.assertEqual(self.calls[-1], ("disable", "--now", ps.TIMER))

    def test_non_schedule_change_keeps_timer_once_dropin_exists(self):
        ps.save({"routine": {"time": "07:00"}}, self.rev())
        self.calls.clear()
        result = ps.save({"routine": {"snapshot_keep": 5, "steps": {"team": False}}}, self.rev())
        self.assertEqual(self.calls, [])
        self.assertEqual(result["applied"], "schedule unchanged")
        cfg = ps.load()["routine"]
        self.assertEqual((cfg["snapshot_keep"], cfg["steps"]["team"], cfg["steps"]["bugs"]),
                         (5, False, True))

    def test_stale_revision_conflicts(self):
        stale = self.rev()
        ps.save({"routine": {"time": "07:00"}}, stale)
        with self.assertRaises(ps.RevisionConflict):
            ps.save({"routine": {"time": "09:00"}}, stale)
        self.assertEqual(ps.load()["routine"]["time"], "07:00")

    def test_no_op_save_writes_nothing(self):
        result = ps.save({"routine": {"time": "08:00"}}, self.rev())
        self.assertEqual(result["changed"], [])
        self.assertFalse(ps.SETTINGS_PATH.exists())
        self.assertEqual(self.calls, [])

    def test_apply_failure_rolls_back_settings(self):
        ps.save({"routine": {"time": "07:00"}}, self.rev())
        before = ps.SETTINGS_PATH.read_bytes()

        def fail_restart(*args, **kw):
            self.calls.append(args)
            return SimpleNamespace(returncode=1 if args[0] == "restart" and "05:00" in
                                   self.dropin.read_text() else 0, stdout="", stderr="boom")
        with patch.object(ps, "systemctl", side_effect=fail_restart):
            with self.assertRaisesRegex(ps.ApplyError, "rolled back"):
                ps.save({"routine": {"time": "05:00"}}, self.rev())
        self.assertEqual(ps.SETTINGS_PATH.read_bytes(), before)
        self.assertIn("07:00", self.dropin.read_text())

    def test_corrupt_file_falls_back_and_is_reported(self):
        ps.SETTINGS_PATH.parent.mkdir(parents=True)
        ps.SETTINGS_PATH.write_text("{broken")
        self.assertEqual(ps.load(), ps.DEFAULTS)
        with patch.object(ps, "_linger", return_value="no"):
            self.assertIn("defaults in effect", ps.status()["problem"])

    def test_status_reports_timer_linger_and_last_run(self):
        ps.BRIEF_PATH.parent.mkdir(parents=True)
        ps.BRIEF_PATH.write_text(json.dumps({"generated_at": "2026-11-15T18:22:00+00:00",
                                             "run": {"status": "ok", "journal_id": 7}}))
        show = SimpleNamespace(returncode=0, stderr="", stdout=(
            "ActiveState=active\nUnitFileState=enabled\n"
            "NextElapseUSecRealtime=Mon 2026-11-16 08:00:00 IST\nLastTriggerUSec=n/a\n"))
        with patch.object(ps, "systemctl", return_value=show), \
                patch.object(ps, "_linger", return_value="no"):
            status = ps.status()
        self.assertEqual(status["timer"]["next"], "Mon 2026-11-16 08:00:00 IST")
        self.assertEqual(status["last_run"]["journal_id"], 7)
        self.assertEqual(status["linger"], "no")


if __name__ == "__main__":
    unittest.main()
