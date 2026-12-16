#!/usr/bin/env python3
"""One-time split of the flat review memoir into the indexed KB layout.

Every bullet of the memoir lands in exactly one KB entry. The split is checked
afterwards by comparing the bullet texts on both sides, ignoring only
whitespace and bold markers. The memoir file itself is never modified.

    kb_migrate.py split  [--memoir FILE] [--kb DIR] [--force]
    kb_migrate.py verify [--memoir FILE] [--kb DIR]
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import Counter, OrderedDict
from pathlib import Path

import kb

DEFAULT_MEMOIR = Path.home() / ".copilot-private/skills/pr-review/memoir.md"
_BOLD_LEAD = re.compile(r"^\*\*(.+?)\*\*\s*(.*)$", re.DOTALL)
AUTO_TITLE_WORDS = 10

# slug -> front matter. `when` marks a review-phase topic; `brief: index` keeps a
# phase topic to titles in the brief instead of printing it in full.
TOPICS = OrderedDict([
    ("core", dict(title="Review philosophy", prefix="PH")),
    ("hardware-registers", dict(
        title="Hardware and register correctness", prefix="HW",
        keywords="sys_read, sys_write, _regs.h, MMIO")),
    ("api-design", dict(title="API design and validation", prefix="API")),
    ("concurrency", dict(
        title="Concurrency, caching and observability", prefix="CC",
        keywords="k_mutex, k_sem, k_spin, atomic_, irq_lock, k_work, k_thread, volatile")),
    ("error-handling", dict(title="Error handling", prefix="EH")),
    ("dts", dict(
        title="Devicetree", prefix="DTS",
        applies="**/*.dts, **/*.dtsi, **/*.overlay, **/dts/**, **/bindings/**",
        keywords="DT_INST, DT_NODELABEL, DT_PROP, phandle")),
    ("abstraction", dict(title="Abstraction and the second-consumer test", prefix="ABS")),
    ("patterns", dict(title="Firmware patterns, approved designs and anti-patterns", prefix="PAT")),
    ("specialized-prs", dict(title="Specialized PR types", prefix="SPC")),
    ("test-infra", dict(
        title="Test infrastructure segregation", prefix="TST",
        applies="**/tests/**, **/test/**, *shell*", keywords="SHELL_CMD, ZTEST, ztest")),
    ("scope", dict(title="Pick battles and scope", prefix="SCP", when="drafting", brief="index")),
    ("collaboration", dict(
        title="Working with the author and other reviewers", prefix="COL",
        when="drafting", brief="index")),
    ("code-move", dict(title="Code-move and multi-repo refactors", prefix="MV", when="code-move")),
    ("re-review", dict(title="Re-review and verdict gating", prefix="RR", when="re-review")),
    ("snapshot-discipline", dict(title="Snapshot discipline before posting", prefix="SNP", when="posting")),
])

# (memoir section, memoir subsection) -> (topic, KB section, form)
ROUTES = [
    (("Review Philosophy", None), ("core", "Philosophy", "bullet")),
    (("What I Always Check", "Concurrency & Synchronization"), ("concurrency", "Always check", "bullet")),
    (("What I Always Check", "Error Handling"), ("error-handling", "Always check", "bullet")),
    (("What I Always Check", "Hardware Programming"), ("hardware-registers", "Always check", "bullet")),
    (("What I Always Check", "API Design"), ("api-design", "Always check", "bullet")),
    (("What I Always Check", "DTS / Device Tree"), ("dts", "Always check", "bullet")),
    (("What I Always Check", "Test Infrastructure Segregation"), ("test-infra", "Always check", "bullet")),
    (("What I Always Check", "Code-Move / Refactor PRs"), ("code-move", "Always check", "bullet")),
    (("What I Always Check", "Re-review / Verdict Gating"), ("re-review", "Always check", "bullet")),
    (("Recurring Patterns (Firmware)", "Shadow + Program pattern"), ("patterns", "Recurring patterns", "group")),
    (("Recurring Patterns (Firmware)", "Init Thread with MW Handshake"), ("patterns", "Recurring patterns", "group")),
    (("Recurring Patterns (Firmware)", "Validation-then-mutate"), ("patterns", "Recurring patterns", "group")),
    (("Design Approaches I Approve Of", None), ("patterns", "Approved designs", "bullet")),
    (("Anti-patterns I Flag", None), ("patterns", "Anti-patterns", "bullet")),
    (("Lessons Learned", "Snapshot Discipline (before you post)"), ("snapshot-discipline", "Lessons", "bullet")),
    (("Lessons Learned", "Pick Battles & Scope"), ("scope", "Lessons", "bullet")),
    (("Lessons Learned", "Working With the Author and Other Reviewers"), ("collaboration", "Lessons", "bullet")),
    (("Lessons Learned", "Re-Review After Force-Push / Rebase"), ("re-review", "Lessons", "bullet")),
    (("Lessons Learned", "Code-Move & Multi-Repo Refactors"), ("code-move", "Lessons", "bullet")),
    (("Lessons Learned", 'Abstraction & the "Second Consumer" Test'), ("abstraction", "Lessons", "bullet")),
    (("Lessons Learned", "Hardware / Register Correctness"), ("hardware-registers", "Lessons", "bullet")),
    (("Lessons Learned", "Concurrency, Caching & Observability"), ("concurrency", "Lessons", "bullet")),
    (("Lessons Learned", "API Design & Validation"), ("api-design", "Lessons", "bullet")),
    (("Lessons Learned", "Specialized PR Types"), ("specialized-prs", "Lessons", "bullet")),
]


class MigrationError(RuntimeError):
    pass


def _key(section: str | None, subsection: str | None) -> tuple[str, str]:
    def flat(text: str | None) -> str:
        return re.sub(r"[^a-z0-9]+", "", (text or "").lower())
    return flat(section), flat(subsection)


def canonical(text: str) -> str:
    """Bullet text with whitespace and bold markers removed, for comparison."""
    return re.sub(r"\s+", "", text.replace("**", ""))


def parse_memoir(path: Path) -> tuple[list[tuple[str, str | None, str]], list[str]]:
    """Return ([(section, subsection, bullet text)], [prose lines])."""
    bullets, prose = [], []
    section = subsection = None
    for line in path.read_text(encoding="utf-8").split("\n"):
        if line.startswith("## "):
            section, subsection = line[3:].strip(), None
        elif line.startswith("### "):
            subsection = line[4:].strip()
        elif line.startswith("- "):
            bullets.append((section, subsection, line[2:].strip()))
        elif re.match(r"^\s+- ", line):
            raise MigrationError(f"nested bullet is not supported: {line[:60]}")
        elif line.strip() and not line.startswith("#") and line.strip() != "---":
            prose.append(line.strip())
    return bullets, prose


def split_bullet(text: str) -> tuple[str, str, bool]:
    """Return (title, body, auto_title). A bold lead becomes the title."""
    match = _BOLD_LEAD.match(text)
    if match and match.group(2).strip():
        return " ".join(match.group(1).split()), match.group(2).strip(), False
    words = re.sub(r"[*`]", "", text).split()
    title = " ".join(words[:AUTO_TITLE_WORDS]) + ("…" if len(words) > AUTO_TITLE_WORDS else "")
    return title, text, True


def plan(bullets: list[tuple[str, str | None, str]]) -> "OrderedDict[str, OrderedDict[str, list[dict]]]":
    """Group bullets into topic -> KB section -> entries, in memoir order."""
    routes = {_key(*source): target for source, target in ROUTES}
    layout: OrderedDict[str, OrderedDict[str, list[dict]]] = OrderedDict((slug, OrderedDict()) for slug in TOPICS)
    groups: dict[tuple[str, str | None], dict] = {}
    for section, subsection, text in bullets:
        target = routes.get(_key(section, subsection))
        if target is None:
            raise MigrationError(f"no route for memoir section {section!r} / {subsection!r}")
        slug, kb_section, form = target
        bucket = layout[slug].setdefault(kb_section, [])
        if form == "group":
            entry = groups.get((section, subsection))
            if entry is None:
                entry = groups[(section, subsection)] = dict(title=subsection, lines=[], auto=False, group=True)
                bucket.append(entry)
            entry["lines"].append(f"- {text}")
        else:
            title, body, auto = split_bullet(text)
            bucket.append(dict(title=title, lines=[body], auto=auto, group=False))
    return layout


def render(slug: str, sections: "OrderedDict[str, list[dict]]", prose: list[str]) -> str:
    front = TOPICS[slug]
    out = ["---", f"topic: {slug}"]
    out += [f"{key}: {front[key]}" for key in ("title", "prefix", "applies", "when", "keywords", "brief") if front.get(key)]
    out += ["---", "", f"# {front['title']}", ""]
    if prose:
        out += prose + [""]
    number = 0
    for kb_section, items in sections.items():
        out += [f"## {kb_section}", ""]
        for item in items:
            number += 1
            marker = f" {kb.AUTO_TITLE}" if item["auto"] else ""
            out.append(f"### [{front['prefix']}-{number:03d}] {item['title']}{marker}")
            if item["group"]:
                out.append("<!-- meta: form=group -->")
            out += item["lines"] + [""]
    return "\n".join(out).rstrip("\n") + "\n"


def kb_units(root: Path) -> list[str]:
    """The original bullet texts as reconstructed from the KB entries."""
    units = []
    for entry in kb.entries(kb.load(root)):
        if entry.meta.get("form") == "group":
            units += [line[2:] for line in entry.body.split("\n") if line.startswith("- ")]
        elif entry.auto_title:
            units.append(entry.body)
        else:
            units.append(f"**{entry.title}** {entry.body}")
    return units


def verify(memoir: Path, root: Path) -> tuple[int, list[str], list[str]]:
    """Return (matched count, memoir bullets missing from the KB, KB units not in the memoir)."""
    source = Counter(canonical(text) for _, _, text in parse_memoir(memoir)[0])
    target = Counter(canonical(text) for text in kb_units(root))
    missing = sorted((source - target).elements())
    extra = sorted((target - source).elements())
    return sum((source & target).values()), missing, extra


def split(memoir: Path, root: Path, force: bool = False) -> None:
    if (root / "core.md").exists() or (root / "topics").exists():
        if not force:
            raise MigrationError(f"{root} already holds a KB; pass --force to overwrite it")
    bullets, prose = parse_memoir(memoir)
    layout = plan(bullets)
    (root / "topics").mkdir(parents=True, exist_ok=True)
    for slug, sections in layout.items():
        if not sections:
            continue
        target = root / "core.md" if slug == "core" else root / "topics" / f"{slug}.md"
        target.write_text(render(slug, sections, prose if slug == "core" else []), encoding="utf-8")


def _report(memoir: Path, root: Path) -> int:
    bullets, prose = parse_memoir(memoir)
    matched, missing, extra = verify(memoir, root)
    print(f"memoir bullets: {len(bullets)}; matched in KB: {matched}; "
          f"missing: {len(missing)}; extra: {len(extra)}; prose lines carried to core.md: {len(prose)}")
    for text in missing[:5]:
        print(f"  missing: {text[:100]}")
    for text in extra[:5]:
        print(f"  extra:   {text[:100]}")
    return 0 if not missing and not extra else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("command", choices=("split", "verify"))
    parser.add_argument("--memoir", default=str(DEFAULT_MEMOIR))
    parser.add_argument("--kb", help="KB directory (default: PR_REVIEW_KB or the private pr-review kb)")
    parser.add_argument("--force", action="store_true", help="overwrite an existing KB")
    args = parser.parse_args(argv)
    memoir, root = Path(args.memoir).expanduser(), kb.kb_root(args.kb)
    try:
        if args.command == "split":
            split(memoir, root, args.force)
        return _report(memoir, root)
    except (MigrationError, kb.KBError, OSError) as exc:
        print(f"kb_migrate: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
