"""Portal AI: request validation, private gating, run jobs and CI triage."""
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai  # noqa: E402
import portal  # noqa: E402

CFG = {"enabled": True, "model": "fusion", "daily_cap": 5, "timeout_s": 60,
       "review_timeout_s": 600, "allow_jira_github_reads": False}
URL = "https://github.com/example/repo/pull/1"


class Base(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.cfg = dict(CFG)
        self.queued = []
        self.store = ai.Store(self.root / "ai")
        for target, name, value in (
            (portal, "AI_STORE", self.store),
            (portal.portal_settings, "load", lambda: {"ai": self.cfg}),
            (portal, "enqueue_action", lambda job: self.queued.append(job) or f"j{len(self.queued)}"),
            (portal.tm.task_store, "DB_PATH", self.root / "tasks.db"),
            (portal.tm.task_store, "LEGACY", self.root / "absent.json"),
            (portal, "ALIGN_JOBS", {}),
        ):
            p = patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)
        portal.AI_ACTIVE.clear()


class StartRunTests(Base):
    def test_validation(self):
        for body in ({"kind": "bogus", "section": "vm"}, {"kind": "explain", "section": "nope"},
                     {"kind": "ask", "section": "vm", "question": "  "},
                     {"kind": "ask", "section": "vm", "question": ["x"]},
                     {"kind": "brief"}):
            with self.assertRaises(ValueError, msg=body):
                portal.start_ai_run(body, False)
        self.assertEqual(self.queued, [])
        self.assertEqual(self.store.usage()["runs"], 0)

    def test_disabled_and_cap(self):
        self.cfg["enabled"] = False
        with self.assertRaisesRegex(ValueError, "turned off"):
            portal.start_ai_run({"kind": "explain", "section": "vm"}, False)
        self.cfg.update(enabled=True, daily_cap=1)
        portal.start_ai_run({"kind": "explain", "section": "vm"}, False)
        with self.assertRaises(ai.CapReached):
            portal.start_ai_run({"kind": "explain", "section": "vm"}, False)

    def test_queues_with_hash_link_and_private_flag(self):
        out = portal.start_ai_run({"kind": "explain", "section": "team"}, True)
        job = self.queued[0]
        self.assertEqual(job["kind"], "ai")
        self.assertEqual(job["link"], f"ai/{out['run_id']}")
        self.assertTrue(self.store.get(out["run_id"])["private"])
        out = portal.start_ai_run({"kind": "explain", "section": "vm"}, True)
        self.assertFalse(self.store.get(out["run_id"])["private"])

    def test_followup_rules(self):
        parent = self.store.save(ai.new_run("explain", section="team", private=True,
                                            session_id="12345678-1234-1234-1234-123456789abc"))
        body = {"kind": "ask", "section": "team", "question": "why?", "parent": parent["id"]}
        with self.assertRaises(PermissionError):
            portal.start_ai_run(body, False)
        portal.AI_ACTIVE.add(parent["id"])
        with self.assertRaisesRegex(ValueError, "previous answer"):
            portal.start_ai_run(body, True)
        portal.AI_ACTIVE.clear()
        out = portal.start_ai_run(body, True)
        run = self.store.get(out["run_id"])
        self.assertEqual(run["resume"], parent["session_id"])
        with self.assertRaisesRegex(ValueError, "not available"):
            portal.start_ai_run({**body, "parent": "ai-" + "0" * 32}, True)


class RunJobTests(Base):
    def run_job(self, body, result):
        out = portal.start_ai_run(body, False)
        job = dict(self.queued[-1], status="running")
        seen = {}

        def fake(argv, **kw):
            seen["argv"], seen["kw"] = argv, kw
            return result
        with patch.object(portal.ai, "run_copilot", fake), \
                patch.object(portal.ai, "copilot_bin", lambda: "/bin/copilot"), \
                patch.object(portal, "ai_section_data", lambda s, p: {"section": s}):
            portal.run_ai_job(job)
        return job, self.store.get(out["run_id"]), seen

    def test_explain_success(self):
        job, run, seen = self.run_job({"kind": "explain", "section": "vm"},
                                      {"answer": "**ok**\nmore", "error": "", "premium": 1,
                                       "session_id": "s", "model": "m"})
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["message"], "**ok**")
        self.assertEqual(run["status"], "done")
        self.assertIn('{"section":"vm"}', seen["argv"][2])
        self.assertIn("shell", ai.PROFILES["read"]["deny"])
        self.assertEqual(seen["kw"]["timeout"], 60)
        self.assertEqual(self.store.usage()["premium"], 1)
        self.assertIn("<strong>ok</strong>", portal.ai_public(run)["answer_html"])
        self.assertNotIn("prompt", portal.ai_public(run))

    def test_brief_uses_supplied_context_and_errors_surface(self):
        job, run, seen = self.run_job({"kind": "brief", "context": {"date": "D", "steps": []}},
                                      {"answer": "", "error": "boom"})
        self.assertEqual(job["status"], "error")
        self.assertEqual(run["error"], "boom")
        self.assertNotIn("context", run)
        self.assertIn('"date":"D"', seen["argv"][2])


class RouteTests(Base):
    def setUp(self):
        super().setUp()
        captured = {}

        class CaptureServer:
            def __init__(self, address, handler):
                captured["handler"] = handler
                raise RuntimeError("captured")
        with patch("http.server.ThreadingHTTPServer", CaptureServer), \
                patch.object(portal, "_server_running", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "captured"):
                portal.cmd_serve(SimpleNamespace(status=False, stop=False, port=0))
        self.handler_class = captured["handler"]

    def get(self, path, private=False):
        h = object.__new__(self.handler_class)
        h.path = path
        h.headers = {"X-Team-Private": "1"} if private else {}
        h.wfile = io.BytesIO()
        res = {}
        h.send_response = lambda status: res.update(status=status)
        h.send_header = lambda k, v: None
        h.end_headers = lambda: None
        h.do_GET()
        res["body"] = json.loads(h.wfile.getvalue().decode() or "null")
        return res

    def test_private_runs_are_gated(self):
        team = self.store.save(ai.new_run("explain", section="team", private=True, answer="secret"))
        vm = self.store.save(ai.new_run("explain", section="vm", answer="x"))
        self.assertEqual(self.get(f"/api/ai/run/{team['id']}")["status"], 403)
        self.assertEqual(self.get(f"/api/ai/run/{team['id']}", True)["body"]["answer"], "secret")
        self.assertEqual(self.get(f"/api/ai/run/{vm['id']}")["status"], 200)
        self.assertEqual(self.get("/api/ai/run/ai-bad")["status"], 404)
        ids = [r["id"] for r in self.get("/api/ai/runs")["body"]["runs"]]
        self.assertEqual(ids, [vm["id"]])
        self.assertEqual(len(self.get("/api/ai/runs", True)["body"]["runs"]), 2)

    def test_detached_panel_page_and_retired_review_routes(self):
        h = object.__new__(self.handler_class)
        h.path, h.headers, h.wfile = "/ai-chat?run=ai-" + "0" * 32, {}, io.BytesIO()
        res = {}
        h.send_response = lambda status: res.update(status=status)
        h.send_header = lambda k, v: None
        h.end_headers = lambda: None
        h.do_GET()
        page = h.wfile.getvalue().decode()
        self.assertEqual(res["status"], 200)
        self.assertIn("/assets/aichat.js", page)
        self.assertIn("PortalAIChat.mountFromQuery", page)
        # Online review and the interactive review chat are gone with their routes.
        for path in ("/api/ai/review-chats", "/api/ai/review-chat/rc-" + "0" * 32):
            self.assertEqual(self.get(path)["status"], 404, path)
        self.assertEqual(ai.KINDS, ("explain", "ask", "brief", "ci-triage") + ai.ONE_ON_ONE_KINDS)
        self.assertEqual(sorted(ai.PROFILES), ["ci-triage", "one-on-one", "read"])
        self.assertNotIn("interactive_cap", portal.ai_usage_payload())




SID1 = "6fbb31a4-0302-4fa8-929d-5f4968a5f716"
TRIAGE_LINE = ('PORTAL-TRIAGE: {"verdict":"fw-code","summary":"undeclared FOO_REG in mng",'
               '"owner":"mng","items":[{"repo":"ip.mng.sw.fw","pr":7,"check":"build",'
               '"signature":"error: FOO_REG undeclared","verdict":"fw-code"}]}')


def _feature(fid=3, runs=("https://github.com/o/ip.mng.sw.fw/actions/runs/11",)):
    return {"id": fid, "name": "Feat", "worst": "ci-fail", "total": 2, "merged": 0, "prs": [
        {"owner": "o", "repo": "ip.mng.sw.fw", "number": 7, "title": "t", "status": "ci-fail",
         "url": "https://github.com/o/ip.mng.sw.fw/pull/7", "failed_checks": ["build"],
         "failed_runs": list(runs), "checks_fail": 1, "checks_pass": 3},
        {"owner": "o", "repo": "ip.infra.sw.fw", "number": 9, "title": "u", "status": "ci-pass",
         "url": "https://github.com/o/ip.infra.sw.fw/pull/9"}]}


class CiTriageTests(Base):
    def setUp(self):
        super().setUp()
        self.cfg["allow_jira_github_reads"] = True
        self.features = [_feature()]
        self.notes = []
        os_db = self.root / "pfa.db"
        for target, name, value in (
            (portal, "pr_payload", lambda: {"features": self.features}),
            (portal.pm, "add_note", lambda fid, text, label="": self.notes.append((fid, text, label))
             or (True, "ok")),
            (portal.pfa, "DB_PATH", os_db),
        ):
            p = patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)

    def run_job(self, job, result):
        seen = {}

        def fake(argv, **kw):
            seen["argv"], seen["timeout"] = argv, kw["timeout"]
            return result
        job = dict(job, status="running")
        with patch.object(portal.ai, "run_copilot", fake), \
                patch.object(portal.ai, "copilot_bin", lambda: "/bin/copilot"):
            portal.run_ai_job(job)
        return job, seen

    def test_refusals(self):
        with self.assertRaisesRegex(ValueError, "integer"):
            portal.start_ci_triage("3")
        with self.assertRaisesRegex(ValueError, "unknown feature"):
            portal.start_ci_triage(99)
        self.features[0]["prs"][0]["status"] = "ci-pass"
        with self.assertRaisesRegex(ValueError, "no PR"):
            portal.start_ci_triage(3)
        self.features[0]["prs"][0]["status"] = "ci-fail"
        self.cfg["allow_jira_github_reads"] = False
        with self.assertRaisesRegex(ValueError, "allow Jira/GitHub reads"):
            portal.start_ci_triage(3)
        self.cfg["enabled"] = False
        with self.assertRaisesRegex(ValueError, "turned off"):
            portal.start_ci_triage(3)
        self.assertEqual(self.queued, [])

    def test_run_records_verdict_sighting_and_note(self):
        out = portal.start_ci_triage(3)
        self.assertFalse(out["cached"])
        job, seen = self.run_job(self.queued[-1], {"answer": "Root cause: X.\n" + TRIAGE_LINE,
                                                   "session_id": SID1, "model": "m"})
        argv = seen["argv"]
        self.assertIn("pr-failure-analyzer", argv[2])
        self.assertIn("actions/runs/11", argv[2])
        self.assertNotIn("--no-custom-instructions", argv)
        self.assertIn("shell", argv[argv.index("--deny-tool") + 1:])
        self.assertEqual(seen["timeout"], 600)
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["message"], "undeclared FOO_REG in mng")
        run = self.store.get(out["run_id"])
        self.assertEqual((run["verdict"], run["note_error"]), ("fw-code", ""))
        self.assertEqual(self.notes, [(3, "AI CI triage: fw-code \u2014 undeclared FOO_REG in mng",
                                       "ai-triage")])
        rows = portal.pfa.recent(["o/ip.mng.sw.fw"])
        self.assertEqual((rows[0]["pr"], rows[0]["verdict"], rows[0]["source"]),
                         (7, "fw-code", "portal"))
        self.assertTrue(rows[0]["run_url"].endswith("/runs/11"))
        public = portal.ai_public(run)
        self.assertNotIn("PORTAL-TRIAGE", public["answer"] + public["answer_html"])
        self.assertNotIn("context", public)

    def test_cache_stale_force_and_running_reuse(self):
        first = portal.start_ci_triage(3)
        self.assertTrue(portal.start_ci_triage(3)["cached"])   # still queued -> reused
        self.run_job(self.queued[-1], {"answer": TRIAGE_LINE, "session_id": "s"})
        again = portal.start_ci_triage(3)
        self.assertEqual((again["run_id"], again["cached"]), (first["run_id"], True))
        idx = portal.ci_triage_index()["3"]
        self.assertEqual((idx["verdict"], idx["stale"]), ("fw-code", False))
        forced = portal.start_ci_triage(3, force=True)
        self.assertFalse(forced["cached"])
        self.run_job(self.queued[-1], {"answer": TRIAGE_LINE, "session_id": "s"})
        self.features[0] = _feature(runs=("https://github.com/o/ip.mng.sw.fw/actions/runs/12",))
        self.assertTrue(portal.ci_triage_index()["3"]["stale"])
        fresh = portal.start_ci_triage(3)
        self.assertFalse(fresh["cached"])
        self.assertEqual(len(self.queued), 3)

    def test_missing_verdict_line_and_note_failure_never_fail_run(self):
        out = portal.start_ci_triage(3)
        job, _ = self.run_job(self.queued[-1], {"answer": "no line", "session_id": "s"})
        self.assertEqual(job["status"], "done")
        self.assertIn("no PORTAL-TRIAGE", self.store.get(out["run_id"])["note_error"])
        portal.start_ci_triage(3, force=True)
        with patch.object(portal.pm, "add_note", lambda *a, **k: (False, "locked")):
            self.run_job(self.queued[-1], {"answer": TRIAGE_LINE, "session_id": "s"})
        run = self.store.get(self.queued[-1]["run_id"])
        self.assertEqual((run["status"], run["note_error"]), ("done", "note: locked"))

    def test_followup_keeps_read_only_triage_profile(self):
        out = portal.start_ci_triage(3)
        self.run_job(self.queued[-1], {"answer": TRIAGE_LINE, "session_id": SID1})
        child = portal.start_ai_run({"kind": "ask", "section": "vm", "question": "why?",
                                     "parent": out["run_id"]}, False)
        run = self.store.get(child["run_id"])
        self.assertEqual((run["profile"], run["section"], run["resume"]), ("ci-triage", "prs", SID1))
        _, seen = self.run_job(self.queued[-1], {"answer": "because", "session_id": SID1})
        self.assertIn("shell", seen["argv"])
        self.assertNotIn("--no-custom-instructions", seen["argv"])
        self.assertEqual(len(portal.pfa.recent()), 1)   # follow-ups add no sightings


class CiTriageRouteTests(CiTriageTests, RouteTests):
    def post(self, path, payload, origin=None):
        h = object.__new__(self.handler_class)
        body = json.dumps(payload).encode()
        h.path = path
        h.headers = {"Content-Length": str(len(body)), "Host": "127.0.0.1:8787"}
        if origin:
            h.headers["Origin"] = origin
        h.rfile = io.BytesIO(body)
        h._send = lambda code, text, *a: (code, json.loads(text))
        return h.do_POST()

    def test_routes(self):
        status, body = self.post("/api/ai/ci-triage", {"feature_id": 3})
        self.assertEqual(status, 200)
        self.assertEqual(self.queued[-1]["kind"], "ai")
        self.assertEqual(self.post("/api/ai/ci-triage", {"feature_id": 3},
                                   "http://evil")[0], 403)
        self.assertEqual(self.post("/api/ai/ci-triage", {"feature_id": "x"})[0], 400)
        tri = self.get("/api/ai/ci-triages")["body"]["triages"]
        self.assertEqual(tri["3"]["run_id"], body["run_id"])
        self.assertEqual(tri["3"]["status"], "queued")

    test_private_runs_are_gated = None


if __name__ == "__main__":
    unittest.main()
