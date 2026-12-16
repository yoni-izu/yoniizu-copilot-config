import datetime as dt
import tempfile
import unittest
from pathlib import Path

import review_learn


REPO = "Org/ip.x.sw.fw"
TODAY = dt.date(2026, 12, 16)
SINCE = dt.date(2026, 12, 1)


def pr(number, state="MERGED", threads=1):
    return {"number": number, "state": state, "updatedAt": f"2026-12-{number:02d}T00:00:00Z",
            "author": {"login": "author"}, "reviewThreads": {"totalCount": threads}}


def thread(thread_id, opener="alice", resolved=True, outdated=True):
    return {"id": thread_id, "path": "drivers/x.c", "line": 5, "resolved": resolved, "outdated": outdated,
            "resolved_by": "author",
            "comments": [{"author": opener, "created_at": "2026-12-02T00:00:00Z", "body": "check the mask"},
                         {"author": "author", "created_at": "2026-12-03T00:00:00Z", "body": "done"}]}


def checked(*threads):
    return {"threads_checked": True, "classification": "software", "reason": "complete changed-file metadata",
            "head": "a" * 40, "threads": list(threads)}


def unchecked(kind, reason):
    return {"threads_checked": False, "classification": kind, "reason": reason, "head": None, "threads": []}


class LearnCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = review_learn.open_db(Path(self.tmp.name) / "learn.db")
        self.addCleanup(self.db.close)
        self.nodes = []
        self.results = {}
        self.fetched = []

    def graphql(self, query, q, after=None):
        return {"search": {"issueCount": len(self.nodes), "pageInfo": {"hasNextPage": False, "endCursor": None},
                           "nodes": self.nodes}}

    def fetch(self, owner, repo, number):
        self.fetched.append(number)
        return self.results[number]

    def run_harvest(self, **kwargs):
        return review_learn.harvest(self.db, [REPO], SINCE, TODAY, "me", graphql=self.graphql, fetch=self.fetch,
                                    budget=lambda: None, log=lambda text: None, **kwargs)

    def threads(self):
        return {row["id"]: dict(row) for row in self.db.execute("SELECT * FROM threads")}


class HarvestTests(LearnCase):
    def test_only_finished_pull_requests_with_threads_are_read(self):
        self.nodes = [pr(1), pr(2, state="OPEN"), pr(3, threads=0), pr(4, state="CLOSED")]
        self.results = {1: checked(thread("T1")), 4: checked(thread("T4", resolved=False, outdated=False))}
        self.assertEqual(self.run_harvest(), {"harvested": 2, "skipped": 0, "retry": 0})
        self.assertEqual(sorted(self.fetched), [1, 4])
        self.assertEqual({k: v["outcome"] for k, v in self.threads().items()}, {"T1": "changed", "T4": "abandoned"})

    def test_open_pull_request_is_read_once_it_merges_and_nothing_is_read_twice(self):
        self.nodes = [pr(1), pr(2, state="OPEN")]
        self.results = {1: checked(thread("T1")), 2: checked(thread("T2"))}
        self.run_harvest()
        self.nodes = [pr(1), pr(2)]
        self.assertEqual(self.run_harvest(), {"harvested": 1, "skipped": 0, "retry": 0})
        self.assertEqual(self.fetched, [1, 2])
        self.assertEqual(len(self.threads()), 2)

    def test_rtl_or_renamed_pull_request_is_recorded_as_skipped_and_never_retried(self):
        self.nodes = [pr(1), pr(2)]
        self.results = {1: unchecked("rtl", "HDL or RTL path in changed-file metadata"),
                        2: unchecked("unknown", "source path or type of changed/renamed/copied file is unavailable")}
        self.assertEqual(self.run_harvest(), {"harvested": 0, "skipped": 2, "retry": 0})
        self.assertEqual(self.run_harvest(), {"harvested": 0, "skipped": 0, "retry": 0})
        self.assertEqual(self.threads(), {})
        self.assertIn("HDL or RTL path", review_learn.stats(self.db))

    def test_transient_failure_is_retried_then_given_up(self):
        self.nodes = [pr(1)]
        self.results = {1: unchecked("unknown", "GitHub metadata request failed")}
        for expected in ("retry", "retry", "skipped"):
            counts = self.run_harvest()
            self.assertEqual(counts[expected], 1)
        self.assertEqual(self.run_harvest(), {"harvested": 0, "skipped": 0, "retry": 0})
        self.assertEqual(len(self.fetched), review_learn.MAX_ATTEMPTS)

    def test_threads_are_tagged_by_who_opened_them(self):
        self.nodes = [pr(1)]
        self.results = {1: checked(thread("T1"), thread("T2", opener="me"),
                                   thread("T3", opener="copilot-pull-request-reviewer"), thread("T4", opener=None))}
        self.run_harvest()
        self.assertEqual({k: v["kind"] for k, v in self.threads().items()},
                         {"T1": "colleague", "T2": "self", "T3": "bot", "T4": "bot"})

    def test_limit_bounds_one_run_and_the_rest_stays_pending(self):
        self.nodes = [pr(1), pr(2), pr(3)]
        self.results = {n: checked(thread(f"T{n}")) for n in (1, 2, 3)}
        self.assertEqual(self.run_harvest(limit=2)["harvested"], 2)
        self.assertEqual(self.fetched, [3, 2])
        self.assertEqual(len(review_learn.pending(self.db)), 1)


CORE = "---\ntopic: core\ntitle: Philosophy\nprefix: PH\n---\n## Philosophy\n\n### [PH-001] Correctness first\nStyle second.\n"
HW_TOPIC = """---
topic: hardware-registers
title: Hardware
prefix: HW
---
## Lessons

### [HW-001] Read a control register back after writing it
A write to `CTRL_REG` that gates bring-up must be verified by a readback before the sequence continues.
"""
RR_TOPIC = "---\ntopic: re-review\ntitle: Re-review\nprefix: RR\nwhen: re-review\n---\n## Lessons\n\n### [RR-001] Diff old against new\nAlways.\n"
MASK = {"title": "Mask a field before shifting it into a register",
        "body": "A value wider than the field corrupts its neighbours; check every `FIELD_PREP` use against the layout.",
        "topic": "hardware-registers"}


class DistillCase(LearnCase):
    def setUp(self):
        super().setUp()
        self.root = Path(self.tmp.name) / "kb"
        (self.root / "topics").mkdir(parents=True)
        (self.root / "core.md").write_text(CORE, encoding="utf-8")
        (self.root / "topics" / "hardware-registers.md").write_text(HW_TOPIC, encoding="utf-8")
        (self.root / "topics" / "re-review.md").write_text(RR_TOPIC, encoding="utf-8")
        self.prompts = []
        self.reply = {"tools_available": [], "lessons": []}

    def add_thread(self, thread_id, opener="alice", number=1, repo=REPO, outcome="changed",
                   opened="2026-12-10T00:00:00Z", path="drivers/x.c", line=100):
        self.db.execute("INSERT OR IGNORE INTO prs (repo, number, state, updated_at, author, thread_count) "
                        "VALUES (?, ?, 'MERGED', ?, 'author', 1)", (repo, number, opened))
        comments = [{"author": opener, "created_at": opened, "body": "mask the value first"},
                    {"author": "author", "created_at": opened, "body": "done"}]
        self.db.execute("INSERT INTO threads (id, repo, number, path, line, kind, opener, opened_at, outcome, comments) "
                        "VALUES (?, ?, ?, ?, ?, 'colleague', ?, ?, ?, ?)",
                        (thread_id, repo, number, path, line, opener, opened, outcome, review_learn.json.dumps(comments)))
        self.db.commit()

    def run_model(self, prompt, credits):
        self.prompts.append(prompt)
        return review_learn.json.dumps(self.reply), 1.0

    def distill(self, **kwargs):
        return review_learn.distill(self.db, self.root, TODAY, run=self.run_model, log=lambda text: None, **kwargs)

    def precedents(self):
        return {item["title"]: item for item in review_learn.precedent_rows(self.db)}

    def team_text(self):
        path = self.root / "team" / "hardware-registers.md"
        return path.read_text(encoding="utf-8") if path.exists() else ""


class DistillTests(DistillCase):
    def test_lesson_becomes_a_precedent_with_its_evidence_and_threads_are_not_resent(self):
        self.add_thread("A", opener="alice", number=1)
        self.add_thread("B", opener="bob", number=2)
        self.reply["lessons"] = [dict(MASK, threads=["t1", "t2"])]
        counts = self.distill()
        self.assertEqual((counts["batches"], counts["threads"], counts["lessons"], counts["rendered"]), (1, 2, 1, 1))
        item = self.precedents()[MASK["title"]]
        self.assertEqual((item["reviewers"], item["prs"], item["changed"]), (2, 2, 2))
        self.assertEqual(self.distill()["batches"], 0)
        self.assertEqual(len(self.prompts), 1)

    def test_model_sees_roles_and_no_logins(self):
        self.add_thread("A", opener="alice")
        self.distill()
        self.assertNotIn("alice", self.prompts[0])
        self.assertIn('"role": "reviewer"', self.prompts[0])
        self.assertIn('"role": "author"', self.prompts[0])
        self.assertNotIn("re-review", self.prompts[0].split("Topics:")[1].split("Threads:")[0])

    def test_reply_from_a_run_with_tools_is_refused_and_threads_stay_queued(self):
        self.add_thread("A")
        for reply in ({"tools_available": ["bash"], "lessons": [dict(MASK, threads=["t1"])]},
                      {"lessons": [dict(MASK, threads=["t1"])]}):
            self.reply = reply
            counts = self.distill()
            self.assertEqual((counts["batches"], counts["failed"]), (0, 1))
        self.assertEqual(self.precedents(), {})
        self.assertEqual(len(review_learn.distill_queue(self.db, TODAY)), 1)

    def test_unsafe_or_misfiled_lessons_are_dropped(self):
        self.add_thread("A")
        bad = [dict(MASK, title="Avoid always_ff @(posedge clk) begin without reset"),
               dict(MASK, body="Seen in PR 412 by the reviewer."),
               dict(MASK, topic="re-review"), dict(MASK, topic="no-such-topic"), dict(MASK, threads=["t9"])]
        self.reply["lessons"] = [dict(threads=["t1"]) | lesson for lesson in bad]
        self.assertEqual(self.distill()["lessons"], 0)
        self.assertEqual(self.precedents(), {})

    def test_restated_lesson_adds_evidence_instead_of_a_second_precedent(self):
        self.add_thread("A", opener="alice", number=1)
        self.reply["lessons"] = [dict(MASK, threads=["t1"])]
        self.distill()
        self.add_thread("B", opener="bob", number=2)
        self.reply["lessons"] = [dict(MASK, title="Mask a field before shifting it into the register", threads=["t1"])]
        self.distill()
        self.assertEqual(len(self.precedents()), 1)
        self.assertEqual(self.precedents()[MASK["title"]]["reviewers"], 2)

    def test_lesson_restating_my_own_entry_is_kept_out_of_the_kb(self):
        self.add_thread("A", opener="alice", number=1)
        self.add_thread("B", opener="bob", number=2)
        self.reply["lessons"] = [{"title": "Read a control register back after writing it",
                                  "body": "A write to `CTRL_REG` that gates bring-up must be verified by a readback.",
                                  "topic": "hardware-registers", "threads": ["t1", "t2"]}]
        self.assertEqual(self.distill()["rendered"], 0)
        self.assertEqual(next(iter(self.precedents().values()))["duplicate_of"], "HW-001")

    def test_old_threads_are_distilled_only_on_pull_requests_i_drafted(self):
        self.add_thread("OLD", opened="2026-07-01T00:00:00Z", number=1)
        self.add_thread("OLDMINE", opened="2026-07-01T00:00:00Z", number=2)
        self.add_thread("NEW", opened="2026-12-10T00:00:00Z", number=3)
        self.db.execute("INSERT INTO calibration VALUES ('OLDMINE', 'none', 'after')")
        self.assertEqual([row["id"] for row in review_learn.distill_queue(self.db, TODAY)], ["OLDMINE", "NEW"])


class PrecedentTests(DistillCase):
    def seed(self, reviewers=("alice", "bob")):
        for index, opener in enumerate(reviewers, 1):
            self.add_thread(f"T{index}", opener=opener, number=index)
        self.reply["lessons"] = [dict(MASK, threads=[f"t{i}" for i in range(1, len(reviewers) + 1)])]
        return self.distill()

    def test_one_reviewer_is_not_enough_unless_pinned_or_a_miss(self):
        self.assertEqual(self.seed(reviewers=("alice",))["rendered"], 0)
        self.assertIn("below the evidence threshold", review_learn.list_precedents(self.db, everything=True))
        review_learn.set_status(self.db, ["1"], "pinned")
        self.assertEqual(review_learn.render(self.db, self.root), 1)
        review_learn.set_status(self.db, ["1"], "active")
        self.db.execute("INSERT INTO calibration VALUES ('T1', 'none', 'after')")
        self.assertEqual(review_learn.render(self.db, self.root), 1)
        self.assertIn("miss=1", self.team_text())

    def test_rendered_file_is_a_valid_kb_topic_scoped_to_its_repos(self):
        self.seed()
        self.assertIn("### [THW-001] Mask a field before shifting it into a register", self.team_text())
        self.assertIn("repos=ip.x.sw.fw; evidence=2r/2p; changed=2; miss=0; last=2026-12", self.team_text())
        self.assertNotIn("alice", self.team_text())
        topics = review_learn.kb.load(self.root)
        self.assertEqual(review_learn.kb.lint(topics)[0], [])
        here = review_learn.kb.brief(topics, ["drivers/x.c"], {"drafting"}, "", repos=["Org/ip.x.sw.fw"])
        there = review_learn.kb.brief(topics, ["drivers/x.c"], {"drafting"}, "", repos=["Org/ip.other.sw.fw"])
        self.assertIn("- [THW-001] Mask a field", here.split("## Team precedents")[1])
        self.assertNotIn("THW-001", there)

    def test_rejection_is_remembered_when_the_lesson_comes_back(self):
        self.seed()
        review_learn.set_status(self.db, ["THW-001"], "rejected")
        self.assertEqual(review_learn.render(self.db, self.root), 0)
        self.add_thread("T3", opener="carol", number=3)
        self.reply["lessons"] = [dict(MASK, threads=["t1"])]
        self.assertEqual(self.distill()["rendered"], 0)
        self.assertEqual(len(self.precedents()), 1)
        self.assertEqual(self.team_text(), "")


class CalibrateTests(DistillCase):
    def draft(self, name, text):
        folder = Path(self.tmp.name) / "drafts"
        folder.mkdir(exist_ok=True)
        (folder / name).write_text(text, encoding="utf-8")
        return folder

    def test_colleague_findings_are_scored_against_my_drafts(self):
        folder = self.draft("T-1-topic-20261205-1000.md", "\n".join([
            "## ip.x.sw.fw#1 — title", "- PR: https://github.com/Org/ip.x.sw.fw/pull/1",
            "### Findings", "#### [BLOCKER] `drivers/x.c:105`", "#### [NIT] drivers/y.c", "#### [QUESTION] scope",
            "### Dropped / considered", "- drivers/z.c:1 not a finding"]))
        self.draft("pr-2-ip.x.sw.fw-20261205-1000.md", "### [SUGGESTION] drivers/x.c:10\n")
        self.add_thread("LINE", path="drivers/x.c", line=100, opened="2026-12-08T00:00:00Z")
        self.add_thread("FILE", path="drivers/y.c", line=700, opened="2026-12-08T00:00:00Z")
        self.add_thread("MISS", path="drivers/z.c", line=1, opened="2026-12-08T00:00:00Z")
        self.add_thread("EARLY", path="drivers/z.c", line=1, opened="2026-12-01T00:00:00Z")
        self.add_thread("LEGACY", path="drivers/x.c", line=400, number=2, opened="2026-12-08T00:00:00Z")
        self.add_thread("NODRAFT", number=3)
        self.add_thread("ANSWERED", outcome="answered", opened="2026-12-08T00:00:00Z")
        result = review_learn.calibrate(self.db, folder, [REPO])
        rows = {row["thread_id"]: (row["coverage"], row["timing"]) for row in self.db.execute("SELECT * FROM calibration")}
        self.assertEqual(rows, {"LINE": ("line", "after"), "FILE": ("file", "after"), "MISS": ("none", "after"),
                                "EARLY": ("none", "before"), "LEGACY": ("file", "after")})
        self.assertEqual(result["drafted_prs"], 2)
        self.assertEqual(result["after"], {"threads": 4, "line": 1, "file": 2, "none": 1, "recall": 0.75})
        self.assertIn("recall on accepted colleague findings opened after my first draft (true misses): 75% of 4",
                      review_learn.stats(self.db))


class EventTests(unittest.TestCase):
    def test_last_assistant_message_and_usage_are_taken_from_the_event_stream(self):
        stream = "\n".join([
            '{"type": "session.start", "data": {}}', "not json",
            '{"type": "assistant.message", "data": {"content": "first"}}',
            '{"type": "assistant.message", "data": {"content": "{\\"lessons\\": []}"}}',
            '{"type": "session.usage_checkpoint", "data": {"totalPremiumRequests": 2}}'])
        self.assertEqual(review_learn.parse_events(stream), ('{"lessons": []}', 2.0))

    def test_stream_without_a_reply_is_an_error(self):
        with self.assertRaises(review_learn.LearnError):
            review_learn.parse_events('{"type": "session.start", "data": {}}')


class OutcomeTests(unittest.TestCase):
    def test_outcome_labels(self):
        cases = {(True, True, True): "changed", (True, True, False): "answered",
                 (True, False, True): "outdated-open", (True, False, False): "open-at-merge",
                 (False, True, True): "abandoned"}
        for args, expected in cases.items():
            self.assertEqual(review_learn.outcome(*args), expected)


class SearchTests(unittest.TestCase):
    def test_window_past_the_search_cap_is_halved_until_it_fits(self):
        asked = []

        def graphql(query, q, after=None):
            window = q.split("updated:")[1]
            asked.append(window)
            start, end = (dt.date.fromisoformat(part) for part in window.split(".."))
            count = 1500 if (end - start).days > 7 else 2
            return {"search": {"issueCount": count, "pageInfo": {"hasNextPage": False, "endCursor": None},
                               "nodes": [pr(start.day)] if count == 2 else []}}

        nodes = review_learn.search_window(REPO, SINCE, TODAY, graphql)
        self.assertEqual(asked, ["2026-12-01..2026-12-16", "2026-12-01..2026-12-08", "2026-12-09..2026-12-16"])
        self.assertEqual([node["number"] for node in nodes], [1, 9])

    def test_pages_are_followed(self):
        pages = {None: (True, "c1", [pr(1)]), "c1": (False, None, [pr(2)])}

        def graphql(query, q, after=None):
            more, cursor, nodes = pages[after]
            return {"search": {"issueCount": 2, "pageInfo": {"hasNextPage": more, "endCursor": cursor}, "nodes": nodes}}

        self.assertEqual([n["number"] for n in review_learn.search_window(REPO, SINCE, TODAY, graphql)], [1, 2])


class BudgetTests(unittest.TestCase):
    def test_waits_for_the_reset_only_below_the_reserve(self):
        slept = []

        def run_with(remaining):
            class Result:
                stdout = f"{remaining} 1060\n"
            return lambda *args, **kwargs: Result()

        review_learn.wait_for_budget(1000, run=run_with(4000), sleep=slept.append, now=lambda: 1000)
        self.assertEqual(slept, [])
        review_learn.wait_for_budget(1000, run=run_with(200), sleep=slept.append, now=lambda: 1000)
        self.assertEqual(slept, [65])


if __name__ == "__main__":
    unittest.main()
