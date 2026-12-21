"""1:1 prep text and AI passes: prep cache, prompts, private actions and the AI job.

Confluence and the AI CLI are mocked; the team database is a temporary one.
Invented notes only; never text from a real 1:1.
"""
import io
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai  # noqa: E402
import one_on_one  # noqa: E402
import portal  # noqa: E402
import portal_settings  # noqa: E402
import team_api  # noqa: E402
from team_store import TeamStore  # noqa: E402

NOTES = """Bench fixture arrived, calibration half done
> send the timing report for block A
agreed to move the lab slot to Tuesday
(p) PRIVATE-NOTE worried about the salary review
* check the licence DEMO-12
"""
PAGE_URL = "https://example.atlassian.net/wiki/pages/viewpage.action?pageId=100"
PREP = {"page_id": "103", "title": "1:1: Dana - 2026-12-15", "version": 5,
        "modified": "2026-12-14T09:00:00Z", "url": PAGE_URL.replace("100", "103"), "mode": "child",
        "section": None, "text": "Bring the bench plan PREP-TEXT", "truncated": False}
ANSWER = {
    "loops": [
        {"text": "Move the lab slot to Tuesday", "kind": "decision", "lines": [3]},
        {"text": "Salary review worry", "kind": "topic", "lines": [4]},
        {"text": "Follow up the bench plan", "kind": "topic", "jira_key": "DEMO-77", "lines": [1]},
        {"text": "Made up without a source", "kind": "topic", "lines": []},
    ],
    "updates": [],
    "discussed": [
        {"text": "Bench fixture arrived; calibration is half done", "lines": [1]},
        {"text": "Salary review outcome is a worry", "lines": [4]},
    ],
}


class ModuleTests(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.cache = one_on_one.PrepCache(Path(d.name) / "one-on-one")

    def test_cache_is_private_and_keyed_by_member(self):
        self.assertIsNone(self.cache.get("dana"))
        one_on_one.paste(self.cache, "dana", "  bring the plan  ")
        path = self.cache.root / "prep-dana.json"
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.cache.root.stat().st_mode), 0o700)
        got = self.cache.get("dana")
        self.assertEqual((got["source"], got["text"], got["digest"]), ("pasted", "bring the plan", None))
        self.assertIsNone(self.cache.get("omar"))
        self.cache.clear("dana")
        self.cache.clear("dana")
        self.assertIsNone(self.cache.get("dana"))
        for bad in ("../x", "Dana", "", "a/b", None, "x" * 65):
            with self.assertRaises(ValueError):
                self.cache.get(bad)
        for bad in ("", "   ", None, "x" * (one_on_one.PASTE_MAX + 1)):
            with self.assertRaises(ValueError):
                one_on_one.paste(self.cache, "dana", bad)

    def test_fetch_reads_through_the_given_reader_and_names_the_version(self):
        calls = []
        got = one_on_one.fetch(self.cache, "dana", PAGE_URL, "reader",
                               lambda reader, url: calls.append((reader, url)) or dict(PREP))
        self.assertEqual(calls, [("reader", PAGE_URL)])
        self.assertEqual((got["source"], got["mode"], got["text"]), ("confluence", "child", PREP["text"]))
        self.assertEqual(one_on_one.prep_ref(self.cache.get("dana")), "confluence:103@5")
        self.assertEqual(one_on_one.public(self.cache.get("dana"))["prep_ref"], "confluence:103@5")
        with self.assertRaisesRegex(ValueError, "paste"):
            one_on_one.fetch(self.cache, "omar", "", "reader", lambda *a: self.fail("no read"))
        one_on_one.paste(self.cache, "dana", "typed")
        self.assertEqual(one_on_one.prep_ref(self.cache.get("dana")), "pasted")
        self.assertEqual(one_on_one.prep_ref(None), "")
        self.assertIsNone(one_on_one.public(None))

    def test_digest_stays_with_the_prep_text_and_a_new_text_drops_it(self):
        one_on_one.set_digest(self.cache, "omar", "### Still open", "ai-1")
        self.assertEqual(self.cache.get("omar")["digest"]["text"], "### Still open")
        self.assertEqual(one_on_one.prep_ref(self.cache.get("omar")), "")
        one_on_one.paste(self.cache, "omar", "typed")
        one_on_one.set_digest(self.cache, "omar", "### New", "ai-2")
        self.assertEqual((self.cache.get("omar")["text"], self.cache.get("omar")["digest"]["run_id"]),
                         ("typed", "ai-2"))
        one_on_one.paste(self.cache, "omar", "typed again")
        self.assertIsNone(self.cache.get("omar")["digest"])

    def test_jira_candidates(self):
        got = one_on_one.jira_candidates(
            [{"key": "DEMO-77", "title": "Bench   plan"}, {"key": "bad key", "title": "x"},
             {"key": "DEMO-77", "title": "again"}],
            "see DEMO-12 and DEMO-77", None, "lowercase demo-5 is not a key")
        self.assertEqual(got, {"DEMO-77": "Bench plan", "DEMO-12": ""})
        many = one_on_one.jira_candidates([{"key": f"DEMO-{n}", "title": ""} for n in range(200)])
        self.assertEqual(len(many), one_on_one.CANDIDATES_MAX)

    def test_prompts_tag_private_and_marked_lines(self):
        context = {"meeting_date": "2026-12-15", "lead_name": "Lee Lead", "member_name": "Dana Example",
                   "open_loops": [{"ref": "L1", "kind": "action", "owner": "member", "due": "2026-12-20",
                                   "jira_key": "DEMO-3", "private": True, "opened_at": "2026-12-01",
                                   "text": "send the report"}],
                   "last_recap": {"meeting_date": "2026-12-01", "recap": "LAST-RECAP"}}
        prompt = one_on_one.consolidate_prompt(context, team_api.parse_notes(NOTES), "PREP-TEXT",
                                               {"DEMO-77": "Bench plan", "DEMO-12": ""})
        self.assertIn("You have no tools", prompt)
        self.assertIn("1| Bench fixture arrived, calibration half done", prompt)
        self.assertIn("2| [marked action member] send the timing report for block A", prompt)
        self.assertIn("4| [private] PRIVATE-NOTE worried about the salary review", prompt)
        self.assertIn("L1 | action | member | opened 2026-12-01 | due 2026-12-20 | DEMO-3 | private | "
                      "send the report", prompt)
        self.assertIn("DEMO-77 | Bench plan\nDEMO-12", prompt)
        self.assertIn("Lead (\"me\"): Lee. Team member (\"member\"): Dana.", prompt)
        self.assertIn("<prep>\nPREP-TEXT\n</prep>", prompt)
        empty = one_on_one.consolidate_prompt(dict(context, open_loops=[]), [], "", {})
        for block in ("<notes>\n(empty)", "<open_loops>\n(none)", "<prep>\n(none)", "<jira_keys>\n(none)"):
            self.assertIn(block, empty)
        digest = one_on_one.digest_prompt(context, "PREP-TEXT")
        for needle in ("LAST-RECAP", "PREP-TEXT", "L1 | action", "### Suggested focus", "Dana"):
            self.assertIn(needle, digest)
        self.assertIn('<last_recap date="none">\n(none)',
                      one_on_one.digest_prompt(dict(context, last_recap=None), ""))

    def test_parse_answer(self):
        self.assertEqual(one_on_one.parse_answer('```json\n{"loops": []}\n```'), {"loops": []})
        self.assertEqual(one_on_one.parse_answer('Here it is: {"a": {"b": 1}} done'), {"a": {"b": 1}})
        for bad in ("", None, "no json", "{broken", "{'a': 1}", "}{"):
            with self.assertRaises(ValueError):
                one_on_one.parse_answer(bad)


class AiSupportTests(unittest.TestCase):
    def test_one_on_one_profile_has_no_tools(self):
        argv = ai.build_argv("q", model="m", profile="one-on-one", allow_reads=True, binary="c")
        self.assertIn("--available-tools=", argv)
        self.assertIn("--no-custom-instructions", argv)
        self.assertIn("--disable-builtin-mcps", argv)
        self.assertNotIn("--allow-tool", argv)
        self.assertNotIn("--add-dir", argv)
        self.assertNotIn("--available-tools=",
                         ai.build_argv("q", model="m", profile="read", allow_reads=False, binary="c"))

    def test_isolated_home_copies_only_the_sign_in_and_leaves_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            source, root = Path(d) / "source", Path(d) / "homes"
            (source / "session-state").mkdir(parents=True)
            (source / "config.json").write_text('{"signed": "in"}')
            (source / "session-store.db").write_text("index")
            stale = root / "home-stale"
            stale.mkdir(parents=True)
            old = time.time() - ai.HOME_MAX_AGE_S - 60
            os.utime(stale, (old, old))
            fresh = root / "home-fresh"
            fresh.mkdir()
            with ai.isolated_home(root, source) as (home, cwd):
                self.assertEqual(sorted(p.name for p in home.iterdir()), ["config.json", "cwd"])
                self.assertEqual(stat.S_IMODE((home / "config.json").stat().st_mode), 0o600)
                self.assertEqual(stat.S_IMODE(home.stat().st_mode), 0o700)
                self.assertEqual(list(cwd.iterdir()), [])
                self.assertFalse(stale.exists())
                self.assertTrue(fresh.exists())
                (home / "session-store.db").write_text("prompt text")
            self.assertFalse(home.exists())
            with self.assertRaises(RuntimeError):
                with ai.isolated_home(root, source) as (home, _):
                    raise RuntimeError("boom")
            self.assertFalse(home.exists())
            self.assertEqual(sorted(p.name for p in root.iterdir()), ["home-fresh"])

    def test_drop_field(self):
        with tempfile.TemporaryDirectory() as d:
            store = ai.Store(Path(d) / "ai")
            self.assertEqual(store.drop_field("result", meeting_id="m1"), 0)
            a = store.save(ai.new_run("one-on-one", meeting_id="m1", result={"loops": [1]}))
            b = store.save(ai.new_run("one-on-one", meeting_id="m2", result={"loops": [2]}))
            c = store.save(ai.new_run("explain", section="vm"))
            self.assertEqual(store.drop_field("result", meeting_id=None), 0)
            self.assertEqual(store.drop_field("result", meeting_id="m1"), 1)
            self.assertNotIn("result", store.get(a["id"]))
            self.assertEqual(store.get(b["id"])["result"], {"loops": [2]})
            self.assertEqual(store.get(c["id"])["kind"], "explain")


class Base(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.team = TeamStore(self.root / "team.db")
        self.team.init_db()
        for key, name, role, url in (("lead", "Lee Lead", "lead", None),
                                     ("dana", "Dana Example", "member", PAGE_URL),
                                     ("omar", "Omar Sample", "member", None)):
            self.team.portal_mutate("member-add", {"member_key": key, "display_name": name,
                                                   "roster_role": role, "confluence_host_url": url})
        self.settings = {"ai": {"enabled": True, "model": "fusion", "daily_cap": 5, "timeout_s": 60,
                                "review_timeout_s": 600, "allow_jira_github_reads": True},
                         "one_on_one": dict(portal_settings.DEFAULTS["one_on_one"])}
        self.queued = []
        self.store = ai.Store(self.root / "ai")
        self.cache = one_on_one.PrepCache(self.root / "one-on-one")
        self.reads = []
        for target, name, value in (
            (team_api, "TeamStore", lambda: self.team),
            (portal, "AI_STORE", self.store),
            (portal, "OO_PREP", self.cache),
            (portal, "OO_HOMES", self.root / "one-on-one" / "ai-homes"),
            (portal.portal_settings, "load", lambda: self.settings),
            (portal, "enqueue_action", lambda job: self.queued.append(job) or f"j{len(self.queued)}"),
            (portal, "confluence_prep_reader",
             lambda: ("reader", lambda reader, url: self.reads.append(url) or dict(PREP))),
        ):
            p = patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)
        portal.AI_ACTIVE.clear()

    def do(self, action, **data):
        return portal.one_on_one_action({"action": action, "data": data})

    def draft(self, notes=NOTES, member="dana"):
        draft = self.team.portal_mutate("one-on-one-start", {
            "member_key": member, "meeting_date": "2026-12-15"})["entity"]
        if notes:
            self.team.portal_mutate("one-on-one-notes", {
                "id": draft["meeting_id"], "notes": notes, "base": draft["notes_hash"]})
        return draft["meeting_id"]

    def meeting(self, ident):
        with self.team.connect() as conn:
            return dict(zip(("state", "prep_ref"), conn.execute(
                "SELECT state, prep_ref FROM meetings WHERE meeting_id=?", (ident,)).fetchone()))


class ActionTests(Base):
    def test_shapes_are_strict(self):
        for body in ({}, {"action": "prep-get"}, {"action": "prep-get", "data": []},
                     {"action": 5, "data": {"member_key": "dana"}},
                     {"action": "prep-get", "data": {"member_key": "dana", "extra": "x"}},
                     {"action": "prep-get", "data": {"member_key": 5}},
                     {"action": "prep-paste", "data": {"member_key": "dana"}},
                     {"action": "consolidate", "data": {"member_key": "dana"}},
                     {"action": "nope", "data": {"member_key": "dana"}}):
            with self.assertRaises(ValueError, msg=body):
                portal.one_on_one_action(body)
        with self.assertRaisesRegex(ValueError, "member not found"):
            self.do("prep-get", member_key="nobody")
        self.assertEqual((self.queued, self.reads), ([], []))

    def test_prep_get_paste_clear(self):
        self.assertEqual(self.do("prep-get", member_key="dana"),
                         {"prep": None, "has_page": True, "fetch": True, "digest": True})
        self.assertFalse(self.do("prep-get", member_key="omar")["has_page"])
        got = self.do("prep-paste", member_key="omar", text="typed prep")["prep"]
        self.assertEqual((got["source"], got["text"], got["prep_ref"]), ("pasted", "typed prep", "pasted"))
        self.assertEqual(self.do("prep-get", member_key="omar")["prep"]["text"], "typed prep")
        self.assertIsNone(self.do("prep-get", member_key="dana")["prep"])
        self.assertEqual(self.do("prep-clear", member_key="omar"), {"prep": None})
        self.assertIsNone(self.do("prep-get", member_key="omar")["prep"])
        self.settings["ai"]["enabled"] = False
        self.assertFalse(self.do("prep-get", member_key="dana")["digest"])
        self.settings["ai"]["enabled"] = True
        self.settings["one_on_one"].update(prep_digest=False, confluence_fetch=False)
        self.assertEqual(self.do("prep-get", member_key="dana"),
                         {"prep": None, "has_page": True, "fetch": False, "digest": False})

    def test_prep_fetch_is_a_click_and_respects_the_switch(self):
        got = self.do("prep-fetch", member_key="dana")["prep"]
        self.assertEqual(self.reads, [PAGE_URL])
        self.assertEqual((got["source"], got["prep_ref"], got["text"]),
                         ("confluence", "confluence:103@5", PREP["text"]))
        with self.assertRaisesRegex(ValueError, "paste"):
            self.do("prep-fetch", member_key="omar")
        self.settings["one_on_one"]["confluence_fetch"] = False
        with self.assertRaisesRegex(ValueError, "turned off"):
            self.do("prep-fetch", member_key="dana")
        self.assertEqual(self.reads, [PAGE_URL])
        self.do("prep-get", member_key="dana")
        self.assertEqual(self.reads, [PAGE_URL])

    def test_consolidate_queues_a_content_free_private_run(self):
        ident = self.draft()
        self.do("prep-fetch", member_key="dana")
        out = self.do("consolidate", meeting_id=ident)
        self.assertEqual(out["prep_ref"], "confluence:103@5")
        self.assertEqual(self.meeting(ident)["prep_ref"], "confluence:103@5")
        run = self.store.get(out["run_id"])
        self.assertEqual((run["kind"], run["profile"], run["private"], run["section"], run["meeting_id"],
                          run["member_key"]), ("one-on-one", "one-on-one", True, "team", ident, "dana"))
        self.assertEqual(self.queued[0]["title"], "1:1 AI pass")
        for text in (json.dumps(self.queued), json.dumps(run)):
            for needle in ("PRIVATE-NOTE", "timing report", "PREP-TEXT", "Dana"):
                self.assertNotIn(needle, text)
        self.assertEqual(self.store.usage()["runs"], 1)

    def test_consolidate_falls_back_to_markers(self):
        empty = self.draft(notes="", member="omar")
        self.assertEqual(self.do("consolidate", meeting_id=empty),
                         {"run_id": None, "skipped": "the notepad is empty", "prep_ref": ""})
        ident = self.draft()
        self.do("prep-paste", member_key="dana", text="typed prep")
        self.settings["one_on_one"]["ai_pass"] = False
        got = self.do("consolidate", meeting_id=ident)
        self.assertEqual((got["run_id"], got["prep_ref"]), (None, "pasted"))
        self.assertIn("AI pass is turned off", got["skipped"])
        self.assertEqual(self.meeting(ident)["prep_ref"], "pasted")
        self.settings["one_on_one"]["ai_pass"] = True
        self.settings["ai"]["enabled"] = False
        self.assertIn("AI is turned off", self.do("consolidate", meeting_id=ident)["skipped"])
        self.assertEqual((self.queued, self.store.usage()["runs"]), ([], 0))
        with self.assertRaises(ValueError):
            self.do("consolidate", meeting_id="mtg-unknown")

    def test_daily_cap_and_digest_switches(self):
        self.settings["ai"]["daily_cap"] = 1
        out = self.do("digest", member_key="omar")
        self.assertEqual(self.store.get(out["run_id"])["kind"], "one-on-one-digest")
        self.assertEqual(self.queued[0]["title"], "1:1 prep digest")
        with self.assertRaises(ai.CapReached):
            self.do("digest", member_key="omar")
        self.settings["one_on_one"]["prep_digest"] = False
        with self.assertRaisesRegex(ValueError, "turned off"):
            self.do("digest", member_key="omar")
        self.settings["one_on_one"]["prep_digest"] = True
        self.settings["ai"]["enabled"] = False
        with self.assertRaisesRegex(ValueError, "AI is turned off"):
            self.do("digest", member_key="omar")

    def test_generic_ai_route_cannot_start_or_continue_a_one_on_one_run(self):
        with self.assertRaises(ValueError):
            portal.start_ai_run({"kind": "one-on-one", "section": "team"}, True)
        parent = self.store.save(ai.new_run("one-on-one", section="team", private=True, status="done"))
        with self.assertRaisesRegex(ValueError, "not available"):
            portal.start_ai_run({"kind": "ask", "section": "team", "question": "more?",
                                 "parent": parent["id"]}, True)


class JobTests(Base):
    def run_job(self, out, answer, error=""):
        seen = {}

        def fake(argv, *, cwd, timeout, env=None, cancel=None, on_line=None):
            home = Path(env["COPILOT_HOME"])
            seen.update(argv=argv, cwd=cwd, home=home, timeout=timeout,
                        files=sorted(p.name for p in home.iterdir()))
            (home / "session-store.db").write_text(argv[2])        # what the real CLI would keep
            return {"answer": answer, "error": error, "session_id": "s-1", "model": "gpt-test",
                    "premium": 1, "nano_aiu": 0, "tools": 0}
        job = {"id": "j1", "run_id": out["run_id"]}
        with patch.object(portal.ai, "run_copilot", fake), \
                patch.dict(os.environ, {"COPILOT_HOME": str(self.root / "cli")}):
            portal.run_ai_job(job)
        return job, seen, self.store.get(out["run_id"])

    def setUp(self):
        super().setUp()
        (self.root / "cli").mkdir()
        (self.root / "cli" / "config.json").write_text("{}")
        p = patch.object(team_api, "one_on_one_source", lambda member: {
            "url": PAGE_URL, "jira": [{"key": "DEMO-77", "title": "Bench plan"}]})
        p.start()
        self.addCleanup(p.stop)

    def test_consolidate_runs_without_tools_in_a_throw_away_home(self):
        ident = self.draft()
        self.do("prep-fetch", member_key="dana")
        self.settings["one_on_one"]["ai_model"] = "gpt-6-luna"
        job, seen, run = self.run_job(self.do("consolidate", meeting_id=ident),
                                      "```json\n" + json.dumps(ANSWER) + "\n```")
        argv = seen["argv"]
        self.assertIn("--available-tools=", argv)
        self.assertNotIn("--allow-tool", argv)
        self.assertEqual(argv[argv.index("--model") + 1], "gpt-6-luna")
        prompt = argv[2]
        for needle in ("4| [private] PRIVATE-NOTE", "PREP-TEXT", "DEMO-77 | Bench plan", "DEMO-12"):
            self.assertIn(needle, prompt)
        self.assertEqual(seen["files"], ["config.json", "cwd"])
        self.assertTrue(str(seen["home"]).startswith(str(self.root / "one-on-one" / "ai-homes")))
        self.assertEqual(seen["cwd"], str(seen["home"] / "cwd"))
        self.assertFalse(seen["home"].exists())
        self.assertEqual(list((self.root / "one-on-one" / "ai-homes").iterdir()), [])

        self.assertEqual((job["status"], job["message"], job["current"]), ("done", "ready", None))
        self.assertEqual((run["status"], run["answer"], run["session_id"], run["premium"]),
                         ("done", "", None, 1))
        result = run["result"]
        self.assertEqual([(l["text"], l["kind"], l["private"]) for l in result["loops"]], [
            ("Move the lab slot to Tuesday", "decision", False),
            ("Salary review worry", "topic", True),
            ("Follow up the bench plan", "topic", False)])
        self.assertEqual(result["loops"][2]["jira_suggest"], {"key": "DEMO-77", "title": "Bench plan"})
        self.assertIsNone(result["loops"][2]["jira_key"])
        self.assertEqual([d["text"] for d in result["discussed"]],
                         ["Bench fixture arrived; calibration is half done"])
        self.assertEqual(result["filtered"], {"private": 1, "withheld": 1, "invalid": 1})
        self.assertNotIn("alary", json.dumps(result["discussed"]))
        stored = (self.store.runs / f"{run['id']}.json").read_text()
        for needle in ("PREP-TEXT", "calibration half done", "prompt"):
            self.assertNotIn(needle, stored)
        self.assertNotIn("PRIVATE-NOTE", json.dumps(job))
        self.assertEqual(self.store.usage()["premium"], 1)

        # Finishing the 1:1 through the team route drops the kept proposals.
        self.assertEqual(self.store.drop_field("result", meeting_id=ident), 1)
        self.assertNotIn("result", self.store.get(run["id"]))

    def test_changed_notes_bad_answers_and_cli_errors_fail_closed(self):
        ident = self.draft()
        out = self.do("consolidate", meeting_id=ident)
        self.team.portal_mutate("one-on-one-notes", {"id": ident, "notes": NOTES + "one more line\n",
                                                     "force": True})
        with patch.object(portal.ai, "run_copilot", lambda *a, **k: self.fail("must not run")):
            with self.assertRaisesRegex(ValueError, "notes changed"):
                portal.run_ai_job({"id": "j0", "run_id": out["run_id"]})
        self.assertEqual(self.store.get(out["run_id"])["status"], "error")

        for answer, error, needle in (("Sorry, PRIVATE-NOTE cannot be parsed", "", "no JSON object"),
                                      ("[1, 2]", "", "no JSON object"),
                                      ('{"loops": "x"', "", "no JSON object"),
                                      ("", "copilot exited with 1", "exited with 1")):
            job, seen, run = self.run_job(self.do("consolidate", meeting_id=ident), answer, error)
            self.assertEqual((job["status"], run["status"], run["answer"]), ("error", "error", ""))
            self.assertIn(needle, run["error"])
            self.assertNotIn("result", run)
            self.assertNotIn("PRIVATE-NOTE", json.dumps(run) + json.dumps(job))
            self.assertFalse(seen["home"].exists())

    def test_digest_is_kept_with_the_prep_text_only(self):
        self.do("prep-paste", member_key="dana", text="typed prep PREP-TEXT")
        job, seen, run = self.run_job(self.do("digest", member_key="dana"),
                                      "### Suggested focus\n- the bench plan\n")
        self.assertEqual((job["status"], job["message"], run["answer"]), ("done", "ready", ""))
        self.assertNotIn("result", run)
        self.assertIn("typed prep PREP-TEXT", seen["argv"][2])
        self.assertIn("--available-tools=", seen["argv"])
        got = self.do("prep-get", member_key="dana")["prep"]
        self.assertEqual(got["digest"]["text"], "### Suggested focus\n- the bench plan")
        self.assertIn("<h3>Suggested focus</h3>", got["digest"]["html"])
        self.assertEqual(got["digest"]["run_id"], run["id"])
        self.assertNotIn("bench plan", (self.store.runs / f"{run['id']}.json").read_text())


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

    def post(self, path, payload, private=True, origin=None, raw=None):
        h = object.__new__(self.handler_class)
        body = raw if raw is not None else json.dumps(payload).encode()
        h.path = path
        h.headers = {"Content-Length": str(len(body)), "Host": "127.0.0.1:8787"}
        if private:
            h.headers["X-Team-Private"] = "1"
        if origin:
            h.headers["Origin"] = origin
        h.rfile = io.BytesIO(body)
        h._send = lambda code, text, *a: (code, json.loads(text))
        return h.do_POST()

    def get(self, path, private=False):
        h = object.__new__(self.handler_class)
        h.path = path
        h.headers = {"X-Team-Private": "1"} if private else {}
        h._send = lambda code, text, *a: (code, json.loads(text))
        return h.do_GET()

    def test_private_same_origin_only(self):
        body = {"action": "prep-get", "data": {"member_key": "dana"}}
        self.assertEqual(self.post("/api/team/one-on-one", body, private=False)[0], 403)
        self.assertEqual(self.post("/api/team/one-on-one", body, origin="http://evil")[0], 403)
        status, got = self.post("/api/team/one-on-one", body, origin="http://127.0.0.1:8787")
        self.assertEqual((status, got["result"]["has_page"]), (200, True))
        self.assertEqual(self.post("/api/team/one-on-one", {"action": "nope", "data": {}})[0], 400)
        self.assertEqual(self.post("/api/team/one-on-one", None, raw=b"x" * 200_001)[0], 400)

    def test_errors_map_without_content(self):
        def fail(error):
            return patch.object(portal, "confluence_prep_reader", side_effect=error)
        body = {"action": "prep-fetch", "data": {"member_key": "dana"}}
        with fail(portal.confluence_reader.ConfluenceError("Confluence read failed: HTTP 403")):
            self.assertEqual(self.post("/api/team/one-on-one", body),
                             (502, {"error": "Confluence read failed: HTTP 403"}))
        err = io.StringIO()
        with fail(RuntimeError("PRIVATE-NOTE in a traceback")), patch.object(sys, "stderr", err):
            status, got = self.post("/api/team/one-on-one", body)
        self.assertEqual(status, 500)
        self.assertNotIn("PRIVATE-NOTE", json.dumps(got) + err.getvalue())
        self.settings["ai"]["daily_cap"] = 0
        self.assertEqual(self.post("/api/team/one-on-one",
                                   {"action": "digest", "data": {"member_key": "dana"}})[0], 429)

    def test_proposals_are_private_and_dropped_when_the_meeting_closes(self):
        ident = self.draft()
        run = self.store.save(ai.new_run("one-on-one", section="team", private=True, status="done",
                                         meeting_id=ident, result={"loops": [{"text": "kept"}]}))
        self.assertEqual(self.get(f"/api/ai/run/{run['id']}")[0], 403)
        status, got = self.get(f"/api/ai/run/{run['id']}", True)
        self.assertEqual((status, got["result"]), (200, {"loops": [{"text": "kept"}]}))
        listed = self.get("/api/ai/runs", True)[1]["runs"]
        self.assertNotIn("result", listed[0])
        self.assertEqual(self.get("/api/ai/runs")[1]["runs"], [])
        status, _ = self.post("/api/team", {"action": "one-on-one-discard", "data": {"id": ident}})
        self.assertEqual(status, 200)
        self.assertNotIn("result", self.store.get(run["id"]))


if __name__ == "__main__":
    unittest.main()
