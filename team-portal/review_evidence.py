#!/usr/bin/env python3
"""Automatic HSI reviews: what a Claude review run really did, and what it cost.

Read from the run's own Claude Code transcript and those of its subagents, never
from the report: which knowledge sources the run consulted and how many tokens it
used. ``portal.py`` accepts or fails a review on the first and keeps the token
budgets of Settings › Reviews with the second. Nothing here writes anything.
"""
from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

CLAUDE_PROJECTS = Path.home() / ".claude" / "projects"
# Written by the run into its ai-run directory: {"not_applicable": {source: reason}}.
CHECKS_FILE = "checks.json"
REASON_MIN = 20
# The knowledge sources a review can be required to consult, in reporting order.
SOURCES = {
    "kb": "KB brief",
    "threads": "existing threads",
    "ip": "IP skill",
    "neo": "Neo",
    "morpheus": "Morpheus",
    "hw-arch": "hw-arch",
    "sw-arch": "sw-arch",
}
# Steps of every review, whatever the PR touches: never "not applicable".
ALWAYS = ("kb", "threads")
TOKEN_KINDS = {"input": "input_tokens", "output": "output_tokens",
               "cache_read": "cache_read_input_tokens",
               "cache_write": "cache_creation_input_tokens"}

SESSION_RE = re.compile(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
SKILL_PATH_RE = re.compile(r"skills/([A-Za-z0-9_-]+)/")
# A skill counts when it was invoked or one of its files was read. fw-arch is the
# record of the SW architecture specs (module.arch.sw.specs), so it answers for sw-arch;
# morpheus-usage only carries the local integration rules, no firmware knowledge.
SKILLS = {
    "ip": re.compile(r"^(?:[a-z0-9-]+-ip|ras-manageability)$"),
    "morpheus": re.compile(r"^morpheus(?:-(?!usage$)[a-z0-9-]+)?$"),
    "hw-arch": re.compile(r"^hw-arch$"),
    "sw-arch": re.compile(r"^(?:fw-arch|sw-arch(?:-[a-z0-9-]+)?|swarch-specs)$"),
}
# A command counts when it was run; whether it answered is the report's business.
COMMANDS = {
    "kb": re.compile(r"\bkb\.py\s+brief\b"),
    "threads": re.compile(r"\breview_threads\.py\b"),
    "neo": re.compile(r"(?:^|[\s/;&|(])neo-ask\s+(?:(?:--chip|-t|--target)\s+\S+\s+)*"
                      r"[\"'$-](?!h\b|-help\b)"),
    "morpheus": re.compile(r"morpheus/skills/morpheus/scripts/\w+\.py\b|--agent\s+morpheus\b"),
}


def session_id(run_dir: Path | str) -> str:
    """The Claude session of an ai-run run, from its ``meta.env``; "" when unknown."""
    try:
        lines = (Path(run_dir) / "meta.env").read_text(encoding="utf-8").splitlines()
    except OSError:
        return ""
    for line in lines:
        key, _, value = line.partition("=")
        if key == "session_id":
            value = value.strip().strip("'\"")
            return value if SESSION_RE.match(value) else ""
    return ""


def transcripts(session: str) -> list[Path]:
    """The session's transcript and those of the subagents it started."""
    found: list[Path] = []
    if not SESSION_RE.match(session or ""):
        return found
    for main in sorted(CLAUDE_PROJECTS.glob(f"*/{session}.jsonl")):
        found.append(main)
        found.extend(sorted((main.parent / session / "subagents").glob("*.jsonl")))
    return found


def _messages(path: Path):
    try:
        handle = path.open(encoding="utf-8", errors="replace")
    except OSError:
        return
    with handle:
        for line in handle:
            try:
                row = json.loads(line)
            except ValueError:   # the line being written right now
                continue
            message = row.get("message") if isinstance(row, dict) else None
            if isinstance(message, dict) and row.get("type") == "assistant":
                yield message


def _sources(name: str, args: dict) -> set[str]:
    """The knowledge sources one tool call consulted."""
    hit: set[str] = set()
    if name == "Skill":
        skills, text = [str(args.get("skill") or "").rsplit(":", 1)[-1]], ""
    else:
        text = " ".join(str(args.get(key) or "") for key in ("command", "file_path", "path"))
        skills = SKILL_PATH_RE.findall(text)
    for skill in skills:
        hit.update(source for source, rule in SKILLS.items() if rule.match(skill))
    if name == "Bash":
        hit.update(source for source, rule in COMMANDS.items() if rule.search(text))
    return hit


def read(run_dir: Path | str) -> dict:
    """Token use and consulted knowledge sources of an ai-run run, so far.

    ``found`` is False when the run has no readable transcript; then nothing can
    be said about it and the counts are zero.
    """
    session = session_id(run_dir)
    usage: dict[str, dict[str, int]] = {}   # per API message: a message spans several lines
    calls: dict[str, set[str]] = {}
    models: Counter[str] = Counter()
    files = transcripts(session)
    for path in files:
        for message in _messages(path):
            ident = str(message.get("id") or "")
            raw = message.get("usage")
            if ident and isinstance(raw, dict):
                seen = usage.setdefault(ident, dict.fromkeys(TOKEN_KINDS, 0))
                for kind, field in TOKEN_KINDS.items():
                    value = raw.get(field)
                    if isinstance(value, int) and not isinstance(value, bool):
                        seen[kind] = max(seen[kind], value)
                model = str(message.get("model") or "")
                if model and not model.startswith("<"):
                    models[model] += 1
            content = message.get("content")
            for n, block in enumerate(content if isinstance(content, list) else ()):
                if isinstance(block, dict) and block.get("type") == "tool_use" \
                        and isinstance(block.get("input"), dict):
                    for source in _sources(str(block.get("name") or ""), block["input"]):
                        calls.setdefault(source, set()).add(str(block.get("id") or f"{ident}/{n}"))
    tokens = {kind: sum(seen[kind] for seen in usage.values()) for kind in TOKEN_KINDS}
    tokens["total"] = sum(tokens.values())
    return {"session": session, "found": bool(files), "tokens": tokens,
            "model": models.most_common(1)[0][0] if models else "",
            "consulted": {source: len(calls[source]) for source in SOURCES if source in calls}}


def waivers(run_dir: Path | str) -> dict[str, str]:
    """The sources the run declared not applicable to its PRs, each with the reason."""
    try:
        data = json.loads((Path(run_dir) / CHECKS_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    stated = data.get("not_applicable") if isinstance(data, dict) else None
    if not isinstance(stated, dict):
        return {}
    out: dict[str, str] = {}
    for source, reason in stated.items():
        reason = " ".join(reason.split()) if isinstance(reason, str) else ""
        if source in SOURCES and source not in ALWAYS and len(reason) >= REASON_MIN:
            out[source] = reason
    return out


def short(tokens: int) -> str:
    """A token count for a status line: 950, 812k, 3.4M."""
    if tokens < 1000:
        return str(tokens)
    if tokens < 999_500:
        return f"{tokens / 1000:.0f}k"
    return f"{tokens / 1_000_000:.1f}M"


if __name__ == "__main__":
    for run in sys.argv[1:]:
        print(json.dumps({"run": run, **read(run), "not_applicable": waivers(run)}, indent=2))
