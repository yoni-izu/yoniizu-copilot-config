#!/usr/bin/env python3
"""Portal-owned settings (``state/portal-settings.json``).

Only portal behaviour lives here; domain owners keep their own configuration.
Saves are validated, revision-checked and atomic. Schedule fields are applied
to the daily maintenance timer through a managed systemd drop-in
(``portal-maintenance.timer.d/schedule.conf``); a failed apply rolls the file
back so the stored settings never disagree with the live timer.
"""
from __future__ import annotations

import copy
import getpass
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

PORTAL_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(PORTAL_ROOT.parent / "lib"))
from private_paths import private_root  # noqa: E402
import review_evidence  # noqa: E402

STATE_DIR = private_root() / "team-portal" / "state"
SETTINGS_PATH = STATE_DIR / "portal-settings.json"
BRIEF_PATH = STATE_DIR / "morning-brief.json"
SYSTEMD_USER_DIR = Path(os.environ.get("PORTAL_SYSTEMD_USER_DIR",
                                       "~/.config/systemd/user")).expanduser()
TIMER = "portal-maintenance.timer"
DROPIN = SYSTEMD_USER_DIR / f"{TIMER}.d" / "schedule.conf"

ROUTINE_STEPS = ("reviews", "prs", "bugs", "ref_sync", "workspaces", "team", "review_learn", "ai")
# systemd OnCalendar weekday names, in display order (Sun-first work week).
WEEK_DAYS = ("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
DEFAULTS: dict[str, Any] = {
    "schema": 1,
    "routine": {
        "enabled": True,
        "time": "08:00",
        "days": list(WEEK_DAYS),
        "steps": {step: True for step in ROUTINE_STEPS},
        "auto_restart": True,
        "snapshot_keep": 14,
        "queue_retention_days": 90,
        "activity_window_hours": 24,
        "brief_stale_hours": 26,
        # model runs the pr-review learning pass may make per day (each ~1 premium request)
        "review_learn_batches": 6,
    },
    # Edit lock of maintenance sessions (maintenance.py lock): a lock without a
    # heartbeat for lock_lease_min is stale; when the holder's agent process is
    # gone, already after lock_dead_grace_min.
    "maintenance": {
        "lock_lease_min": 45,
        "lock_dead_grace_min": 10,
    },
    # 1:1 tab of a member page: a 1:1 older than cadence_days is overdue; an
    # open loop carried through stale_carry meetings is flagged for keep/drop.
    # ai_pass: Finish asks the AI for proposals (marker lines alone when off).
    # ai_model: model of the 1:1 AI runs; empty uses the AI group's model.
    # prep_digest: offer the AI prep digest. confluence_fetch: offer the
    # GET-only read of the member's prep page (paste stays available).
    "one_on_one": {
        "cadence_days": 14,
        "stale_carry": 3,
        "ai_pass": True,
        "ai_model": "",
        "prep_digest": True,
        "confluence_fetch": True,
    },
    # Automations section: cron-tick scheduled jobs (ai via ai-run, shell).
    "automations": {
        "enabled": True,
        "max_concurrent": 2,
        "retention_days": 30,
        "history_limit": 100,
    },
    # AI assistance (Copilot CLI). Every run is queued, capped and journaled.
    "ai": {
        "enabled": True,
        "model": "fusion",
        "daily_cap": 40,
        "timeout_s": 300,
        "allow_jira_github_reads": True,
    },
    # Reviews section: which finding severities Post comments / Post verdict send to
    # GitHub, the impact thresholds, and the automatic HSI reviews (auto_*): discovery
    # of open, ready PRs in auto_repos, the Claude review run and what may be posted
    # without a click. An approval is never posted automatically. Discovery leaves out
    # PRs that target a branch in auto_skip_bases and, unless already tracked, PRs opened
    # more than auto_max_age_days ago (0 = no limit). auto_rereview* choose what, since
    # the last review, starts a new one: commits, the author's comments, other people's
    # reviews and comments. handled_back_* choose what brings a handled review (my review
    # is posted, or it was marked handled by hand) back to the list of those that need me.
    # auto_required_checks are the knowledge sources (review_evidence.SOURCES) a review of
    # new code must be seen consulting in its Claude transcript, or it fails; with
    # auto_check_waivers the run may declare one not applicable, with a reason.
    # auto_budget_*_ktok cap the tokens of automatic reviews, in thousands (0 = no limit).
    "reviews": {
        "post_blocker": True,
        "post_suggestion": True,
        "post_nit": True,
        "post_question": True,
        "post_praise": False,
        "impact_full_from": 4,
        "impact_skim_from": 3,
        "auto_review": False,
        "auto_repos": ["Elmnt-Internal/ip.d2d.sw.fw", "Elmnt-Internal/ip.pcie.sw.fw.ep",
                       "Elmnt-Internal/ip.se.sw.fw"],
        "auto_max_per_run": 2,
        "auto_max_per_day": 12,
        "auto_concurrency": 2,
        "auto_max_age_days": 30,
        "auto_skip_bases": ["a1_power_on_branch"],
        "auto_quiet_min": 20,
        "auto_rereview": True,
        "auto_rereview_author": True,
        "auto_rereview_others": False,
        "auto_timeout_s": 2400,
        "auto_model": "",
        "auto_max_attempts": 2,
        "auto_required_checks": ["kb", "threads", "ip", "neo", "morpheus", "hw-arch", "sw-arch"],
        "auto_check_waivers": False,
        "auto_budget_feature_ktok": 0,
        "auto_budget_day_ktok": 0,
        # feedback on a report: the revising run also records its lessons in pr-review's KB
        "auto_feedback_teach": True,
        "auto_post_comments": False,
        "auto_post_verdict": False,
        "auto_post_max_impact": 2,
        "handled_back_code": True,
        "handled_back_author": True,
        "handled_back_others": False,
    },
    # Machines kept on a persistent SSH live-status link. Every registered
    # target gets a terminal; the old "terminal_targets" key is ignored.
    "machines": {
        "live_targets": ["vm"],
        "live_interval_s": 15,
        "power_checks": True,
        "power_grace_s": 30,
        "power_retry_s": 30,
        "power_retry_limit": 3,
        # machine-pilot's detached local `job` / BMC `bmcjob` runs in the job view
        "pilot_jobs": True,
        "pilot_jobs_days": 14,
        "pilot_bmc_on_refresh": True,
        "pilot_poll_s": 5,
        # finished ~/.jobs records (all runners) older than this are pruned; 0 keeps all
        "job_retention_days": 30,
    },
    # Machine terminals: where a terminal opens and the console grid's limits.
    "terminals": {
        "launcher": "windows_terminal",
        "wt_window": "portal",
        "wt_distro": "",
        "max_sessions": 24,
        "idle_close_min": 30,
        "uart_shared_confirm": True,
        "presets": [],
    },
    # Pop-up notifications (browser; Windows toast when no portal tab is open).
    "notify": {
        "enabled": True,
        "queue": True,
        "machine_jobs": True,
        "ai": True,
        "reachability": True,
        "windows_toast": True,
        "status_updates": True,
    },
    # Automatic resource updates: domain DB watcher -> event stream -> tabs.
    "live_updates": {
        "enabled": True,
        "tasks": True,
        "workspaces": True,
        "bugs": True,
        "prs": True,
        "raid": True,
        "team": True,
        "delegation": True,
        "pr_failures": True,
        "scan_interval_s": 2,
        "quiet_ms": 750,
        "replay_events": 200,
        "push_stream": True,
        "keepalive_s": 20,
        "state_interval_s": 60,
        "poll_interval_s": 5,
        "auto_reload": True,
        "popups": True,
        "history_limit": 50,
        "detail_limit": 50,
        "refresh_delay_ms": 250,
    },
}
LIVE_DOMAINS = ("tasks", "workspaces", "bugs", "prs", "raid", "team", "delegation",
                "pr_failures")
INT_RANGES = {"snapshot_keep": (1, 60), "queue_retention_days": (7, 365),
              "activity_window_hours": (1, 168), "brief_stale_hours": (1, 168),
              "review_learn_batches": (1, 20)}
GROUP_INT_RANGES = {"automations": {"max_concurrent": (1, 8), "retention_days": (0, 365),
                                    "history_limit": (10, 500)},
                    "ai": {"daily_cap": (0, 500), "timeout_s": (30, 1800)},
                    "maintenance": {"lock_lease_min": (5, 480),
                                    "lock_dead_grace_min": (1, 120)},
                    "one_on_one": {"cadence_days": (1, 90), "stale_carry": (1, 20)},
                    "machines": {"live_interval_s": (5, 300),
                                 "power_grace_s": (0, 300),
                                 "power_retry_s": (5, 300),
                                 "power_retry_limit": (0, 10),
                                 "pilot_jobs_days": (1, 90),
                                 "pilot_poll_s": (2, 300),
                                 "job_retention_days": (0, 365)},
                    "reviews": {"impact_full_from": (1, 5), "impact_skim_from": (1, 5),
                                "auto_max_per_run": (1, 10), "auto_max_per_day": (0, 100),
                                "auto_concurrency": (1, 4), "auto_quiet_min": (0, 1440),
                                "auto_timeout_s": (300, 14400), "auto_max_attempts": (1, 5),
                                "auto_post_max_impact": (1, 5),
                                "auto_max_age_days": (0, 3650),
                                "auto_budget_feature_ktok": (0, 10_000_000),
                                "auto_budget_day_ktok": (0, 10_000_000)},
                    "terminals": {"max_sessions": (8, 64), "idle_close_min": (0, 480)},
                    "live_updates": {"scan_interval_s": (1, 60), "quiet_ms": (0, 10000),
                                     "replay_events": (50, 2000), "keepalive_s": (5, 40),
                                     "state_interval_s": (15, 600),
                                     "poll_interval_s": (2, 60), "history_limit": (10, 500),
                                     "detail_limit": (5, 200),
                                     "refresh_delay_ms": (0, 5000)}}
AI_MODEL_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
TARGET_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$")
SCHEDULE_KEYS = ("enabled", "time", "days")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
LAUNCHERS = ("windows_terminal", "browser")
WT_WINDOW_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
WSL_DISTRO_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]{0,63})?$")
PRESET_NAME_RE = re.compile(r"^[^\x00-\x1f]{1,40}$")
PANE_KINDS = {"shell": {"target", "session"}, "bmc": {"target"}, "uart": {"target", "console"}}
PANE_VALUE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$")
MAX_PRESETS, MAX_PRESET_PANES = 30, 16
PRESET_LAYOUTS = ("grid", "rows", "columns")

_LOCK = threading.Lock()


class SettingsError(ValueError):
    """Invalid settings payload (HTTP 400)."""


class RevisionConflict(Exception):
    """Settings changed since the caller loaded them (HTTP 409)."""


class ApplyError(RuntimeError):
    """The timer could not be updated; settings were rolled back (HTTP 500)."""


# Retired keys still found in saved files; dropped instead of failing validation.
LEGACY_KEYS = {"machines": {"terminal_targets"},
               "ai": {"interactive_daily_cap", "review_timeout_s"}}
REVIEW_REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$")
REVIEW_BRANCH_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$")


def _merge(base: dict, extra: dict) -> dict:
    out = copy.deepcopy(base)
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def _read_raw() -> bytes | None:
    try:
        return SETTINGS_PATH.read_bytes()
    except FileNotFoundError:
        return None


def revision_of(raw: bytes | None) -> str:
    return hashlib.sha256(raw or b"defaults").hexdigest()[:16]


def load() -> dict:
    """Effective settings: defaults overlaid with the stored file.

    A corrupt or invalid file falls back to defaults so the routine still runs;
    ``status()`` surfaces the problem in the UI.
    """
    raw = _read_raw()
    if raw is None:
        return copy.deepcopy(DEFAULTS)
    try:
        return validate(json.loads(raw))
    except (ValueError, TypeError):
        return copy.deepcopy(DEFAULTS)


def validate(data: Any) -> dict:
    """Return full effective settings for a (possibly partial) payload."""
    if not isinstance(data, dict):
        raise SettingsError("settings must be an object")
    unknown = set(data) - {"schema", *DEFAULTS}
    if unknown:
        raise SettingsError(f"unknown settings group(s): {', '.join(sorted(unknown))}")
    if data.get("schema", 1) != 1:
        raise SettingsError("unsupported settings schema")
    routine = data.get("routine", {})
    if not isinstance(routine, dict):
        raise SettingsError("routine must be an object")
    unknown = set(routine) - set(DEFAULTS["routine"])
    if unknown:
        raise SettingsError(f"unknown routine setting(s): {', '.join(sorted(unknown))}")
    for key in ("enabled", "auto_restart"):
        if key in routine and not isinstance(routine[key], bool):
            raise SettingsError(f"routine.{key} must be true or false")
    if "time" in routine and (not isinstance(routine["time"], str)
                              or not TIME_RE.match(routine["time"])):
        raise SettingsError("routine.time must be HH:MM (24-hour)")
    for key, (low, high) in INT_RANGES.items():
        if key in routine:
            value = routine[key]
            if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
                raise SettingsError(f"routine.{key} must be an integer {low}-{high}")
    if "days" in routine:
        days = routine["days"]
        if not isinstance(days, list) or not days \
                or any(d not in WEEK_DAYS for d in days) or len(set(days)) != len(days):
            raise SettingsError("routine.days must be a non-empty list of distinct "
                                + ", ".join(WEEK_DAYS))
        routine = {**routine, "days": [d for d in WEEK_DAYS if d in days]}
    if "steps" in routine:
        steps = routine["steps"]
        if not isinstance(steps, dict) or set(steps) - set(ROUTINE_STEPS) \
                or any(not isinstance(v, bool) for v in steps.values()):
            raise SettingsError(f"routine.steps maps {', '.join(ROUTINE_STEPS)} to true/false")
    extra = {"routine": routine}
    for group in ("ai", "reviews", "machines", "terminals", "notify", "live_updates",
                  "automations", "maintenance", "one_on_one"):
        values = data.get(group, {})
        if isinstance(values, dict) and LEGACY_KEYS.get(group):
            values = {k: v for k, v in values.items() if k not in LEGACY_KEYS[group]}
        extra[group] = _validate_group(group, values)
    return _merge(DEFAULTS, extra)


def _validate_group(group: str, values: Any) -> dict:
    if not isinstance(values, dict):
        raise SettingsError(f"{group} must be an object")
    unknown = set(values) - set(DEFAULTS[group])
    if unknown:
        raise SettingsError(f"unknown {group} setting(s): {', '.join(sorted(unknown))}")
    if group == "terminals":
        _validate_terminals(values)
    for key, value in values.items():
        default = DEFAULTS[group][key]
        if group == "terminals" and key in ("launcher", "wt_window", "wt_distro", "presets"):
            continue
        if (group, key) == ("reviews", "auto_repos"):
            if not isinstance(value, list) or not 1 <= len(value) <= 20 \
                    or len(set(value)) != len(value) \
                    or any(not isinstance(r, str) or not REVIEW_REPO_RE.match(r) for r in value):
                raise SettingsError("reviews.auto_repos must be 1-20 distinct owner/repo names")
            continue
        if (group, key) == ("reviews", "auto_skip_bases"):
            if not isinstance(value, list) or len(value) > 20 or len(set(value)) != len(value) \
                    or any(not isinstance(b, str) or not REVIEW_BRANCH_RE.match(b) for b in value):
                raise SettingsError("reviews.auto_skip_bases must be up to 20 distinct branch names")
            continue
        if (group, key) == ("reviews", "auto_required_checks"):
            if not isinstance(value, list) \
                    or any(not isinstance(c, str) or c not in review_evidence.SOURCES
                           for c in value) or len(set(value)) != len(value):
                raise SettingsError("reviews.auto_required_checks must be distinct names out of "
                                    + ", ".join(review_evidence.SOURCES))
            continue
        if (group, key) == ("one_on_one", "ai_model"):
            if not isinstance(value, str) or (value and not AI_MODEL_RE.match(value)):
                raise SettingsError("one_on_one.ai_model must be a model id or empty")
            continue
        if (group, key) == ("reviews", "auto_model"):
            if not isinstance(value, str) or (value and not AI_MODEL_RE.match(value)):
                raise SettingsError("reviews.auto_model must be a Claude model id or empty")
            continue
        if isinstance(default, bool):
            if not isinstance(value, bool):
                raise SettingsError(f"{group}.{key} must be true or false")
        elif isinstance(default, int):
            low, high = GROUP_INT_RANGES[group][key]
            if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
                raise SettingsError(f"{group}.{key} must be an integer {low}-{high}")
        elif isinstance(default, list):
            if not isinstance(value, list) or len(value) > 16 or len(set(value)) != len(value) \
                    or any(not isinstance(t, str) or not TARGET_RE.match(t) for t in value):
                raise SettingsError(f"{group}.{key} must be a list of distinct machine names")
    if group == "ai":
        if "model" in values and (not isinstance(values["model"], str)
                                  or not AI_MODEL_RE.match(values["model"])):
            raise SettingsError("ai.model must be a model id such as fusion")
    if group == "maintenance":
        lock = {**DEFAULTS[group], **values}
        if lock["lock_dead_grace_min"] > lock["lock_lease_min"]:
            raise SettingsError("maintenance.lock_dead_grace_min must not exceed "
                                "maintenance.lock_lease_min")
    return values


def _validate_terminals(values: dict) -> None:
    if "launcher" in values and values["launcher"] not in LAUNCHERS:
        raise SettingsError("terminals.launcher must be windows_terminal or browser")
    if "wt_window" in values and (not isinstance(values["wt_window"], str)
                                  or not WT_WINDOW_RE.match(values["wt_window"])):
        raise SettingsError("terminals.wt_window must be 1-32 letters, digits, - or _")
    if "wt_distro" in values and (not isinstance(values["wt_distro"], str)
                                  or not WSL_DISTRO_RE.match(values["wt_distro"])):
        raise SettingsError("terminals.wt_distro must be a WSL distro name or empty (auto)")
    if "presets" in values:
        values["presets"] = validate_presets(values["presets"])


def validate_presets(presets: Any) -> list:
    """Named console pane sets: [{name, layout, panes:[{kind, target, ...}]}]."""
    if not isinstance(presets, list) or len(presets) > MAX_PRESETS:
        raise SettingsError(f"terminals.presets must be a list of at most {MAX_PRESETS}")
    out, names = [], set()
    for item in presets:
        if not isinstance(item, dict) or set(item) - {"name", "layout", "panes"}:
            raise SettingsError("each preset is {name, layout, panes}")
        name = item.get("name")
        if not isinstance(name, str) or not PRESET_NAME_RE.match(name.strip()) \
                or name.strip() in names:
            raise SettingsError("preset names must be distinct, 1-40 characters")
        layout = item.get("layout", "grid")
        if layout not in PRESET_LAYOUTS:
            raise SettingsError(f"preset {name}: layout must be grid, rows or columns")
        panes = item.get("panes")
        if not isinstance(panes, list) or not 1 <= len(panes) <= MAX_PRESET_PANES:
            raise SettingsError(f"preset {name}: 1-{MAX_PRESET_PANES} panes")
        clean = []
        for pane in panes:
            kind = pane.get("kind") if isinstance(pane, dict) else None
            if kind not in PANE_KINDS or set(pane) - {"kind"} - PANE_KINDS[kind] \
                    or any(not isinstance(v, str) or not PANE_VALUE_RE.match(v)
                           for k, v in pane.items() if k != "kind") or "target" not in pane:
                raise SettingsError(f"preset {name}: invalid pane {json.dumps(pane)[:80]}")
            clean.append(dict(pane))
        names.add(name.strip())
        out.append({"name": name.strip(), "layout": layout, "panes": clean})
    return out


def on_calendar(routine: dict) -> str:
    chosen = routine["days"]
    days = "" if len(chosen) == len(WEEK_DAYS) else ",".join(chosen) + " "
    return f"{days}*-*-* {routine['time']}:00"


def dropin_text(routine: dict) -> str:
    return ("# Managed by the Team Portal Settings section (portal_settings.py).\n"
            "# Edit the schedule in the portal, not here.\n"
            "[Timer]\nOnCalendar=\n"
            f"OnCalendar={on_calendar(routine)}\n")


def systemctl(*args: str, timeout: float = 30) -> subprocess.CompletedProcess:
    return subprocess.run(["systemctl", "--user", *args], capture_output=True,
                          text=True, timeout=timeout, check=False)


def apply_schedule(routine: dict) -> str:
    """Write the drop-in and (re)arm or disable the timer. Raises ApplyError."""
    DROPIN.parent.mkdir(parents=True, exist_ok=True)
    tmp = DROPIN.with_suffix(".conf.tmp")
    tmp.write_text(dropin_text(routine), encoding="utf-8")
    os.replace(tmp, DROPIN)
    steps = [("daemon-reload",)]
    steps += [("enable", TIMER), ("restart", TIMER)] if routine["enabled"] \
        else [("disable", "--now", TIMER)]
    for args in steps:
        out = systemctl(*args)
        if out.returncode != 0:
            raise ApplyError(f"systemctl --user {' '.join(args)} failed: "
                             + (out.stderr or out.stdout).strip()[-300:])
    return (f"timer armed for {on_calendar(routine)}" if routine["enabled"]
            else "timer disabled")


def _write(raw: bytes | None) -> None:
    if raw is None:
        SETTINGS_PATH.unlink(missing_ok=True)
        return
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS_PATH.with_suffix(".json.tmp")
    tmp.write_bytes(raw)
    os.replace(tmp, SETTINGS_PATH)


def changes(old: dict, new: dict, prefix: str = "") -> list[str]:
    out = []
    for key in new:
        if isinstance(new[key], dict):
            out += changes(old.get(key) or {}, new[key], f"{prefix}{key}.")
        elif old.get(key) != new[key]:
            out.append(f"{prefix}{key}: {json.dumps(old.get(key))} -> {json.dumps(new[key])}")
    return out


def save(update: Any, revision: str) -> dict:
    """Validate, revision-check, persist and apply. Returns a result dict."""
    if not isinstance(revision, str) or not revision:
        raise SettingsError("revision is required")
    with _LOCK:
        old_raw = _read_raw()
        if revision != revision_of(old_raw):
            raise RevisionConflict("settings changed since they were loaded; reload and retry")
        current = load()
        if not isinstance(update, dict):
            raise SettingsError("settings must be an object")
        merged = validate(_merge(current, update))
        diff = changes(current, merged)
        if not diff:
            return {"changed": [], "applied": "no change", "revision": revision}
        new_raw = (json.dumps(merged, indent=2, sort_keys=True) + "\n").encode()
        _write(new_raw)
        applied = "schedule unchanged"
        if any(current["routine"][k] != merged["routine"][k] for k in SCHEDULE_KEYS) \
                or not DROPIN.is_file():
            try:
                applied = apply_schedule(merged["routine"])
            except (ApplyError, OSError, subprocess.SubprocessError) as error:
                _write(old_raw)
                try:
                    apply_schedule(current["routine"])
                except (ApplyError, OSError, subprocess.SubprocessError):
                    pass
                raise ApplyError(f"{error}; settings rolled back") from error
        return {"changed": diff, "applied": applied, "revision": revision_of(new_raw)}


def _timer_status() -> dict:
    try:
        out = systemctl("show", TIMER, "-p", "ActiveState", "-p", "UnitFileState",
                        "-p", "NextElapseUSecRealtime", "-p", "LastTriggerUSec", timeout=10)
    except (OSError, subprocess.SubprocessError) as error:
        return {"error": str(error)}
    props = dict(line.split("=", 1) for line in out.stdout.splitlines() if "=" in line)
    return {"active": props.get("ActiveState") or "unknown",
            "enabled": props.get("UnitFileState") or "unknown",
            "next": props.get("NextElapseUSecRealtime") or "",
            "last": props.get("LastTriggerUSec") or ""}


def _linger() -> str:
    try:
        out = subprocess.run(["loginctl", "show-user", getpass.getuser(), "-p", "Linger",
                              "--value"], capture_output=True, text=True, timeout=10, check=False)
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    return out.stdout.strip() or "unknown"


def _last_run() -> dict | None:
    try:
        brief = json.loads(BRIEF_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    run = brief.get("run") or {}
    return {"generated_at": brief.get("generated_at"), "status": run.get("status"),
            "journal_id": run.get("journal_id")}


def status() -> dict:
    raw = _read_raw()
    problem = None
    if raw is not None:
        try:
            validate(json.loads(raw))
        except (ValueError, TypeError) as error:
            problem = f"stored settings invalid, defaults in effect: {error}"
    return {"timer": _timer_status(), "linger": _linger(), "last_run": _last_run(),
            "managed_schedule": DROPIN.is_file(), "problem": problem}


def payload(include_status: bool = True) -> dict:
    out = {"settings": load(), "defaults": copy.deepcopy(DEFAULTS),
           "revision": revision_of(_read_raw()),
           "limits": {k: list(v) for k, v in INT_RANGES.items()},
           "group_limits": {g: {k: list(v) for k, v in r.items()}
                            for g, r in GROUP_INT_RANGES.items()}}
    if include_status:
        out["status"] = status()
    return out
