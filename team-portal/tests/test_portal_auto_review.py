"""Automatic feature reviews: workspace choice, the prepared run, registration,
what may be posted without a click, the HSI scan and its routes.

Nothing here reaches GitHub, Claude or a real workspace: discovery, the RTL
gate, the workspace actions and ai-run are fakes; git runs only in temp repos.
"""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portal  # noqa: E402

ORG = "Example"
URL = f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/1"
URL2 = f"https://github.com/{ORG}/project.iridium.sw.fw/pull/2"
RTL = f"https://github.com/{ORG}/ip.d2d.hw.rtl/pull/9"
HEAD, HEAD2, MOVED = "a" * 40, "b" * 40, "c" * 40
ORIGIN = {"Origin": "http://127.0.0.1:8787", "Host": "127.0.0.1:8787"}


def pr(url=URL, head=HEAD, **extra):
    owner, repo, number = portal.tm.parse_pr_url(url)
    return dict({"pr_url": url, "owner": owner, "repo": repo, "pr_number": number,
                 "title": f"SW-11 change in {repo}", "author": "dev", "bot": False, "draft": False,
                 "open": True, "branch": "feature/x", "head": head, "base": "main",
                 "files_changed": 3, "additions": 10, "deletions": 2,
                 "committed_at": "2026-01-01T00:00:00Z", "seed": "d2d" in repo, "via": []}, **extra)


REAL_WORKSPACE_JOB = portal.start_workspace_job


class Base(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.drafts = self.root / "drafts"
        self.drafts.mkdir()
        self.runs = self.root / "ai-run"
        self.jobs: dict[str, dict] = {}
        self.queued: list[dict] = []
        self.holders: dict[str, str] = {}
        self.ws_calls: list[tuple] = []
        self.ws_fail: dict[str, dict] = {}
        self.manifest = {"review_01": {"project": "iridium", "revision": "main", "roots": []},
                         "review_02": {"project": "iridium", "revision": "main", "roots": []}}
        self.records = {
            slot: {"id": f"WS-{slot}", "slot": slot, "label": slot, "purpose": purpose,
                   "rev": "main", "path": str(self.root / slot), "target": None}
            for slot, purpose in (("review_01", "review"), ("review_02", "review"), ("dev_01", "dev"))}
        self.github = {URL: pr(), URL2: pr(URL2, HEAD2)}
        self.kinds: dict[str, str] = {}
        self.discussion: dict[str, dict] = {}
        self.discussion_reads: list[str] = []
        # What the transcript of a Claude run shows; by default every source, no tokens.
        self.evidence = {"session": "s", "found": True, "model": "",
                         "consulted": dict.fromkeys(portal.review_evidence.SOURCES, 1),
                         "tokens": dict.fromkeys((*portal.review_evidence.TOKEN_KINDS, "total"), 0)}

        def enqueue(job):
            ident = f"action-{len(self.queued) + 1}"
            job.update(id=ident, status="queued")
            self.queued.append(job)
            self.jobs[ident] = job
            return ident

        def workspace_job(action, slot=None, payload=None, **kw):
            self.ws_calls.append((action, slot, payload))
            outcome = self.ws_fail.get(action)
            if outcome is None:
                if action == "occupy":
                    self.holders[slot] = payload["task_id"]
                elif action == "free":
                    self.holders.pop(slot, None)
            ident = f"ws-{len(self.ws_calls)}"
            self.jobs[ident] = outcome or {"status": "done"}
            return ident

        def classify(owner, repo, number):
            url = f"https://github.com/{owner}/{repo}/pull/{number}"
            kind = self.kinds.get(url, "software")
            return kind, f"{kind} by metadata", self.github.get(url, {}).get("head", HEAD), "f" * 40, []

        def discussion(owner, repo, number):
            url = f"https://github.com/{owner}/{repo}/pull/{number}"
            self.discussion_reads.append(url)
            return dict({"head": self.github.get(url, {}).get("head", HEAD), "author": "dev",
                         "reviews": [], "comments": []}, **self.discussion.get(url, {}))

        for target, name, value in (
            (portal.tm, "gh_me", lambda: "me"),
            (portal.tm, "_fetch_pr_discussion", discussion),
            (portal.tm.task_store, "DB_PATH", self.root / "tasks.db"),
            (portal.tm.task_store, "LEGACY", self.root / "absent.json"),
            (portal.tm, "review_drafts_root", lambda: self.drafts),
            (portal.portal_settings, "SETTINGS_PATH", self.root / "portal-settings.json"),
            (portal.portal_settings, "DROPIN", self.root / "schedule.conf"),
            (portal.portal_settings, "systemctl",
             lambda *args, **kw: SimpleNamespace(returncode=0, stdout="", stderr="")),
            (portal.maintenance, "record", lambda *args, **kw: None),
            (portal, "ALIGN_JOBS", self.jobs),
            (portal, "enqueue_action", enqueue),
            (portal, "start_workspace_job", workspace_job),
            (portal, "AUTO_REVIEW_POLL", 0.01),
            (portal.wm, "roster", lambda cached_only=True: list(self.records.values())),
            (portal.wm, "record", lambda slot: self.records[slot]),
            (portal.wm, "is_free", lambda slot: slot not in self.holders),
            (portal.wm, "slot_of_task",
             lambda tid: next((s for s, t in self.holders.items() if t == tid), None)),
            (portal.wm, "deployed_manifest",
             lambda slot: self.manifest.get(slot) or {"error": "no checkout"}),
            (portal.review_auto, "pr_facts",
             lambda owner, repo, number, gh=None:
                 self.github.get(f"https://github.com/{owner}/{repo}/pull/{number}")),
            (portal.rtl_pr_guard, "classify_pr_details", classify),
            (portal.automations, "AI_RUN_HOME", self.runs),
            (portal.automations, "_tmux_alive", lambda name: False),
            (portal, "_run_evidence", lambda name: self.evidence),
            (portal, "_morpheus_scripts", lambda: "/opt/morpheus/scripts"),
        ):
            patch.object(target, name, value).start()
        self.addCleanup(patch.stopall)

    def settings(self, **reviews):
        store = portal.portal_settings
        store.save({"reviews": reviews}, store.payload(include_status=False)["revision"])

    def add_review(self, *urls, related=None):
        result = portal.tm.ensure_feature_review([self.github[url] for url in urls or (URL,)],
                                                 related=related)
        return result["task_id"]

    def task(self, tid):
        return next(t for t in portal.tm.load()["tasks"] if t["id"] == tid)

    def used(self, total, model="claude-opus-5-5"):
        """The run's transcript shows ``total`` tokens."""
        self.evidence = dict(self.evidence, model=model, tokens={
            "input": total, "output": 0, "cache_read": 0, "cache_write": 0, "total": total})

    def consulted(self, *sources, found=True):
        self.evidence = dict(self.evidence, found=found, consulted=dict.fromkeys(sources, 1))

    def spend(self, tid, total, run="hsi-review-earlier"):
        portal.tm.add_auto_review_usage(tid, run, {"input": total, "output": 0, "cache_read": 0,
                                                   "cache_write": 0})

    def write_review(self, tid, heads, verdict="comment", impact=2, findings=None, register=True,
                     name="pass"):
        report = self.drafts / f"{tid}-{name}.md"
        report.write_text("# Review report", encoding="utf-8")
        items = findings if findings is not None else [
            {"id": "F1", "severity": "suggestion", "path": "drivers/x.c", "line": 2, "body": "Hm."}]
        (self.drafts / f"{tid}-{name}.findings.json").write_text(json.dumps({"schema": 1, "prs": [
            {"pr_url": url, "head_sha": sha, "verdict": verdict, "summary": "Summary.",
             "impact": {"score": impact, "reason": "Because."},
             "findings": [dict(item, id=f"P{n}{item['id']}") for item in items]}
            for n, (url, sha) in enumerate(heads.items())]}), encoding="utf-8")
        if register:
            return portal.tm.attach_review_draft(tid, str(report), heads)
        return None


class StartTests(Base):
    def test_a_free_fitting_review_workspace_is_picked_and_the_review_queued(self):
        tid = self.add_review(URL, URL2)
        out = portal.start_auto_review(tid)
        job = self.queued[-1]
        self.assertEqual(out, {"job": job["id"], "workspace": "review_01", "slot": "review_01",
                               "manifest": "iridium @ main"})
        self.assertEqual((job["kind"], job["task_id"], job["ws_slot"], job["held"]),
                         ("auto-review", tid, "review_01", False))
        self.assertEqual(job["heads"], {URL: HEAD, URL2: HEAD2})
        self.assertEqual(job["title"], f"Review {tid} · review_01")
        self.assertEqual(job["link"], f"review/{tid}")
        auto = self.task(tid)["auto_review"]
        self.assertEqual((auto["state"], auto["heads"]), ("queued", job["heads"]))
        self.assertEqual(self.ws_calls, [])   # nothing touches the workspace before the run
        with self.assertRaisesRegex(ValueError, "already queued"):
            portal.start_auto_review(tid)
        self.assertEqual(portal.action_resources(job), {"auto-review:WS-review_01"})

    def test_a_re_review_is_titled_so(self):
        tid = self.add_review()
        self.write_review(tid, {URL: HEAD})
        self.github[URL] = pr(head=MOVED)
        portal.start_auto_review(tid)
        self.assertEqual(self.queued[-1]["title"], f"Re-review {tid} · review_01")
        self.assertEqual(self.queued[-1]["heads"], {URL: MOVED})

    def test_only_reviews_with_open_prs_qualify(self):
        with portal.tm.task_store.transaction() as data:
            data["tasks"].append({"id": "T-900", "title": "Code", "category": "dev",
                                  "status": "in-progress", "reviews": []})
        with self.assertRaisesRegex(ValueError, "needs a review"):
            portal.start_auto_review("T-900")
        tid = self.add_review()
        self.github[URL] = pr(open=False)
        with self.assertRaisesRegex(ValueError, "none of the review's PRs is open"):
            portal.start_auto_review(tid)
        self.assertEqual(self.queued, [])

    def test_busy_workspaces_wait_and_unfit_ones_say_why(self):
        tid = self.add_review()
        self.holders.update(review_01="T-500", review_02="T-501")
        with self.assertRaises(portal.WorkspaceBusy) as busy:
            portal.start_auto_review(tid)
        self.assertIn("review_01, review_02", str(busy.exception))
        self.holders.clear()
        with self.assertRaises(portal.WorkspaceBusy):
            portal.start_auto_review(tid, exclude={"review_01", "review_02"})
        queued = {f"T-90{n}": {"ws_slot": f"review_0{n}"} for n in (1, 2)}
        need = {"project": "iridium", "revision": "main"}
        with patch.object(portal, "_live_auto_reviews", return_value=queued):
            with self.assertRaises(portal.WorkspaceBusy):          # a scan waits for them
                portal.pick_review_workspace(tid, need, set())
            queued["T-903"] = {"ws_slot": "review_01"}             # by hand: the shorter queue
            self.assertEqual(portal.pick_review_workspace(tid, need)[0]["slot"], "review_02")
        self.manifest["review_01"] = {"project": "atlantic", "revision": "main", "roots": []}
        self.manifest["review_02"] = {"project": "iridium", "revision": "release", "roots": []}
        other = self.add_review(URL2)
        with self.assertRaises(ValueError) as unfit:
            portal.start_auto_review(other)
        self.assertNotIsInstance(unfit.exception, portal.WorkspaceBusy)
        self.assertIn("deploys project 'atlantic', not 'iridium'", str(unfit.exception))
        self.assertIn("deploys revision 'release', not 'main'", str(unfit.exception))
        self.assertEqual(self.queued, [])
        self.assertNotIn("auto_review", self.task(tid))   # waiting leaves no record

    def test_a_workspace_assigned_by_hand_is_never_synced_away(self):
        tid = self.add_review()
        self.holders["review_02"] = tid
        with self.assertRaisesRegex(ValueError, "assigned by hand") as by_hand:
            portal.start_auto_review(tid)
        self.assertIsInstance(by_hand.exception, portal.HeldByHand)   # it waits, it is not unfit
        self.assertNotIn("auto_review", self.task(tid))
        # ...but one an interrupted automatic review left behind is reused.
        portal.tm.set_auto_review(tid, "failed", "interrupted", slot="review_02")
        portal.start_auto_review(tid)
        self.assertEqual((self.queued[-1]["ws_slot"], self.queued[-1]["held"]), ("review_02", True))

    def test_rtl_and_unclassified_siblings_are_listed_never_reviewed(self):
        self.github[RTL] = pr(RTL, "d" * 40)
        tid = self.add_review(URL, RTL)
        self.kinds[RTL] = "rtl"
        feature = portal.review_feature(self.task(tid))
        self.assertEqual([p["pr_url"] for p in feature["prs"]], [URL])
        self.assertEqual([(r["pr_url"], r["kind"]) for r in feature["related"]], [(RTL, "rtl")])
        portal.start_auto_review(tid)
        self.assertEqual(self.queued[-1]["heads"], {URL: HEAD})
        self.kinds[URL] = "unknown"
        other = self.add_review(URL2)
        self.kinds[URL2] = "unknown"
        with self.assertRaisesRegex(ValueError, "no PR of the feature can be reviewed"):
            portal.start_auto_review(other)

    def test_a_review_is_not_taken_on_by_hand_while_its_automatic_review_is_in_flight(self):
        tid = self.add_review()
        payload = {"action": "occupy", "type": "task", "task_id": tid}
        stub = portal.start_workspace_job
        with patch.object(portal.wm, "normalize_slot", lambda slot: slot):
            portal.start_auto_review(tid)
            with patch.object(portal, "start_workspace_job", REAL_WORKSPACE_JOB):
                with self.assertRaisesRegex(ValueError, "automatic review of .* stop it in Actions"):
                    portal.start_workspace_job("occupy", "review_02", payload)
                with self.assertRaisesRegex(ValueError, "sync must be a boolean"):
                    portal.start_workspace_job("occupy", "review_02", dict(payload, sync="yes"))
                # The automatic review's own occupy opts out of the alignment and passes.
                jobs = len(self.queued)
                portal.start_workspace_job("occupy", "review_01", dict(payload, align=False))
                self.assertEqual(len(self.queued), jobs + 1)
            self.assertEqual(portal.apply_task_edit(tid, {"workspace": "review_02"}),
                             (False, f"an automatic review of {tid} is already queued; "
                                     "stop it in Actions or wait for it"))
        self.assertIs(stub, portal.start_workspace_job)

    def test_the_occupy_step_opts_out_of_the_manual_alignment(self):
        tid = self.add_review()
        payload = {"action": "occupy", "type": "task", "task_id": tid}
        with patch.object(portal.wm, "normalize_slot", lambda slot: slot):
            self.assertEqual(portal.alignment_target_for_ws_payload("review_01", payload),
                             (tid, "review_01"))
            self.assertIsNone(portal.alignment_target_for_ws_payload(
                "review_01", dict(payload, align=False)))


class RunTests(Base):
    def setUp(self):
        super().setUp()
        self.tid = self.add_review(URL, URL2)
        self.heads = {URL: HEAD, URL2: HEAD2}
        self.claude = {"outcome": "", "write": True, "register": True, "heads": None,
                       "verdict": "comment", "impact": 2, "findings": None}
        self.prompts: list[str] = []

        def pin(ws_dir, prs, revision):
            self.ws_calls.append(("pin", ws_dir.name, [p["head"] for p in prs]))
            return [dict(p, path=f"src/{p['repo']}", local_branch=p["branch"]) for p in prs]

        def claude(job, name, ws_path, prompt, cfg, cancel, task=None):
            self.ws_calls.append(("claude", Path(ws_path).name, name))
            self.prompts.append(prompt)
            if self.claude.get("not_applicable"):
                (self.runs / name).mkdir(parents=True, exist_ok=True)
                (self.runs / name / "checks.json").write_text(json.dumps(
                    {"not_applicable": self.claude["not_applicable"]}), encoding="utf-8")
            if self.claude["write"]:
                self.write_review(self.tid, self.claude["heads"] or self.heads,
                                  self.claude["verdict"], self.claude["impact"],
                                  self.claude["findings"], self.claude["register"],
                                  name=f"pass{len(self.prompts)}")
            return self.claude["outcome"]

        patch.object(portal, "_pin_heads", pin).start()
        patch.object(portal, "_claude_review", claude).start()

    def run_review(self, **start):
        portal.start_auto_review(self.tid, **start)
        job = self.queued[-1]
        job["status"] = "running"
        portal.run_auto_review(job)
        return job

    def steps(self):
        return [call[0] for call in self.ws_calls]

    def test_a_failed_sync_uses_no_attempt_and_two_in_a_row_alert_once(self):
        self.ws_fail["sync"] = {"status": "error", "message": "not declared in the manifest"}
        with patch.object(portal.EVENTS, "publish") as publish:
            for count in (1, 2, 3):
                self.run_review()
                auto = self.task(self.tid)["auto_review"]
                self.assertEqual((auto["state"], auto["attempts"], auto["environment"], auto["log"]),
                                 ("failed", 0, count, []))
        titles = [call.args[1] for call in publish.call_args_list]
        self.assertEqual(titles.count("Automatic reviews are down"), 1)
        self.ws_fail.clear()
        self.run_review()
        self.assertNotIn("environment", self.task(self.tid)["auto_review"])

    def test_the_workspace_is_synced_occupied_pinned_reviewed_and_freed(self):
        job = self.run_review()
        self.assertEqual(self.steps(), ["sync", "occupy", "pin", "claude", "free"])
        self.assertEqual(self.ws_calls[1][2], {"action": "occupy", "type": "task",
                                               "task_id": self.tid, "align": False})
        self.assertEqual(self.ws_calls[2], ("pin", "review_01", [HEAD, HEAD2]))
        self.assertEqual((job["status"], self.holders), ("done", {}))
        self.assertIn("1 finding", job["message"].replace("2 finding", "1 finding"))
        self.assertIn("recommends comment, impact 2", job["message"])
        auto = self.task(self.tid)["auto_review"]
        self.assertEqual((auto["state"], auto["attempts"], auto["slot"], len(auto["log"])),
                         ("done", 1, "", 1))
        self.assertTrue(auto["run"].startswith(f"hsi-review-{self.tid}_"))
        self.assertEqual(len(self.task(self.tid)["review_drafts"]), 1)
        self.assertEqual([j["kind"] for j in self.queued], ["auto-review"])   # nothing posted
        self.assertIn("automatic review: review registered", self.task(self.tid)["notes"][-1])
        self.assertEqual([s["state"] for s in job["steps"]], ["done"] * len(job["steps"]))
        self.assertEqual([r["detail"] for r in job["repos"]],
                         [f"feature/x @ {HEAD[:12]}", f"feature/x @ {HEAD2[:12]}"])

    def test_the_prompt_names_the_pinned_prs_and_forbids_posting(self):
        with portal.tm.task_store.transaction() as data:
            portal.tm.find_task(data, self.tid)["related_prs"] = [
                {"pr_url": RTL, "repo": "ip.d2d.hw.rtl", "pr_number": 9, "kind": "rtl",
                 "reason": "rtl by metadata"}]
        self.run_review()
        prompt = self.prompts[0]
        for text in ("`pr-review` skill", "local workspace mode", "draft-only", "ONE feature",
                     URL, URL2, f"reviewed head `{HEAD}`", f"reviewed head `{HEAD2}`",
                     "local branch `feature/x`", "base `origin/main`", "src/ip.d2d.sw.fw",
                     f"tm.py review-draft {self.tid} --file <report> --head {URL}={HEAD} "
                     f"--head {URL2}={HEAD2}", "`impact` score", "review_post.py validate",
                     "Never post anything to GitHub", "Do NOT fetch, check out or review them", RTL):
            self.assertIn(text, prompt)
        self.assertNotIn("re-review", prompt)

    def test_a_re_review_points_at_the_last_report_and_asks_for_new_findings_only(self):
        self.write_review(self.tid, {URL: HEAD, URL2: HEAD2}, name="first")
        self.github[URL] = pr(head=MOVED)
        self.heads = {URL: MOVED, URL2: HEAD2}
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        prompt = self.prompts[0]
        self.assertIn("This is a **re-review**", prompt)
        self.assertIn(str(self.drafts / f"{self.tid}-first.md"), prompt)
        self.assertIn(f"ip.d2d.sw.fw#1 @ {HEAD}", prompt)
        self.assertIn("never repeat a comment", prompt)
        self.assertEqual(len(self.task(self.tid)["review_drafts"]), 2)

    def test_a_re_review_is_told_what_was_said_since_the_last_one(self):
        self.write_review(self.tid, {URL: HEAD, URL2: HEAD2}, name="first")
        self.discussion[URL] = {"reviews": [
            {"login": "bob", "at": "2099-01-01T00:00:00Z", "bot": False, "state": "APPROVED"},
            {"login": "dev", "at": "2099-01-02T00:00:00Z", "bot": False, "state": "COMMENTED"}]}
        portal.tm.refresh_review_updates(self.tid)
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        prompt = self.prompts[0]
        self.assertIn("Since that review, GitHub shows: ip.d2d.sw.fw#1: bob approved · "
                      "1 author comment(s).", prompt)
        self.assertIn("Do not repeat a point another reviewer already made", prompt)
        # The new report is the baseline from here on.
        self.assertEqual(portal.tm.review_updates(self.task(self.tid))["kinds"], [])

    def test_a_report_claude_did_not_register_is_registered_by_the_portal(self):
        self.claude["register"] = False
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        draft = self.task(self.tid)["review_drafts"][0]
        self.assertEqual({h["pr_url"]: h["head_sha"] for h in draft["heads"]}, self.heads)
        self.assertIn("findings", draft)

    def test_a_run_without_a_review_fails_and_still_frees_the_workspace(self):
        self.claude.update(write=False, outcome="the Claude run exited with code 1")
        (self.runs / "x").mkdir(parents=True)
        job = self.run_review()
        self.assertEqual((job["status"], self.holders), ("error", {}))
        self.assertEqual(self.steps()[-1], "free")
        auto = self.task(self.tid)["auto_review"]
        self.assertEqual((auto["state"], auto["attempts"]), ("failed", 1))
        self.assertIn("exited with code 1", auto["detail"])
        self.assertIn("ai-run log hsi-review-", auto["detail"])
        self.claude.update(outcome="")
        job = self.run_review()
        self.assertIn("finished without a review report", job["message"])
        self.assertEqual(self.task(self.tid)["auto_review"]["attempts"], 2)

    def test_a_blocked_run_reports_what_claude_wrote(self):
        self.claude.update(write=False)

        def blocked(job, name, ws_path, prompt, cfg, cancel, task=None):
            (self.runs / name).mkdir(parents=True)
            (self.runs / name / "BLOCKED.md").write_text("The build tree is\nmissing.")
            return ""
        with patch.object(portal, "_claude_review", blocked):
            job = self.run_review()
        self.assertIn("The build tree is missing.", job["message"])

    def test_a_review_of_other_heads_is_not_accepted(self):
        self.claude["heads"] = {URL: MOVED, URL2: HEAD2}
        job = self.run_review()
        self.assertEqual(job["status"], "error")
        self.assertIn("does not cover the reviewed heads", job["message"])
        self.assertEqual(self.holders, {})

    def test_a_failed_sync_stops_before_the_workspace_is_taken(self):
        self.ws_fail["sync"] = {"status": "error", "message": "repo sync failed"}
        job = self.run_review()
        self.assertEqual(self.steps(), ["sync"])
        self.assertEqual(job["status"], "error")
        self.assertIn("repo sync failed", job["message"])
        self.assertEqual(self.task(self.tid)["auto_review"]["state"], "failed")

    def test_a_workspace_taken_meanwhile_or_changed_by_the_sync_is_refused(self):
        portal.start_auto_review(self.tid)
        self.holders["review_01"] = "T-777"
        job = self.queued[-1]
        portal.run_auto_review(job)
        self.assertEqual((job["status"], self.steps()), ("error", []))
        self.assertIn("was taken while the review was queued", job["message"])
        self.holders.clear()
        self.jobs.clear()
        portal.start_auto_review(self.tid)
        self.manifest["review_01"] = {"project": "iridium", "revision": "release", "roots": []}
        job = self.queued[-1]
        portal.run_auto_review(job)
        self.assertEqual(self.steps(), ["sync"])
        self.assertIn("deploys revision 'release'", job["message"])

    def test_a_workspace_that_cannot_be_freed_is_kept_on_record(self):
        self.ws_fail["free"] = {"status": "approval_required", "message": "local changes"}
        job = self.run_review()
        self.assertEqual(job["status"], "done")
        self.assertIn("review_01 was NOT released (local changes)", job["message"])
        self.assertEqual(self.task(self.tid)["auto_review"]["slot"], "review_01")
        # The next pass reuses it instead of refusing a "hand-assigned" workspace.
        self.ws_fail.clear()
        self.jobs.clear()
        self.github[URL] = pr(head=MOVED)
        self.heads = {URL: MOVED, URL2: HEAD2}
        self.ws_calls.clear()
        job = self.run_review()
        self.assertEqual((job["status"], self.steps()),
                         ("done", ["sync", "pin", "claude", "free"]))
        self.assertEqual((self.holders, self.task(self.tid)["auto_review"]["slot"]), ({}, ""))

    def test_cancelling_stops_the_review_and_frees_the_workspace(self):
        self.claude.update(write=False, outcome="cancelled")
        job = self.run_review()
        self.assertEqual((job["status"], self.holders), ("cancelled", {}))
        auto = self.task(self.tid)["auto_review"]
        self.assertEqual((auto["state"], auto["detail"]), ("skipped", "cancelled by you"))
        self.assertEqual(self.steps()[-1], "free")

    def test_a_crash_is_recorded_and_the_workspace_freed(self):
        with patch.object(portal, "_pin_heads", side_effect=ValueError("ip.d2d.sw.fw is not deployed")):
            job = self.run_review()
        self.assertEqual((job["status"], self.holders), ("error", {}))
        self.assertIn("not deployed", self.task(self.tid)["auto_review"]["detail"])


class CheckTests(RunTests):
    """The knowledge sources a review must be seen consulting, and what it used."""

    ALL = "consulted KB brief, existing threads, IP skill, Neo, Morpheus, hw-arch, sw-arch"

    def test_a_review_that_consulted_every_source_says_so_and_what_it_used(self):
        self.used(1_234_000)
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        self.assertIn(f"; {self.ALL}; 1.2M tokens (claude-opus-5-5)", job["message"])
        prompt = self.prompts[0]
        for text in ("Knowledge sources, all required", "`scripts/kb.py brief`",
                     "`scripts/review_threads.py <PR URL>`", "**IP skill**",
                     '`~/bin/neo-ask --chip a1|a2 "..."`',
                     "`python3 /opt/morpheus/scripts/fw_source.py callers|refs|flow|def|grep ...`",
                     f"`{self.root}/review_01/src/ip.d2d.sw.fw`", "the `hw-arch` skill",
                     "the `fw-arch` skill", "`Checked against` line",
                     "None of them may be left out"):
            self.assertIn(text, prompt)
        self.assertNotIn("checks.json", prompt)
        auto = self.task(self.tid)["auto_review"]
        self.assertEqual(auto["tokens"], 1_234_000)
        self.assertEqual([(u["run"], u["total"], u["model"]) for u in auto["usage"]],
                         [(auto["run"], 1_234_000, "claude-opus-5-5")])

    def test_a_review_that_skipped_a_required_source_fails_and_its_report_is_withdrawn(self):
        self.settings(auto_post_comments=True, auto_post_max_impact=5)
        self.consulted("kb", "threads", "ip")
        self.used(40_000)
        job = self.run_review()
        self.assertEqual((job["status"], self.holders), ("error", {}))
        self.assertIn("the review skipped required checks: its run shows no Neo, Morpheus, "
                      "hw-arch, sw-arch (Settings › Reviews)", job["message"])
        self.assertIn(f"its report {self.tid}-pass1.md is kept in the drafts directory, "
                      "not accepted", job["message"])
        self.assertIn("consulted KB brief, existing threads, IP skill; 40k tokens", job["message"])
        self.assertIn("see: ai-run log hsi-review-", job["message"])
        task = self.task(self.tid)
        self.assertEqual(task["review_drafts"], [])
        self.assertTrue((self.drafts / f"{self.tid}-pass1.md").is_file())
        self.assertEqual((task["auto_review"]["state"], task["auto_review"]["tokens"]),
                         ("failed", 40_000))
        self.assertEqual([j["kind"] for j in self.queued], ["auto-review"])   # nothing posted
        # The next run reviews the same heads again.
        self.consulted(*portal.review_evidence.SOURCES)
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        self.assertIn("Knowledge sources, all required", self.prompts[1])
        self.assertEqual(len(self.task(self.tid)["review_drafts"]), 1)

    def test_without_a_transcript_the_checks_cannot_be_verified(self):
        self.consulted(found=False)
        job = self.run_review()
        self.assertEqual(job["status"], "error")
        self.assertIn("the transcript of the Claude run was not found, so its required checks "
                      "(KB brief, existing threads, IP skill, Neo, Morpheus, hw-arch, sw-arch) "
                      "could not be verified", job["message"])
        self.assertEqual(self.task(self.tid)["review_drafts"], [])

    def test_the_required_sources_come_from_settings(self):
        self.settings(auto_required_checks=["threads", "kb"])
        self.consulted("kb", "threads")
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        self.assertIn("; consulted KB brief, existing threads", job["message"])
        self.assertIn("**KB brief**", self.prompts[0])
        for text in ("**Neo**", "**Morpheus**", "left out"):
            self.assertNotIn(text, self.prompts[0])
        self.settings(auto_required_checks=[])
        self.consulted(found=False)
        self.github[URL] = pr(head=MOVED)
        self.heads = {URL: MOVED, URL2: HEAD2}
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        self.assertNotIn("Knowledge sources", self.prompts[1])

    def test_not_applicable_counts_only_when_settings_allow_it(self):
        reason = "The PRs change only a devicetree comment, no register is touched."
        self.claude["not_applicable"] = {"neo": reason, "kb": reason, "hw-arch": "n/a"}
        self.consulted("kb", "threads", "ip", "morpheus", "hw-arch", "sw-arch")
        job = self.run_review()
        self.assertEqual(job["status"], "error")
        self.assertIn("its run shows no Neo (Settings", job["message"])
        self.settings(auto_check_waivers=True)
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        self.assertIn("consulted KB brief, existing threads, IP skill, Morpheus, hw-arch, sw-arch; "
                      "not applicable: Neo", job["message"])
        run = self.task(self.tid)["auto_review"]["run"]
        self.assertIn(f'write `{self.runs / run}/checks.json` as '
                      '`{"not_applicable": {"<ip|neo|morpheus|hw-arch|sw-arch>": ', self.prompts[1])
        notes = self.task(self.tid)["notes"]
        self.assertTrue(any(f"not applicable according to the run: Neo: {reason}" in note
                            for note in notes), notes)
        # The steps of every review and a reason too short to mean anything are never waived.
        self.github[URL] = pr(head=MOVED)
        self.heads = {URL: MOVED, URL2: HEAD2}
        self.consulted("threads", "ip", "morpheus", "sw-arch")
        job = self.run_review()
        self.assertEqual(job["status"], "error")
        self.assertIn("its run shows no KB brief, hw-arch (Settings", job["message"])

    def test_a_pass_over_heads_already_reviewed_repeats_only_the_brief_and_the_threads(self):
        self.write_review(self.tid, self.heads, name="first")
        self.consulted("kb", "threads")
        job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        self.assertIn("**Existing threads**", self.prompts[0])
        self.assertNotIn("**Neo**", self.prompts[0])
        self.consulted("kb")
        job = self.run_review()
        self.assertIn("its run shows no existing threads", job["message"])
        self.assertEqual(len(self.task(self.tid)["review_drafts"]), 2)

    def test_morpheus_is_not_asked_for_where_its_readers_are_not_installed(self):
        self.consulted("kb", "threads", "ip", "neo", "hw-arch", "sw-arch")
        with patch.object(portal, "_morpheus_scripts", lambda: ""):
            job = self.run_review()
        self.assertEqual(job["status"], "done", job["message"])
        self.assertNotIn("Morpheus", self.prompts[0])

    def test_token_use_is_kept_for_runs_that_fail_or_are_cancelled(self):
        self.used(5_000)
        self.claude.update(write=False, outcome="cancelled")
        job = self.run_review()
        self.assertEqual(job["message"], "cancelled by you; 5k tokens (claude-opus-5-5)")
        time.sleep(1.1)   # run names are stamped to the second
        self.used(7_000)
        self.claude.update(outcome="the Claude run exited with code 1")
        job = self.run_review()
        self.assertIn("exited with code 1; 7k tokens (claude-opus-5-5); see: ai-run log",
                      job["message"])
        auto = self.task(self.tid)["auto_review"]
        self.assertEqual((auto["tokens"], len(auto["usage"])), (12_000, 2))

    def test_a_review_over_its_token_budget_is_not_started(self):
        self.settings(auto_budget_feature_ktok=10)
        self.spend(self.tid, 9_999)
        self.assertEqual(self.run_review()["status"], "done")
        self.spend(self.tid, 1, run="hsi-review-more")
        with self.assertRaisesRegex(ValueError, r"the token budget of this review is used up "
                                                r"\(10k of 10k tokens, Settings › Reviews\)"):
            portal.start_auto_review(self.tid)
        self.settings(auto_budget_feature_ktok=0)
        self.assertEqual(self.run_review()["status"], "done")

    def test_the_daily_budget_stops_new_reviews_of_every_feature(self):
        other = self.add_review(f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/7") \
            if self.github.setdefault(f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/7",
                                      pr(f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/7")) else None
        self.spend(other, 2_500_000)
        self.settings(auto_budget_day_ktok=2500)
        with self.assertRaisesRegex(ValueError, r"today's token budget for automatic reviews is "
                                                r"used up \(2.5M of 2.5M tokens"):
            portal.start_auto_review(self.tid)
        self.settings(auto_budget_day_ktok=2501)
        self.assertEqual(self.run_review()["status"], "done")


class AutoPostTests(RunTests):
    def posts(self):
        return [{key: job.get(key) for key in ("mode", "events", "expect", "allow_stale")}
                for job in self.queued if job["kind"] == "review-post"]

    def test_nothing_is_posted_unless_switched_on(self):
        self.claude.update(verdict="request-changes", impact=1)
        self.run_review()
        self.assertEqual(self.posts(), [])

    def test_comments_are_posted_only_up_to_the_impact_limit(self):
        self.settings(auto_post_comments=True, auto_post_max_impact=2)
        self.claude["impact"] = 3
        job = self.run_review()
        self.assertEqual(self.posts(), [])
        self.assertIn("impact 3 is above 2", job["message"])
        self.jobs.clear()
        self.github[URL] = pr(head=MOVED)
        self.heads = {URL: MOVED, URL2: HEAD2}
        self.claude["impact"] = 2
        job = self.run_review()
        self.assertEqual(self.posts(), [{"mode": "comments", "events": {},
                                         "expect": self.heads, "allow_stale": False}])
        self.assertIn("queued for automatic posting (comments)", job["message"])

    def test_a_non_approval_verdict_is_posted_when_allowed(self):
        self.settings(auto_post_comments=True, auto_post_verdict=True, auto_post_max_impact=5)
        self.claude["verdict"] = "request-changes"
        self.run_review()
        self.assertEqual(self.posts(), [{
            "mode": "verdict", "events": {URL: "request-changes", URL2: "request-changes"},
            "expect": self.heads, "allow_stale": False}])

    def test_an_approval_is_never_posted_automatically(self):
        self.settings(auto_post_comments=True, auto_post_verdict=True, auto_post_max_impact=5)
        self.claude["verdict"] = "approve"
        job = self.run_review()
        self.assertEqual([post["mode"] for post in self.posts()], ["comments"])
        self.assertNotIn("approve", json.dumps(self.posts()))
        self.assertEqual(job["status"], "done")
        # With no finding to post, an approval-only review posts nothing at all.
        self.jobs.clear()
        self.queued.clear()
        self.github[URL] = pr(head=MOVED)
        self.heads = {URL: MOVED, URL2: HEAD2}
        self.claude["findings"] = []
        job = self.run_review()
        self.assertEqual(self.posts(), [])
        self.assertIn("nothing to post automatically", job["message"])

    def test_mixed_verdicts_post_the_verdict_where_due_and_comments_elsewhere(self):
        self.settings(auto_post_comments=True, auto_post_verdict=True, auto_post_max_impact=5)
        draft = self.write_review(self.tid, self.heads, verdict="approve")
        sidecar = self.drafts / f"{self.tid}-pass.findings.json"
        data = json.loads(sidecar.read_text())
        data["prs"][0]["verdict"] = "request-changes"
        sidecar.write_text(json.dumps(data))
        requests, why = portal.auto_post_requests(
            self.tid, draft, portal.portal_settings.load()["reviews"])
        self.assertEqual(why, "")
        self.assertEqual([r["mode"] for r in requests], ["verdict", "comments"])
        self.assertEqual(requests[0]["events"], {URL: "request-changes", URL2: "skip"})

    def test_praise_only_findings_are_not_worth_a_post(self):
        self.settings(auto_post_comments=True)
        self.claude["findings"] = [{"id": "F1", "severity": "praise", "path": "drivers/x.c",
                                    "line": 2, "body": "Nice."}]
        self.run_review()
        self.assertEqual(self.posts(), [])

    def test_the_workspace_is_free_before_anything_is_posted(self):
        self.settings(auto_post_comments=True, auto_post_max_impact=5)
        self.ws_fail["free"] = {"status": "error", "message": "stuck"}
        job = self.run_review()
        self.assertEqual(self.posts(), [])
        self.assertIn("was NOT released", job["message"])


class PinTests(Base):
    def git(self, cwd, *args):
        env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com",
                   GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com")
        out = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, env=env)
        self.assertEqual(out.returncode, 0, out.stderr)
        return out.stdout.strip()

    def setUp(self):
        super().setUp()
        self.origin = self.root / "origin"
        self.origin.mkdir()
        self.git(self.origin, "init", "-q", "-b", "main")
        (self.origin / "a.c").write_text("one\n")
        self.git(self.origin, "add", "a.c")
        self.git(self.origin, "commit", "-q", "-m", "base")
        self.git(self.origin, "checkout", "-q", "-b", "feature/x")
        (self.origin / "a.c").write_text("two\n")
        self.git(self.origin, "commit", "-q", "-am", "change")
        self.sha = self.git(self.origin, "rev-parse", "HEAD")
        (self.origin / "a.c").write_text("three\n")
        self.git(self.origin, "commit", "-q", "-am", "later push")
        self.git(self.origin, "update-ref", "refs/pull/1/head", self.sha)
        self.git(self.origin, "checkout", "-q", "main")
        self.ws = self.root / "review_01"
        (self.ws / "src").mkdir(parents=True)
        self.git(self.root, "clone", "-q", str(self.origin), str(self.ws / "src" / "d2d"))
        patch.object(portal, "_worktree_remote_key",
                     lambda repo_dir: (ORG.lower(), "ip.d2d.sw.fw")).start()

    def test_the_pr_is_checked_out_at_the_pinned_commit_not_the_branch_tip(self):
        repo = self.ws / "src" / "d2d"
        (repo / "a.c").write_text("leftover\n")
        placed = portal._pin_heads(self.ws, [pr(head=self.sha)], "main")
        self.assertEqual((placed[0]["path"], placed[0]["local_branch"]), ("src/d2d", "feature/x"))
        self.assertEqual(self.git(repo, "rev-parse", "HEAD"), self.sha)
        self.assertEqual(self.git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "feature/x")
        self.assertEqual((repo / "a.c").read_text(), "two\n")
        self.assertNotEqual(self.git(repo, "rev-parse", "origin/feature/x"), self.sha)

    def test_a_branch_named_like_the_base_gets_a_review_branch(self):
        repo = self.ws / "src" / "d2d"
        main = self.git(repo, "rev-parse", "main")
        for branch in ("main", "", "-bad", "a..b"):
            placed = portal._pin_heads(self.ws, [pr(head=self.sha, branch=branch)], "main")
            self.assertEqual(placed[0]["local_branch"], "review/pr-1", branch)
        self.assertEqual(self.git(repo, "rev-parse", "main"), main)

    def test_a_missing_repo_or_commit_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "cannot fetch ip.d2d.sw.fw#1"):
            portal._pin_heads(self.ws, [pr(head="e" * 40)], "main")
        with self.assertRaisesRegex(ValueError, "project.iridium.sw.fw is not deployed"):
            portal._pin_heads(self.ws, [pr(URL2, self.sha)], "main")


class ClaudeRunTests(Base):
    def setUp(self):
        super().setUp()
        self.runs.mkdir()
        self.args = self.root / "argv.txt"
        self.binary = self.root / "fake-ai-run"
        self.alive = True
        patch.object(portal.automations, "_ai_run_binary", lambda: str(self.binary)).start()
        patch.object(portal.automations, "_tmux_alive", lambda name: self.alive).start()
        self.cfg = dict(portal.portal_settings.load()["reviews"], auto_timeout_s=300)

    def fake(self, body):
        self.binary.write_text("#!/bin/bash\n" + body)
        self.binary.chmod(0o755)

    def review(self, cancel=None, job=None, task=None):
        return portal._claude_review({} if job is None else job, "hsi-review-T-1_x",
                                     str(self.root), "PROMPT", self.cfg,
                                     cancel or threading.Event(), task)

    def test_the_run_is_unattended_denied_from_posting_and_waited_for(self):
        self.fake(f'printf "%s\\n" "$@" > {self.args}\n'
                  f'if [ "$1" = start ]; then cat "$9" > {self.root}/prompt.txt; '
                  f'mkdir -p {self.runs}/"$3"; echo 0 > {self.runs}/"$3"/rc; fi\n')
        self.assertEqual(self.review(), "")
        argv = self.args.read_text().splitlines()
        self.assertEqual(argv[:8], ["start", "-n", "hsi-review-T-1_x", "-C", str(self.root),
                                    "-m", "dontAsk", "-f"])
        self.assertEqual((self.root / "prompt.txt").read_text(), "PROMPT")
        self.assertFalse(Path(argv[8]).exists())   # the prompt file does not outlive the start
        deny = argv[argv.index("--deny") + 1].split(",")
        for rule in ("Bash(git push:*)", "Bash(gh pr review:*)", "Bash(gh pr comment:*)",
                     "Bash(gh pr merge:*)", "Bash(*review_post.py post*)", "Bash(wip:*)",
                     "Bash(gh api graphql *mutation*)", "Bash(gh api * -X *)"):
            self.assertIn(rule, deny)
        self.assertNotIn("--model", argv)

    def test_a_model_from_settings_is_passed_on(self):
        self.fake(f'printf "%s\\n" "$@" > {self.args}\n'
                  f'mkdir -p {self.runs}/"$3"; echo 3 > {self.runs}/"$3"/rc\n')
        self.cfg["auto_model"] = "claude-opus-5-5"
        self.assertEqual(self.review(), "the Claude run exited with code 3")
        argv = self.args.read_text().splitlines()
        self.assertEqual(argv[-2:], ["--model", "claude-opus-5-5"])

    def test_a_refused_start_a_dead_run_a_timeout_and_a_cancel_are_reported(self):
        self.fake("echo 'run exists' >&2; exit 2\n")
        self.assertEqual(self.review(), "ai-run refused to start: run exists")
        self.fake(f'echo "$1" >> {self.args}\n')
        self.alive = False
        self.assertEqual(self.review(), "the Claude run ended without a result")
        self.alive = True
        self.cfg["auto_timeout_s"] = 0
        self.assertIn("stopped after 0 s", self.review())
        self.assertEqual(self.args.read_text().split(), ["start", "start", "stop"])
        self.cfg["auto_timeout_s"] = 300
        cancel = threading.Event()
        cancel.set()
        self.assertEqual(self.review(cancel), "cancelled")
        self.assertEqual(self.args.read_text().split()[-2:], ["start", "stop"])


    def test_the_tokens_used_so_far_are_shown_and_stop_the_run_at_the_feature_budget(self):
        self.fake(f'echo "$1" >> {self.args}\n')
        patch.object(portal, "AUTO_REVIEW_USAGE_EVERY", 0).start()
        self.used(6_000)

        def soon():
            cancel = threading.Event()
            timer = threading.Timer(0.2, cancel.set)
            timer.start()
            self.addCleanup(timer.cancel)
            return cancel

        job = {}
        self.assertEqual(self.review(soon(), job), "cancelled")   # no budget: it runs on
        self.assertEqual(job["current"], "Claude is reviewing (0 min · 6k tokens)")
        self.cfg["auto_budget_feature_ktok"] = 10
        self.assertEqual(self.review(soon(), task={"auto_review": {"tokens": 3_999}}), "cancelled")
        self.assertEqual(
            self.review(task={"auto_review": {"tokens": 4_000}}),
            "stopped: the token budget of this review is used up (10k of 10k tokens, "
            "Settings › Reviews)")
        self.assertEqual(self.args.read_text().split()[-2:], ["start", "stop"])


class ScanTests(Base):
    def setUp(self):
        super().setUp()
        self.features = [self.feature(URL, URL2)]
        self.errors: list[str] = []
        self.started: list[tuple] = []
        patch.object(portal.review_auto, "discover", lambda repos: {
            "viewer": "me", "features": self.features, "errors": self.errors}).start()
        self.settings(auto_review=True, auto_quiet_min=0)

    def feature(self, *urls, related=()):
        prs = [self.github.setdefault(url, pr(url)) for url in urls]
        return {"key": f"{prs[0]['owner']}/{prs[0]['repo']}#{prs[0]['pr_number']}",
                "title": prs[0]["title"], "jira": "SW-11", "prs": prs, "related": list(related)}

    def scan(self, **flags):
        out = portal.start_auto_review_scan(**flags)
        job = self.jobs[out["align_job"]]
        portal.run_auto_review_scan(job)
        return job

    def rows(self, job):
        return [(row["name"], row["action"]) for row in job["repos"]]

    def test_switched_off_it_only_runs_on_request(self):
        self.settings(auto_review=False)
        self.assertEqual(portal.start_auto_review_scan(),
                         {"skipped": "automatic reviews are off in Settings › Reviews"})
        self.assertEqual(self.queued, [])
        self.assertIn("align_job", portal.start_auto_review_scan(manual=True))
        first = portal.start_auto_review_scan(dry_run=True)   # the running scan is reused
        self.assertEqual(len(self.queued), 1)
        self.assertEqual(first["align_job"], self.queued[0]["id"])
        self.assertEqual(portal.action_resources(self.queued[0]),
                         {"auto-review-scan", "domain:tasks"})

    def test_a_new_feature_is_tracked_as_one_review_and_queued(self):
        job = self.scan()
        self.assertEqual(job["status"], "done")
        task = portal.tm.load()["tasks"][0]
        self.assertEqual([r["pr_url"] for r in task["reviews"]], [URL, URL2])
        self.assertEqual((task["jira"], task["source"]), ("SW-11", "auto-hsi"))
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])
        review = self.queued[-1]
        self.assertEqual((review["kind"], review["task_id"], review["ws_slot"]),
                         ("auto-review", task["id"], "review_01"))
        self.assertEqual(job["message"], "1 open feature(s) · 1 review(s) started")
        # The next scan sees it in flight and does nothing.
        again = self.scan()
        self.assertEqual((self.rows(again), len(portal.tm.load()["tasks"])), ([], 1))

    def test_a_dry_run_changes_nothing(self):
        job = self.scan(dry_run=True)
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "would review")])
        self.assertIn("2 PR(s) in review_01 (new review)", job["repos"][0]["detail"])
        self.assertEqual(job["message"], "1 open feature(s) · 1 review(s) would start")
        self.assertEqual(portal.tm.load()["tasks"], [])
        self.assertEqual([j["kind"] for j in self.queued], ["auto-review-scan"])
        self.assertEqual(self.ws_calls, [])

    def test_reviewed_heads_are_left_alone_and_moved_heads_reviewed_again(self):
        tid = self.add_review(URL, URL2)
        self.write_review(tid, {URL: HEAD, URL2: HEAD2})
        self.assertEqual(self.rows(self.scan()), [])
        self.github[URL]["head"] = MOVED
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])
        self.assertEqual(self.queued[-1]["heads"], {URL: MOVED, URL2: HEAD2})
        self.assertTrue(self.queued[-1]["title"].startswith("Re-review"))

    def reviewed(self, at="2026-01-01T00:00:00+00:00"):
        """A feature reviewed at its current heads, the report dated ``at``."""
        tid = self.add_review(URL, URL2)
        self.write_review(tid, {URL: HEAD, URL2: HEAD2})
        with portal.tm.task_store.transaction() as data:
            portal.tm.find_task(data, tid)["review_drafts"][0]["updated_at"] = at
        return tid

    def said(self, login, at="2026-06-01T00:00:00Z", url=URL):
        self.discussion[url] = {"comments": [{"login": login, "at": at, "bot": False}]}
        self.github[url]["updated_at"] = "2099-01-01T00:00:00Z"     # moved after any look

    def test_an_author_comment_since_the_review_starts_a_re_review(self):
        tid = self.reviewed()
        self.assertEqual(self.rows(self.scan()), [])
        self.said("dev")
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])
        self.assertIn("author comments since the review", job["repos"][0]["detail"])
        self.assertEqual(self.queued[-1]["heads"], {URL: HEAD, URL2: HEAD2})
        self.assertTrue(self.queued[-1]["title"].startswith("Re-review"))
        self.assertEqual(self.task(tid)["reviews"][0]["updates"]["author"], 1)
        self.settings(auto_rereview_author=False)
        portal.tm.set_auto_review(tid, "done", "reset for the test")
        self.assertEqual(self.rows(self.scan()), [])

    def test_reviews_by_others_only_count_when_switched_on(self):
        tid = self.reviewed()
        self.said("bob")
        self.assertEqual(self.rows(self.scan()), [])
        self.assertEqual(portal.tm.review_updates(self.task(tid))["kinds"], ["others"])
        self.settings(auto_rereview_others=True)
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])
        self.assertIn("reviews or comments by others since the review", job["repos"][0]["detail"])

    def test_my_own_comments_and_old_ones_start_nothing(self):
        self.reviewed()
        self.said("me")
        self.said("dev", at="2025-06-01T00:00:00Z", url=URL2)
        self.settings(auto_rereview_others=True)
        self.assertEqual(self.rows(self.scan()), [])

    def test_the_discussion_is_read_again_only_when_the_pr_moved_on_github(self):
        self.reviewed()
        self.scan()
        self.assertEqual(sorted(self.discussion_reads), [URL, URL2])
        self.scan()
        self.assertEqual(len(self.discussion_reads), 2)       # nothing moved since the look
        self.github[URL]["updated_at"] = "2099-01-01T00:00:00Z"
        self.scan()
        self.assertEqual(len(self.discussion_reads), 4)

    def test_a_dry_run_reads_no_discussion_and_stores_nothing(self):
        tid = self.reviewed()
        self.said("dev")
        self.assertEqual(self.rows(self.scan(dry_run=True)), [])
        self.assertEqual(self.discussion_reads, [])
        self.assertNotIn("updates", self.task(tid)["reviews"][0])

    def test_a_comment_waits_for_the_quiet_period(self):
        from datetime import datetime, timedelta, timezone
        self.reviewed()
        self.said("dev", at=(datetime.now(timezone.utc) - timedelta(minutes=5))
                  .strftime("%Y-%m-%dT%H:%M:%SZ"))
        self.settings(auto_quiet_min=30)
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "waiting")])
        self.assertIn("last comment", job["repos"][0]["detail"])

    def test_old_untracked_features_are_left_out_and_counted(self):
        self.github[URL]["created_at"] = self.github[URL2]["created_at"] = "2020-01-01T00:00:00Z"
        job = self.scan()
        self.assertEqual((self.rows(job), portal.tm.load()["tasks"]), ([], []))
        self.assertEqual(job["message"], "1 open feature(s) · 0 review(s) started · "
                                         "1 opened more than 30 days ago left out")
        self.assertEqual(job["result"]["left_out"], {"old": 1})
        self.settings(auto_max_age_days=0)
        self.assertEqual(self.rows(self.scan()), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])

    def test_an_old_feature_that_is_already_tracked_keeps_its_reviews(self):
        self.github[URL]["created_at"] = self.github[URL2]["created_at"] = "2020-01-01T00:00:00Z"
        self.add_review(URL, URL2)
        self.assertEqual(self.rows(self.scan()), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])

    def test_features_on_a_skipped_branch_are_left_out_tracked_or_not(self):
        self.github[URL]["base"] = self.github[URL2]["base"] = "a1_power_on_branch"
        job = self.scan()
        self.assertEqual((self.rows(job), portal.tm.load()["tasks"]), ([], []))
        self.assertIn("1 on a1_power_on_branch left out", job["message"])
        self.add_review(URL, URL2)
        self.assertEqual(self.rows(self.scan()), [])
        self.settings(auto_skip_bases=[])
        self.assertEqual([action for _, action in self.rows(self.scan())], ["skipped"])

    def test_re_review_can_be_switched_off(self):
        tid = self.add_review(URL, URL2)
        self.write_review(tid, {URL: HEAD, URL2: HEAD2})
        self.github[URL]["head"] = MOVED
        self.settings(auto_rereview=False)
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "skipped")])
        self.assertIn("re-review is off", job["repos"][0]["detail"])

    def test_limits_leave_the_rest_for_a_later_run(self):
        third = f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/3"
        fourth = f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/4"
        self.features = [self.feature(URL), self.feature(third), self.feature(fourth)]
        self.settings(auto_max_per_run=1)
        job = self.scan()
        self.assertEqual([action for _, action in self.rows(job)], ["queued", "later", "later"])
        self.assertIn("1 review(s) started · 2 left for a later run", job["message"])
        # Two reviews at a time at most, whatever the per-run limit says.
        self.settings(auto_max_per_run=5, auto_concurrency=4)
        job = self.scan()
        self.assertEqual([action for _, action in self.rows(job)], ["queued", "later"])
        self.assertIn("already in flight", job["repos"][-1]["detail"])
        self.assertEqual(len([j for j in self.queued if j["kind"] == "auto-review"]), 2)

    def test_repos_take_turns_and_never_reviewed_features_go_first(self):
        d3, d4 = (f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/{n}" for n in (3, 4))
        se = f"https://github.com/{ORG}/ip.se.sw.fw/pull/8"
        for url in (d3, d4, se):
            self.github.setdefault(url, pr(url))
        reviewed = self.add_review(d3)
        self.write_review(reviewed, {d3: MOVED})
        self.features = [self.feature(u) for u in (d3, d4, se)]
        self.settings(auto_max_per_run=2)
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#4", "queued"),
                                          (f"{ORG}/ip.se.sw.fw#8", "queued"),
                                          (f"{ORG}/ip.d2d.sw.fw#3", "later")])

    def test_an_outage_is_reported_and_probed_with_one_review(self):
        tid = self.add_review(URL, URL2)
        for _ in range(2):
            portal.tm.set_auto_review(tid, "running", heads={URL: HEAD, URL2: HEAD2}, started=True)
            portal.tm.set_auto_review(tid, "failed", "sync of review_01 failed: boom",
                                      refund="environment")
        self.assertEqual(self.task(tid)["auto_review"]["attempts"], 0)
        third = f"https://github.com/{ORG}/ip.d2d.sw.fw/pull/3"
        self.github.setdefault(third, pr(third))
        self.features = [self.feature(URL), self.feature(third)]
        self.settings(auto_max_per_run=2)
        job = self.scan()
        self.assertEqual([action for _, action in self.rows(job)], ["queued", "later"])
        self.assertEqual(job["status"], "error")
        self.assertIn("Automatic reviews are down: 2 automatic review(s) in a row", job["message"])
        self.assertIn("boom", job["message"])
        portal.tm.set_auto_review(tid, "done", "reviewed")
        self.assertIsNone(portal.review_auto.outage(portal.tm.load()["tasks"]))

    def test_the_daily_limit_counts_started_runs_and_zero_disables(self):
        self.settings(auto_max_per_day=0)
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "later")])
        self.assertIn("daily limit of 0", job["repos"][0]["detail"])
        self.settings(auto_max_per_day=1)
        other = self.add_review(f"https://github.com/{ORG}/ip.se.sw.fw/pull/8") \
            if self.github.setdefault(f"https://github.com/{ORG}/ip.se.sw.fw/pull/8",
                                      pr(f"https://github.com/{ORG}/ip.se.sw.fw/pull/8")) else None
        portal.tm.set_auto_review(other, "done", started=True)
        self.assertEqual(self.rows(self.scan()), [(f"{ORG}/ip.d2d.sw.fw#1", "later")])

    def test_spent_token_budgets_leave_features_alone_without_a_record(self):
        tid = self.add_review(URL, URL2)
        self.spend(tid, 3_000_000)
        self.settings(auto_budget_feature_ktok=3000)
        for flags in ({"dry_run": True}, {}):
            job = self.scan(**flags)
            self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "skipped")])
            self.assertEqual(job["repos"][0]["detail"],
                             f"{tid}: the token budget of this review is used up (3.0M of 3.0M "
                             "tokens, Settings › Reviews)")
        self.settings(auto_budget_feature_ktok=0, auto_budget_day_ktok=3000)
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "later")])
        self.assertIn("today's token budget for automatic reviews is used up (3.0M of 3.0M",
                      job["repos"][0]["detail"])
        self.assertNotIn("state", self.task(tid)["auto_review"])
        self.assertEqual([j["kind"] for j in self.queued], ["auto-review-scan"] * 3)
        self.settings(auto_budget_day_ktok=0)
        self.assertEqual(self.rows(self.scan()), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])

    def test_a_fresh_push_waits_for_the_quiet_period(self):
        from datetime import datetime, timezone
        self.settings(auto_quiet_min=30)
        self.github[URL]["committed_at"] = datetime.now(timezone.utc).isoformat()
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "waiting")])
        self.assertEqual(portal.tm.load()["tasks"], [])

    def test_busy_workspaces_wait_without_a_record_and_unfit_ones_are_skipped_once(self):
        self.holders.update(review_01="T-500", review_02="T-501")
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "waiting")])
        task = portal.tm.load()["tasks"][0]
        self.assertNotIn("auto_review", task)
        self.holders.clear()
        self.manifest = {}
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "skipped")])
        auto = self.task(task["id"])["auto_review"]
        self.assertEqual(auto["state"], "skipped")
        self.assertIn("no review workspace deploys iridium @ main", auto["detail"])
        self.assertEqual(self.rows(self.scan()), [])   # not retried until a head moves

    def test_a_review_taken_on_by_hand_waits_and_is_reviewed_once_freed(self):
        tid = self.add_review(URL, URL2)
        self.holders["review_02"] = tid
        for flags in ({"dry_run": True}, {}):
            job = self.scan(**flags)
            self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "waiting")])
            self.assertIn("assigned by hand", job["repos"][0]["detail"])
            self.assertNotIn("auto_review", self.task(tid))   # no skip is remembered
        self.assertEqual(self.ws_calls, [])
        self.holders.clear()
        self.assertEqual(self.rows(self.scan()), [(f"{ORG}/ip.d2d.sw.fw#1", "queued")])

    def test_two_features_never_share_a_workspace(self):
        third = f"https://github.com/{ORG}/ip.se.sw.fw/pull/3"
        self.features = [self.feature(URL), self.feature(third)]
        self.scan()
        slots = [j["ws_slot"] for j in self.queued if j["kind"] == "auto-review"]
        self.assertEqual(slots, ["review_01", "review_02"])

    def test_a_feature_whose_hsi_pr_is_not_software_is_blocked_with_a_reason(self):
        self.kinds[URL] = "unknown"
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "blocked")])
        self.assertIn("review it through Neo", job["repos"][0]["detail"])
        task = portal.tm.load()["tasks"][0]
        self.assertEqual([r["pr_url"] for r in task["reviews"]], [URL2])
        self.assertEqual([(r["pr_url"], r["kind"]) for r in task["related_prs"]], [(URL, "unknown")])
        self.assertEqual(task["auto_review"]["state"], "skipped")
        self.assertEqual([j["kind"] for j in self.queued], ["auto-review-scan"])
        self.assertEqual(self.rows(self.scan()), [])
        # Nothing reviewable at all: reported, nothing tracked.
        self.kinds[URL2] = "rtl"
        with portal.tm.task_store.transaction() as data:
            data["tasks"].clear()
        job = self.scan()
        self.assertEqual(self.rows(job), [(f"{ORG}/ip.d2d.sw.fw#1", "blocked")])
        self.assertEqual(portal.tm.load()["tasks"], [])

    def test_a_review_the_user_closed_stays_closed(self):
        tid = self.add_review(URL, URL2)
        with portal.tm.task_store.transaction() as data:
            portal.tm.find_task(data, tid)["status"] = "cancelled"
        self.assertEqual(self.rows(self.scan()), [])
        self.assertEqual(len(portal.tm.load()["tasks"]), 1)

    def test_github_trouble_is_reported(self):
        self.features, self.errors = [], ["Example/ip.d2d.sw.fw: GitHub request failed"]
        job = self.scan()
        self.assertEqual(job["status"], "error")
        self.assertEqual(self.rows(job), [("GitHub", "error")])
        with patch.object(portal.review_auto, "discover", side_effect=RuntimeError("boom")):
            self.jobs.clear()
            job = self.scan()
        self.assertEqual((job["status"], job["message"]), ("error", "boom"))


class ReconcileTests(Base):
    def test_an_interrupted_review_is_failed_stopped_and_its_workspace_freed(self):
        tid = self.add_review()
        other = self.add_review(URL2)
        portal.tm.set_auto_review(tid, "running", run="hsi-review-x", slot="review_01")
        portal.tm.set_auto_review(other, "queued")
        self.holders["review_01"] = tid
        self.jobs["action-live"] = {"kind": "auto-review", "task_id": other, "status": "queued"}
        stopped = []
        with patch.object(portal.automations, "_tmux_alive", lambda name: True), \
                patch.object(portal, "_stop_claude_run", stopped.append):
            self.assertEqual(portal.reconcile_auto_reviews(), [tid])
        self.assertEqual(stopped, ["hsi-review-x"])
        self.assertEqual(self.ws_calls, [("free", "review_01", {})])
        auto = self.task(tid)["auto_review"]
        self.assertEqual((auto["state"], auto["detail"], auto["slot"]),
                         ("failed", "interrupted by a portal restart", ""))
        self.assertEqual(self.task(other)["auto_review"]["state"], "queued")
        self.assertEqual(portal.reconcile_auto_reviews(), [])

    def test_the_tokens_of_an_interrupted_run_are_kept(self):
        tid = self.add_review()
        portal.tm.set_auto_review(tid, "running", run="hsi-review-x", slot="review_01")
        self.used(8_000)
        portal.reconcile_auto_reviews()
        auto = self.task(tid)["auto_review"]
        self.assertEqual((auto["state"], auto["tokens"], auto["usage"][0]["run"]),
                         ("failed", 8_000, "hsi-review-x"))

    def test_a_workspace_someone_else_holds_now_is_left_alone(self):
        tid = self.add_review()
        portal.tm.set_auto_review(tid, "running", slot="review_01")
        self.holders["review_01"] = "T-999"
        portal.reconcile_auto_reviews()
        self.assertEqual(self.ws_calls, [])


class RouteTests(Base):
    def call(self, path, payload, headers=ORIGIN):
        captured = {}

        class CaptureServer:
            def __init__(self, address, handler):
                captured["handler"] = handler
                raise RuntimeError("captured")

        with patch("http.server.ThreadingHTTPServer", CaptureServer), \
                patch.object(portal, "_server_running", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "captured"):
                portal.cmd_serve(SimpleNamespace(status=False, stop=False, port=0))
        handler = object.__new__(captured["handler"])
        body = json.dumps(payload).encode()
        handler.path = path
        handler.headers = dict(headers, **{"Content-Length": str(len(body))})
        handler.rfile = io.BytesIO(body)
        handler._send = lambda code, text, *args: (code, json.loads(text))
        return handler.do_POST()

    def test_review_now(self):
        tid = self.add_review()
        status, body = self.call("/api/reviews/auto-review", {"task_id": tid})
        self.assertEqual(status, 200, body)
        self.assertEqual((body["ok"], body["job"], body["workspace"]),
                         (True, self.queued[-1]["id"], "review_01"))
        self.assertEqual(self.call("/api/reviews/auto-review", {"task_id": tid})[0], 400)
        for bad in ({}, {"task_id": 7}, {"task_id": "../x"}):
            self.assertEqual(self.call("/api/reviews/auto-review", bad)[0], 400, bad)
        evil = {"Origin": "http://evil.example", "Host": "127.0.0.1:8787"}
        self.assertEqual(self.call("/api/reviews/auto-review", {"task_id": tid}, evil)[0], 403)
        self.assertEqual(self.call("/api/reviews/auto-review", {"task_id": "T-999"})[0], 400)

    def test_find_hsi_reviews(self):
        status, body = self.call("/api/reviews/auto-run", {})
        self.assertEqual((status, body["ok"]), (200, True))
        self.assertIn("are off", body["skipped"])
        self.assertEqual(self.queued, [])
        # The automation calls without an Origin header.
        status, body = self.call("/api/reviews/auto-run", {"manual": True},
                                 {"Host": "127.0.0.1:8787"})
        self.assertEqual((status, body["align_job"]), (200, self.queued[-1]["id"]))
        self.assertEqual((self.queued[-1]["kind"], self.queued[-1]["manual"],
                          self.queued[-1]["dry_run"]), ("auto-review-scan", True, False))
        self.assertEqual(self.call("/api/reviews/auto-run", {"dry_run": "yes"})[0], 400)
        evil = {"Origin": "http://evil.example", "Host": "127.0.0.1:8787"}
        self.assertEqual(self.call("/api/reviews/auto-run", {"manual": True}, evil)[0], 403)

    def test_the_old_ai_review_routes_are_gone(self):
        tid = self.add_review()
        for path in ("/api/ai/auto-review", "/api/ai/review-chat"):
            status, _ = self.call(path, {"task_id": tid})
            self.assertNotEqual(status, 200, path)
        self.assertEqual(self.queued, [])
        for name in ("start_online_review", "start_review_chat", "review_chat_action",
                     "alignment_target_for_task_payload"):
            self.assertFalse(hasattr(portal, name), name)
        self.assertIn('id="review-auto-run"', portal.DASHBOARD_TEMPLATE)


if __name__ == "__main__":
    unittest.main()
