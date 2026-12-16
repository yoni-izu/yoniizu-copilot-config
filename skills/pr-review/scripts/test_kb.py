import io
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import kb


HW = """---
topic: hardware-registers
title: Hardware
prefix: HW
keywords: sys_read32
---
# Hardware

## Always check

### [HW-001] Mask before shift
Check `FIELD_PREP` use against the `CTRL_REG` layout.

## Lessons

### [HW-002] A plain note <!-- auto-title -->
Nothing code-like here, only prose about review habits.
"""
DTS = """---
topic: dts
title: Devicetree
prefix: DTS
applies: **/*.dts, **/dts/**
keywords: DT_INST
---
## Lessons

### [DTS-001] Instance order is enumeration
`DT_INST_FOREACH_STATUS_OKAY` order is not topology.
"""
RR = """---
topic: re-review
title: Re-review
prefix: RR
when: re-review
---
## Lessons

### [RR-001] Diff the old head against the new one
Never trust head equality alone.
"""
SCOPE = """---
topic: scope
title: Scope
prefix: SCP
when: drafting
brief: index
---
## Lessons

### [SCP-001] Three blockers beat fifteen nits
Body that must stay out of the brief.
"""
TEAM = """---
topic: team-hardware
title: Team hardware precedents
prefix: THW
source: team
---
## Precedents

### [THW-001] Reviewers ask for a readback after a control write
<!-- meta: repos=ip.se.sw.fw; evidence=3r/5p -->
Seen where `CTRL_REG` gates bring-up.

### [THW-002] Other repo habit
<!-- meta: repos=ip.mng.sw.fw; evidence=2r/2p -->
Unrelated.
"""


class KBCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "topics").mkdir()
        (self.root / "team").mkdir()
        self.write("core.md", "---\ntopic: core\ntitle: Philosophy\nprefix: PH\n---\n## Philosophy\n\n"
                              "### [PH-001] Correctness first\nStyle second.\n")
        self.write("topics/hardware-registers.md", HW)
        self.write("topics/dts.md", DTS)
        self.write("topics/re-review.md", RR)
        self.write("topics/scope.md", SCOPE)
        self.write("team/team-hardware.md", TEAM)

    def write(self, name, text):
        (self.root / name).write_text(text, encoding="utf-8")

    def topics(self):
        return kb.load(self.root)

    def brief(self, **kwargs):
        args = dict(paths=["drivers/x.c"], phases={"drafting"}, diff="")
        args.update(kwargs)
        return kb.brief(self.topics(), **args)


class ParseTests(KBCase):
    def test_entries_carry_section_meta_and_auto_title(self):
        by_id = {e.id: e for e in kb.entries(self.topics())}
        self.assertEqual(by_id["HW-001"].section, "Always check")
        self.assertEqual(by_id["HW-001"].keys, ["FIELD_PREP", "CTRL_REG"])
        self.assertTrue(by_id["HW-002"].auto_title)
        self.assertEqual(by_id["HW-002"].title, "A plain note")
        self.assertEqual(by_id["THW-001"].meta, {"repos": "ip.se.sw.fw", "evidence": "3r/5p"})
        self.assertEqual(by_id["THW-001"].body, "Seen where `CTRL_REG` gates bring-up.")

    def test_missing_front_matter_is_rejected(self):
        self.write("topics/bad.md", "## Lessons\n### [BAD-001] x\ny\n")
        with self.assertRaises(kb.KBError):
            self.topics()

    def test_path_globs(self):
        self.assertTrue(kb.path_matches("boards/a/b.dts", "**/*.dts"))
        self.assertTrue(kb.path_matches("b.dts", "**/*.dts"))
        self.assertTrue(kb.path_matches("ip/x/dts/bindings/y.yaml", "**/dts/**"))
        self.assertTrue(kb.path_matches("ip/x/el_shell_cmd.c", "*shell*"))
        self.assertFalse(kb.path_matches("drivers/x.c", "**/*.dts"))
        self.assertFalse(kb.path_matches("ip/shellfish/x.c", "*shell*"))


class LintTests(KBCase):
    def test_hdl_excerpt_and_duplicate_id_are_errors(self):
        self.write("topics/dts.md", DTS + "\n### [DTS-001] Copy\nalways_ff @(posedge clk) begin\n")
        errors, _ = kb.lint(self.topics())
        self.assertTrue(any("duplicate id DTS-001" in e for e in errors))
        self.assertTrue(any("looks like HDL" in e for e in errors))

    def test_provenance_and_auto_title_are_warnings_but_entry_ids_are_not(self):
        self.write("topics/dts.md", DTS + "\n### [DTS-002] Ref\nSee DTS-001; came from IPD2DSW-228 and PR 412.\n")
        errors, warnings = kb.lint(self.topics())
        self.assertEqual(errors, [])
        text = "\n".join(warnings)
        self.assertIn("IPD2DSW-228", text)
        self.assertIn("PR 412", text)
        self.assertNotIn("DTS-001,", text)
        self.assertIn("HW-002 (hardware-registers.md): auto-generated title", text)

    def test_build_refuses_to_index_a_kb_with_errors(self):
        self.write("topics/dts.md", DTS.replace("is not topology.", "is not topology.\nendmodule"))
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(kb.main(["--kb", str(self.root), "build"]), 1)
        self.assertFalse((self.root / "INDEX.md").exists())


class BriefTests(KBCase):
    def test_topic_gated_by_path_is_left_out_until_a_path_or_keyword_selects_it(self):
        self.assertNotIn("DTS-001", self.brief())
        self.assertIn("Not applicable to this change, not listed: dts (1)", self.brief())
        self.assertIn("DTS-001", self.brief(paths=["boards/a.dts"]))
        self.assertIn("DTS-001", self.brief(diff="+ DT_INST_FOREACH_STATUS_OKAY(INIT)"))

    def test_entries_matching_diff_identifiers_are_printed_in_full(self):
        text = self.brief(diff="+ val = FIELD_PREP(MASK, x);")
        self.assertIn("### [HW-001] Mask before shift  <!-- matched: FIELD_PREP -->", text)
        self.assertIn("Check `FIELD_PREP` use", text)
        self.assertIn("- [HW-002] A plain note", text)
        self.assertNotIn("only prose about review habits", text)

    def test_common_c_tokens_do_not_match_and_rare_identifiers_rank_first(self):
        self.write("topics/hardware-registers.md", HW
                   + "\n### [HW-003] Null checks\nGuard `NULL`, `api->init` and `uint32_t`.\n"
                   + "\n### [HW-004] Shared\nUses `FIELD_PREP` and `RARE_MACRO`.\n")
        scored = kb.score_entries(self.topics(), "+ if (api->x == NULL) { uint32_t v = FIELD_PREP(M, RARE_MACRO); }")
        self.assertEqual([entry.id for _, _, entry in scored], ["HW-004", "HW-001"])
        self.assertEqual(scored[0][1], ["RARE_MACRO", "FIELD_PREP"])

    def test_phase_topic_is_full_only_in_its_phase_and_index_only_when_marked(self):
        drafting = self.brief()
        self.assertNotIn("RR-001", drafting)
        self.assertIn("- [SCP-001] Three blockers beat fifteen nits", drafting)
        self.assertNotIn("must stay out of the brief", drafting)
        rereview = self.brief(phases={"re-review"})
        self.assertIn("Never trust head equality alone.", rereview)
        self.assertNotIn("SCP-001", rereview)

    def test_core_is_always_printed(self):
        self.assertIn("- [PH-001] **Correctness first** Style second.", self.brief(phases=set()))

    def test_team_precedents_are_separate_and_scoped_to_the_repos_under_review(self):
        text = self.brief(repos=["Elmnt-Internal/ip.se.sw.fw"], diff="+ write(CTRL_REG)")
        head, _, team = text.partition("## Team precedents")
        self.assertNotIn("THW-001", head)
        self.assertIn("- [THW-001] Reviewers ask for a readback after a control write · matched: CTRL_REG", team)
        self.assertNotIn("THW-002", team)

    def test_budget_limits_full_text_and_names_what_was_left_out(self):
        text = self.brief(phases={"re-review"}, budget=10)
        self.assertIn("Over the size budget, not printed: RR-001", text)
        self.assertIn("- [RR-001] Diff the old head against the new one", text)


class EditTests(KBCase):
    def test_add_appends_to_the_section_with_the_next_id_and_rebuilds(self):
        body = self.root / "body.txt"
        body.write_text("New lesson text.\n", encoding="utf-8")
        with redirect_stdout(io.StringIO()):
            status = kb.main(["--kb", str(self.root), "add", "--topic", "hardware-registers",
                              "--section", "Always check", "--title", "Readback", "--body-file", str(body)])
        self.assertEqual(status, 0)
        topic = next(t for t in self.topics() if t.slug == "hardware-registers")
        self.assertEqual([(e.id, e.section) for e in topic.entries],
                         [("HW-001", "Always check"), ("HW-003", "Always check"), ("HW-002", "Lessons")])
        self.assertIn("- [HW-003] Readback", (self.root / "INDEX.md").read_text(encoding="utf-8"))

    def test_add_creates_a_missing_section(self):
        topic = next(t for t in self.topics() if t.slug == "dts")
        self.assertEqual(kb.add_entry(topic, "Always check", "New", "Text."), "DTS-002")
        entry = kb.entries(self.topics())
        self.assertEqual(next(e.section for e in entry if e.id == "DTS-002"), "Always check")


class FindTests(KBCase):
    def test_title_and_identifier_matches_rank_above_body_matches(self):
        results = [e.id for _, e in kb.find(self.topics(), ["ctrl_reg"])]
        self.assertEqual(results, ["HW-001", "THW-001"])
        self.assertEqual(kb.find(self.topics(), ["ctrl_reg", "nonexistent"]), [])
        self.assertEqual([e.id for _, e in kb.find(self.topics(), ["enumeration"])], ["DTS-001"])


if __name__ == "__main__":
    unittest.main()
