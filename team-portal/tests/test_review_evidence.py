"""What a Claude review run did and used, read from its transcript.

The transcripts here are written by the tests into a temp Claude projects
directory; no real run, session or ai-run directory is read.
"""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import review_evidence  # noqa: E402

SESSION = "0123abcd-0000-4000-8000-0123456789ab"
MODEL = "claude-opus-5-5"


def said(ident, *calls, model=MODEL, **usage):
    """One assistant row: the API message ``ident`` with its tool calls and usage so far."""
    return {"type": "assistant", "message": {
        "id": ident, "model": model, "usage": usage,
        "content": [{"type": "tool_use", "id": f"{ident}-{n}", "name": name, "input": args}
                    for n, (name, args) in enumerate(calls)]}}


def bash(command):
    return "Bash", {"command": command}


class Base(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.projects = self.root / "projects"
        self.run = self.root / "ai-run" / "hsi-review-T-1_x"
        self.run.mkdir(parents=True)
        (self.run / "meta.env").write_text(f"name=hsi-review-T-1_x\nsession_id={SESSION}\n")
        patch.object(review_evidence, "CLAUDE_PROJECTS", self.projects).start()
        self.addCleanup(patch.stopall)

    def transcript(self, *rows, agent=""):
        home = self.projects / "-ws-review-01"
        path = home / SESSION / "subagents" / f"agent-{agent}.jsonl" if agent \
            else home / f"{SESSION}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as handle:
            for row in rows:
                handle.write((row if isinstance(row, str) else json.dumps(row)) + "\n")

    def consulted(self, *calls):
        self.transcript(said(f"msg_{id(calls)}", *calls))
        return review_evidence.read(self.run)["consulted"]


class TokenTests(Base):
    def test_tokens_add_up_once_per_message_over_the_run_and_its_subagents(self):
        self.transcript(
            {"type": "user", "message": {"role": "user", "content": "PROMPT"}},
            # One API message is written on several lines, the usage growing.
            said("msg_1", input_tokens=10, output_tokens=1, cache_read_input_tokens=100),
            said("msg_1", input_tokens=10, output_tokens=7, cache_read_input_tokens=100),
            said("msg_2", input_tokens=5, output_tokens=20, cache_creation_input_tokens=300),
            '{"type": "assistant", "message": {"id": "msg_3", "usage": {"input_tok')
        self.transcript(said("msg_9", model="claude-haiku-5-5", input_tokens=1000,
                             output_tokens=50), agent="a1")
        out = review_evidence.read(self.run)
        self.assertEqual(out["tokens"], {"input": 1015, "output": 77, "cache_read": 100,
                                         "cache_write": 300, "total": 1492})
        self.assertEqual((out["session"], out["found"], out["model"]), (SESSION, True, MODEL))

    def test_odd_usage_values_and_synthetic_messages_do_not_count(self):
        self.transcript(said("msg_1", input_tokens="12", output_tokens=True),
                        said("msg_2", model="<synthetic>", input_tokens=4),
                        {"type": "assistant", "message": "interrupted"},
                        {"type": "assistant", "message": {"usage": {"input_tokens": 9}}},
                        [1, 2])
        out = review_evidence.read(self.run)
        self.assertEqual((out["tokens"]["total"], out["model"]), (4, MODEL))

    def test_a_run_without_a_transcript_is_reported_as_not_found(self):
        blank = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "total": 0}
        self.assertEqual(review_evidence.read(self.run),
                         {"session": SESSION, "found": False, "tokens": blank, "model": "",
                          "consulted": {}})
        for meta in ("session_id=../../etc\n", "name=x\n", None):
            if meta is None:
                (self.run / "meta.env").unlink()
            else:
                (self.run / "meta.env").write_text(meta)
            self.assertEqual(review_evidence.read(self.run)["session"], "")
        self.assertEqual(review_evidence.transcripts("*"), [])

    def test_token_counts_read_short(self):
        self.assertEqual([review_evidence.short(n) for n in
                          (0, 950, 1000, 812_400, 999_499, 999_500, 3_449_000)],
                         ["0", "950", "1k", "812k", "999k", "1.0M", "3.4M"])


class SourceTests(Base):
    def test_the_commands_of_a_review_count_as_its_sources(self):
        self.assertEqual(self.consulted(
            bash("cd ~/.copilot/skills/pr-review && python3 scripts/kb.py brief --paths a.c"),
            bash("python3 scripts/review_threads.py https://github.com/E/r/pull/1"),
            bash("python3 scripts/review_threads.py https://github.com/E/r/pull/2"),
            bash('~/bin/neo-ask --chip a1 "Which reset clears STATUS.ERR?"'),
            bash("cd fw/ipc && python3 /home/u/ai-toolkit/plugins/teams/fw/morpheus/skills/"
                 "morpheus/scripts/fw_source.py callers ipc_send")),
            {"kb": 1, "threads": 2, "neo": 1, "morpheus": 1})

    def test_looking_at_a_command_is_not_running_it(self):
        self.assertEqual(self.consulted(
            bash("python3 scripts/kb.py --help"),
            bash("python3 scripts/kb.py search reset"),
            bash("ls ~/bin/neo-ask"),
            bash("~/bin/neo-ask --help"),
            bash("~/bin/neo-ask -h"),
            bash("cat ~/bin/neo-ask | head"),
            ("Read", {"file_path": "/home/u/.copilot/skills/pr-review/scripts/review_threads.py"}),
            ("Read", {"file_path": "/home/u/.copilot/skills/morpheus-usage/SKILL.md"}),
            ("Skill", {"skill": "morpheus-usage"}),
            ("Skill", {"skill": "pr-review"}),
            ("Grep", {"pattern": "neo-ask --chip a1 \"x\"", "path": "/ws/fw"})), {})

    def test_neo_questions_count_however_they_are_quoted(self):
        for command in ("neo-ask --chip a2 'Is IRQ_STAT latched?'",
                        'cd /ws && ~/bin/neo-ask "Is IRQ_STAT latched?"',
                        '/home/u/bin/neo-ask -t a1 "$QUESTION"',
                        "timeout 900 neo-ask --chip a1 --target x \"q\""):
            self.assertEqual(self.consulted(bash(command)), {"neo": 1}, command)
            (self.projects / "-ws-review-01" / f"{SESSION}.jsonl").unlink()

    def test_a_skill_counts_when_invoked_or_when_its_files_are_read(self):
        self.assertEqual(self.consulted(
            ("Skill", {"skill": "d2d-ip", "args": "LTSSM"}),
            ("Skill", {"skill": "teams:ras-manageability"}),
            ("Read", {"file_path": "/home/u/.copilot/skills/pcie-ep-ip/SKILL.md"}),
            ("Skill", {"skill": "hw-arch"}),
            bash("grep -rn 'boot order' /home/u/.copilot/skills/hw-arch/references/"),
            ("Skill", {"skill": "fw-arch"}),
            ("Skill", {"skill": "sw-arch-explain"}),
            ("Skill", {"skill": "swarch-specs"}),
            ("Skill", {"skill": "morpheus"})),
            {"ip": 3, "morpheus": 1, "hw-arch": 2, "sw-arch": 3})

    def test_what_a_subagent_consulted_counts_for_the_run(self):
        self.transcript(said("msg_1", bash("python3 scripts/kb.py brief")))
        self.transcript(said("msg_2", ("Skill", {"skill": "su-ip"})), agent="b2")
        self.assertEqual(review_evidence.read(self.run)["consulted"], {"kb": 1, "ip": 1})

    def test_the_same_call_written_twice_counts_once(self):
        row = said("msg_1", bash("python3 scripts/kb.py brief"))
        self.transcript(row, row)
        self.assertEqual(review_evidence.read(self.run)["consulted"], {"kb": 1})


class WaiverTests(Base):
    def stated(self, value):
        (self.run / review_evidence.CHECKS_FILE).write_text(
            value if isinstance(value, str) else json.dumps(value))
        return review_evidence.waivers(self.run)

    def test_a_source_is_not_applicable_with_a_real_reason(self):
        reason = "Only a devicetree comment changes;\n  no register is touched."
        self.assertEqual(self.stated({"not_applicable": {"neo": reason, "hw-arch": reason}}),
                         {"neo": "Only a devicetree comment changes; no register is touched.",
                          "hw-arch": "Only a devicetree comment changes; no register is touched."})

    def test_the_steps_of_every_review_and_empty_reasons_are_never_waived(self):
        reason = "Nothing in these PRs concerns this source at all."
        self.assertEqual(self.stated({"not_applicable": {
            "kb": reason, "threads": reason, "neo": "n/a", "ip": 7, "sw-arch": " " * 40,
            "everything": reason}}), {})

    def test_a_missing_or_malformed_file_waives_nothing(self):
        self.assertEqual(review_evidence.waivers(self.run), {})
        for value in ("{not json", [], {"not_applicable": ["neo"]}, {"neo": "x" * 30}):
            self.assertEqual(self.stated(value), {}, value)


if __name__ == "__main__":
    unittest.main()
