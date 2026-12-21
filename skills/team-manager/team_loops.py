#!/usr/bin/env python3
"""1:1 notepad and Open Loops: line markers, loop lifecycle, projections and legacy migration.

A 1:1 is a plain notepad (``meetings.notes_raw``, always private). Structure is
derived after the meeting: marked lines become proposals, the lead accepts them
and they become loops. One Open Loops list per member carries between meetings.
"""
from __future__ import annotations

from datetime import date
import hashlib
import json
from pathlib import Path
import re
import sys
from typing import Any
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
import domain_db
from team_portal import MANAGER_NAME, _day, _keys, _stamp, _text


NOTEPAD = "notepad"
LOOP_KINDS = ("action", "blocker", "decision", "topic")
LOOP_OWNERS = ("me", "member")
LOOP_STATUSES = ("open", "done", "dropped")
LOOP_EVENTS = ("opened", "progress", "carried", "done", "dropped", "edited", "reopened")
LOOP_MARKS = ("open", "done", "dropped")
NOTES_MAX = 200_000
# Served to the portal: the cheat-sheet is generated from this one spec.
MARKERS: list[dict[str, Any]] = [
    {"marker": ">", "kind": "action", "owner": "member", "label": "Action for them"},
    {"marker": "*", "kind": "action", "owner": "me", "label": "Action for me"},
    {"marker": "!", "kind": "blocker", "owner": None, "label": "Blocker"},
    {"marker": "=", "kind": "decision", "owner": None, "label": "Decision"},
    {"marker": "?", "kind": "topic", "owner": None, "label": "Raise next time"},
    {"marker": "(p)", "kind": None, "owner": None, "label": "Private line"},
]
# Word tags of the old live grammar, accepted as aliases so pasted notes parse.
WORD_TAGS = {
    "action": ">", "followup": "*", "follow-up": "*", "blocker": "!", "roadblock": "!",
    "decision": "=", "next": "?", "private": "(p)",
}
_BY_MARKER = {m["marker"]: m for m in MARKERS}
_BULLET_RE = re.compile(r"^[-•]\s+")
_PRIVATE_RE = re.compile(r"^\(p\)\s*", re.IGNORECASE)
# A marker counts only when text follows that does not itself start with a marker
# character, so "=>", "**bold**" and ">>" stay plain notes.
_MARK_RE = re.compile(r"^([>*!=?])\s*(?=[^\s>*!=?])")
_WORD_RE = re.compile(r"^(" + "|".join(sorted(WORD_TAGS, key=len, reverse=True)) + r")\s*:\s*",
                      re.IGNORECASE)
JIRA_KEY_RE = re.compile(r"\b([A-Z][A-Z0-9]{1,15}-\d+)\b")
_JIRA_FULL_RE = re.compile(r"[A-Z][A-Z0-9]{1,15}-\d+")
# Limits on what an AI pass may propose for one meeting.
AI_LIMITS = {"loops": 30, "updates": 30, "discussed": 8}
DISCUSSED_MAX = 240
_TOKEN_RE = re.compile(r"[^\W_]{4,}")
_STOP = frozenset((
    "about", "after", "also", "been", "before", "does", "from", "have", "into", "more", "need",
    "needs", "next", "should", "that", "their", "them", "then", "there", "they", "this", "time",
    "week", "were", "what", "when", "will", "with", "would",
))


def notes_hash(text: str | None) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:16]


def parse_notes(text: str | None) -> list[dict[str, Any]]:
    """Deterministic line parse of a notepad. Every non-empty line is returned.

    ``kind`` is ``note`` for unmarked lines. ``(p)`` may precede or follow a
    marker and makes the line private.
    """
    out: list[dict[str, Any]] = []
    for number, raw in enumerate((text or "").splitlines(), 1):
        line = _BULLET_RE.sub("", raw.strip())
        if not line:
            continue
        private, marker = False, None
        for _ in range(3):
            hit = _PRIVATE_RE.match(line)
            if hit:
                private, line = True, line[hit.end():]
                continue
            if marker is None:
                hit = _MARK_RE.match(line)
                if hit:
                    marker, line = hit.group(1), line[hit.end():]
                    continue
                hit = _WORD_RE.match(line)
                if hit:
                    tag = WORD_TAGS[hit.group(1).lower()]
                    line = line[hit.end():]
                    if tag == "(p)":
                        private = True
                    else:
                        marker = tag
                    continue
            break
        line = line.strip()
        if not line:
            continue
        spec = _BY_MARKER.get(marker or "", {})
        key = JIRA_KEY_RE.search(line)
        out.append({
            "line": number, "marker": marker, "kind": spec.get("kind") or "note",
            "owner": spec.get("owner"), "text": line, "private": private,
            "jira_key": key.group(1) if key else None,
        })
    return out


def proposals_from(parsed: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Marked lines as loop proposals. Decisions are recorded closed, the rest open."""
    return [
        {"line": p["line"], "text": p["text"][:500], "kind": p["kind"], "owner": p["owner"],
         "private": p["private"], "jira_key": p["jira_key"], "due": None,
         "status": "done" if p["kind"] == "decision" else "open"}
        for p in parsed if p["kind"] != "note"
    ]


def _first_name(name: str | None) -> str:
    return (name or "").split(" ")[0] or "member"


def _recap_date(day: str | None) -> str:
    if not day:
        return ""
    when = date.fromisoformat(day)
    return f"{when.day} {when.strftime('%b %Y')}"


def build_recap(member_name: str, lead_name: str, meeting_date: str | None,
                loops: list[dict[str, Any]], closed: list[dict[str, Any]],
                discussed: list[str] | None = None) -> str:
    """Copy-ready recap. Private loops never enter it; callers pass any loops.

    ``discussed`` lines must already have passed ``clean_discussed``.
    """
    loops = [l for l in loops if not l.get("private")]
    closed = [l for l in closed if not l.get("private")]

    def line(loop: dict[str, Any]) -> str:
        text = loop["text"]
        key = loop.get("jira_key")
        if key and key not in text:
            text += f" [{key}]"
        if loop.get("due"):
            text += f" (due {_recap_date(loop['due'])})"
        return f"- {text}"

    sections = [
        ("Decisions", [l for l in loops if l["kind"] == "decision"]),
        (f"Actions for {_first_name(member_name)}",
         [l for l in loops if l["kind"] == "action" and l.get("owner") != "me"]),
        (f"Actions for {_first_name(lead_name)}",
         [l for l in loops if l["kind"] == "action" and l.get("owner") == "me"]),
        ("Blockers", [l for l in loops if l["kind"] == "blocker"]),
        ("Next time", [l for l in loops if l["kind"] == "topic"]),
        ("Done since last time", [l for l in closed if l.get("status") == "done"]),
    ]
    head = "1:1 recap" + (f", {_recap_date(meeting_date)}" if meeting_date else "")
    body = [head]
    if discussed:
        body += ["", "Discussed"] + [f"- {text}" for text in discussed]
    for title, rows in sections:
        if rows:
            body += ["", title] + [line(r) for r in rows]
    return "\n".join(body)


def _squash(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().casefold()


def private_leaks(recap: str, notes: str | None) -> list[str]:
    """Private note lines whose text appears in the recap."""
    flat = _squash(recap or "")
    return [p["text"] for p in parse_notes(notes)
            if p["private"] and len(_squash(p["text"])) >= 8 and _squash(p["text"]) in flat]


def _tokens(text: str) -> set[str]:
    return {word[:6] for word in _TOKEN_RE.findall(text.casefold()) if word not in _STOP}


def overlaps_private(text: str, private_texts: list[str]) -> bool:
    """Whether ``text`` repeats a private note line, literally or in most of its words.

    Deliberately errs towards "yes": a hit only keeps the text out of the
    shared recap. A free paraphrase that shares no words cannot be detected.
    """
    flat, mine = _squash(text), _tokens(text)
    for private in private_texts:
        other = _squash(private)
        if (len(other) >= 8 and other in flat) or (len(flat) >= 8 and flat in other):
            return True
        theirs = _tokens(private)
        shared = mine & theirs
        if not shared:
            continue
        if len(shared) >= min(2, len(theirs)) and len(shared) / len(theirs) >= 0.6:
            return True
        if len(shared) >= 2 and len(shared) / len(mine) >= 0.6:
            return True
    return False


def _one_line(value: Any, limit: int) -> str:
    return re.sub(r"\s+", " ", value).strip()[:limit] if isinstance(value, str) else ""


def clean_discussed(raw: Any, notes: str | None) -> tuple[list[str], int]:
    """Recap "Discussed" lines that do not repeat a private note line, and how many were withheld."""
    if raw is None:
        return [], 0
    if not isinstance(raw, list) or len(raw) > 50:
        raise ValueError("discussed must be a list of at most 50 lines")
    private_texts = [p["text"] for p in parse_notes(notes) if p["private"]]
    kept: list[str] = []
    withheld = 0
    for value in raw:
        if not isinstance(value, str):
            raise ValueError("discussed lines must be text")
        text = _one_line(value, DISCUSSED_MAX)
        if not text:
            continue
        if overlaps_private(text, private_texts):
            withheld += 1
        elif len(kept) < AI_LIMITS["discussed"] and text not in kept:
            kept.append(text)
    return kept, withheld


def check_ai_result(raw: Any, notes: str | None, open_loops: list[dict[str, Any]],
                    candidates: dict[str, str] | None = None,
                    taken: list[tuple[str, str]] | tuple = ()) -> dict[str, Any]:
    """Validate an AI consolidation answer against the notepad it was given.

    The model is never trusted for privacy or for facts it cannot cite: every
    item must cite at least one existing note line; an item that cites or
    repeats a private line becomes a private loop, or is withheld from the
    recap. ``open_loops`` carry the ``ref`` the model was shown; ``candidates``
    maps known Jira keys to titles; ``taken`` lists ``(kind, text)`` of loops
    this meeting already opened.
    """
    if not isinstance(raw, dict):
        raise ValueError("the AI answer is not a JSON object")
    parsed = {p["line"]: p for p in parse_notes(notes)}
    private_texts = [p["text"] for p in parsed.values() if p["private"]]
    literal = set(JIRA_KEY_RE.findall(notes or ""))
    candidates = candidates or {}
    refs = {loop["ref"]: loop for loop in open_loops}
    seen = {(kind, _squash(text)) for kind, text in taken}
    seen |= {(loop["kind"], _squash(loop["text"])) for loop in open_loops}
    seen |= {(p["kind"], _squash(p["text"][:500])) for p in parsed.values() if p["kind"] != "note"}
    out: dict[str, Any] = {"loops": [], "enrich": [], "updates": [], "discussed": [],
                           "filtered": {"private": 0, "withheld": 0, "invalid": 0}}
    counts = out["filtered"]

    def items(key: str) -> list[dict]:
        rows = raw.get(key)
        if not isinstance(rows, list):
            return []
        counts["invalid"] += sum(not isinstance(row, dict) for row in rows[:100])
        return [row for row in rows[:100] if isinstance(row, dict)]

    def cited(item: dict) -> list[int]:
        lines = item.get("lines")
        if not isinstance(lines, list):
            return []
        return sorted({n for n in lines if type(n) is int and n in parsed})

    def hidden(lines: list[int], text: str) -> bool:
        return any(parsed[n]["private"] for n in lines) or overlaps_private(text, private_texts)

    def link(value: Any) -> tuple[str | None, dict | None]:
        key = value.strip() if isinstance(value, str) else ""
        if not _JIRA_FULL_RE.fullmatch(key):
            return None, None
        if key in literal:
            return key, None
        if key in candidates:
            return None, {"key": key, "title": _one_line(candidates[key], 200)}
        return None, None

    def due_of(value: Any) -> str | None:
        try:
            return _day(value, "due") if value else None
        except ValueError:
            return None

    enriched: set[int] = set()
    for item in items("loops"):
        lines, text, kind = cited(item), _one_line(item.get("text"), 500), item.get("kind")
        if not lines or not text or kind not in LOOP_KINDS:
            counts["invalid"] += 1
            continue
        key, suggest = link(item.get("jira_key"))
        due = due_of(item.get("due"))
        marked = [n for n in lines if parsed[n]["kind"] != "note"]
        if marked:
            # The lead marked this line: keep their wording, add only what it lacks.
            line = marked[0]
            if key and not parsed[line]["jira_key"]:
                suggest = {"key": key, "title": _one_line(candidates.get(key, ""), 200)}
            if line not in enriched and (due or (suggest and not parsed[line]["jira_key"])):
                enriched.add(line)
                out["enrich"].append({"line": line, "due": due,
                                      "jira_suggest": None if parsed[line]["jira_key"] else suggest})
            continue
        if (kind, _squash(text)) in seen or len(out["loops"]) >= AI_LIMITS["loops"]:
            continue
        seen.add((kind, _squash(text)))
        owner = item.get("owner") if item.get("owner") in LOOP_OWNERS else "member"
        private = hidden(lines, text)
        counts["private"] += private
        out["loops"].append({
            "line": lines[0], "lines": lines, "text": text, "kind": kind,
            "owner": owner if kind == "action" else None, "private": private,
            "jira_key": key, "jira_suggest": suggest, "due": due,
            "status": "done" if kind == "decision" else "open", "source": "ai",
        })

    updated: set[str] = set()
    for item in items("updates"):
        loop, mark, lines = refs.get(item.get("loop")), item.get("mark"), cited(item)
        note = _one_line(item.get("note"), 300)
        if (loop is None or mark not in LOOP_MARKS or not lines or loop["loop_id"] in updated
                or (mark == "open" and not note)):
            counts["invalid"] += 1
            continue
        if len(out["updates"]) >= AI_LIMITS["updates"]:
            continue
        updated.add(loop["loop_id"])
        out["updates"].append({
            "loop_id": loop["loop_id"], "text": loop["text"], "kind": loop["kind"], "mark": mark,
            "note": note, "lines": lines, "from_private": hidden(lines, note),
        })

    for item in items("discussed"):
        lines, text = cited(item), _one_line(item.get("text"), DISCUSSED_MAX)
        if not lines or not text:
            counts["invalid"] += 1
        elif hidden(lines, text):
            counts["withheld"] += 1
        elif len(out["discussed"]) < AI_LIMITS["discussed"]:
            out["discussed"].append({"text": text, "lines": lines})
    return out


def _marks(raw: Any) -> list[dict[str, str]]:
    """Validate the loop marks sent with a propose or finish."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > 200:
        raise ValueError("marks must be a list")
    out, seen = [], set()
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("mark must be an object")
        _keys(item, {"loop_id", "mark", "note"}, {"loop_id", "mark"})
        if item["mark"] not in LOOP_MARKS:
            raise ValueError("mark must be open, done or dropped")
        ident = _text(item["loop_id"], "loop_id")
        if ident in seen:
            raise ValueError("a loop can be marked once")
        seen.add(ident)
        note = _text(item["note"], "note", empty=True).strip() if item.get("note") is not None else ""
        if len(note) > 500:
            raise ValueError("mark note must be at most 500 characters")
        out.append({"loop_id": ident, "mark": item["mark"], "note": note})
    return out


def _loop_fields(raw: Any, *, partial: bool = False) -> dict[str, Any]:
    """Validate loop fields from a mutation; returns only the supplied, cleaned keys."""
    if not isinstance(raw, dict):
        raise ValueError("loop must be an object")
    out: dict[str, Any] = {}
    if "text" in raw or not partial:
        out["text"] = _text(raw.get("text"), "loop text").strip()
        if len(out["text"]) > 500:
            raise ValueError("loop text must be at most 500 characters")
    if "kind" in raw or not partial:
        if raw.get("kind") not in LOOP_KINDS:
            raise ValueError("invalid loop kind")
        out["kind"] = raw["kind"]
    if "owner" in raw:
        if raw["owner"] not in (None, "") + LOOP_OWNERS:
            raise ValueError("loop owner must be me or member")
        out["owner"] = raw["owner"] or None
    if "due" in raw:
        out["due"] = _day(raw["due"], "due") if raw["due"] else None
    if "jira_key" in raw:
        key = (raw["jira_key"] or "").strip() or None
        if key and not _JIRA_FULL_RE.fullmatch(key):
            raise ValueError("invalid jira_key")
        out["jira_key"] = key
    if "private" in raw:
        if not isinstance(raw["private"], bool):
            raise ValueError("private must be a boolean")
        out["private"] = int(raw["private"])
    return out


class TeamLoopsMixin:
    # -- projections -----------------------------------------------------

    def _loop_events(self, conn, loop_id: str | None = None) -> dict[str, list[dict]]:
        sql = "SELECT * FROM loop_events" + (" WHERE loop_id=?" if loop_id else "")
        events: dict[str, list[dict]] = {}
        for row in conn.execute(sql + " ORDER BY event_id", (loop_id,) if loop_id else ()):
            events.setdefault(row["loop_id"], []).append(dict(row))
        return events

    def _loop_projection(self, row, events: list[dict], audience: str) -> dict | None:
        loop = dict(row)
        if audience != "private" and loop["private"]:
            return None
        carried = {e["meeting_id"] for e in events if e["event"] == "carried" and e["meeting_id"]}
        out = {k: loop[k] for k in (
            "loop_id", "member_key", "text", "kind", "owner", "status", "opened_meeting_id",
            "closed_meeting_id", "due", "jira_key", "opened_at", "closed_at",
        )}
        out["private"] = bool(loop["private"])
        out["carried"] = len(carried)
        out["legacy"] = bool(loop["legacy_item_id"])
        if audience == "private":
            out["revision"] = domain_db.revision(loop)
            out["events"] = [{k: e[k] for k in ("meeting_id", "event", "note", "at")} for e in events]
        else:
            # Event notes are the lead's working text; shared readers get the timeline only.
            out["events"] = [{k: e[k] for k in ("meeting_id", "event", "at")} for e in events]
        return out

    def _loop_one(self, conn, loop_id: str) -> dict:
        row = conn.execute("SELECT * FROM loops WHERE loop_id=?", (loop_id,)).fetchone()
        if row is None:
            raise ValueError(f"loop not found: {loop_id}")
        return self._loop_projection(row, self._loop_events(conn, loop_id).get(loop_id, []), "private")

    def _oo_meeting(self, row, audience: str, *, notes: bool = False) -> dict | None:
        legacy = row["source_kind"] != NOTEPAD
        done = legacy or row["state"] != "working"
        if audience != "private":
            if legacy or not done or not (row["shared_summary"] or "").strip():
                return None
            return {"meeting_id": row["meeting_id"], "member_key": row["member_key"],
                    "meeting_date": row["meeting_date"], "state": "done", "legacy": False,
                    "recap": row["shared_summary"]}
        out = {
            "meeting_id": row["meeting_id"], "member_key": row["member_key"],
            "meeting_date": row["meeting_date"], "title": row["title"],
            "source_kind": row["source_kind"], "legacy": legacy,
            "state": "done" if done else "draft", "recap": row["shared_summary"] or "",
            "private_summary": row["private_summary"] or "" if legacy else "",
            "recap_copied_at": row["recap_copied_at"], "prep_ref": row["prep_ref"],
            "notes_chars": len(row["notes_raw"] or ""), "notes_hash": notes_hash(row["notes_raw"]),
            "has_notes": row["notes_raw"] is not None,
            "created_at": row["created_at"], "updated_at": row["updated_at"],
        }
        if notes:
            out["notes"] = row["notes_raw"] or ""
            if not legacy:
                parsed = parse_notes(row["notes_raw"])
                out["parsed"] = parsed
                out["read_back"] = [p for p in parsed if p["kind"] != "note" and not p["private"]]
        return out

    def one_on_one_payload(self, conn, audience: str, when: date) -> dict:
        """Per-member Open Loops, 1:1 history and stats for the portal payload."""
        events = self._loop_events(conn)
        members: dict[str, dict] = {
            row["member_key"]: {"loops": [], "meetings": [], "draft": None}
            for row in conn.execute("SELECT member_key FROM members")
        }
        for row in conn.execute(
            "SELECT * FROM loops ORDER BY status='open' DESC, opened_at DESC, created_at DESC, loop_id"
        ):
            projected = self._loop_projection(row, events.get(row["loop_id"], []), audience)
            if projected is not None and row["member_key"] in members:
                members[row["member_key"]]["loops"].append(projected)
        for row in conn.execute(
            """SELECT * FROM meetings WHERE deleted_at IS NULL AND session_type='one_on_one'
            ORDER BY meeting_date IS NULL, meeting_date DESC, created_at DESC, meeting_id"""
        ):
            projected = self._oo_meeting(row, audience)
            if projected is None or row["member_key"] not in members:
                continue
            entry = members[row["member_key"]]
            entry["meetings"].append(projected)
            if projected["state"] == "draft" and entry["draft"] is None:
                entry["draft"] = projected["meeting_id"]
        for entry in members.values():
            open_loops = [l for l in entry["loops"] if l["status"] == "open"]
            blockers = [l["opened_at"] for l in open_loops if l["kind"] == "blocker" and l["opened_at"]]
            dated = [m["meeting_date"] for m in entry["meetings"]
                     if m["meeting_date"] and m["state"] == "done"]
            entry["stats"] = {
                "last_date": max(dated) if dated else None,
                "days_since_last": (when - date.fromisoformat(max(dated))).days if dated else None,
                "open": len(open_loops),
                "open_me": sum(l["kind"] == "action" and l["owner"] == "me" for l in open_loops),
                "open_member": sum(l["kind"] == "action" and l["owner"] != "me" for l in open_loops),
                "open_blockers": len([l for l in open_loops if l["kind"] == "blocker"]),
                "oldest_blocker_since": min(blockers) if blockers else None,
                "max_carried": max((l["carried"] for l in open_loops), default=0),
            }
        return {"markers": MARKERS, "kinds": list(LOOP_KINDS), "members": members}

    # -- helpers ---------------------------------------------------------

    def _oo_row(self, conn, ident: Any, *, draft: bool | None = None):
        row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?", (_text(ident, "id"),)).fetchone()
        if row is None or row["deleted_at"] is not None:
            raise ValueError("1:1 not found")
        if row["source_kind"] != NOTEPAD:
            if draft is None:
                return row
            raise ValueError("this 1:1 was logged with the old form; edit it in the Log")
        if draft is True and row["state"] != "working":
            raise ValueError("this 1:1 is finished; reopen it to edit")
        if draft is False and row["state"] == "working":
            raise ValueError("this 1:1 is still a draft")
        return row

    def _oo_names(self, conn, member_key: str) -> tuple[str, str]:
        member = conn.execute("SELECT * FROM members WHERE member_key=?", (member_key,)).fetchone()
        lead = conn.execute(
            "SELECT display_name FROM members WHERE roster_role='lead' ORDER BY member_key LIMIT 1"
        ).fetchone()
        lead_name = lead[0] if lead else MANAGER_NAME
        if member["roster_role"] == "lead":
            return member["display_name"], MANAGER_NAME
        return member["display_name"], lead_name

    def _loop_event(self, conn, loop_id: str, meeting_id: str | None, event: str,
                    note: str | None, stamp: str) -> None:
        conn.execute(
            "INSERT INTO loop_events(loop_id,meeting_id,event,note,at) VALUES(?,?,?,?,?)",
            (loop_id, meeting_id, event, note or None, stamp),
        )

    def _loop_insert(self, conn, member_key: str, fields: dict, meeting, stamp: str,
                     *, note: str | None = None) -> str:
        ident = f"loop-{uuid4().hex}"
        day = (meeting["meeting_date"] if meeting is not None else None) or stamp[:10]
        meeting_id = meeting["meeting_id"] if meeting is not None else None
        decided = fields["kind"] == "decision"
        conn.execute(
            """INSERT INTO loops(loop_id,member_key,text,kind,owner,status,opened_meeting_id,
            closed_meeting_id,due,jira_key,private,opened_at,closed_at,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (ident, member_key, fields["text"], fields["kind"], fields.get("owner"),
             "done" if decided else "open", meeting_id, meeting_id if decided else None,
             fields.get("due"), fields.get("jira_key"), fields.get("private", 0), day,
             day if decided else None, stamp, stamp),
        )
        self._loop_event(conn, ident, meeting_id, "opened", note, stamp)
        if decided:
            self._loop_event(conn, ident, meeting_id, "done", "decision recorded", stamp)
        return ident

    def _loop_close(self, conn, loop, status: str, meeting, note: str | None, stamp: str) -> None:
        day = (meeting["meeting_date"] if meeting is not None else None) or stamp[:10]
        meeting_id = meeting["meeting_id"] if meeting is not None else None
        conn.execute(
            "UPDATE loops SET status=?,closed_meeting_id=?,closed_at=?,updated_at=? WHERE loop_id=?",
            (status, meeting_id, day, stamp, loop["loop_id"]),
        )
        self._loop_event(conn, loop["loop_id"], meeting_id, status, note, stamp)

    def _loop_reopen(self, conn, loop, meeting_id: str | None, note: str | None, stamp: str) -> None:
        conn.execute(
            "UPDATE loops SET status='open',closed_meeting_id=NULL,closed_at=NULL,updated_at=? "
            "WHERE loop_id=?", (stamp, loop["loop_id"]),
        )
        self._loop_event(conn, loop["loop_id"], meeting_id, "reopened", note, stamp)

    def _loop_carry(self, conn, loop_id: str, meeting_id: str, stamp: str) -> bool:
        seen = conn.execute(
            "SELECT 1 FROM loop_events WHERE loop_id=? AND meeting_id=? AND event='carried'",
            (loop_id, meeting_id),
        ).fetchone()
        if not seen:
            self._loop_event(conn, loop_id, meeting_id, "carried", None, stamp)
        return not seen

    # -- 1:1 lifecycle ---------------------------------------------------

    def _oo_start(self, data: dict) -> dict:
        _keys(data, {"member_key", "meeting_date"}, {"member_key"})
        day = _day(data.get("meeting_date") or date.today().isoformat(), "meeting_date")
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            member = conn.execute(
                "SELECT * FROM members WHERE member_key=?", (data["member_key"],)
            ).fetchone()
            if not member:
                raise ValueError("member not found")
            draft = conn.execute(
                """SELECT * FROM meetings WHERE member_key=? AND source_kind=? AND state='working'
                AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1""",
                (data["member_key"], NOTEPAD),
            ).fetchone()
            if draft is not None:
                return {**self._oo_meeting(draft, "private", notes=True), "resumed": True}
            ident = f"mtg-{uuid4().hex}"
            counterpart = MANAGER_NAME if member["roster_role"] == "lead" else member["display_name"]
            conn.execute(
                """INSERT INTO meetings(
                  meeting_id,member_key,meeting_date,title,session_type,state,source_kind,
                  source_path,source_hash,full_markdown,notes_raw,created_at,updated_at
                ) VALUES(?,?,?,?,'one_on_one','working',?,'',?,'','',?,?)""",
                (ident, data["member_key"], day, f"1:1 with {counterpart} - {day}", NOTEPAD,
                 notes_hash(""), stamp, stamp),
            )
            domain_db.audit(conn, "meeting", ident, "one-on-one-start",
                            {"member_key": data["member_key"], "meeting_date": day})
            row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?", (ident,)).fetchone()
            return {**self._oo_meeting(row, "private", notes=True), "resumed": False}

    def _oo_get(self, data: dict) -> dict:
        _keys(data, {"id"}, {"id"})
        with self.connect() as conn:
            return self._oo_meeting(self._oo_row(conn, data["id"]), "private", notes=True)

    def _oo_notes(self, data: dict) -> dict:
        _keys(data, {"id", "notes", "base", "force", "meeting_date"}, {"id", "notes"})
        notes = _text(data["notes"], "notes", empty=True)
        if len(notes) > NOTES_MAX:
            raise ValueError(f"notes must be at most {NOTES_MAX} characters")
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = self._oo_row(conn, data["id"], draft=True)
            if (data.get("base") is not None and not data.get("force")
                    and data["base"] != notes_hash(row["notes_raw"])):
                raise ValueError("stale revision; the notes changed in another window")
            day = row["meeting_date"]
            if data.get("meeting_date") and data["meeting_date"] != day:
                day = _day(data["meeting_date"], "meeting_date")
                title = row["title"]
                if title.endswith(f" - {row['meeting_date']}"):
                    title = title[: -len(row["meeting_date"])] + day
                conn.execute("UPDATE meetings SET meeting_date=?,title=? WHERE meeting_id=?",
                             (day, title, row["meeting_id"]))
            conn.execute(
                "UPDATE meetings SET notes_raw=?,source_hash=?,updated_at=? WHERE meeting_id=?",
                (notes, notes_hash(notes), stamp, row["meeting_id"]),
            )
            row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?", (row["meeting_id"],)).fetchone()
            return self._oo_meeting(row, "private", notes=True) | {"saved_at": stamp}

    def _oo_mark(self, data: dict) -> dict:
        _keys(data, {"id", "loop_id", "mark", "note"}, {"id", "loop_id", "mark"})
        if data["mark"] not in LOOP_MARKS:
            raise ValueError("mark must be open, done or dropped")
        note = _text(data["note"], "note", empty=True).strip() if data.get("note") is not None else ""
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            meeting = self._oo_row(conn, data["id"], draft=True)
            ident = self._oo_apply_mark(conn, meeting, _text(data["loop_id"], "loop_id"),
                                        data["mark"], note, stamp)
            return self._loop_one(conn, ident)

    def _oo_member_loop(self, conn, meeting, loop_id: str):
        loop = conn.execute("SELECT * FROM loops WHERE loop_id=?", (loop_id,)).fetchone()
        if loop is None or loop["member_key"] != meeting["member_key"]:
            raise ValueError("loop not found for this member")
        if loop["status"] != "open" and loop["closed_meeting_id"] != meeting["meeting_id"]:
            raise ValueError("loop was already closed outside this 1:1")
        return loop

    def _oo_apply_mark(self, conn, meeting, loop_id: str, mark: str, note: str, stamp: str) -> str:
        loop = self._oo_member_loop(conn, meeting, loop_id)
        if mark == "open":
            if loop["status"] != "open":
                self._loop_reopen(conn, loop, meeting["meeting_id"], None, stamp)
            self._loop_carry(conn, loop["loop_id"], meeting["meeting_id"], stamp)
            if note:
                self._loop_event(conn, loop["loop_id"], meeting["meeting_id"], "progress", note, stamp)
        elif loop["status"] != mark:
            if loop["status"] != "open":
                self._loop_reopen(conn, loop, meeting["meeting_id"], None, stamp)
            self._loop_close(conn, loop, mark, meeting, note, stamp)
        elif note:
            self._loop_event(conn, loop["loop_id"], meeting["meeting_id"], "progress", note, stamp)
        return loop["loop_id"]

    def _oo_closed_here(self, conn, meeting_id: str) -> list[dict]:
        return [dict(r) for r in conn.execute(
            "SELECT * FROM loops WHERE closed_meeting_id=? AND opened_meeting_id IS NOT ? "
            "ORDER BY closed_at,loop_id", (meeting_id, meeting_id),
        )]

    def _oo_propose(self, data: dict) -> dict:
        _keys(data, {"id", "loops", "discussed", "marks"}, {"id"})
        marks = _marks(data.get("marks"))
        with self.connect() as conn:
            meeting = self._oo_row(conn, data["id"], draft=True)
            discussed, withheld = clean_discussed(data.get("discussed"), meeting["notes_raw"])
            closed = {l["loop_id"]: l for l in self._oo_closed_here(conn, meeting["meeting_id"])}
            for mark in marks:
                loop = self._oo_member_loop(conn, meeting, mark["loop_id"])
                closed.pop(loop["loop_id"], None)
                if mark["mark"] != "open":
                    closed[loop["loop_id"]] = dict(loop) | {"status": mark["mark"]}
            parsed = parse_notes(meeting["notes_raw"])
            proposals = proposals_from(parsed)
            taken = {(r["kind"], _squash(r["text"])) for r in conn.execute(
                "SELECT kind,text FROM loops WHERE opened_meeting_id=?", (meeting["meeting_id"],)
            )}
            for p in proposals:
                p["exists"] = (p["kind"], _squash(p["text"])) in taken
            chosen = data.get("loops")
            if chosen is None:
                chosen = [p for p in proposals if not p["exists"]]
            elif not isinstance(chosen, list):
                raise ValueError("loops must be a list")
            else:
                chosen = [_loop_fields(c) | {"private": bool(c.get("private"))} for c in chosen]
            member_name, lead_name = self._oo_names(conn, meeting["member_key"])
            return {
                "meeting_id": meeting["meeting_id"], "notes_hash": notes_hash(meeting["notes_raw"]),
                "proposals": proposals,
                "read_back": [p for p in parsed if p["kind"] != "note" and not p["private"]],
                "discussed": discussed, "withheld": withheld,
                "recap": build_recap(member_name, lead_name, meeting["meeting_date"], chosen,
                                     list(closed.values()), discussed),
            }

    def _oo_finish(self, data: dict) -> dict:
        _keys(data, {"id", "loops", "recap", "base", "marks"}, {"id", "loops", "recap"})
        if not isinstance(data["loops"], list):
            raise ValueError("loops must be a list")
        recap = _text(data["recap"], "recap", empty=True).strip()
        marks = _marks(data.get("marks"))
        accepted = [_loop_fields(raw) for raw in data["loops"]]
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            meeting = self._oo_row(conn, data["id"], draft=True)
            if data.get("base") is not None and data["base"] != notes_hash(meeting["notes_raw"]):
                raise ValueError("stale revision; the notes changed in another window")
            leaks = private_leaks(recap, meeting["notes_raw"])
            leaks += [f["text"] for f in accepted
                      if f.get("private") and len(_squash(f["text"])) >= 8
                      and _squash(f["text"]) in _squash(recap)]
            if leaks:
                raise ValueError(
                    "the recap contains a private line; remove it from the recap or unmark it: "
                    + leaks[0][:60]
                )
            taken = {(r["kind"], _squash(r["text"])) for r in conn.execute(
                "SELECT kind,text FROM loops WHERE opened_meeting_id=?", (meeting["meeting_id"],)
            )}
            for mark in marks:
                self._oo_apply_mark(conn, meeting, mark["loop_id"], mark["mark"], mark["note"], stamp)
            before = {r[0] for r in conn.execute(
                "SELECT loop_id FROM loops WHERE member_key=? AND status='open'", (meeting["member_key"],)
            )}
            opened = 0
            for fields in accepted:
                if (fields["kind"], _squash(fields["text"])) in taken:
                    continue
                taken.add((fields["kind"], _squash(fields["text"])))
                self._loop_insert(conn, meeting["member_key"], fields, meeting, stamp)
                opened += 1
            carried = sum(self._loop_carry(conn, loop_id, meeting["meeting_id"], stamp)
                          for loop_id in sorted(before))
            conn.execute(
                "UPDATE meetings SET shared_summary=?,state='finalized',finalized=1,updated_at=? "
                "WHERE meeting_id=?", (recap, stamp, meeting["meeting_id"]),
            )
            self._remember_meeting(conn, self._meeting_snapshot(conn, meeting["meeting_id"]))
            domain_db.audit(conn, "meeting", meeting["meeting_id"], "one-on-one-finish", {
                "member_key": meeting["member_key"], "loops_opened": opened,
                "loops_carried": carried, "loops_marked": len(marks), "recap_chars": len(recap),
            })
            row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?", (meeting["meeting_id"],)).fetchone()
            return self._oo_meeting(row, "private", notes=True) | {
                "loops_opened": opened, "loops_carried": carried, "loops_marked": len(marks),
            }

    def _oo_prep_ref(self, data: dict) -> dict:
        """Record which prep text (Confluence page id and version, or a paste) the lead had."""
        _keys(data, {"id", "prep_ref"}, {"id", "prep_ref"})
        ref = _text(data["prep_ref"], "prep_ref", empty=True).strip()
        if len(ref) > 200 or "\n" in ref:
            raise ValueError("prep_ref must be one line of at most 200 characters")
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            meeting = self._oo_row(conn, data["id"], draft=True)
            conn.execute("UPDATE meetings SET prep_ref=? WHERE meeting_id=?",
                         (ref or None, meeting["meeting_id"]))
            row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?", (meeting["meeting_id"],)).fetchone()
            return self._oo_meeting(row, "private")

    def one_on_one_context(self, *, meeting_id: str | None = None,
                           member_key: str | None = None) -> dict:
        """What an AI pass or prep digest may read about one member. Private; read-only."""
        with self.connect() as conn:
            meeting = self._oo_row(conn, meeting_id, draft=True) if meeting_id else None
            member_key = meeting["member_key"] if meeting is not None else member_key
            if not conn.execute("SELECT 1 FROM members WHERE member_key=?", (member_key,)).fetchone():
                raise ValueError("member not found")
            member_name, lead_name = self._oo_names(conn, member_key)
            events = self._loop_events(conn)
            loops = []
            for row in conn.execute(
                "SELECT * FROM loops WHERE member_key=? AND status='open' ORDER BY opened_at,created_at,loop_id",
                (member_key,),
            ):
                loop = self._loop_projection(row, events.get(row["loop_id"], []), "private")
                loops.append({k: loop[k] for k in (
                    "loop_id", "text", "kind", "owner", "due", "jira_key", "private", "opened_at", "carried",
                )} | {"ref": f"L{len(loops) + 1}"})
            last = conn.execute(
                """SELECT meeting_date,shared_summary FROM meetings WHERE member_key=? AND source_kind=?
                AND state!='working' AND deleted_at IS NULL AND COALESCE(shared_summary,'')!=''
                ORDER BY meeting_date DESC, created_at DESC LIMIT 1""", (member_key, NOTEPAD),
            ).fetchone()
            out = {
                "member_key": member_key, "member_name": member_name, "lead_name": lead_name,
                "open_loops": loops,
                "last_recap": {"meeting_date": last["meeting_date"], "recap": last["shared_summary"]}
                if last else None,
            }
            if meeting is not None:
                out |= {
                    "meeting_id": meeting["meeting_id"], "meeting_date": meeting["meeting_date"],
                    "notes": meeting["notes_raw"] or "", "notes_hash": notes_hash(meeting["notes_raw"]),
                    "taken": [(r["kind"], r["text"]) for r in conn.execute(
                        "SELECT kind,text FROM loops WHERE opened_meeting_id=?", (meeting["meeting_id"],)
                    )],
                }
            return out

    def _oo_reopen(self, data: dict) -> dict:
        _keys(data, {"id"}, {"id"})
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            meeting = self._oo_row(conn, data["id"], draft=False)
            other = conn.execute(
                """SELECT 1 FROM meetings WHERE member_key=? AND source_kind=? AND state='working'
                AND deleted_at IS NULL""", (meeting["member_key"], NOTEPAD),
            ).fetchone()
            if other:
                raise ValueError("finish or discard the open draft for this member first")
            conn.execute(
                "UPDATE meetings SET state='working',finalized=0,updated_at=? WHERE meeting_id=?",
                (stamp, meeting["meeting_id"]),
            )
            domain_db.audit(conn, "meeting", meeting["meeting_id"], "one-on-one-reopen",
                            {"member_key": meeting["member_key"]})
            row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?", (meeting["meeting_id"],)).fetchone()
            return self._oo_meeting(row, "private", notes=True)

    def _oo_recap_copied(self, data: dict) -> dict:
        _keys(data, {"id"}, {"id"})
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            meeting = self._oo_row(conn, data["id"], draft=False)
            conn.execute("UPDATE meetings SET recap_copied_at=? WHERE meeting_id=?",
                         (stamp, meeting["meeting_id"]))
            row = conn.execute("SELECT * FROM meetings WHERE meeting_id=?", (meeting["meeting_id"],)).fetchone()
            return self._oo_meeting(row, "private")

    def _oo_discard(self, data: dict) -> dict:
        _keys(data, {"id"}, {"id"})
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            meeting = self._oo_row(conn, data["id"], draft=True)
            ident = meeting["meeting_id"]
            if conn.execute("SELECT 1 FROM loops WHERE opened_meeting_id=?", (ident,)).fetchone():
                raise ValueError("this 1:1 already opened loops; finish it instead of discarding")
            reopened = 0
            for loop in conn.execute("SELECT * FROM loops WHERE closed_meeting_id=?", (ident,)).fetchall():
                self._loop_reopen(conn, loop, None, "1:1 draft discarded", stamp)
                reopened += 1
            conn.execute("UPDATE meetings SET deleted_at=?,updated_at=? WHERE meeting_id=?",
                         (stamp, stamp, ident))
            domain_db.audit(conn, "meeting", ident, "one-on-one-discard", {
                "member_key": meeting["member_key"], "loops_reopened": reopened,
            })
            return {"meeting_id": ident, "deleted_at": stamp, "loops_reopened": reopened}

    # -- loops outside a meeting -----------------------------------------

    def _loop_add(self, data: dict) -> dict:
        allowed = {"member_key", "text", "kind", "owner", "due", "jira_key", "private", "note"}
        _keys(data, allowed, {"member_key", "text", "kind"})
        fields = _loop_fields({k: v for k, v in data.items() if k not in {"member_key", "note"}})
        note = _text(data["note"], "note", empty=True).strip() if data.get("note") is not None else None
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if not conn.execute("SELECT 1 FROM members WHERE member_key=?", (data["member_key"],)).fetchone():
                raise ValueError("member not found")
            ident = self._loop_insert(conn, data["member_key"], fields, None, stamp, note=note)
            domain_db.audit(conn, "loop", ident, "add",
                            {"member_key": data["member_key"], "kind": fields["kind"]})
            return self._loop_one(conn, ident)

    def _loop_set(self, data: dict) -> dict:
        allowed = {"id", "revision", "text", "kind", "owner", "due", "jira_key", "private",
                   "status", "note"}
        _keys(data, allowed, {"id", "revision"})
        fields = _loop_fields({k: v for k, v in data.items()
                               if k not in {"id", "revision", "status", "note"}}, partial=True)
        status = data.get("status")
        if status is not None and status not in LOOP_STATUSES:
            raise ValueError("invalid loop status")
        note = _text(data["note"], "note", empty=True).strip() if data.get("note") is not None else ""
        stamp = _stamp()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            loop = conn.execute("SELECT * FROM loops WHERE loop_id=?", (_text(data["id"], "id"),)).fetchone()
            if loop is None:
                raise ValueError("loop not found")
            if domain_db.revision(dict(loop)) != data["revision"]:
                raise ValueError("stale revision; re-read the loop before saving")
            changed = sorted(k for k, v in fields.items() if loop[k] != v)
            if changed:
                conn.execute(
                    f"UPDATE loops SET {','.join(k + '=?' for k in changed)},updated_at=? WHERE loop_id=?",
                    (*[fields[k] for k in changed], stamp, loop["loop_id"]),
                )
                self._loop_event(conn, loop["loop_id"], None, "edited", ", ".join(changed), stamp)
            if status is not None and status != loop["status"]:
                if status == "open":
                    self._loop_reopen(conn, loop, None, note, stamp)
                else:
                    if loop["status"] != "open":
                        self._loop_reopen(conn, loop, None, None, stamp)
                    self._loop_close(conn, loop, status, None, note, stamp)
            elif note:
                self._loop_event(conn, loop["loop_id"], None, "progress", note, stamp)
            elif not changed:
                raise ValueError("nothing to change")
            domain_db.audit(conn, "loop", loop["loop_id"], "set", {
                "member_key": loop["member_key"], "fields": changed, "status": status,
            })
            return self._loop_one(conn, loop["loop_id"])

    def loops_mutate(self, action: str, data: dict) -> dict | None:
        """Dispatch a 1:1 or loop mutation; ``None`` when the action is not one."""
        handler = {
            "one-on-one-start": self._oo_start, "one-on-one-get": self._oo_get,
            "one-on-one-notes": self._oo_notes, "one-on-one-mark": self._oo_mark,
            "one-on-one-propose": self._oo_propose, "one-on-one-finish": self._oo_finish,
            "one-on-one-reopen": self._oo_reopen, "one-on-one-recap-copied": self._oo_recap_copied,
            "one-on-one-discard": self._oo_discard, "one-on-one-prep-ref": self._oo_prep_ref,
            "loop-add": self._loop_add, "loop-set": self._loop_set,
        }.get(action)
        if handler is None:
            return None
        entity = handler(data)
        return {"ok": True, "action": action,
                "id": entity.get("loop_id") or entity.get("meeting_id"),
                "revision": entity.get("revision"), "entity": entity}

    # -- migration of the old log ----------------------------------------

    def _legacy_notes(self, meeting, entries: list, lead: str | None) -> str:
        """Rebuild a notepad text from an old meeting's entries and narrative."""
        narrative = meeting["full_markdown"] or ""
        lines: list[str] = []
        for e in entries:
            body = (e["body"] or "").strip()
            if not body or (narrative and body[:40] in narrative):
                continue
            fields = json.loads(e["fields_json"]) if e["fields_json"] else {}
            marker = {"decision": "=", "roadblock": "!"}.get(e["tag"], "")
            if e["tag"] == "action":
                marker = "*" if fields.get("owner") == "me" else ">"
            private = e["visibility"] != "shared" or e["tag"] == "personal"
            prefix = ("(p) " if private else "") + (marker + " " if marker else "")
            extras = [f"{k}: {v}" for k, v in fields.items()
                      if isinstance(v, str) and v.strip() and v.strip() != body
                      and k in {"outcome", "impact", "unblocker_name", "description", "rationale",
                                "jira_key", "target_date", "blocker", "note", "activity"}
                      and v.strip() not in body]
            first, *rest = body.splitlines()
            lines.append(prefix + first)
            for more in rest + extras:
                if more.strip():
                    lines.append(("(p) " if private else "") + "    " + more.strip())
        notes = "\n".join(lines)
        if narrative:
            notes = (notes + "\n\n" if notes else "") + narrative
        return notes

    def loops_migrate(self, apply: bool = False) -> dict:
        """Turn the old log (tracked items, assignments, entries) into closed loop history.

        Start clean: nothing is left open. Old tables are read, never changed;
        only ``meetings.notes_raw`` is filled and ``loops`` / ``loop_events``
        are written. The preview runs the same code and rolls back.
        """
        stamp = _stamp()
        today = stamp[:10]
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            done = conn.execute("SELECT COUNT(*) FROM loops WHERE legacy_item_id IS NOT NULL").fetchone()[0]
            if done:
                conn.execute("ROLLBACK")
                if apply:
                    raise ValueError(f"the old log was already migrated ({done} loops)")
                return {"applied": False, "already_migrated": done}
            lead = self._lead_key(conn)
            summary: dict[str, Any] = {
                "applied": apply, "meetings": [], "loops": 0, "open_loops": 0,
                "by_kind": {}, "by_status": {}, "by_member": {}, "private_loops": 0,
                "events": 0, "skipped": {}, "notes_filled": 0, "notes_chars": 0,
            }
            meetings = {r["meeting_id"]: r for r in conn.execute(
                "SELECT * FROM meetings WHERE deleted_at IS NULL AND source_kind!=?", (NOTEPAD,)
            )}
            per_meeting: dict[str, int] = {}
            for item in conn.execute("SELECT * FROM tracked_items ORDER BY created_at,item_id").fetchall():
                kind = {"action": "action", "roadblock": "blocker", "decision": "decision"}.get(
                    item["item_type"], "topic")
                if item["item_type"] == "personal":
                    summary["skipped"]["personal (kept as a private note line)"] = (
                        summary["skipped"].get("personal (kept as a private note line)", 0) + 1)
                    continue
                task = None
                if item["record_type"] == "assignment" and item["record_id"]:
                    task = conn.execute("SELECT * FROM assignments WHERE assignment_id=?",
                                        (item["record_id"],)).fetchone()
                was = (task["status"] if task else item["status"]) or "unspecified"
                if was == "done":
                    status, closing = "done", "done before migration"
                elif kind == "decision":
                    status, closing = "done", "decision recorded"
                elif was == "unspecified":
                    status, closing = "done", "history record, no status was tracked"
                else:
                    status, closing = "dropped", f"closed at migration, was {was}"
                full = ((task["title"] if task else None) or item["body"] or "").strip() or "(no text)"
                text = full if len(full) <= 500 else full[:499] + "…"
                if task:
                    owner = "me" if task["member_key"] == lead else "member"
                else:
                    owner = item["owner"] if item["owner"] in LOOP_OWNERS else None
                due = (task["target_date"] if task else None) or item["target_date"]
                try:
                    due = _day(due, "due") if due else None
                except ValueError:
                    due = None
                key = (task["jira_key"] if task else None) or ""
                key = key if _JIRA_FULL_RE.fullmatch(key) else None
                private = int((task["visibility"] if task else item["visibility"]) != "shared")
                origin = meetings.get(item["origin_meeting_id"] or "")
                origin_id = origin["meeting_id"] if origin is not None else None
                opened_at = (origin["meeting_date"] if origin is not None else None) or item["created_at"][:10]
                in_meeting = kind == "decision" and origin_id
                if status == "done" and task is not None:
                    closed_at = (task["updated_at"] or stamp)[:10]
                elif in_meeting or was == "unspecified":
                    closed_at = opened_at
                else:
                    closed_at = today
                ident = "loop-" + item["item_id"].removeprefix("item-")
                conn.execute(
                    """INSERT INTO loops(loop_id,member_key,text,kind,owner,status,opened_meeting_id,
                    closed_meeting_id,due,jira_key,private,legacy_item_id,legacy_assignment_id,
                    opened_at,closed_at,created_at,updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (ident, item["member_key"], text, kind, owner, status, origin_id,
                     origin_id if in_meeting else None, due, key, private, item["item_id"],
                     task["assignment_id"] if task else None, opened_at, closed_at,
                     item["created_at"], stamp),
                )
                legacy = [f"migrated from {item['item_type']} {item['item_id']}",
                          f"priority={(task['priority'] if task else item['priority'])}"]
                if task:
                    legacy += [f"task={task['assignment_id']}", f"task kind={task['kind']}",
                               f"category={task['category']}", f"owner label={task['owner_label']}"]
                if item["follow_up"]:
                    legacy.append("follow-up was set")
                self._loop_event(conn, ident, origin_id, "opened", "; ".join(legacy), item["created_at"])
                events = 1
                details = [full if text != full else None,
                           (task["description"] if task else None), (task["outcome"] if task else None)]
                for detail in details:
                    if detail and detail.strip():
                        self._loop_event(conn, ident, None, "progress", detail.strip(), item["created_at"])
                        events += 1
                for update in conn.execute(
                    "SELECT note,created_at FROM item_updates WHERE item_id=? ORDER BY created_at",
                    (item["item_id"],),
                ).fetchall() + (conn.execute(
                    "SELECT note,created_at FROM assignment_updates WHERE assignment_id=? ORDER BY created_at",
                    (task["assignment_id"],),
                ).fetchall() if task else []):
                    self._loop_event(conn, ident, None, "progress", update["note"], update["created_at"])
                    events += 1
                for seen in conn.execute(
                    """SELECT DISTINCT e.meeting_id FROM meeting_entries e JOIN meetings m USING(meeting_id)
                    WHERE e.item_id=? AND e.meeting_id IS NOT ? AND m.deleted_at IS NULL
                    ORDER BY m.meeting_date,e.meeting_id""", (item["item_id"], origin_id),
                ).fetchall():
                    self._loop_event(conn, ident, seen[0], "carried", None, item["created_at"])
                    events += 1
                self._loop_event(conn, ident, origin_id if in_meeting else None, status, closing,
                                 stamp if closed_at == today else item["created_at"])
                events += 1
                summary["loops"] += 1
                summary["events"] += events
                summary["private_loops"] += private
                summary["open_loops"] += status == "open"
                for bucket, value in (("by_kind", kind), ("by_status", status),
                                      ("by_member", item["member_key"])):
                    summary[bucket][value] = summary[bucket].get(value, 0) + 1
                if origin_id:
                    per_meeting[origin_id] = per_meeting.get(origin_id, 0) + 1
            for meeting in sorted(meetings.values(), key=lambda m: (
                    m["member_key"] or "", m["meeting_date"] or "", m["meeting_id"])):
                entries = conn.execute(
                    "SELECT * FROM meeting_entries WHERE meeting_id=? ORDER BY position,created_at,entry_id",
                    (meeting["meeting_id"],),
                ).fetchall()
                notes = self._legacy_notes(meeting, entries, lead)
                filled = meeting["notes_raw"] is None
                if filled:
                    conn.execute("UPDATE meetings SET notes_raw=? WHERE meeting_id=?",
                                 (notes, meeting["meeting_id"]))
                    summary["notes_filled"] += 1
                    summary["notes_chars"] += len(notes)
                summary["meetings"].append({
                    "meeting_id": meeting["meeting_id"], "member_key": meeting["member_key"],
                    "meeting_date": meeting["meeting_date"], "source_kind": meeting["source_kind"],
                    "entries": len(entries), "loops": per_meeting.get(meeting["meeting_id"], 0),
                    "notes_lines": len(notes.splitlines()), "notes_chars": len(notes),
                    "notes_hash": notes_hash(notes), "notes_filled": filled,
                    "has_recap": bool((meeting["shared_summary"] or "").strip()),
                })
            summary["source"] = {
                "tracked_items": conn.execute("SELECT COUNT(*) FROM tracked_items").fetchone()[0],
                "assignments": conn.execute("SELECT COUNT(*) FROM assignments").fetchone()[0],
                "meetings": len(meetings),
                "entries": conn.execute("SELECT COUNT(*) FROM meeting_entries").fetchone()[0],
            }
            if apply:
                domain_db.audit(conn, "team-store", "", "loops-migrate", {
                    k: summary[k] for k in ("loops", "open_loops", "by_kind", "by_status",
                                            "events", "notes_filled", "source")
                })
            else:
                conn.execute("ROLLBACK")
        return summary
