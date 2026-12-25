"""Portal bug edits: only real changes count, on an in-memory store."""
from __future__ import annotations

import copy
import unittest
from unittest.mock import patch

import bm


class BugEditTests(unittest.TestCase):
    def setUp(self):
        self.store = {"config": {}, "families": [], "bugs": [{
            "key": "X-1", "notes": [], "watch": "active", "oded_pings": 3, "manual_pings": 2,
            "manual_last_ping": "2026-12-01", "last_ping": "2026-12-01",
            "triage": {"state": "triaged", "verdict": "new", "severity_call": None, "next_step": "wait"}}]}
        for name, value in (("load", lambda: copy.deepcopy(self.store)),
                            ("save", lambda data: setattr(self, "store", data)),
                            ("find_bug", lambda data, key: next(
                                (b for b in data["bugs"] if b["key"] == key), None)),
                            ("root_cause_owner", lambda key: None)):
            patcher = patch.object(bm, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    @property
    def bug(self):
        return self.store["bugs"][0]

    def pings(self):
        return self.bug["oded_pings"], self.bug["manual_pings"], self.bug["last_ping"]

    def test_an_unchanged_ping_count_keeps_the_ping_history(self):
        ok, _ = bm._apply_bug_edit("X-1", {"oded_pings": "3", "note": "looked"})
        self.assertTrue(ok)
        self.assertEqual(self.pings(), (3, 2, "2026-12-01"))
        self.assertEqual(bm._apply_bug_edit("X-1", {"oded_pings": "3"}), (False, "nothing to change"))

    def test_a_changed_count_and_a_ping_are_dated_today(self):
        with patch.object(bm, "today_iso", lambda: "2026-12-24"):
            bm._apply_bug_edit("X-1", {"ping": 1})
            self.assertEqual(self.pings(), (4, 3, "2026-12-24"))
            bm._apply_bug_edit("X-1", {"oded_pings": "1"})
            self.assertEqual(self.pings(), (1, 0, "2026-12-24"))

    def test_verdict_and_severity_can_be_cleared(self):
        ok, message = bm._apply_bug_edit("X-1", {"verdict": "", "severity": ""})
        self.assertTrue(ok)
        self.assertIsNone(self.bug["triage"]["verdict"])
        self.assertIn("verdict=—", message)
        self.assertNotIn("severity", message)
        self.assertEqual(bm._apply_bug_edit("X-1", {"verdict": "bogus"}), (False, "invalid verdict"))

    def test_dates_follow_the_clock_of_a_long_running_process(self):
        class Later(bm.date):
            @classmethod
            def today(cls):
                return cls(2030, 1, 2)
        with patch.object(bm, "date", Later):
            self.assertEqual((bm.today_iso(), bm.TODAY), ("2030-01-02", "2030-01-02"))


if __name__ == "__main__":
    unittest.main()
