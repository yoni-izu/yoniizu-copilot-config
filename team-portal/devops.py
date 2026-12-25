"""Read-only DevOps lookups for the portal: Grafana links and health, a PR's
integration stage and sherlock's classification of a failed job (via ``octl``).

Answers are cached for a short time; nothing here changes CI or GitHub.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time

import ai

# Oded's CI/CD pipeline explorer (~/odeds_sandbox, pipeline-explorer.service).
# The portal only deep-links into it; it never calls it.
PIPELINE_EXPLORER_URL = os.environ.get("PIPELINE_EXPLORER_URL", "http://127.0.0.1:8080")

# Platform DevOps surfaces (see the devops-expert skill). The portal deep-links
# into Grafana / the Platform portal and runs a few read-only octl queries.
GRAFANA_URL = os.environ.get("GRAFANA_URL", "https://grafana.elmnt.local").rstrip("/")
PLATFORM_URL = os.environ.get("PLATFORM_URL", "https://portal.ai.elmnt.local").rstrip("/")
OCTL_PROJECT = os.environ.get("PORTAL_OCTL_PROJECT", "iridium")
OCTL_MANIFEST = os.environ.get("PORTAL_OCTL_MANIFEST", "psoc-fw-ci")
DEVOPS_SKILL_DIR = Path.home() / ".copilot/skills/devops-expert"
GRAFANA_DASHBOARDS = {
    "ci_build_overview": ("CI Build Overview", "/d/ci-build-overview"),
    "ci_failure_reasons": ("CI Failure Reasons", "/d/ci-failure-reasons"),
    "merge_queue_health": ("Merge Queue Health", "/d/merge-queue-health"),
    "workflow_general": ("Workflow general view", "/d/df0453g684wzkf/workflow-general-view"),
    "tests_results": ("Tests results", "/d/begsnb827dse8d/tests-results"),
    "update_manifest": ("Update manifest", "/d/ce4fbxj65q6f4s2/update-manifest"),
    "integration_manifest": ("Integration manifest", "/d/devkmoy145edcc/integration-manifest"),
    "pldm_queue": ("PLDM job queue", "/d/pldm-job-queue-v1/pldm-job-queue"),
    "ec2_autostop": ("EC2 auto-stop monitor", "/d/ec2-auto-stop-monitor"),
    "ec2_cost": ("EC2 personal VM cost", "/d/ec2-personal-usage-cost/ec2-personal-vm-usage-cost?from=now/M&to=now"),
    "alerts": ("Alerts overview", "/d/alerts-overview/alerts-overview?orgId=1&var-datasource=P4169E866C3094E38"),
    "runner_details": ("Runner details", "/d/ce4fbxj65q6f4b/runner-details"),
    "job_lookup": ("Runner dispatcher job lookup", "/d/runner-dispatcher-lookup/runner-dispatcher-e28094-job-lookup?orgId=1&var-dc_job=dc"),
}
_PR_URL_RE = re.compile(r"^https://github\.com/[\w.-]+/[\w.-]+/pull/\d+$")
_JOB_URL_RE = re.compile(r"^https://github\.com/[\w.-]+/[\w.-]+/actions/runs/\d+/job/\d+$")
_DEVOPS_CACHE: dict[str, tuple[float, dict]] = {}
_DEVOPS_LOCK = threading.Lock()


def grafana_links() -> dict:
    return {key: {"title": title, "url": GRAFANA_URL + path}
            for key, (title, path) in GRAFANA_DASHBOARDS.items()}


def _devops_cached(key: str, ttl: float, fn) -> dict:
    now = time.time()
    with _DEVOPS_LOCK:
        hit = _DEVOPS_CACHE.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    value = fn()
    with _DEVOPS_LOCK:
        _DEVOPS_CACHE[key] = (time.time(), value)
        if len(_DEVOPS_CACHE) > 256:
            for k in sorted(_DEVOPS_CACHE, key=lambda k: _DEVOPS_CACHE[k][0])[:64]:
                _DEVOPS_CACHE.pop(k, None)
    return value


def grafana_health() -> dict:
    """Unauthenticated Grafana /api/health probe, cached for 60s."""
    def probe() -> dict:
        import ssl
        import urllib.request
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE   # internal CA; read-only health probe
        try:
            with urllib.request.urlopen(GRAFANA_URL + "/api/health", timeout=4, context=ctx) as r:
                body = json.loads(r.read(4096).decode() or "{}")
            return {"ok": body.get("database") == "ok", "version": body.get("version"),
                    "checked_at": ai.now_iso()}
        except (OSError, ValueError) as error:
            return {"ok": False, "error": str(error)[:200], "checked_at": ai.now_iso()}
    return _devops_cached("grafana-health", 60, probe)


def _octl(args: list[str], timeout: int = 90) -> tuple[int, str, str]:
    try:
        cp = subprocess.run(["octl", *args], capture_output=True, text=True, timeout=timeout,
                            stdin=subprocess.DEVNULL)
        return cp.returncode, cp.stdout, cp.stderr
    except FileNotFoundError:
        return 127, "", "octl not found on PATH"
    except subprocess.TimeoutExpired:
        return 124, "", f"octl timed out after {timeout}s"


def pr_stage(url: str) -> dict:
    """Which artifact versions contain a PR and their integration status (read-only)."""
    if not _PR_URL_RE.match(url or ""):
        raise ValueError("expected https://github.com/<owner>/<repo>/pull/<n>")

    def query() -> dict:
        rc, out, err = _octl(["artifacts", "versions", "--pr", url, "-p", OCTL_PROJECT,
                              "-m", OCTL_MANIFEST, "--top", "5", "-o", "json"])
        base = {"url": url, "project": OCTL_PROJECT, "manifest": OCTL_MANIFEST,
                "checked_at": ai.now_iso()}
        if rc != 0:
            return {**base, "ok": False, "error": (err or out).strip()[-600:] or f"octl exit {rc}"}
        try:
            raw = json.loads(out or "[]")
        except ValueError:
            return {**base, "ok": False, "error": "unparseable octl output", "raw": out[-2000:]}
        rows = raw if isinstance(raw, list) else raw.get("versions") or raw.get("items") or []
        versions = [{"version": r.get("Version") or r.get("version"),
                     "status": r.get("IntegrationStatus") or r.get("integration_status"),
                     "cd_manifests": r.get("CDManifests") or r.get("cd_manifests") or []}
                    for r in rows if isinstance(r, dict)]
        if not versions:
            stage = "not-in-version"
        elif any(v["status"] == "Passed" for v in versions):
            stage = "integration-passed"
        elif any(v["status"] == "Failed" for v in versions):
            stage = "integration-failed"
        else:
            stage = "integration-pending"
        if any(v["cd_manifests"] for v in versions):
            stage = "in-cd"
        return {**base, "ok": True, "stage": stage, "versions": versions}
    return _devops_cached("stage:" + url, 300, query)


def _job_grafana_links(job_url: str) -> dict:
    from urllib.parse import quote
    run_url = job_url.split("/job/")[0]
    return {"runner_details": GRAFANA_URL + GRAFANA_DASHBOARDS["runner_details"][1]
            + "?var-workflow_link=" + quote(run_url + "/attempts/1", safe=""),
            "job_lookup": GRAFANA_URL + GRAFANA_DASHBOARDS["job_lookup"][1]
            + "&var-job_link=" + quote(job_url, safe="")}


def sherlock(job_url: str) -> dict:
    """`octl workflow sherlock` failure classification for one job (read-only)."""
    if not _JOB_URL_RE.match(job_url or ""):
        raise ValueError("expected https://github.com/<o>/<r>/actions/runs/<run>/job/<job>")

    def query() -> dict:
        rc, out, err = _octl(["workflow", "sherlock", job_url], timeout=180)
        text = (out or "").strip()
        result = {"job": job_url, "ok": rc == 0, "checked_at": ai.now_iso(),
                  "links": _job_grafana_links(job_url), "raw": text[-6000:]}
        if rc != 0:
            result["error"] = (err or out).strip()[-600:] or f"octl exit {rc}"
            return result
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict):
                result["classification"] = {k: parsed[k] for k in parsed
                                            if isinstance(parsed[k], (str, int, float, bool))}
        except ValueError:
            fields = {}
            for line in text.splitlines():
                m = re.match(r"^\s*([A-Za-z][\w /-]{1,30}):\s+(.+)$", line)
                if m and m.group(1).strip().lower() not in fields:
                    fields[m.group(1).strip().lower()] = m.group(2).strip()[:300]
            result["classification"] = fields
        return result
    return _devops_cached("sherlock:" + job_url, 900, query)


def sherlock_cached(job_url: str) -> dict | None:
    with _DEVOPS_LOCK:
        hit = _DEVOPS_CACHE.get("sherlock:" + job_url)
    return hit[1] if hit else None
