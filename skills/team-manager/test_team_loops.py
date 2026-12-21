import json
from pathlib import Path
import tempfile
import unittest

from team_loops import (build_recap, check_ai_result, clean_discussed, notes_hash, overlaps_private,
                        parse_notes, private_leaks, proposals_from)
from team_store import TeamStore

# Invented notes only; never text from a real 1:1.
NOTES = """Warm-up, weekend hiking story
> send the timing report for block A by Thursday
* ask finance about the lab licence DEMO-12
! waiting for the board from the vendor
= keep the weekly sync on Tuesday
? revisit the training budget
(p) > PRIVATE-NOTE about the salary review
- * (p) PRIVATE-FOLLOWUP talk to HR quietly
plain line without a marker
"""


class ParserTests(unittest.TestCase):
    def test_markers_private_bullets_and_jira_key(self):
        parsed = parse_notes(NOTES)
        self.assertEqual([p["line"] for p in parsed], list(range(1, 10)))
        got = [(p["kind"], p["owner"], p["private"]) for p in parsed]
        self.assertEqual(got, [
            ("note", None, False), ("action", "member", False), ("action", "me", False),
            ("blocker", None, False), ("decision", None, False), ("topic", None, False),
            ("action", "member", True), ("action", "me", True), ("note", None, False),
        ])
        self.assertEqual(parsed[1]["text"], "send the timing report for block A by Thursday")
        self.assertEqual(parsed[2]["jira_key"], "DEMO-12")
        self.assertEqual(parsed[6]["text"], "PRIVATE-NOTE about the salary review")
        self.assertEqual(parsed[7]["text"], "PRIVATE-FOLLOWUP talk to HR quietly")
        self.assertIsNone(parsed[0]["marker"])

    def test_lookalikes_stay_plain_notes(self):
        for line in ("=> so we ship", "**bold** text", ">> quoted", "?", "!!", "a > b", "x = y",
                     "= ", "(parenthesis) first"):
            parsed = parse_notes(line)
            self.assertTrue(all(p["kind"] == "note" for p in parsed), line)
        self.assertEqual(parse_notes("   \n\n"), [])
        self.assertEqual(parse_notes(None), [])
        self.assertEqual(parse_notes(">no space needed")[0]["kind"], "action")

    def test_word_tags_are_aliases(self):
        parsed = parse_notes(
            "action: write the test plan\nFollowup: book a room\nblocker: no lab slot\n"
            "roadblock: tool licence\ndecision: go with plan B\nnext: career talk\n"
            "private: PRIVATE-WORD\nprivate: action: PRIVATE-BOTH\nnote: stays a note"
        )
        self.assertEqual([(p["kind"], p["owner"], p["private"]) for p in parsed], [
            ("action", "member", False), ("action", "me", False), ("blocker", None, False),
            ("blocker", None, False), ("decision", None, False), ("topic", None, False),
            ("note", None, True), ("action", "member", True), ("note", None, False),
        ])
        self.assertEqual(parsed[-1]["text"], "note: stays a note")

    def test_proposals_and_recap_exclude_private(self):
        proposals = proposals_from(parse_notes(NOTES))
        self.assertEqual(len(proposals), 7)
        self.assertEqual([p["status"] for p in proposals if p["kind"] == "decision"], ["done"])
        recap = build_recap("Dana Example", "Lee Lead", "2026-12-20", proposals,
                            [{"text": "old finished thing", "status": "done", "kind": "action"},
                             {"text": "PRIVATE-CLOSED", "status": "done", "kind": "action", "private": 1},
                             {"text": "dropped thing", "status": "dropped", "kind": "action"}])
        self.assertTrue(recap.startswith("1:1 recap, 20 Dec 2026\n"))
        for part in ("Decisions\n- keep the weekly sync", "Actions for Dana\n- send the timing",
                     "Actions for Lee\n- ask finance", "Blockers\n- waiting", "Next time\n- revisit",
                     "Done since last time\n- old finished thing"):
            self.assertIn(part, recap)
        self.assertNotIn("PRIVATE", recap)
        self.assertNotIn("dropped thing", recap)
        self.assertEqual(recap.count("DEMO-12"), 1)
        due = build_recap("A", "B", None, [{"text": "t", "kind": "action", "owner": "me",
                                            "jira_key": "ABC-1", "due": "2027-01-05"}], [])
        self.assertIn("- t [ABC-1] (due 5 Jan 2027)", due)
        self.assertEqual(private_leaks(recap, NOTES), [])
        self.assertEqual(private_leaks("x\n- private-note   about the SALARY review", NOTES),
                         ["PRIVATE-NOTE about the salary review"])


# Invented notes for the AI pass; never text from a real 1:1.
AI_NOTES = """Bench status: second fixture arrived, calibration half done
> send the timing report for block A
they finished the regression rerun, all green
(p) worried about the salary review outcome
wants to present the fixture work at the forum in January
vendor still silent about the board, DEMO-77 tracks it
(p) = promotion case goes to the committee in March
mentioned DEMO-12 lab licence is renewed
"""
AI_OPEN = [
    {"ref": "L1", "loop_id": "loop-1", "text": "Finish the regression rerun", "kind": "action"},
    {"ref": "L2", "loop_id": "loop-2", "text": "Renew the lab licence", "kind": "action"},
    {"ref": "L3", "loop_id": "loop-3", "text": "Career path talk", "kind": "topic"},
]


class AiResultTests(unittest.TestCase):
    def check(self, raw, **more):
        return check_ai_result(raw, AI_NOTES, AI_OPEN, {"DEMO-40": "Forum  talk slot"}, **more)

    def test_overlap_with_private_lines(self):
        private = ["worried about the salary review outcome", "burnout"]
        for text in ("Worried about the SALARY review   outcome", "Follow up on the salary review outcome",
                     "salary review", "Signs of burnout in the team"):
            self.assertTrue(overlaps_private(text, private), text)
        for text in ("Second fixture arrived", "Review the timing report", "", "outcome of the bench run"):
            self.assertFalse(overlaps_private(text, private), text)
        self.assertFalse(overlaps_private("anything at all", []))

    def test_loops_must_cite_lines_and_private_ones_stay_private(self):
        got = self.check({"loops": [
            {"text": "Prepare a forum talk\non the fixture work", "kind": "topic", "owner": "me",
             "lines": [5], "due": "2027-01-15", "jira_key": "DEMO-40"},
            {"text": "Chase the vendor about the board", "kind": "action", "owner": "me",
             "lines": [6, 6, 99], "jira_key": "DEMO-77"},
            {"text": "Follow up on the salary review outcome", "kind": "action", "lines": [1]},
            {"text": "Promotion case to the committee", "kind": "decision", "lines": [3, 4]},
            {"text": "Invented item", "kind": "action", "lines": [99]},
            {"text": "No citation", "kind": "action"},
            {"text": "Wrong kind", "kind": "idea", "lines": [1]},
            {"text": "", "kind": "topic", "lines": [1]},
            {"text": "Unknown key and date", "kind": "topic", "lines": [1, True], "jira_key": "ZZZ-9",
             "due": "soon"},
            {"text": "finish the  regression rerun", "kind": "action", "lines": [3]},
            {"text": "Prepare a forum talk on the fixture work", "kind": "topic", "lines": [5]},
            "not an object",
        ]})
        self.assertEqual([(l["text"], l["kind"], l["owner"], l["private"], l["jira_key"], l["due"])
                          for l in got["loops"]], [
            ("Prepare a forum talk on the fixture work", "topic", None, False, None, "2027-01-15"),
            ("Chase the vendor about the board", "action", "me", False, "DEMO-77", None),
            ("Follow up on the salary review outcome", "action", "member", True, None, None),
            ("Promotion case to the committee", "decision", None, True, None, None),
            ("Unknown key and date", "topic", None, False, None, None),
        ])
        self.assertEqual(got["loops"][0]["jira_suggest"], {"key": "DEMO-40", "title": "Forum talk slot"})
        self.assertIsNone(got["loops"][1]["jira_suggest"])
        self.assertEqual(got["loops"][1]["lines"], [6])
        self.assertEqual((got["loops"][3]["status"], got["loops"][0]["source"]), ("done", "ai"))
        self.assertEqual(got["filtered"], {"private": 2, "withheld": 0, "invalid": 5})

    def test_marked_lines_keep_the_leads_wording(self):
        got = self.check({"loops": [
            {"text": "Timing report for block A to be sent", "kind": "action", "lines": [2],
             "due": "2026-12-24", "jira_key": "DEMO-40"},
            {"text": "Again the timing report", "kind": "action", "lines": [2], "due": "2026-12-25"},
            {"text": "Promotion decided", "kind": "decision", "lines": [7], "jira_key": "ZZZ-1"},
        ]})
        self.assertEqual(got["loops"], [])
        self.assertEqual(got["enrich"], [{"line": 2, "due": "2026-12-24",
                                          "jira_suggest": {"key": "DEMO-40", "title": "Forum talk slot"}}])

    def test_updates_need_a_known_open_loop(self):
        got = self.check({"updates": [
            {"loop": "L1", "mark": "done", "note": "regression rerun all green", "lines": [3]},
            {"loop": "L2", "mark": "open", "note": "licence renewed", "lines": [8]},
            {"loop": "L9", "mark": "done", "lines": [3]},
            {"loop": "L1", "mark": "dropped", "lines": [3]},
            {"loop": "L3", "mark": "open", "note": " ", "lines": [1]},
            {"loop": "L3", "mark": "closed", "lines": [1]},
            {"loop": "L3", "mark": "done", "note": "settled", "lines": [4]},
        ]})
        self.assertEqual([(u["loop_id"], u["mark"], u["note"], u["from_private"]) for u in got["updates"]], [
            ("loop-1", "done", "regression rerun all green", False),
            ("loop-2", "open", "licence renewed", False),
            ("loop-3", "done", "settled", True),
        ])
        self.assertEqual(got["updates"][0]["text"], "Finish the regression rerun")
        self.assertEqual(got["filtered"]["invalid"], 4)

    def test_discussed_lines_never_repeat_private_lines(self):
        got = self.check({"discussed": [
            {"text": "Second fixture arrived; calibration is half done", "lines": [1]},
            {"text": "Salary review outcome is a worry", "lines": [1]},
            {"text": "Promotion goes to the committee", "lines": [7]},
            {"text": "Mixed line", "lines": [1, 4]},
            {"text": "Made up", "lines": []},
            {"text": "x" * 400, "lines": [3]},
        ]})
        self.assertEqual([d["text"] for d in got["discussed"]],
                         ["Second fixture arrived; calibration is half done", "x" * 240])
        self.assertEqual(got["filtered"], {"private": 0, "withheld": 3, "invalid": 1})
        text = json.dumps(got)
        for word in ("salary", "Salary", "romotion"):
            self.assertNotIn(word, text)

    def test_limits_and_bad_shapes(self):
        many = {"loops": [{"text": f"item number {n}", "kind": "topic", "lines": [1]} for n in range(60)],
                "discussed": [{"text": f"line {n}", "lines": [1]} for n in range(20)],
                "updates": "nope"}
        got = self.check(many)
        self.assertEqual((len(got["loops"]), len(got["discussed"]), got["updates"]), (30, 8, []))
        self.assertEqual(self.check({})["loops"], [])
        for bad in (None, [], "text", 3):
            with self.assertRaisesRegex(ValueError, "JSON object"):
                self.check(bad)
        taken = self.check({"loops": [{"text": "Already Opened here", "kind": "topic", "lines": [1]}]},
                           taken=[("topic", "already opened  here")])
        self.assertEqual(taken["loops"], [])

    def test_clean_discussed(self):
        kept, withheld = clean_discussed(
            ["  Fixture   arrived ", "salary review outcome", "", "Fixture arrived"], AI_NOTES)
        self.assertEqual((kept, withheld), (["Fixture arrived"], 1))
        self.assertEqual(clean_discussed(None, AI_NOTES), ([], 0))
        for bad in ("text", [1], ["x"] * 51):
            with self.assertRaises(ValueError):
                clean_discussed(bad, AI_NOTES)
        recap = build_recap("Dana Example", "Lee Lead", "2026-12-01", [], [], kept)
        self.assertEqual(recap, "1:1 recap, 1 Dec 2026\n\nDiscussed\n- Fixture arrived")


class LoopTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = TeamStore(Path(self.tmp.name) / "team.db")
        self.store.init_db()
        for key, name, role in (("lead", "Lee Lead", "lead"), ("dana", "Dana Example", "member"),
                                ("omar", "Omar Sample", "member")):
            self.store.portal_mutate("member-add", {
                "member_key": key, "display_name": name, "roster_role": role,
            })

    def tearDown(self):
        self.tmp.cleanup()

    def do(self, action, **data):
        return self.store.portal_mutate(action, data)["entity"]

    def one(self, audience="private", member="dana", as_of="2026-12-20"):
        return self.store.portal_payload(audience, as_of)["one_on_one"]["members"][member]

    def finished(self, notes=NOTES, day="2026-12-01", member="dana"):
        draft = self.do("one-on-one-start", member_key=member, meeting_date=day)
        saved = self.do("one-on-one-notes", id=draft["meeting_id"], notes=notes, base=draft["notes_hash"])
        plan = self.do("one-on-one-propose", id=draft["meeting_id"])
        loops = [{k: p[k] for k in ("text", "kind", "owner", "private", "jira_key")}
                 for p in plan["proposals"]]
        return self.do("one-on-one-finish", id=draft["meeting_id"], loops=loops, recap=plan["recap"],
                       base=saved["notes_hash"])

    def test_start_resumes_the_draft_and_autosave_guards_revision(self):
        draft = self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-01")
        self.assertEqual((draft["state"], draft["title"], draft["resumed"]),
                         ("draft", "1:1 with Dana Example - 2026-12-01", False))
        again = self.do("one-on-one-start", member_key="dana")
        self.assertEqual((again["meeting_id"], again["resumed"]), (draft["meeting_id"], True))
        self.assertNotEqual(self.do("one-on-one-start", member_key="omar")["meeting_id"],
                            draft["meeting_id"])
        saved = self.do("one-on-one-notes", id=draft["meeting_id"], notes="> first", base=draft["notes_hash"])
        self.assertEqual(saved["notes_hash"], notes_hash("> first"))
        self.assertEqual(saved["read_back"][0]["text"], "first")
        with self.assertRaisesRegex(ValueError, "revision"):
            self.do("one-on-one-notes", id=draft["meeting_id"], notes="> other", base=draft["notes_hash"])
        forced = self.do("one-on-one-notes", id=draft["meeting_id"], notes="> other",
                         base=draft["notes_hash"], force=True, meeting_date="2026-12-02")
        self.assertEqual((forced["notes"], forced["meeting_date"], forced["title"]),
                         ("> other", "2026-12-02", "1:1 with Dana Example - 2026-12-02"))
        with self.assertRaisesRegex(ValueError, "at most"):
            self.do("one-on-one-notes", id=draft["meeting_id"], notes="x" * 200_001)
        with self.assertRaisesRegex(ValueError, "member not found"):
            self.do("one-on-one-start", member_key="nobody")
        own = self.do("one-on-one-start", member_key="lead", meeting_date="2026-12-01")
        self.assertEqual(own["title"], "1:1 with Manager - 2026-12-01")
        self.assertEqual(self.one()["draft"], draft["meeting_id"])

    def test_finish_opens_loops_stores_recap_and_blocks_private_text(self):
        draft = self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-01")
        self.do("one-on-one-notes", id=draft["meeting_id"], notes=NOTES)
        plan = self.do("one-on-one-propose", id=draft["meeting_id"])
        self.assertEqual(len(plan["proposals"]), 7)
        self.assertEqual(len(plan["read_back"]), 5)
        self.assertNotIn("PRIVATE", plan["recap"])
        loops = [{k: p[k] for k in ("text", "kind", "owner", "private", "jira_key")}
                 for p in plan["proposals"]]
        with self.assertRaisesRegex(ValueError, "private line"):
            self.do("one-on-one-finish", id=draft["meeting_id"], loops=loops,
                    recap=plan["recap"] + "\n- PRIVATE-NOTE about the salary review")
        with self.assertRaisesRegex(ValueError, "private line"):
            self.do("one-on-one-finish", id=draft["meeting_id"], recap="secret hobby project plan",
                    loops=[{"text": "Secret hobby project plan", "kind": "topic", "private": True}])
        with self.assertRaisesRegex(ValueError, "loop kind"):
            self.do("one-on-one-finish", id=draft["meeting_id"], recap="",
                    loops=[{"text": "x", "kind": "idea"}])
        done = self.do("one-on-one-finish", id=draft["meeting_id"], loops=loops, recap=plan["recap"])
        self.assertEqual((done["state"], done["loops_opened"], done["recap"]),
                         ("done", 7, plan["recap"]))
        view = self.one()
        self.assertIsNone(view["draft"])
        self.assertEqual(len(view["loops"]), 7)
        decision = next(l for l in view["loops"] if l["kind"] == "decision")
        self.assertEqual((decision["status"], decision["closed_meeting_id"]), ("done", draft["meeting_id"]))
        self.assertEqual(view["stats"], {
            "last_date": "2026-12-01", "days_since_last": 19, "open": 6, "open_me": 2,
            "open_member": 2, "open_blockers": 1, "oldest_blocker_since": "2026-12-01",
            "max_carried": 0,
        })
        with self.assertRaisesRegex(ValueError, "finished"):
            self.do("one-on-one-notes", id=draft["meeting_id"], notes="late edit")
        copied = self.do("one-on-one-recap-copied", id=draft["meeting_id"])
        self.assertTrue(copied["recap_copied_at"])
        with self.store.connect() as conn:
            audit = [r["detail"] for r in conn.execute(
                "SELECT detail FROM audit WHERE action LIKE 'one-on-one-%'")]
            row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?",
                               (draft["meeting_id"],)).fetchone()
        self.assertEqual((row["state"], row["finalized"], row["source_kind"], row["session_type"]),
                         ("finalized", 1, "notepad", "one_on_one"))
        self.assertNotIn("timing report", json.dumps(audit))
        self.assertNotIn("PRIVATE", json.dumps(audit))

    def test_carry_mark_undo_and_finish_carries_the_rest(self):
        first = self.finished()
        draft = self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-15")
        loops = {l["text"]: l for l in self.one()["loops"]}
        report = loops["send the timing report for block A by Thursday"]
        board = loops["waiting for the board from the vendor"]
        budget = loops["revisit the training budget"]
        marked = self.do("one-on-one-mark", id=draft["meeting_id"], loop_id=report["loop_id"],
                         mark="done", note="sent on Wednesday")
        self.assertEqual((marked["status"], marked["closed_at"]), ("done", "2026-12-15"))
        self.do("one-on-one-mark", id=draft["meeting_id"], loop_id=board["loop_id"], mark="dropped")
        undone = self.do("one-on-one-mark", id=draft["meeting_id"], loop_id=board["loop_id"], mark="open")
        self.assertEqual((undone["status"], undone["closed_meeting_id"], undone["carried"]),
                         ("open", None, 1))
        self.assertEqual([e["event"] for e in undone["events"]],
                         ["opened", "dropped", "reopened", "carried"])
        still = self.do("one-on-one-mark", id=draft["meeting_id"], loop_id=budget["loop_id"],
                        mark="open", note="waiting for the new fiscal year")
        self.assertEqual(still["events"][-1]["event"], "progress")
        self.do("one-on-one-mark", id=draft["meeting_id"], loop_id=budget["loop_id"], mark="open")
        self.assertEqual(self.do("one-on-one-get", id=first["meeting_id"])["state"], "done")
        other = self.do("one-on-one-start", member_key="omar")
        with self.assertRaisesRegex(ValueError, "this member"):
            self.do("one-on-one-mark", id=other["meeting_id"], loop_id=board["loop_id"], mark="done")
        with self.assertRaisesRegex(ValueError, "mark must be"):
            self.do("one-on-one-mark", id=draft["meeting_id"], loop_id=board["loop_id"], mark="later")
        self.do("one-on-one-notes", id=draft["meeting_id"], notes="> prepare the demo slides")
        plan = self.do("one-on-one-propose", id=draft["meeting_id"])
        self.assertIn("Done since last time\n- send the timing report", plan["recap"])
        done = self.do("one-on-one-finish", id=draft["meeting_id"], recap=plan["recap"],
                       loops=[{"text": "prepare the demo slides", "kind": "action", "owner": "member"}])
        self.assertEqual((done["loops_opened"], done["loops_carried"]), (1, 3))
        view = self.one()
        carried = {l["text"]: l["carried"] for l in view["loops"] if l["status"] == "open"}
        self.assertEqual(carried["waiting for the board from the vendor"], 1)
        self.assertEqual(carried["revisit the training budget"], 1)
        self.assertEqual(carried["prepare the demo slides"], 0)
        self.assertEqual(view["stats"]["max_carried"], 1)
        self.assertEqual(view["stats"]["oldest_blocker_since"], "2026-12-01")
        with self.assertRaisesRegex(ValueError, "outside this 1:1"):
            late = self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-22")
            self.do("one-on-one-mark", id=late["meeting_id"], loop_id=report["loop_id"], mark="open")

    def test_propose_and_finish_take_discussed_lines_and_marks(self):
        self.finished()
        open_loops = {l["kind"] + ":" + str(l["owner"]): l for l in self.one()["loops"]
                      if l["status"] == "open" and not l["private"]}
        report, licence = open_loops["action:member"], open_loops["action:me"]
        draft = self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-15")
        ident = draft["meeting_id"]
        self.do("one-on-one-notes", id=ident,
                notes="status chat about the bench\n(p) worried about the salary review outcome\n"
                      "> book the lab for January")
        plan = self.do("one-on-one-propose", id=ident,
                       loops=[{"text": "book the lab for January", "kind": "action", "owner": "member"}],
                       discussed=["Bench status is fine", "The salary review outcome worries them"],
                       marks=[{"loop_id": report["loop_id"], "mark": "done"},
                              {"loop_id": licence["loop_id"], "mark": "open", "note": "half way"}])
        self.assertEqual((plan["discussed"], plan["withheld"]), (["Bench status is fine"], 1))
        self.assertIn("Discussed\n- Bench status is fine", plan["recap"])
        self.assertIn("Done since last time\n- " + report["text"], plan["recap"])
        self.assertNotIn("salary", plan["recap"])
        self.assertNotIn(licence["text"], plan["recap"])
        still = {l["loop_id"]: l for l in self.one()["loops"]}
        self.assertEqual(still[report["loop_id"]]["status"], "open")

        other = self.do("loop-add", member_key="omar", text="someone else's loop", kind="topic")
        for marks, error in (([{"loop_id": other["loop_id"], "mark": "done"}], "not found"),
                             ([{"loop_id": "loop-missing", "mark": "done"}], "not found"),
                             ([{"loop_id": report["loop_id"], "mark": "closed"}], "mark must be"),
                             ([{"loop_id": report["loop_id"], "mark": "done"}] * 2, "once"),
                             ([{"loop_id": report["loop_id"], "mark": "done", "why": "x"}], "invalid fields"),
                             ("nope", "list")):
            with self.assertRaisesRegex(ValueError, error):
                self.do("one-on-one-finish", id=ident, loops=[], recap="", marks=marks)
            with self.assertRaisesRegex(ValueError, error):
                self.do("one-on-one-propose", id=ident, marks=marks)
        self.assertEqual(self.one()["draft"], ident)

        done = self.do("one-on-one-finish", id=ident, recap=plan["recap"],
                       loops=[{"text": "book the lab for January", "kind": "action", "owner": "member"}],
                       marks=[{"loop_id": report["loop_id"], "mark": "done", "note": "delivered on time"},
                              {"loop_id": licence["loop_id"], "mark": "open", "note": "half way"}])
        self.assertEqual((done["loops_opened"], done["loops_marked"]), (1, 2))
        loops = {l["loop_id"]: l for l in self.one()["loops"]}
        closed = loops[report["loop_id"]]
        self.assertEqual((closed["status"], closed["closed_meeting_id"], closed["carried"]),
                         ("done", ident, 0))
        self.assertEqual(closed["events"][-1]["note"], "delivered on time")
        kept = loops[licence["loop_id"]]
        self.assertEqual((kept["status"], kept["carried"]), ("open", 1))
        self.assertIn(("progress", "half way"), [(e["event"], e["note"]) for e in kept["events"]])
        with self.store.connect() as conn:
            audit = json.dumps([r["detail"] for r in conn.execute(
                "SELECT detail FROM audit WHERE action='one-on-one-finish'")])
        self.assertIn('loops_marked', audit)
        self.assertNotIn("delivered", audit)
        shared = self.one("shared")
        self.assertNotIn("delivered", json.dumps(shared))

    def test_prep_ref_and_ai_context(self):
        first = self.finished()
        draft = self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-15")
        ident = draft["meeting_id"]
        self.do("one-on-one-notes", id=ident, notes="> new action from today\n(p) PRIVATE-TODAY")
        got = self.do("one-on-one-prep-ref", id=ident, prep_ref=" confluence:103@5 ")
        self.assertEqual(got["prep_ref"], "confluence:103@5")
        self.assertIsNone(self.do("one-on-one-prep-ref", id=ident, prep_ref="")["prep_ref"])
        for bad in ("x" * 201, "two\nlines", 5):
            with self.assertRaises(ValueError):
                self.do("one-on-one-prep-ref", id=ident, prep_ref=bad)
        with self.assertRaisesRegex(ValueError, "finished"):
            self.do("one-on-one-prep-ref", id=first["meeting_id"], prep_ref="x")

        ctx = self.store.one_on_one_context(meeting_id=ident)
        self.assertEqual((ctx["member_name"], ctx["lead_name"], ctx["meeting_date"]),
                         ("Dana Example", "Lee Lead", "2026-12-15"))
        self.assertEqual([l["ref"] for l in ctx["open_loops"]], ["L1", "L2", "L3", "L4", "L5", "L6"])
        self.assertEqual(sum(l["private"] for l in ctx["open_loops"]), 2)
        self.assertIn("PRIVATE-TODAY", ctx["notes"])
        self.assertEqual(ctx["notes_hash"], notes_hash(ctx["notes"]))
        self.assertEqual(ctx["last_recap"]["meeting_date"], "2026-12-01")
        self.assertEqual(ctx["taken"], [])
        prep = self.store.one_on_one_context(member_key="omar")
        self.assertEqual((prep["open_loops"], prep["last_recap"]), ([], None))
        self.assertNotIn("notes", prep)
        with self.assertRaisesRegex(ValueError, "member not found"):
            self.store.one_on_one_context(member_key="nobody")
        with self.assertRaisesRegex(ValueError, "finished"):
            self.store.one_on_one_context(meeting_id=first["meeting_id"])

    def test_reopen_refinish_does_not_duplicate_and_discard_restores(self):
        first = self.finished()
        reopened = self.do("one-on-one-reopen", id=first["meeting_id"])
        self.assertEqual(reopened["state"], "draft")
        with self.assertRaisesRegex(ValueError, "still a draft"):
            self.do("one-on-one-reopen", id=first["meeting_id"])
        plan = self.do("one-on-one-propose", id=first["meeting_id"])
        self.assertTrue(all(p["exists"] for p in plan["proposals"]))
        again = self.do("one-on-one-finish", id=first["meeting_id"], recap="short recap", loops=[
            {"text": p["text"], "kind": p["kind"], "owner": p["owner"]} for p in plan["proposals"]
        ] + [{"text": "one more thing", "kind": "topic"}])
        self.assertEqual(again["loops_opened"], 1)
        self.assertEqual(len(self.one()["loops"]), 8)
        with self.assertRaisesRegex(ValueError, "already opened loops"):
            self.do("one-on-one-reopen", id=first["meeting_id"])
            self.do("one-on-one-discard", id=first["meeting_id"])
        self.do("one-on-one-finish", id=first["meeting_id"], recap="short recap", loops=[])
        draft = self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-15")
        with self.assertRaisesRegex(ValueError, "open draft"):
            self.do("one-on-one-reopen", id=first["meeting_id"])
        loop = next(l for l in self.one()["loops"] if l["kind"] == "blocker")
        self.do("one-on-one-mark", id=draft["meeting_id"], loop_id=loop["loop_id"], mark="done")
        gone = self.do("one-on-one-discard", id=draft["meeting_id"])
        self.assertEqual(gone["loops_reopened"], 1)
        view = self.one()
        self.assertIsNone(view["draft"])
        self.assertEqual(len(view["meetings"]), 1)
        self.assertEqual(next(l for l in view["loops"] if l["kind"] == "blocker")["status"], "open")
        with self.assertRaisesRegex(ValueError, "not found"):
            self.do("one-on-one-get", id=draft["meeting_id"])

    def test_loop_add_and_set_are_revision_guarded(self):
        loop = self.do("loop-add", member_key="dana", text="order the debug probe", kind="action",
                       owner="me", due="2027-01-10", jira_key="DEMO-7", note="from a corridor chat")
        self.assertEqual((loop["status"], loop["owner"], loop["due"], loop["jira_key"]),
                         ("open", "me", "2027-01-10", "DEMO-7"))
        with self.assertRaisesRegex(ValueError, "revision"):
            self.do("loop-set", id=loop["loop_id"], revision="stale", text="x")
        with self.assertRaisesRegex(ValueError, "nothing to change"):
            self.do("loop-set", id=loop["loop_id"], revision=loop["revision"])
        edited = self.do("loop-set", id=loop["loop_id"], revision=loop["revision"],
                         text="order two debug probes", owner="member", private=True, due="")
        self.assertEqual((edited["text"], edited["owner"], edited["private"], edited["due"]),
                         ("order two debug probes", "member", True, None))
        self.assertEqual(edited["events"][-1], {
            "meeting_id": None, "event": "edited", "note": "due, owner, private, text",
            "at": edited["events"][-1]["at"],
        })
        closed = self.do("loop-set", id=loop["loop_id"], revision=edited["revision"], status="done",
                         note="arrived")
        self.assertEqual((closed["status"], closed["events"][-1]["note"]), ("done", "arrived"))
        flipped = self.do("loop-set", id=loop["loop_id"], revision=closed["revision"], status="dropped")
        self.assertEqual([e["event"] for e in flipped["events"][-2:]], ["reopened", "dropped"])
        back = self.do("loop-set", id=loop["loop_id"], revision=flipped["revision"], status="open")
        self.assertEqual((back["status"], back["closed_at"]), ("open", None))
        decided = self.do("loop-add", member_key="dana", text="use the shared lab", kind="decision")
        self.assertEqual(decided["status"], "done")
        for bad in ({"kind": "idea"}, {"owner": "them"}, {"jira_key": "not a key"}, {"due": "soon"},
                    {"private": "yes"}, {"text": "x" * 501}, {"text": " "}):
            with self.assertRaises(ValueError, msg=bad):
                self.do("loop-add", **{"member_key": "dana", "text": "t", "kind": "action", **bad})
        with self.assertRaisesRegex(ValueError, "unsupported"):
            self.store.portal_mutate("loop-explode", {})

    def test_shared_audience_sees_recaps_and_public_loops_only(self):
        first = self.finished()
        self.do("one-on-one-start", member_key="dana", meeting_date="2026-12-15")
        loop = next(l for l in self.one()["loops"] if l["kind"] == "blocker")
        self.do("loop-set", id=loop["loop_id"], revision=loop["revision"], note="PRIVATE-PROGRESS")
        private = self.store.portal_payload("private", "2026-12-20")
        shared = self.store.portal_payload("shared", "2026-12-20")
        view = shared["one_on_one"]["members"]["dana"]
        self.assertEqual(len(view["loops"]), 5)
        self.assertEqual([m["meeting_id"] for m in view["meetings"]], [first["meeting_id"]])
        self.assertEqual(sorted(view["meetings"][0]),
                         ["legacy", "meeting_date", "meeting_id", "member_key", "recap", "state"])
        self.assertIsNone(view["draft"])
        self.assertEqual(view["stats"]["open"], 4)
        encoded = json.dumps(shared)
        for secret in ("PRIVATE", "salary", "hiking", '"notes"', '"revision"', "notes_hash"):
            self.assertNotIn(secret, encoded)
        self.assertEqual(len(private["one_on_one"]["members"]["dana"]["loops"]), 7)
        self.assertNotIn("hiking", json.dumps(private["one_on_one"]))
        self.assertEqual(private["meetings"], [])
        self.assertEqual(shared["one_on_one"]["markers"][0]["marker"], ">")

    def test_old_log_meetings_are_history_and_not_editable_as_notepads(self):
        old = self.do("meeting-create", member_key="dana", meeting_date="2026-11-01", entries=[
            {"tag": "decision", "fields": {"decision": "Old decision"}, "visibility": "shared"},
        ])
        private = self.store.portal_payload("private", "2026-12-20")
        self.assertEqual([m["meeting_id"] for m in private["meetings"]], [old["meeting_id"]])
        self.assertNotIn("notes_raw", private["meetings"][0])
        listed = private["one_on_one"]["members"]["dana"]["meetings"][0]
        self.assertEqual((listed["legacy"], listed["state"], listed["has_notes"]), (True, "done", False))
        self.assertIsNone(private["one_on_one"]["members"]["dana"]["draft"])
        self.assertEqual(self.one("shared")["meetings"], [])
        self.assertEqual(self.do("one-on-one-get", id=old["meeting_id"])["notes"], "")
        for action, extra in (("one-on-one-notes", {"notes": "x"}), ("one-on-one-reopen", {}),
                              ("one-on-one-discard", {}), ("one-on-one-propose", {})):
            with self.assertRaisesRegex(ValueError, "old form"):
                self.do(action, id=old["meeting_id"], **extra)
        saved = self.do("meeting-save", id=old["meeting_id"], revision=old["revision"],
                        meeting_date="2026-11-02", title="", entries=[])
        self.assertEqual(saved["meeting_date"], "2026-11-02")

    def test_schema_11_upgrades_to_12_without_touching_rows(self):
        old = self.do("meeting-create", member_key="dana", meeting_date="2026-11-01", entries=[
            {"tag": "notes", "body": "Kept"},
        ])
        with self.store.connect() as conn:
            for column in ("notes_raw", "recap_copied_at", "prep_ref"):
                conn.execute(f"ALTER TABLE meetings DROP COLUMN {column}")
            conn.execute("DROP TABLE loop_events")
            conn.execute("DROP TABLE loops")
            conn.execute("UPDATE meta SET value='11' WHERE key='team_schema_version'")
        with self.store.connect() as conn:
            version = conn.execute("SELECT value FROM meta WHERE key='team_schema_version'").fetchone()[0]
            columns = {r[1] for r in conn.execute("PRAGMA table_info(meetings)")}
            row = conn.execute("SELECT * FROM meetings").fetchone()
            loops = conn.execute("SELECT COUNT(*) FROM loops").fetchone()[0]
        self.assertEqual(version, "12")
        self.assertTrue({"notes_raw", "recap_copied_at", "prep_ref"} <= columns)
        self.assertEqual((row["meeting_id"], row["notes_raw"], loops), (old["meeting_id"], None, 0))
        self.assertEqual(self.do("one-on-one-start", member_key="dana")["state"], "draft")


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = TeamStore(Path(self.tmp.name) / "team.db")
        self.store.init_db()
        for key, name, role in (("lead", "Lee Lead", "lead"), ("dana", "Dana Example", "member")):
            self.store.portal_mutate("member-add", {
                "member_key": key, "display_name": name, "roster_role": role,
            })
        do = lambda action, **data: self.store.portal_mutate(action, data)["entity"]
        self.first = do("meeting-create", member_key="dana", meeting_date="2026-10-01", entries=[
            {"tag": "action", "fields": {"title": "Member action", "owner": "member",
                                         "jira_key": "DEMO-3", "target_date": "2026-10-20"},
             "visibility": "shared"},
            {"tag": "action", "fields": {"title": "Lead action", "owner": "me"}, "visibility": "shared"},
            {"tag": "decision", "fields": {"decision": "Agreed decision", "rationale": "Because"},
             "visibility": "shared"},
            {"tag": "discussion", "fields": {"topic": "Open topic"}, "visibility": "shared",
             "tracking_status": "open"},
            {"tag": "discussion", "fields": {"topic": "Plain topic"}, "visibility": "private"},
            {"tag": "roadblock", "fields": {"blocker": "Stuck on a tool", "impact": "Two days lost"},
             "visibility": "shared"},
            {"tag": "personal", "body": "PRIVATE-PERSONAL family matter"},
            {"tag": "decision", "fields": {"decision": "Long " + "word " * 120}, "visibility": "shared"},
        ])
        self.done = do("assignment-create", member_key="dana", title="Finished simple task",
                       kind="simple-task", status="done", jira_key="DEMO-9", visibility="shared")
        self.todo = do("assignment-create", member_key="lead", title="Assigned simple task",
                       kind="simple-task", status="assigned", target_date="2026-11-30")
        # Rows backfilled by schema 11 carry no status; the form writes "open".
        with self.store.connect() as conn:
            conn.execute("UPDATE tracked_items SET status='unspecified' WHERE body='Plain topic'")
            # Imported archive decisions are longer than the form allows.
            conn.execute("UPDATE tracked_items SET body=? WHERE body LIKE 'Long %'",
                         ("Long " + ("word " * 120).strip(),))

    def tearDown(self):
        self.tmp.cleanup()

    def legacy_dump(self):
        with self.store.connect() as conn:
            return {t: [tuple(r) for r in conn.execute(f"SELECT * FROM {t} ORDER BY 1")]
                    for t in ("tracked_items", "item_updates", "assignments", "assignment_updates",
                              "meeting_entries", "roadblocks", "meeting_revisions")}

    def test_preview_writes_nothing_and_apply_starts_clean(self):
        before = self.legacy_dump()
        preview = self.store.loops_migrate()
        self.assertFalse(preview["applied"])
        with self.store.connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM loops").fetchone()[0], 0)
            self.assertIsNone(conn.execute("SELECT notes_raw FROM meetings").fetchone()[0])
        applied = self.store.loops_migrate(apply=True)
        for key in ("loops", "open_loops", "by_kind", "by_status", "by_member", "private_loops",
                    "events", "skipped", "notes_filled", "meetings", "source"):
            self.assertEqual(applied[key], preview[key], key)
        self.assertEqual(applied["open_loops"], 0)
        self.assertEqual(applied["loops"], 9)
        self.assertEqual(applied["by_kind"], {"action": 4, "decision": 2, "topic": 2, "blocker": 1})
        self.assertEqual(applied["skipped"], {"personal (kept as a private note line)": 1})
        self.assertEqual(self.legacy_dump(), before)
        with self.assertRaisesRegex(ValueError, "already migrated"):
            self.store.loops_migrate(apply=True)
        self.assertEqual(self.store.loops_migrate(), {"applied": False, "already_migrated": 9})

    def test_migrated_loops_keep_owner_status_links_and_privacy(self):
        self.store.loops_migrate(apply=True)
        payload = self.store.portal_payload("private", "2026-12-20")["one_on_one"]["members"]
        loops = {l["text"]: l for key in payload for l in payload[key]["loops"]}
        self.assertEqual(set(l["status"] for l in loops.values()), {"done", "dropped"})
        member = loops["Member action"]
        self.assertEqual((member["kind"], member["owner"], member["status"], member["jira_key"],
                          member["due"], member["opened_meeting_id"], member["opened_at"], member["legacy"]),
                         ("action", "member", "dropped", "DEMO-3", "2026-10-20",
                          self.first["meeting_id"], "2026-10-01", True))
        self.assertEqual(member["events"][-1]["note"], "closed at migration, was todo")
        self.assertIn("priority=medium", member["events"][0]["note"])
        self.assertEqual(loops["Lead action"]["owner"], "me")
        self.assertEqual(loops["Lead action"]["member_key"], "dana")
        decision = loops["Agreed decision"]
        self.assertEqual((decision["status"], decision["closed_meeting_id"], decision["closed_at"]),
                         ("done", self.first["meeting_id"], "2026-10-01"))
        self.assertEqual((loops["Open topic"]["status"], loops["Open topic"]["events"][-1]["note"]),
                         ("dropped", "closed at migration, was open"))
        self.assertEqual((loops["Plain topic"]["status"], loops["Plain topic"]["private"]), ("done", True))
        self.assertEqual((loops["Stuck on a tool"]["kind"], loops["Stuck on a tool"]["status"]),
                         ("blocker", "dropped"))
        self.assertEqual((loops["Finished simple task"]["status"], loops["Finished simple task"]["jira_key"],
                          loops["Finished simple task"]["private"]), ("done", "DEMO-9", False))
        assigned = loops["Assigned simple task"]
        self.assertEqual((assigned["status"], assigned["owner"], assigned["member_key"], assigned["due"],
                          assigned["private"]), ("dropped", "me", "lead", "2026-11-30", True))
        self.assertEqual(assigned["events"][-1]["note"], "closed at migration, was assigned")
        self.assertNotIn("PRIVATE-PERSONAL", json.dumps(loops))
        cut = next(l for l in loops.values() if l["text"].startswith("Long "))
        self.assertEqual((len(cut["text"]), cut["text"][-1]), (500, "…"))
        self.assertEqual(cut["events"][1]["note"], "Long " + ("word " * 120).strip())
        notes = self.store.portal_mutate("one-on-one-get", {"id": self.first["meeting_id"]})["entity"]["notes"]
        for line in ("> Member action", "* Lead action", "= Agreed decision", "! Stuck on a tool",
                     "(p) PRIVATE-PERSONAL family matter", "(p) Plain topic", "Open topic"):
            self.assertIn(line, notes.splitlines())
        self.assertIn("    impact: Two days lost", notes.splitlines())
        shared = json.dumps(self.store.portal_payload("shared", "2026-12-20")["one_on_one"])
        for secret in ("PRIVATE", "Plain topic", "Assigned simple task", "closed at migration", "Two days"):
            self.assertNotIn(secret, shared)
        self.assertIn("Member action", shared)
        stats = payload["dana"]["stats"]
        self.assertEqual((stats["open"], stats["last_date"]), (0, "2026-10-01"))

    def test_new_notepad_work_survives_and_is_not_migrated(self):
        draft = self.store.portal_mutate("one-on-one-start", {"member_key": "dana"})["entity"]
        self.store.portal_mutate("one-on-one-notes", {"id": draft["meeting_id"], "notes": "> keep me"})
        self.store.portal_mutate("loop-add", {"member_key": "dana", "text": "manual loop", "kind": "topic"})
        applied = self.store.loops_migrate(apply=True)
        self.assertEqual((applied["loops"], applied["notes_filled"]), (9, 1))
        kept = self.store.portal_mutate("one-on-one-get", {"id": draft["meeting_id"]})["entity"]
        self.assertEqual((kept["notes"], kept["state"]), ("> keep me", "draft"))
        view = self.store.portal_payload("private")["one_on_one"]["members"]["dana"]
        self.assertEqual([l["text"] for l in view["loops"] if l["status"] == "open"], ["manual loop"])


if __name__ == "__main__":
    unittest.main()
