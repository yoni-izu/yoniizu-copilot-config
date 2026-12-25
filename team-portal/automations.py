#!/usr/bin/env python3
"""Automations: portal-owned scheduled jobs and their run history.

An automation is a named job with a cron schedule (five fields, local time) or
no schedule at all (``manual``). Two kinds exist:

* ``ai``    - a Claude Code prompt executed headless and detached through
              ``ai-run`` (tmux, scrubbed environment, report.md); the run
              record is ``~/.ai-run/<name>/``.
* ``shell`` - a bash command executed detached under ``setsid`` with its own
              log under ``state/automations/runs/<run id>/``.

The scheduler is deliberately dumb: ``automations.py tick`` is run every
minute by the user's crontab (``automations.py install-cron``). Each tick
launches whatever is due that minute, reconciles the status of running runs
from their ``rc`` files, enforces per-run timeouts and prunes old history.
Nothing is caught up after downtime: a minute that passed while cron or the VM
was down is skipped, which is what a cron job would do.

Definitions and runs live in the portal-owned SQLite file
``~/.copilot-private/team-portal/state/automations.db`` (override with
``PORTAL_AUTOMATIONS_DB``). Settings come from the portal Settings section
(group ``automations``). The portal serves and mutates this store only through
the functions below; the tick never talks to the portal.

CLI (for operators and tests):
  automations.py tick [--now ISO]    run due automations, reconcile, prune
  automations.py list                definitions with next/last run
  automations.py runs [--limit N]    recent runs
  automations.py run-now <id|name>   launch one automation immediately
  automations.py install-cron        add the minutely tick to the user crontab
  automations.py uninstall-cron      remove it
  automations.py cron-status         print whether the tick is installed
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import sys
import time
from typing import Any
import urllib.request

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "lib"))
sys.path.insert(0, str(HERE))
from domain_db import audit, connect, transaction  # noqa: E402
from private_paths import private_root  # noqa: E402

STATE_DIR = private_root() / "team-portal" / "state"
DB_PATH = Path(os.path.expanduser(os.environ.get(
    "PORTAL_AUTOMATIONS_DB", str(STATE_DIR / "automations.db"))))
RUNS_DIR = Path(os.path.expanduser(os.environ.get(
    "PORTAL_AUTOMATIONS_RUNS", str(DB_PATH.parent / "automations" / "runs"))))
AI_RUN_HOME = Path(os.path.expanduser(os.environ.get("AI_RUN_HOME", "~/.ai-run")))
CRON_MARK = "# team-portal-automations"

KINDS = ("ai", "shell")
AI_MODES = ("dontAsk", "acceptEdits", "auto", "bypassPermissions", "plan")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,63}$")
MODEL_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
TIMEOUT_RANGE = (60, 24 * 3600)
STATUSES = ("running", "passed", "failed", "cancelled", "died")

SCHEMA = """
CREATE TABLE IF NOT EXISTS automations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN ('ai','shell')),
    schedule TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    workdir TEXT NOT NULL,
    prompt TEXT NOT NULL DEFAULT '',
    command TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'dontAsk',
    model TEXT NOT NULL DEFAULT '',
    timeout_s INTEGER NOT NULL DEFAULT 3600,
    notes TEXT NOT NULL DEFAULT '',
    created TEXT NOT NULL,
    updated TEXT NOT NULL,
    last_minute TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    trigger TEXT NOT NULL,
    started TEXT NOT NULL,
    started_ts REAL NOT NULL,
    finished TEXT NOT NULL DEFAULT '',
    rc INTEGER,
    status TEXT NOT NULL CHECK(status IN ('running','passed','failed','cancelled','died')),
    record TEXT NOT NULL DEFAULT '',
    log_path TEXT NOT NULL DEFAULT '',
    report_path TEXT NOT NULL DEFAULT '',
    pid INTEGER,
    note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS runs_started ON runs(started_ts);
CREATE INDEX IF NOT EXISTS runs_auto ON runs(automation_id, started_ts);
"""

# Environment injected by a hosting Claude/VS Code agent session: a per-session
# proxy that dies with that session. Never inherited by a detached run.
SCRUB_PREFIXES = ("CLAUDE", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "AI_AGENT")


class AutomationError(ValueError):
    """Invalid definition or operation; the message is safe to show."""


# --------------------------------------------------------------------------- time
def now_local() -> datetime:
    return datetime.now().astimezone()


def _iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat()


# --------------------------------------------------------------------------- cron
_CRON_NAMES = {
    "month": {n: i + 1 for i, n in enumerate(
        "jan feb mar apr may jun jul aug sep oct nov dec".split())},
    "dow": {n: i for i, n in enumerate("sun mon tue wed thu fri sat".split())},
}
_CRON_RANGES = {"minute": (0, 59), "hour": (0, 23), "dom": (1, 31), "month": (1, 12),
                "dow": (0, 7)}
_CRON_ORDER = ("minute", "hour", "dom", "month", "dow")


def _cron_field(text: str, field: str) -> tuple[set[int], bool]:
    """Expand one cron field; returns (values, is_star)."""
    lo, hi = _CRON_RANGES[field]
    names = _CRON_NAMES.get(field, {})
    values: set[int] = set()
    star = False
    for part in text.split(","):
        part = part.strip().lower()
        if not part:
            raise AutomationError(f"cron {field}: empty list item")
        step = 1
        if "/" in part:
            part, step_text = part.split("/", 1)
            if not step_text.isdigit() or int(step_text) < 1:
                raise AutomationError(f"cron {field}: bad step in {part!r}/{step_text!r}")
            step = int(step_text)
        if part == "*":
            start, end = lo, hi
            star = star or step == 1
        else:
            if "-" in part:
                a, b = part.split("-", 1)
            else:
                a = b = part
            try:
                start = names[a] if a in names else int(a)
                end = names[b] if b in names else int(b)
            except (KeyError, ValueError):
                raise AutomationError(f"cron {field}: {part!r} is not a number, name or range")
            if "-" not in part and step != 1:
                raise AutomationError(f"cron {field}: a step needs a range or *, not {part!r}")
            if not (lo <= start <= hi and lo <= end <= hi) or start > end:
                raise AutomationError(f"cron {field}: {part!r} outside {lo}-{hi}")
        values.update(range(start, end + 1, step))
    if field == "dow" and 7 in values:
        values.discard(7)
        values.add(0)
    return values, star


def parse_cron(expr: str) -> dict[str, Any]:
    """Validate a five-field cron expression and expand it to value sets."""
    if not isinstance(expr, str):
        raise AutomationError("schedule must be a string")
    parts = expr.split()
    if len(parts) != 5:
        raise AutomationError("schedule needs five fields: minute hour day-of-month month day-of-week")
    out: dict[str, Any] = {}
    for field, text in zip(_CRON_ORDER, parts):
        values, star = _cron_field(text, field)
        out[field] = values
        out[field + "_star"] = star
    return out


def cron_matches(expr: str | dict, dt: datetime) -> bool:
    c = parse_cron(expr) if isinstance(expr, str) else expr
    if dt.minute not in c["minute"] or dt.hour not in c["hour"] or dt.month not in c["month"]:
        return False
    dom_ok = dt.day in c["dom"]
    dow_ok = (dt.isoweekday() % 7) in c["dow"]
    # Vixie cron: when both day fields are restricted, either may match.
    if c["dom_star"] and c["dow_star"]:
        return True
    if c["dom_star"]:
        return dow_ok
    if c["dow_star"]:
        return dom_ok
    return dom_ok or dow_ok


def next_run(expr: str, after: datetime, horizon_days: int = 400) -> datetime | None:
    """First minute strictly after ``after`` that matches ``expr``."""
    if expr == "manual":
        return None
    c = parse_cron(expr)
    t = (after + timedelta(minutes=1)).replace(second=0, microsecond=0)
    end = after + timedelta(days=horizon_days)
    while t <= end:
        if t.month not in c["month"]:
            # jump to the first day of the next month
            y, m = (t.year + (t.month // 12), t.month % 12 + 1)
            t = t.replace(year=y, month=m, day=1, hour=0, minute=0)
            continue
        day_ok = cron_matches(c, t.replace(hour=c and next(iter(c["hour"])), minute=next(iter(c["minute"]))))
        if not day_ok:
            t = (t + timedelta(days=1)).replace(hour=0, minute=0)
            continue
        if t.hour not in c["hour"]:
            t = (t + timedelta(hours=1)).replace(minute=0)
            continue
        if t.minute in c["minute"]:
            return t
        t += timedelta(minutes=1)
    return None


def describe_schedule(expr: str) -> str:
    if expr == "manual":
        return "manual"
    m, h, dom, mon, dow = expr.split()
    if dom == "*" and mon == "*" and m.isdigit() and h.isdigit():
        when = f"{int(h):02d}:{int(m):02d}"
        if dow == "*":
            return f"daily at {when}"
        return f"{dow} at {when}"
    if h == "*" and dom == "*" and mon == "*" and dow == "*" and m.isdigit():
        return f"hourly at :{int(m):02d}"
    if m.startswith("*/") and h == "*":
        return f"every {m[2:]} min"
    return expr


# --------------------------------------------------------------------------- store
def _conn():
    return connect(DB_PATH, SCHEMA)


def _row(r) -> dict:
    return dict(r) if r is not None else None


def _validate(data: dict, *, partial: bool = False, current: dict | None = None) -> dict:
    allowed = {"name", "kind", "schedule", "enabled", "workdir", "prompt", "command",
               "mode", "model", "timeout_s", "notes"}
    unknown = set(data) - allowed
    if unknown:
        raise AutomationError(f"unknown field(s): {', '.join(sorted(unknown))}")
    merged = dict(current or {})
    merged.update(data)
    if not partial or "name" in data:
        name = str(merged.get("name", "")).strip()
        if not NAME_RE.match(name):
            raise AutomationError("name: 1-64 characters, letters/digits/space/._()/-")
        merged["name"] = name
    kind = merged.get("kind")
    if kind not in KINDS:
        raise AutomationError("kind must be 'ai' or 'shell'")
    schedule = str(merged.get("schedule", "manual")).strip() or "manual"
    if schedule != "manual":
        parse_cron(schedule)
    merged["schedule"] = schedule
    merged["enabled"] = bool(merged.get("enabled", True))
    workdir = os.path.expanduser(str(merged.get("workdir", "") or "~"))
    if not os.path.isdir(workdir):
        raise AutomationError(f"workdir does not exist: {workdir}")
    merged["workdir"] = workdir
    merged["prompt"] = str(merged.get("prompt", "") or "")
    merged["command"] = str(merged.get("command", "") or "")
    if kind == "ai" and not merged["prompt"].strip():
        raise AutomationError("an ai automation needs a prompt")
    if kind == "shell" and not merged["command"].strip():
        raise AutomationError("a shell automation needs a command")
    mode = str(merged.get("mode", "dontAsk") or "dontAsk")
    if mode not in AI_MODES:
        raise AutomationError(f"mode must be one of {', '.join(AI_MODES)}")
    merged["mode"] = mode
    model = str(merged.get("model", "") or "")
    if model and not MODEL_RE.match(model):
        raise AutomationError("model: lowercase letters, digits, dots, dashes")
    merged["model"] = model
    try:
        timeout_s = int(merged.get("timeout_s", 3600))
    except (TypeError, ValueError):
        raise AutomationError("timeout_s must be an integer")
    if not TIMEOUT_RANGE[0] <= timeout_s <= TIMEOUT_RANGE[1]:
        raise AutomationError(f"timeout_s must be {TIMEOUT_RANGE[0]}-{TIMEOUT_RANGE[1]} seconds")
    merged["timeout_s"] = timeout_s
    merged["notes"] = str(merged.get("notes", "") or "")[:2000]
    return merged


def create(data: dict, actor: str = "portal") -> dict:
    values = _validate(data)
    ident = "A-" + secrets.token_hex(4)
    now = _iso(now_local())
    with transaction(DB_PATH, SCHEMA) as conn:
        if conn.execute("SELECT 1 FROM automations WHERE name=?", (values["name"],)).fetchone():
            raise AutomationError(f"an automation named {values['name']!r} already exists")
        conn.execute(
            "INSERT INTO automations(id,name,kind,schedule,enabled,workdir,prompt,command,mode,"
            "model,timeout_s,notes,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (ident, values["name"], values["kind"], values["schedule"], int(values["enabled"]),
             values["workdir"], values["prompt"], values["command"], values["mode"],
             values["model"], values["timeout_s"], values["notes"], now, now))
        audit(conn, "automation", ident, "create", {"name": values["name"]}, actor)
    return get(ident)


def get(ident: str) -> dict:
    with _conn() as conn:
        row = conn.execute("SELECT * FROM automations WHERE id=? OR name=?",
                           (ident, ident)).fetchone()
    if row is None:
        raise AutomationError(f"no such automation: {ident}")
    return _row(row)


def update(ident: str, data: dict, actor: str = "portal") -> dict:
    current = get(ident)
    values = _validate(data, partial=True, current=current)
    with transaction(DB_PATH, SCHEMA) as conn:
        dup = conn.execute("SELECT id FROM automations WHERE name=? AND id<>?",
                           (values["name"], current["id"])).fetchone()
        if dup:
            raise AutomationError(f"an automation named {values['name']!r} already exists")
        conn.execute(
            "UPDATE automations SET name=?,kind=?,schedule=?,enabled=?,workdir=?,prompt=?,"
            "command=?,mode=?,model=?,timeout_s=?,notes=?,updated=? WHERE id=?",
            (values["name"], values["kind"], values["schedule"], int(values["enabled"]),
             values["workdir"], values["prompt"], values["command"], values["mode"],
             values["model"], values["timeout_s"], values["notes"], _iso(now_local()),
             current["id"]))
        changed = sorted(k for k in data if current.get(k) != values.get(k))
        audit(conn, "automation", current["id"], "update", {"changed": changed}, actor)
    return get(current["id"])


def set_enabled(ident: str, enabled: bool, actor: str = "portal") -> dict:
    return update(ident, {"enabled": bool(enabled)}, actor)


def delete(ident: str, actor: str = "portal") -> dict:
    current = get(ident)
    running = [r for r in runs(automation_id=current["id"], limit=50) if r["status"] == "running"]
    if running:
        raise AutomationError("stop its running run first")
    with transaction(DB_PATH, SCHEMA) as conn:
        conn.execute("DELETE FROM automations WHERE id=?", (current["id"],))
        audit(conn, "automation", current["id"], "delete", {"name": current["name"]}, actor)
    return current


def list_all() -> list[dict]:
    with _conn() as conn:
        return [_row(r) for r in conn.execute(
            "SELECT * FROM automations ORDER BY enabled DESC, name COLLATE NOCASE")]


def runs(automation_id: str | None = None, limit: int = 100) -> list[dict]:
    with _conn() as conn:
        if automation_id:
            cur = conn.execute("SELECT * FROM runs WHERE automation_id=? ORDER BY started_ts DESC"
                               " LIMIT ?", (automation_id, limit))
        else:
            cur = conn.execute("SELECT * FROM runs ORDER BY started_ts DESC LIMIT ?", (limit,))
        return [_row(r) for r in cur]


def get_run(run_id: str) -> dict:
    with _conn() as conn:
        row = conn.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
    if row is None:
        raise AutomationError(f"no such run: {run_id}")
    return _row(row)


# --------------------------------------------------------------------------- launching
def _ai_run_binary() -> str:
    for candidate in (os.environ.get("AI_RUN_BIN"), shutil.which("ai-run"),
                      os.path.expanduser("~/bin/ai-run"),
                      str(HERE.parent / "bin" / "ai-run")):
        if candidate and os.access(candidate, os.X_OK):
            return candidate
    raise AutomationError("ai-run is not installed (expected ~/bin/ai-run)")


def _clean_env() -> dict[str, str]:
    env = {k: v for k, v in os.environ.items()
           if not any(k.startswith(p) for p in SCRUB_PREFIXES)}
    env.setdefault("HOME", os.path.expanduser("~"))
    home = env["HOME"]
    env["PATH"] = f"{home}/.local/bin:{home}/bin:" + env.get("PATH", "/usr/local/bin:/usr/bin:/bin")
    return env


def _slug(name: str) -> str:
    s = re.sub(r"[^A-Za-z0-9_-]+", "-", name).strip("-")
    return (s or "auto")[:40]


def launch(ident: str, trigger: str = "manual", actor: str = "portal") -> dict:
    """Start one run now; returns the run record. Refuses to overlap itself."""
    auto = get(ident)
    active = [r for r in runs(automation_id=auto["id"], limit=20) if r["status"] == "running"]
    if active:
        raise AutomationError(f"{auto['name']} is already running ({active[0]['id']})")
    started = now_local()
    run_id = "R-" + started.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
    run_dir = RUNS_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    record = ""
    pid = None
    log_path = ""
    report_path = ""
    env = _clean_env()
    if auto["kind"] == "ai":
        ai_run = _ai_run_binary()
        name = f"{_slug(auto['name'])}_{started.strftime('%d%m%Y_%H%M%S')}"
        prompt_file = run_dir / "prompt.md"
        prompt_file.write_text(auto["prompt"], encoding="utf-8")
        argv = [ai_run, "start", "-n", name, "-C", auto["workdir"], "-m", auto["mode"],
                "-f", str(prompt_file)]
        if auto["model"]:
            argv += ["--model", auto["model"]]
        proc = subprocess.run(argv, capture_output=True, text=True, env=env, timeout=120)
        (run_dir / "launch.log").write_text(proc.stdout + proc.stderr, encoding="utf-8")
        if proc.returncode != 0:
            raise AutomationError("ai-run refused to start: "
                                  + (proc.stderr.strip() or proc.stdout.strip())[-400:])
        record = name
        log_path = str(AI_RUN_HOME / name / "output.log")
        report_path = str(AI_RUN_HOME / name / "report.md")
    else:
        log_path = str(run_dir / "output.log")
        script = run_dir / "run.sh"
        script.write_text(
            "#!/usr/bin/env bash\n"
            f"echo $$ > {_q(str(run_dir / 'pid'))}\n"
            f"cd {_q(auto['workdir'])} || exit 97\n"
            f"timeout --signal=TERM --kill-after=30 {int(auto['timeout_s'])} "
            f"bash -lc {_q(auto['command'])} >> {_q(log_path)} 2>&1\n"
            "rc=$?\n"
            f"echo \"$rc\" > {_q(str(run_dir / 'rc'))}\n"
            "exit \"$rc\"\n", encoding="utf-8")
        script.chmod(0o700)
        # setsid -f forks the job into its own session and returns at once, so no
        # child is left for this process to reap and the job outlives it.
        subprocess.run(["setsid", "-f", "bash", str(script)], cwd=auto["workdir"], env=env,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=True, timeout=30)
        pid_file = run_dir / "pid"
        for _ in range(40):
            if pid_file.exists() and pid_file.read_text().strip().isdigit():
                pid = int(pid_file.read_text().strip())
                break
            time.sleep(0.05)
        record = str(run_dir)
    with transaction(DB_PATH, SCHEMA) as conn:
        conn.execute(
            "INSERT INTO runs(id,automation_id,name,kind,trigger,started,started_ts,status,"
            "record,log_path,report_path,pid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (run_id, auto["id"], auto["name"], auto["kind"], trigger, _iso(started),
             started.timestamp(), "running", record, log_path, report_path, pid))
        audit(conn, "run", run_id, "launch", {"automation": auto["id"], "trigger": trigger}, actor)
    return get_run(run_id)


def _q(s: str) -> str:
    return "'" + s.replace("'", "'\"'\"'") + "'"


def _pid_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _tmux_alive(name: str) -> bool:
    if not shutil.which("tmux"):
        return False
    return subprocess.run(["tmux", "has-session", "-t", "=ai-" + name],
                          capture_output=True).returncode == 0


def _status_from_rc(rc: int) -> str:
    return "passed" if rc == 0 else ("cancelled" if rc == 130 else "failed")


def _finish(run_id: str, status: str, rc: int | None, note: str = "") -> None:
    with transaction(DB_PATH, SCHEMA) as conn:
        conn.execute("UPDATE runs SET status=?, rc=?, finished=?, note=? WHERE id=? AND status='running'",
                     (status, rc, _iso(now_local()), note, run_id))


def reconcile(now: datetime | None = None) -> list[dict]:
    """Settle running runs from their rc files; enforce timeouts. Returns changes."""
    now = now or now_local()
    changed = []
    with _conn() as conn:
        running = [_row(r) for r in conn.execute("SELECT * FROM runs WHERE status='running'")]
        autos = {r["id"]: _row(r) for r in conn.execute("SELECT id, timeout_s FROM automations")}
    for run in running:
        if run["kind"] == "ai":
            rc_file = AI_RUN_HOME / run["record"] / "rc"
            alive = _tmux_alive(run["record"])
        else:
            rc_file = Path(run["record"]) / "rc"
            alive = _pid_alive(run["pid"])
        if rc_file.exists():
            try:
                rc = int(rc_file.read_text().strip() or "1")
            except ValueError:
                rc = 1
            _finish(run["id"], _status_from_rc(rc), rc)
            changed.append({"id": run["id"], "status": _status_from_rc(rc), "rc": rc})
            continue
        timeout_s = (autos.get(run["automation_id"]) or {}).get("timeout_s") or 3600
        if run["kind"] == "ai" and now.timestamp() - run["started_ts"] > timeout_s:
            stop_run(run["id"], note=f"timed out after {timeout_s}s")
            changed.append({"id": run["id"], "status": "cancelled", "rc": 130})
            continue
        if not alive:
            _finish(run["id"], "died", None, "process vanished without an exit code")
            changed.append({"id": run["id"], "status": "died", "rc": None})
    return changed


def stop_run(run_id: str, note: str = "stopped from the portal", actor: str = "portal") -> dict:
    run = get_run(run_id)
    if run["status"] != "running":
        return run
    if run["kind"] == "ai":
        subprocess.run([_ai_run_binary(), "stop", run["record"]], capture_output=True,
                       text=True, env=_clean_env(), timeout=60)
    elif run["pid"]:
        try:
            os.killpg(run["pid"], signal.SIGTERM)
        except ProcessLookupError:
            pass
        except PermissionError:
            pass
        for _ in range(20):
            if not _pid_alive(run["pid"]):
                break
            time.sleep(0.25)
        if _pid_alive(run["pid"]):
            try:
                os.killpg(run["pid"], signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        Path(run["record"], "rc").write_text("130\n")
    _finish(run_id, "cancelled", 130, note)
    with transaction(DB_PATH, SCHEMA) as conn:
        audit(conn, "run", run_id, "stop", {"note": note}, actor)
    return get_run(run_id)


def run_text(run_id: str, lines: int = 200) -> dict:
    """Tail of the run's log and, for ai runs, its report. Text only."""
    run = get_run(run_id)
    lines = max(10, min(int(lines), 2000))

    def tail(path: str) -> str:
        if not path or not os.path.exists(path):
            return ""
        with open(path, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - 256 * 1024))
            data = fh.read().decode("utf-8", "replace")
        return "\n".join(data.splitlines()[-lines:])

    out = {"id": run_id, "status": run["status"], "log": tail(run["log_path"]),
           "report": tail(run["report_path"]) if run["report_path"] else "",
           "log_path": run["log_path"], "report_path": run["report_path"]}
    if run["kind"] == "ai":
        blocked = AI_RUN_HOME / run["record"] / "BLOCKED.md"
        out["blocked"] = tail(str(blocked)) if blocked.exists() else ""
    return out


def prune(days: int) -> int:
    """Delete run rows (and shell run dirs) older than ``days``; keep running ones."""
    if days <= 0:
        return 0
    cutoff = time.time() - days * 86400
    with transaction(DB_PATH, SCHEMA) as conn:
        old = [_row(r) for r in conn.execute(
            "SELECT id, kind, record FROM runs WHERE started_ts<? AND status<>'running'", (cutoff,))]
        conn.execute("DELETE FROM runs WHERE started_ts<? AND status<>'running'", (cutoff,))
    for run in old:
        if run["kind"] == "shell" and run["record"].startswith(str(RUNS_DIR)):
            shutil.rmtree(run["record"], ignore_errors=True)
        else:
            shutil.rmtree(RUNS_DIR / run["id"], ignore_errors=True)
    return len(old)


# --------------------------------------------------------------------------- tick
def _settings() -> dict:
    try:
        import portal_settings
        return portal_settings.load().get("automations", {})
    except Exception:  # settings module missing or corrupt: safe defaults
        return {}


def portal_outages() -> list[dict]:
    """Recorded portal downtimes, oldest first: {since, until}; until is None while down."""
    try:
        found = json.loads((RUNS_DIR.parent / "portal-outages.json").read_text(encoding="utf-8"))
        return found if isinstance(found, list) else []
    except (OSError, ValueError):
        return []


def watch_portal(now: datetime, url: str | None = None) -> None:
    """Record when the portal stops answering and when it is back. Never restarts it.

    A downtime counts from the second minute without an answer, so an ordinary
    restart leaves no trace.
    """
    url = url or os.environ.get("PORTAL_URL", "http://127.0.0.1:8787")
    try:
        with urllib.request.urlopen(url + "/health", timeout=5) as response:
            up = response.status == 200
    except (OSError, ValueError):
        up = False
    path = RUNS_DIR.parent / "portal-outages.json"
    pending = RUNS_DIR.parent / "portal-down-since"
    found = portal_outages()
    before = json.dumps(found)
    is_open = bool(found) and not found[-1].get("until")
    if up:
        pending.unlink(missing_ok=True)
        if is_open:
            found[-1]["until"] = _iso(now)
    elif not is_open:
        if pending.exists():
            found.append({"since": pending.read_text(encoding="utf-8").strip(), "until": None})
            pending.unlink()
        else:
            pending.write_text(_iso(now), encoding="utf-8")
    if json.dumps(found) != before:
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(found[-100:], indent=1), encoding="utf-8")
        os.replace(tmp, path)


def tick(now: datetime | None = None, settings: dict | None = None) -> dict:
    """One scheduler pass. Safe to call every minute; serialised by a file lock."""
    now = now or now_local()
    settings = settings if settings is not None else _settings()
    RUNS_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = RUNS_DIR.parent / "tick.lock"
    result: dict[str, Any] = {"at": _iso(now), "launched": [], "skipped": [], "settled": [],
                              "pruned": 0}
    with open(lock_path, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            result["skipped"].append({"reason": "another tick is running"})
            return result
        result["settled"] = reconcile(now)
        if not settings.get("enabled", True):
            result["skipped"].append({"reason": "automations disabled in Settings"})
            return result
        minute = now.strftime("%Y-%m-%dT%H:%M")
        max_conc = int(settings.get("max_concurrent", 2) or 2)
        running = sum(1 for r in runs(limit=200) if r["status"] == "running")
        for auto in list_all():
            if not auto["enabled"] or auto["schedule"] == "manual":
                continue
            try:
                due = cron_matches(auto["schedule"], now)
            except AutomationError as e:
                result["skipped"].append({"id": auto["id"], "reason": f"bad schedule: {e}"})
                continue
            if not due or auto["last_minute"] == minute:
                continue
            with transaction(DB_PATH, SCHEMA) as conn:
                conn.execute("UPDATE automations SET last_minute=? WHERE id=?", (minute, auto["id"]))
            if running >= max_conc:
                result["skipped"].append({"id": auto["id"], "reason": "max concurrent runs reached"})
                continue
            try:
                run = launch(auto["id"], trigger="schedule", actor="tick")
                running += 1
                result["launched"].append({"id": auto["id"], "run": run["id"]})
            except AutomationError as e:
                result["skipped"].append({"id": auto["id"], "reason": str(e)})
            except (OSError, subprocess.SubprocessError) as e:
                result["skipped"].append({"id": auto["id"], "reason": f"launch failed: {e}"})
        if now.minute == 7:  # once an hour is plenty
            result["pruned"] = prune(int(settings.get("retention_days", 30) or 0))
    return result


# --------------------------------------------------------------------------- payload
def payload(history_limit: int = 100, settings: dict | None = None) -> dict:
    settings = settings if settings is not None else _settings()
    try:
        reconcile()
        now = now_local()
        autos = list_all()
        recent = runs(limit=max(10, min(int(history_limit), 500)))
        last_by: dict[str, dict] = {}
        for r in reversed(recent):
            last_by[r["automation_id"]] = r
        for a in autos:
            a["enabled"] = bool(a["enabled"])
            try:
                nxt = next_run(a["schedule"], now) if a["enabled"] else None
            except AutomationError:
                nxt = None
            a["next_run"] = _iso(nxt) if nxt else ""
            a["schedule_text"] = describe_schedule(a["schedule"]) if a["schedule"] != "manual" \
                else "manual"
            last = last_by.get(a["id"])
            a["last_run"] = ({"id": last["id"], "status": last["status"], "started": last["started"],
                              "rc": last["rc"]} if last else None)
            a["running"] = bool(last and last["status"] == "running")
            a["prompt_preview"] = (a["prompt"] or a["command"])[:160]
        for r in recent:
            r["duration_s"] = (datetime.fromisoformat(r["finished"]).timestamp() - r["started_ts"]
                               if r["finished"] else now.timestamp() - r["started_ts"])
        return {"automations": autos, "runs": recent, "now": _iso(now),
                "tz": now.tzname() or "", "cron_installed": cron_installed(),
                "enabled": bool(settings.get("enabled", True)),
                "ai_run": _ai_run_present(), "path": str(DB_PATH)}
    except Exception as e:  # never break the page
        return {"automations": [], "runs": [], "now": _iso(now_local()), "tz": "",
                "cron_installed": False, "enabled": True, "ai_run": False,
                "path": str(DB_PATH), "error": str(e)}


def _ai_run_present() -> bool:
    try:
        _ai_run_binary()
        return True
    except AutomationError:
        return False


# --------------------------------------------------------------------------- cron
def _tick_line() -> str:
    log = RUNS_DIR.parent / "tick.log"
    return (f"* * * * * {sys.executable or '/usr/bin/python3'} {HERE / 'automations.py'} tick"
            f" >> {log} 2>&1 {CRON_MARK}")


def _crontab() -> list[str]:
    proc = subprocess.run(["crontab", "-l"], capture_output=True, text=True)
    if proc.returncode != 0:
        return []
    return proc.stdout.splitlines()


def cron_installed() -> bool:
    try:
        return any(CRON_MARK in line for line in _crontab())
    except (OSError, subprocess.SubprocessError):
        return False


def install_cron() -> str:
    RUNS_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    lines = [l for l in _crontab() if CRON_MARK not in l]
    lines.append(_tick_line())
    subprocess.run(["crontab", "-"], input="\n".join(lines) + "\n", text=True, check=True)
    return _tick_line()


def uninstall_cron() -> int:
    before = _crontab()
    lines = [l for l in before if CRON_MARK not in l]
    if len(lines) != len(before):
        subprocess.run(["crontab", "-"], input="\n".join(lines) + "\n", text=True, check=True)
    return len(before) - len(lines)


# --------------------------------------------------------------------------- cli
def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Team Portal automations")
    sub = ap.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("tick"); t.add_argument("--now")
    sub.add_parser("list")
    r = sub.add_parser("runs"); r.add_argument("--limit", type=int, default=30)
    rn = sub.add_parser("run-now"); rn.add_argument("ident")
    st = sub.add_parser("stop"); st.add_argument("run_id")
    a = sub.add_parser("add"); a.add_argument("json", help="definition as a JSON object or @file")
    sub.add_parser("install-cron"); sub.add_parser("uninstall-cron"); sub.add_parser("cron-status")
    args = ap.parse_args(argv)
    if args.cmd == "tick":
        now = datetime.fromisoformat(args.now).astimezone() if args.now else None
        watch_portal(now or now_local())
        out = tick(now)
        if out["launched"] or out["settled"] or out["pruned"] or any(
                "reason" in s and s["reason"] != "another tick is running" and "id" in s
                for s in out["skipped"]):
            print(json.dumps(out))
        return 0
    if args.cmd == "list":
        for a_ in payload()["automations"]:
            print(f"{a_['id']}  {'on ' if a_['enabled'] else 'off'}  {a_['kind']:5}  "
                  f"{a_['schedule']:>15}  next={a_['next_run'] or '-':25}  "
                  f"last={(a_['last_run'] or {}).get('status','-'):9}  {a_['name']}")
        return 0
    if args.cmd == "runs":
        reconcile()
        for r_ in runs(limit=args.limit):
            print(f"{r_['id']}  {r_['status']:9} rc={r_['rc']!s:4} {r_['trigger']:8} "
                  f"{r_['started']}  {r_['name']}")
        return 0
    if args.cmd == "run-now":
        print(json.dumps(launch(args.ident, trigger="manual", actor="cli"), indent=2)); return 0
    if args.cmd == "stop":
        print(json.dumps(stop_run(args.run_id, actor="cli"), indent=2)); return 0
    if args.cmd == "add":
        text = args.json
        if text.startswith("@"):
            text = Path(text[1:]).read_text(encoding="utf-8")
        print(json.dumps(create(json.loads(text), actor="cli"), indent=2)); return 0
    if args.cmd == "install-cron":
        print("installed:", install_cron()); return 0
    if args.cmd == "uninstall-cron":
        print("removed lines:", uninstall_cron()); return 0
    if args.cmd == "cron-status":
        print("installed" if cron_installed() else "not installed"); return 0
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AutomationError as error:
        print(f"automations: {error}", file=sys.stderr)
        sys.exit(1)
