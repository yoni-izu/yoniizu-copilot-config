import tempfile
import unittest
from pathlib import Path

import kb
import kb_migrate


MEMOIR = """# Review Memoir

Personal notes.

---

## Review Philosophy

- **Pick battles.** Three blockers beat fifteen nits.

## What I Always Check

### Hardware Programming
- Mask before shift, always, and check the field width against the register layout too.
- **Address zero is valid.**  Gate with `DT_INST_REG_HAS_NAME`.

## Recurring Patterns (Firmware)

### Shadow + Program pattern
- Shadow tables hold the source of truth.
- `program()` writes under the mutex.

## Lessons Learned

Consolidated by theme.

### Hardware / Register Correctness
- **Readback after write.** Verify the control write landed.
- **Only a bold lead**
"""


class MigrateCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.memoir = Path(self.tmp.name) / "memoir.md"
        self.root = Path(self.tmp.name) / "kb"
        self.memoir.write_text(MEMOIR, encoding="utf-8")

    def by_id(self):
        return {e.id: e for e in kb.entries(kb.load(self.root))}


class SplitTests(MigrateCase):
    def test_split_is_lossless_and_leaves_the_memoir_untouched(self):
        kb_migrate.split(self.memoir, self.root)
        self.assertEqual(kb_migrate.verify(self.memoir, self.root), (7, [], []))
        self.assertEqual(self.memoir.read_text(encoding="utf-8"), MEMOIR)
        self.assertEqual(kb.lint(kb.load(self.root))[0], [])

    def test_both_halves_of_a_theme_land_in_one_file_under_separate_sections(self):
        kb_migrate.split(self.memoir, self.root)
        hardware = [(e.id, e.section, e.title) for e in self.by_id().values() if e.topic.slug == "hardware-registers"]
        self.assertEqual(hardware, [
            ("HW-001", "Always check", "Mask before shift, always, and check the field width against…"),
            ("HW-002", "Always check", "Address zero is valid."),
            ("HW-003", "Lessons", "Readback after write."),
            ("HW-004", "Lessons", "Only a bold lead"),
        ])

    def test_bold_lead_becomes_the_title_and_other_bullets_get_a_flagged_one(self):
        kb_migrate.split(self.memoir, self.root)
        entries = self.by_id()
        self.assertFalse(entries["HW-002"].auto_title)
        self.assertEqual(entries["HW-002"].body, "Gate with `DT_INST_REG_HAS_NAME`.")
        self.assertTrue(entries["HW-001"].auto_title)
        self.assertTrue(entries["HW-001"].body.startswith("Mask before shift, always"))
        self.assertTrue(entries["HW-004"].auto_title)
        self.assertEqual(entries["HW-004"].body, "**Only a bold lead**")

    def test_a_pattern_subsection_becomes_one_entry_holding_its_bullets(self):
        kb_migrate.split(self.memoir, self.root)
        pattern = self.by_id()["PAT-001"]
        self.assertEqual(pattern.title, "Shadow + Program pattern")
        self.assertEqual(pattern.body.split("\n"),
                         ["- Shadow tables hold the source of truth.", "- `program()` writes under the mutex."])

    def test_prose_is_carried_into_core(self):
        kb_migrate.split(self.memoir, self.root)
        core = (self.root / "core.md").read_text(encoding="utf-8")
        self.assertIn("Personal notes.", core)
        self.assertIn("Consolidated by theme.", core)


class SafetyTests(MigrateCase):
    def test_unknown_memoir_section_stops_the_split(self):
        self.memoir.write_text(MEMOIR + "\n## Brand New Section\n- stray bullet\n", encoding="utf-8")
        with self.assertRaises(kb_migrate.MigrationError):
            kb_migrate.split(self.memoir, self.root)

    def test_existing_kb_is_not_overwritten_without_force(self):
        kb_migrate.split(self.memoir, self.root)
        with self.assertRaises(kb_migrate.MigrationError):
            kb_migrate.split(self.memoir, self.root)
        kb_migrate.split(self.memoir, self.root, force=True)

    def test_verify_reports_a_dropped_or_altered_bullet(self):
        kb_migrate.split(self.memoir, self.root)
        target = self.root / "topics" / "hardware-registers.md"
        target.write_text(target.read_text(encoding="utf-8").replace("Verify the control write landed.", "Changed."),
                          encoding="utf-8")
        matched, missing, extra = kb_migrate.verify(self.memoir, self.root)
        self.assertEqual(matched, 6)
        self.assertEqual(len(missing), 1)
        self.assertIn("Verifythecontrolwritelanded.", missing[0])
        self.assertEqual(len(extra), 1)


if __name__ == "__main__":
    unittest.main()
