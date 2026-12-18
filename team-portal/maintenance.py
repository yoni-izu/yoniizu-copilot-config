#!/usr/bin/env python3
"""Append-only maintenance journal and edit lock for the Team Portal.

The edit lock serialises maintenance sessions: one session at a time may edit,
deploy or restart the portal. It is a lease kept in the journal database, held
across the many short commands of a session, so it survives no process. A lock
whose holder stopped sending heartbeats is stale and the next session takes it
over (see ``_stale``).
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
from domain_db import audit, transaction
from private_paths import private_root


DB_PATH = Path(os.path.expanduser(os.environ.get(
    "PORTAL_MAINTENANCE_DB",
    str(private_root() / "team-portal" / "state" / "portal-maintenance.db"))))
SCHEMA = """
CREATE TABLE IF NOT EXISTS actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent INTEGER REFERENCES actions(id),
    status TEXT NOT NULL CHECK(status IN ('started','completed','failed','blocked')),
    summary TEXT NOT NULL CHECK(length(trim(summary)) > 0),
    component TEXT NOT NULL,
    validation TEXT NOT NULL,
    deployment TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS actions_no_update BEFORE UPDATE ON actions
BEGIN SELECT RAISE(ABORT, 'Maintenance actions are append-only'); END;
CREATE TRIGGER IF NOT EXISTS actions_no_delete BEFORE DELETE ON actions
BEGIN SELECT RAISE(ABORT, 'Maintenance actions are append-only'); END;
CREATE TABLE IF NOT EXISTS edit_lock (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    owner TEXT NOT NULL CHECK(length(trim(owner)) > 0),
    summary TEXT NOT NULL CHECK(length(trim(summary)) > 0),
    pid INTEGER,
    pid_start TEXT,
    acquired_at REAL NOT NULL,
    heartbeat_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS edit_lock_lost (
    owner TEXT PRIMARY KEY,
    taken_by TEXT NOT NULL,
    reason TEXT NOT NULL,
    at REAL NOT NULL
);
"""
# Fallback when Settings > Maintenance cannot be read.
LOCK_DEFAULTS = {"lock_lease_min": 45, "lock_dead_grace_min": 10}
LOCK_BUSY_EXIT = 3


class LockError(ValueError):
    """The caller does not hold the edit lock."""


class LockLost(LockError):
    """The caller held the lock until another session took it over or broke it."""


def record(summary: str, status: str, component: str = "portal",
           validation: str = "", deployment: str = "",
           parent: int | None = None) -> int:
    if not summary.strip():
        raise ValueError("Action summary must not be empty")
    with transaction(DB_PATH, SCHEMA) as conn:
        conn.execute("INSERT OR IGNORE INTO meta VALUES('schema_version','1')")
        if parent is not None:
            previous = conn.execute(
                "SELECT status FROM actions WHERE id=?", (parent,)).fetchone()
            if previous is None or previous["status"] != "started":
                raise ValueError("Parent must reference an existing started action")
        cursor = conn.execute(
            "INSERT INTO actions(parent,status,summary,component,validation,deployment) "
            "VALUES(?,?,?,?,?,?)",
            (parent, status, summary.strip(), component, validation, deployment),
        )
        ident = cursor.lastrowid
        audit(conn, "maintenance", str(ident), status,
              {"summary": summary, "parent": parent}, actor="portal-maintainer")
        return ident


def history(limit: int = 20) -> list[dict]:
    if limit < 1:
        raise ValueError("Limit must be positive")
    with transaction(DB_PATH, SCHEMA) as conn:
        return [dict(row) for row in conn.execute(
            "SELECT * FROM actions ORDER BY id DESC LIMIT ?", (limit,))]


def lock_limits() -> tuple[float, float]:
    """Lease and dead-holder grace in seconds (Settings > Maintenance)."""
    values = dict(LOCK_DEFAULTS)
    try:
        import portal_settings
        values.update(portal_settings.load().get("maintenance") or {})
    except Exception:
        pass
    return values["lock_lease_min"] * 60.0, values["lock_dead_grace_min"] * 60.0


def _iso(stamp: float) -> str:
    return datetime.fromtimestamp(stamp, timezone.utc).isoformat(timespec="seconds")


def _process_start(pid: int | None) -> str | None:
    """Kernel start time of a live process (tells a reused PID apart); None when gone."""
    if pid is None:
        return None
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[19]
    except (OSError, IndexError):
        return None


def _identity(owner: str | None, pid: int | None) -> tuple[str, int | None, str | None]:
    """Session that asks for the lock and its agent process, if known."""
    owner = (owner or os.environ.get("CLAUDE_CODE_SESSION_ID", "")).strip()
    if not owner:
        raise ValueError("No session identity: pass --owner (CLAUDE_CODE_SESSION_ID is not set)")
    if pid is None and os.environ.get("CLAUDE_PID", "").isdigit():
        pid = int(os.environ["CLAUDE_PID"])
    start = _process_start(pid)
    return owner, (pid if start is not None else None), start


def _stale(row, now: float) -> str | None:
    """Why another session may take the lock over, or None while it is live.

    A lock is stale without a heartbeat for the lease, or already after the
    shorter grace when the holder's agent process no longer exists.
    """
    lease, grace = lock_limits()
    idle = now - row["heartbeat_at"]
    if idle > lease:
        return f"no heartbeat for {idle / 60:.0f} min (lease {lease / 60:.0f} min)"
    if row["pid"] is not None and idle > grace and _process_start(row["pid"]) != row["pid_start"]:
        return (f"holder process {row['pid']} is gone and no heartbeat for "
                f"{idle / 60:.0f} min (grace {grace / 60:.0f} min)")
    return None


def _holder(row, now: float) -> dict:
    return {
        "owner": row["owner"], "summary": row["summary"], "pid": row["pid"],
        "acquired_at": _iso(row["acquired_at"]), "heartbeat_at": _iso(row["heartbeat_at"]),
        "idle_s": round(now - row["heartbeat_at"]),
        "holder_alive": (None if row["pid"] is None
                         else _process_start(row["pid"]) == row["pid_start"]),
        "stale": _stale(row, now),
    }


def _held(conn, owner: str):
    """The caller's lock row; LockError when it holds none (says who took it)."""
    row = conn.execute("SELECT * FROM edit_lock WHERE id=1").fetchone()
    if row is not None and row["owner"] == owner:
        return row
    lost = conn.execute("SELECT * FROM edit_lock_lost WHERE owner=?", (owner,)).fetchone()
    if lost is not None:
        raise LockLost(f"Edit lock was lost at {_iso(lost['at'])} to {lost['taken_by']} "
                        f"({lost['reason']}); stop editing and acquire it again")
    raise LockError("Edit lock is not held by this session"
                    + (f" (held by {row['owner']})" if row is not None else ""))


def try_acquire(summary: str, owner: str | None = None, pid: int | None = None,
                now: float | None = None) -> dict:
    """Take the lock if it is free, stale or already ours; never waits."""
    if not summary.strip():
        raise ValueError("Lock summary must not be empty")
    owner, pid, start = _identity(owner, pid)
    with transaction(DB_PATH, SCHEMA) as conn:
        now = time.time() if now is None else now
        row = conn.execute("SELECT * FROM edit_lock WHERE id=1").fetchone()
        result = {"acquired": True}
        if row is not None and row["owner"] == owner:
            conn.execute(
                "UPDATE edit_lock SET summary=?, pid=?, pid_start=?, heartbeat_at=? WHERE id=1",
                (summary.strip(), pid, start, now))
        else:
            if row is not None:
                reason = _stale(row, now)
                if reason is None:
                    return {"acquired": False, "holder": _holder(row, now)}
                conn.execute("INSERT OR REPLACE INTO edit_lock_lost VALUES(?,?,?,?)",
                             (row["owner"], owner, reason, now))
                audit(conn, "edit_lock", row["owner"], "takeover",
                      {"by": owner, "reason": reason, "summary": row["summary"]},
                      actor="portal-maintainer")
                result["took_over"] = {"owner": row["owner"], "summary": row["summary"],
                                       "reason": reason}
            conn.execute("INSERT OR REPLACE INTO edit_lock VALUES(1,?,?,?,?,?,?)",
                         (owner, summary.strip(), pid, start, now, now))
            conn.execute("DELETE FROM edit_lock_lost WHERE owner=?", (owner,))
            audit(conn, "edit_lock", owner, "acquire", {"summary": summary},
                  actor="portal-maintainer")
        row = conn.execute("SELECT * FROM edit_lock WHERE id=1").fetchone()
        return {**result, "holder": _holder(row, now)}


def acquire(summary: str, owner: str | None = None, pid: int | None = None,
            wait: float = 0, poll: float = 10, notify=None) -> dict:
    """Take the lock, waiting up to ``wait`` seconds for the holder to release it
    or go stale. ``notify(holder)`` is called once per holder waited for."""
    deadline = time.monotonic() + wait
    seen = None
    while True:
        result = try_acquire(summary, owner, pid)
        if result["acquired"] or time.monotonic() >= deadline:
            return result
        if notify is not None and result["holder"]["owner"] != seen:
            seen = result["holder"]["owner"]
            notify(result["holder"])
        time.sleep(max(0.0, min(poll, deadline - time.monotonic())))


def renew(owner: str | None = None, pid: int | None = None,
          now: float | None = None) -> dict:
    """Heartbeat: keep the caller's lock from going stale."""
    owner, pid, start = _identity(owner, pid)
    with transaction(DB_PATH, SCHEMA) as conn:
        now = time.time() if now is None else now
        _held(conn, owner)
        conn.execute("UPDATE edit_lock SET pid=?, pid_start=?, heartbeat_at=? WHERE id=1",
                     (pid, start, now))
        return _holder(conn.execute("SELECT * FROM edit_lock WHERE id=1").fetchone(), now)


def heartbeat(owner: str | None = None) -> str | None:
    """Renew from a journal record. Sessions without the lock are left alone;
    returns a warning when the caller's lock was taken over."""
    try:
        renew(owner)
    except LockLost as error:
        return str(error)
    except ValueError:
        return None
    return None


def release(owner: str | None = None) -> None:
    owner = _identity(owner, None)[0]
    with transaction(DB_PATH, SCHEMA) as conn:
        row = _held(conn, owner)
        conn.execute("DELETE FROM edit_lock WHERE id=1")
        audit(conn, "edit_lock", owner, "release", {"summary": row["summary"]},
              actor="portal-maintainer")


def break_lock(reason: str, owner: str | None = None, now: float | None = None) -> dict:
    """Manual override: drop the lock whoever holds it. The holder is told on
    its next renew, record or release."""
    if not reason.strip():
        raise ValueError("Breaking the lock needs a reason")
    by = (owner or os.environ.get("CLAUDE_CODE_SESSION_ID", "") or "manual").strip()
    with transaction(DB_PATH, SCHEMA) as conn:
        now = time.time() if now is None else now
        row = conn.execute("SELECT * FROM edit_lock WHERE id=1").fetchone()
        if row is None:
            raise ValueError("No edit lock to break")
        if row["owner"] != by:
            conn.execute("INSERT OR REPLACE INTO edit_lock_lost VALUES(?,?,?,?)",
                         (row["owner"], by, f"broken: {reason.strip()}", now))
        conn.execute("DELETE FROM edit_lock WHERE id=1")
        audit(conn, "edit_lock", row["owner"], "break",
              {"by": by, "reason": reason, "summary": row["summary"]},
              actor="portal-maintainer")
        return _holder(row, now)


def lock_status(now: float | None = None) -> dict:
    lease, grace = lock_limits()
    with transaction(DB_PATH, SCHEMA) as conn:
        now = time.time() if now is None else now
        row = conn.execute("SELECT * FROM edit_lock WHERE id=1").fetchone()
        return {"locked": row is not None,
                "holder": _holder(row, now) if row is not None else None,
                "lease_min": lease / 60, "dead_grace_min": grace / 60}


def _waiting(holder: dict) -> None:
    print(f"maintenance: edits locked by {holder['owner']} since {holder['acquired_at']} "
          f"({holder['summary']}); waiting", file=sys.stderr, flush=True)


def _lock_command(args) -> tuple[dict, int]:
    if args.action == "acquire":
        result = acquire(args.summary, args.owner, args.pid, args.wait, args.poll, _waiting)
        return result, 0 if result["acquired"] else LOCK_BUSY_EXIT
    if args.action == "renew":
        return renew(args.owner, args.pid), 0
    if args.action == "release":
        release(args.owner)
        return {"released": True}, 0
    if args.action == "break":
        return {"broken": break_lock(args.reason, args.owner)}, 0
    return lock_status(), 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    show = commands.add_parser("list")
    show.add_argument("--limit", type=int, default=20)
    add = commands.add_parser("record")
    add.add_argument("--summary", required=True)
    add.add_argument("--status", required=True,
                     choices=("started", "completed", "failed", "blocked"))
    add.add_argument("--parent", type=int)
    add.add_argument("--component", default="portal")
    add.add_argument("--validation", default="")
    add.add_argument("--deployment", default="")
    add.add_argument("--owner", help="session identity (default: CLAUDE_CODE_SESSION_ID)")
    lock = commands.add_parser("lock", help="edit lock for maintenance sessions")
    actions = lock.add_subparsers(dest="action", required=True)
    take = actions.add_parser("acquire", help="take the lock, waiting while another session holds it")
    take.add_argument("--summary", required=True, help="what this session is about to change")
    take.add_argument("--wait", type=float, default=100,
                      help=f"seconds to wait before giving up with exit {LOCK_BUSY_EXIT} (default 100)")
    take.add_argument("--poll", type=float, default=10)
    beat = actions.add_parser("renew", help="heartbeat during long work")
    for command in (take, beat):
        command.add_argument("--pid", type=int,
                             help="agent process of the session (default: CLAUDE_PID)")
    free = actions.add_parser("release")
    actions.add_parser("status")
    force = actions.add_parser("break", help="manual override; only on the user's instruction")
    force.add_argument("--reason", required=True)
    for command in (take, beat, free, force):
        command.add_argument("--owner", help="session identity (default: CLAUDE_CODE_SESSION_ID)")
    args = parser.parse_args()
    code = 0
    try:
        if args.command == "list":
            result = history(args.limit)
        elif args.command == "lock":
            result, code = _lock_command(args)
        else:
            result = {"id": record(args.summary, args.status, args.component,
                                   args.validation, args.deployment, args.parent)}
            warning = heartbeat(args.owner)
            if warning:
                result["lock"] = warning
                print(f"maintenance: {warning}", file=sys.stderr)
    except (ValueError, OSError) as error:
        parser.exit(1, f"maintenance: {error}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
