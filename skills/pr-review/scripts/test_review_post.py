import copy
import datetime as dt
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import review_post


HEAD = "a" * 40
NEW_HEAD = "b" * 40
BASE = "c" * 40
URL = "https://github.com/Org/ip.x.sw.fw/pull/7"
OTHER = "https://github.com/Org/prj.y.sw.fw/pull/9"
PATCH = "@@ -10,4 +10,5 @@ void f(void)\n ctx\n-old\n+new\n+added\n ctx2\n ctx3\n" \
        "@@ -40,2 +41,3 @@\n keep\n+late\n keep2"


def finding(ident="F1", severity="blocker", path="drivers/x.c", line=11, **extra):
    return dict({"id": ident, "severity": severity, "path": path, "line": line,
                 "body": f"body of {ident}"}, **extra)


IMPACT = {"score": 4, "reason": "Touches the  shared\ninit path."}


def document(*findings, verdict="request-changes", url=URL, head=HEAD, summary="", impact=IMPACT):
    return {"schema": 1, "report": "T-001-report.md",
            "prs": [{"pr_url": url, "head_sha": head, "verdict": verdict, "summary": summary,
                     "impact": impact, "findings": list(findings)}]}


class FakeGitHub:
    """Stands in for review_post.GitHub; records what would be sent."""

    def __init__(self, head=HEAD, kind="software", state="OPEN", pending=0, author="dev",
                 commits=(HEAD,), draft=False):
        self.head, self.kind, self.pr_state, self.pending = head, kind, state, pending
        self.author, self.commits, self.draft = author, set(commits), draft
        self.reviews, self.replies, self.calls = [], [], []
        self.fail_review = self.fail_reply = None

    def classify(self, owner, repo, number):
        return self.kind, "changed files are software"

    def state(self, owner, repo, number):
        return {"viewer": "me", "state": self.pr_state, "draft": self.draft, "head": self.head,
                "base": BASE, "author": self.author, "pending": self.pending}

    def pr_files(self, owner, repo, number):
        self.calls.append("pr_files")
        return [{"filename": "drivers/x.c", "patch": PATCH}, {"filename": "docs/big.bin"}]

    def pr_commits(self, owner, repo, number):
        self.calls.append("pr_commits")
        return self.commits

    def compare_files(self, owner, repo, base, head):
        self.calls.append(f"compare {base}...{head}")
        return [{"filename": "drivers/x.c", "patch": PATCH}]

    def create_review(self, owner, repo, number, payload):
        if self.fail_review:
            raise review_post.GitHubError(self.fail_review)
        self.reviews.append((f"{owner}/{repo}#{number}", copy.deepcopy(payload)))
        return {"id": 500 + len(self.reviews), "url": f"https://github.com/r/{len(self.reviews)}"}

    def reply(self, thread, body):
        if self.fail_reply:
            raise review_post.GitHubError(self.fail_reply)
        self.replies.append((thread, body))
        return "https://github.com/c/1"


class FindingsFileTests(unittest.TestCase):
    def test_normalizes_a_valid_document(self):
        parsed = review_post.parse_findings(document(
            finding(start_line=11), finding("F2", "praise", path=None, line=None),
            head=HEAD.upper().lower()))
        pr = parsed["prs"][0]
        self.assertEqual((pr["owner"], pr["repo"], pr["number"]), ("Org", "ip.x.sw.fw", 7))
        self.assertIsNone(pr["findings"][0]["start_line"])  # a one-line range is a single line
        self.assertEqual(pr["findings"][0]["side"], "RIGHT")
        self.assertEqual(review_post.summarize(parsed)["counts"],
                         {"blocker": 1, "suggestion": 0, "nit": 0, "question": 0, "praise": 1})
        self.assertEqual(pr["impact"], {"score": 4, "reason": "Touches the shared init path."})
        self.assertEqual(review_post.summarize(parsed)["verdicts"][0]["impact"], 4)

    def test_rejects_documents_that_cannot_be_posted_safely(self):
        cases = {
            "schema": dict(document(finding()), schema=2),
            "no prs": {"schema": 1, "prs": []},
            "pr url": document(finding(), url="https://github.com/Org/repo/issues/7"),
            "short sha": document(finding(), head="abc1234"),
            "verdict": document(finding(), verdict="lgtm"),
            "duplicate id": document(finding(), finding()),
            "severity": document(finding(severity="major")),
            "empty body": document(finding(body="  ")),
            "absolute path": document(finding(path="/etc/passwd")),
            "parent path": document(finding(path="../x.c")),
            "line without path": document(finding(path=None)),
            "zero line": document(finding(line=0)),
            "boolean line": document(finding(line=True)),
            "start after line": document(finding(start_line=12)),
            "side": document(finding(side="BOTH")),
            "reply": document(finding(reply_to=5)),
            "no impact": document(finding(), impact=None),
            "impact score": document(finding(), impact={"score": 6, "reason": "x"}),
            "boolean impact": document(finding(), impact={"score": True, "reason": "x"}),
            "impact reason": document(finding(), impact={"score": 3, "reason": " "}),
            "long impact reason": document(finding(), impact={"score": 3, "reason": "x" * 301}),
        }
        for name, data in cases.items():
            with self.subTest(name), self.assertRaises(review_post.FindingsError):
                review_post.parse_findings(data)

    def test_sidecar_and_ledger_names_follow_the_report(self):
        report = Path("/drafts/T-001-report.md")
        sidecar = review_post.sidecar_for(report)
        self.assertEqual(sidecar.name, "T-001-report.findings.json")
        self.assertEqual(review_post.ledger_for(sidecar).name, "T-001-report.posted.json")


class DiffTests(unittest.TestCase):
    def test_hunks_give_commentable_lines_per_side(self):
        hunks = review_post.diff_lines([{"filename": "x.c", "patch": PATCH}, {"filename": "bin"}])
        self.assertEqual(hunks["x.c"][0]["RIGHT"], {10, 11, 12, 13, 14})
        self.assertEqual(hunks["x.c"][0]["LEFT"], {10, 11, 12, 13})
        self.assertEqual(hunks["x.c"][1]["RIGHT"], {41, 42, 43})
        self.assertEqual(hunks["bin"], [])

    def place(self, **fields):
        item = review_post.parse_findings(document(finding(**fields)))["prs"][0]["findings"][0]
        lines = review_post.diff_lines([{"filename": "drivers/x.c", "patch": PATCH}])
        return review_post.place(item, lines)

    def test_a_line_in_the_diff_becomes_an_inline_comment(self):
        comment, _ = self.place()
        self.assertEqual(comment, {"path": "drivers/x.c", "line": 11, "side": "RIGHT",
                                   "body": "body of F1"})
        comment, _ = self.place(line=11, side="LEFT")
        self.assertEqual(comment["side"], "LEFT")

    def test_ranges_stay_inside_one_hunk(self):
        comment, _ = self.place(line=12, start_line=10)
        self.assertEqual((comment["start_line"], comment["start_side"]), (10, "RIGHT"))
        comment, _ = self.place(line=42, start_line=12)
        self.assertNotIn("start_line", comment)

    def test_a_workspace_relative_path_matches_one_changed_file(self):
        comment, _ = self.place(path="ip/x/drivers/x.c")
        self.assertEqual(comment["path"], "drivers/x.c")

    def test_other_findings_go_into_the_review_body(self):
        self.assertEqual(self.place(line=30), (None, "the line is not part of the PR diff"))
        self.assertEqual(self.place(path="other.c"), (None, "the file is not part of the PR diff"))
        self.assertEqual(self.place(line=None), (None, "no line given"))
        self.assertEqual(self.place(path=None, line=None), (None, "general remark"))


class PlanTests(unittest.TestCase):
    def plan(self, data, github=None, mode="comments", events=None, ledger=None, **kwargs):
        github = github or FakeGitHub()
        plan = review_post.build_plan(review_post.parse_findings(data),
                                      ledger or {"schema": 1, "posts": []}, github, mode,
                                      events, **kwargs)
        return plan, plan["prs"][0], github

    def test_comments_split_into_inline_and_body_and_skip_praise(self):
        plan, pr, _ = self.plan(document(
            finding(), finding("F2", "nit", line=30), finding("F3", "praise"),
            finding("F4", "question", path=None, line=None)))
        self.assertEqual((pr["action"], pr["event"], plan["postable"]), ("post", "COMMENT", 1))
        self.assertEqual([item["id"] for item in pr["inline"]], ["F1"])
        self.assertEqual([item["id"] for item in pr["in_body"]], ["F2", "F4"])
        self.assertEqual(pr["filtered_out"], 1)
        payload = pr["_payload"]
        self.assertEqual((payload["commit_id"], payload["event"]), (HEAD, "COMMENT"))
        self.assertEqual(payload["comments"], [{"path": "drivers/x.c", "line": 11, "side": "RIGHT",
                                                "body": "body of F1"}])
        self.assertEqual(payload["body"], "**`drivers/x.c:30`**: body of F2\n\nbody of F4")
        self.assertNotIn("_payload", review_post.public(plan)["prs"][0])

    def test_posted_findings_are_not_planned_again(self):
        ledger = {"schema": 1, "posts": [{"pr_url": URL, "inline": ["F1"], "in_body": [],
                                         "replies": []}]}
        _, pr, _ = self.plan(document(finding(), finding("F2", line=12)), ledger=ledger)
        self.assertEqual(([item["id"] for item in pr["inline"]], pr["already_posted"]), (["F2"], 1))
        _, pr, _ = self.plan(document(finding()), ledger=ledger)
        self.assertEqual((pr["action"], pr["reason"]), ("nothing", "no finding left to post"))

    def test_a_pr_that_must_not_be_touched_is_blocked(self):
        cases = (
            (FakeGitHub(kind="rtl"), "comments", "not classified as software"),
            (FakeGitHub(kind="unknown"), "comments", "not classified as software"),
            (FakeGitHub(state="MERGED"), "comments", "the PR is merged"),
            (FakeGitHub(pending=1), "comments", "pending review"),
            (FakeGitHub(author="me"), "verdict", "your own PR"),
        )
        for github, mode, reason in cases:
            with self.subTest(reason):
                plan, pr, _ = self.plan(document(finding()), github, mode)
                self.assertEqual((pr["action"], plan["postable"]), ("blocked", 0))
                self.assertIn(reason, pr["reason"])
                self.assertIsNone(pr["_payload"])
        _, pr, _ = self.plan(document(finding()), FakeGitHub(author="me"))
        self.assertEqual(pr["action"], "post")  # plain comments on my own PR are fine

    def test_a_non_software_pr_is_never_queried_further(self):
        github = FakeGitHub(kind="rtl")
        github.state = None
        _, pr, _ = self.plan(document(finding()), github)
        self.assertEqual((pr["action"], github.calls), ("blocked", []))

    def test_a_moved_head_needs_confirmation_and_keeps_the_reviewed_commit(self):
        github = FakeGitHub(head=NEW_HEAD, commits=(HEAD, NEW_HEAD))
        plan, pr, _ = self.plan(document(finding()), github)
        self.assertEqual((pr["action"], pr["stale"], plan["needs_confirmation"]),
                         ("confirm-stale", True, True))
        self.assertEqual(pr["_payload"]["commit_id"], HEAD)
        self.assertEqual(github.calls, ["pr_commits", f"compare {BASE}...{HEAD}"])
        self.assertEqual([item["id"] for item in pr["inline"]], ["F1"])

    def test_a_rewritten_branch_moves_every_finding_into_the_body(self):
        github = FakeGitHub(head=NEW_HEAD, commits=(NEW_HEAD,))
        _, pr, _ = self.plan(document(finding()), github)
        payload = pr["_payload"]
        self.assertEqual((pr["action"], payload["commit_id"], payload["comments"]),
                         ("confirm-stale", NEW_HEAD, []))
        self.assertIn(f"Reviewed at `{HEAD[:12]}`", payload["body"])
        self.assertIn("no longer part of the PR", pr["in_body"][0]["reason"])
        self.assertIn("no longer in the PR", pr["warnings"][0])

    def test_verdict_defaults_to_the_recommendation_and_can_be_overridden(self):
        data = document(finding(), summary="Needs the mask fix.")
        _, pr, _ = self.plan(data, mode="verdict")
        self.assertEqual(pr["_payload"]["event"], "REQUEST_CHANGES")
        self.assertTrue(pr["_payload"]["body"].startswith("Needs the mask fix."))
        _, pr, _ = self.plan(data, mode="verdict", events={URL: "approve"})
        self.assertEqual((pr["event"], pr["recommended"]), ("APPROVE", "request-changes"))
        _, pr, _ = self.plan(data, mode="verdict", events={URL: "skip"})
        self.assertEqual((pr["action"], pr["_payload"]), ("skip", None))

    def test_an_approval_needs_no_finding_but_request_changes_needs_text(self):
        _, pr, _ = self.plan(document(verdict="approve"), mode="verdict")
        self.assertEqual((pr["action"], pr["_payload"]["event"], pr["_payload"]["body"]),
                         ("post", "APPROVE", ""))
        _, pr, _ = self.plan(document(), mode="verdict")
        self.assertEqual(pr["action"], "blocked")
        self.assertIn("needs a summary or a finding", pr["reason"])

    def test_event_for_an_unknown_pr_is_refused(self):
        with self.assertRaises(review_post.FindingsError):
            self.plan(document(finding()), mode="verdict", events={OTHER: "approve"})

    def test_severity_selection_limits_what_is_posted(self):
        _, pr, _ = self.plan(document(finding(), finding("F2", "nit", line=12)),
                             severities=("blocker",))
        self.assertEqual(([item["id"] for item in pr["inline"]], pr["filtered_out"]), (["F1"], 1))

    def test_a_github_failure_blocks_only_that_pr(self):
        data = document(finding())
        data["prs"].append(dict(data["prs"][0], pr_url=OTHER, findings=[finding("G1")]))

        class Flaky(FakeGitHub):
            def state(self, owner, repo, number):
                if repo == "prj.y.sw.fw":
                    raise review_post.GitHubError("HTTP 502")
                return super().state(owner, repo, number)

        plan = review_post.build_plan(review_post.parse_findings(data),
                                      {"schema": 1, "posts": []}, Flaky(), "comments")
        self.assertEqual([pr["action"] for pr in plan["prs"]], ["post", "blocked"])
        self.assertIn("HTTP 502", plan["prs"][1]["reason"])


class PostTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.dir = Path(directory.name)
        self.path = self.dir / "T-001-report.findings.json"
        self.now = dt.datetime(2026, 12, 17, 9, 30, 5)

    def write(self, data):
        self.path.write_text(json.dumps(data), encoding="utf-8")

    def post(self, github, mode="comments", **kwargs):
        return review_post.post(self.path, github, mode, now=self.now, **kwargs)

    def test_posts_one_review_and_records_it(self):
        self.write(document(finding(), finding("F2", "nit", line=30), finding("F3", "praise")))
        github = FakeGitHub()
        result = self.post(github)
        self.assertTrue(result["ok"])
        self.assertEqual(len(github.reviews), 1)
        target, payload = github.reviews[0]
        self.assertEqual((target, payload["event"], len(payload["comments"])),
                         ("Org/ip.x.sw.fw#7", "COMMENT", 1))
        pr = result["prs"][0]
        self.assertEqual((pr["status"], pr["inline"], pr["in_body"], pr["review_url"]),
                         ("posted", ["F1"], ["F2"], "https://github.com/r/1"))
        ledger = json.loads((self.dir / "T-001-report.posted.json").read_text())
        self.assertEqual(ledger["posts"][0]["review_id"], 501)
        self.assertEqual((ledger["posts"][0]["inline"], ledger["posts"][0]["in_body"]),
                         (["F1"], ["F2"]))
        backup = (self.dir / result["backup"]).read_text()
        self.assertEqual(result["backup"], "T-001-submitted-20261217-093005.md")
        self.assertIn(f"- PR: {URL}", backup)
        self.assertIn("#### [BLOCKER] drivers/x.c:11", backup)
        self.assertNotIn("F3", backup)

    def test_a_second_run_posts_nothing_twice(self):
        self.write(document(finding()))
        github = FakeGitHub()
        self.post(github)
        again = self.post(github)
        self.assertEqual(len(github.reviews), 1)
        self.assertEqual((again["ok"], again["posted"], again["prs"][0]["status"]),
                         (False, 0, "skipped"))

    def test_a_verdict_carries_the_findings_that_were_not_posted_yet(self):
        self.write(document(finding(), finding("F2", "nit", line=12), summary="Two things."))
        github = FakeGitHub()
        self.post(github, severities=("blocker",))
        result = self.post(github, "verdict", events={URL: "comment"})
        payload = github.reviews[-1][1]
        self.assertEqual((payload["event"], payload["body"]), ("COMMENT", "Two things."))
        self.assertEqual([c["line"] for c in payload["comments"]], [12])
        self.assertEqual(result["prs"][0]["inline"], ["F2"])

    def test_a_moved_head_is_posted_only_after_confirmation(self):
        self.write(document(finding()))
        github = FakeGitHub(head=NEW_HEAD, commits=(HEAD, NEW_HEAD))
        refused = self.post(github)
        self.assertEqual((refused["ok"], refused["prs"][0]["status"], github.reviews),
                         (False, "blocked", []))
        self.assertIn("confirm to post anyway", refused["prs"][0]["reason"])
        self.assertFalse((self.dir / "T-001-report.posted.json").exists())
        confirmed = self.post(github, allow_stale=True, expect={URL: NEW_HEAD})
        self.assertTrue(confirmed["ok"])
        self.assertEqual(github.reviews[0][1]["commit_id"], HEAD)
        ledger = json.loads((self.dir / "T-001-report.posted.json").read_text())
        self.assertEqual((ledger["posts"][0]["stale"], ledger["posts"][0]["head_at_post"]),
                         (True, NEW_HEAD))

    def test_a_head_that_moved_after_confirmation_is_refused(self):
        self.write(document(finding()))
        github = FakeGitHub(head=NEW_HEAD, commits=(HEAD, NEW_HEAD))
        result = self.post(github, allow_stale=True, expect={URL: HEAD})
        self.assertEqual((result["prs"][0]["status"], github.reviews), ("blocked", []))
        self.assertIn("moved after you confirmed", result["prs"][0]["reason"])

    def test_a_blocked_pr_does_not_stop_the_rest_of_the_bundle(self):
        data = document(finding())
        data["prs"].append(dict(data["prs"][0], pr_url=OTHER, findings=[finding("G1")]))
        self.write(data)

        class Mixed(FakeGitHub):
            def classify(self, owner, repo, number):
                return ("rtl", "RTL repository") if repo == "prj.y.sw.fw" else ("software", "ok")

        github = Mixed()
        result = self.post(github)
        self.assertEqual([pr["status"] for pr in result["prs"]], ["posted", "blocked"])
        self.assertEqual((result["ok"], result["posted"], len(github.reviews)), (False, 1, 1))

    def test_a_refused_review_is_reported_and_not_recorded(self):
        self.write(document(finding()))
        github = FakeGitHub()
        github.fail_review = "Unprocessable Entity"
        result = self.post(github)
        self.assertEqual((result["ok"], result["prs"][0]["status"], result["backup"]),
                         (False, "failed", None))
        self.assertIn("Unprocessable Entity", result["prs"][0]["reason"])
        self.assertFalse((self.dir / "T-001-report.posted.json").exists())

    def test_thread_replies_are_posted_and_recorded(self):
        self.write(document(finding("R1", "question", reply_to="PRRT_1"), finding()))
        github = FakeGitHub()
        result = self.post(github)
        self.assertEqual(github.replies, [("PRRT_1", "body of R1")])
        self.assertEqual((result["prs"][0]["replies"], result["prs"][0]["inline"]), (["R1"], ["F1"]))
        self.assertEqual(len(github.reviews[0][1]["comments"]), 1)

    def test_a_failed_reply_is_retried_by_the_next_run(self):
        self.write(document(finding("R1", "question", reply_to="PRRT_1")))
        github = FakeGitHub()
        github.fail_reply = "thread is locked"
        result = self.post(github)
        self.assertEqual((result["prs"][0]["status"], github.reviews), ("failed", []))
        self.assertIn("thread is locked", result["prs"][0]["reason"])
        github.fail_reply = None
        self.assertEqual(self.post(github)["prs"][0]["replies"], ["R1"])

    def test_an_unreadable_posting_record_stops_posting(self):
        self.write(document(finding()))
        (self.dir / "T-001-report.posted.json").write_text("{", encoding="utf-8")
        github = FakeGitHub()
        with self.assertRaises(review_post.FindingsError):
            self.post(github)
        self.assertEqual(github.reviews, [])


class GitHubClientTests(unittest.TestCase):
    def client(self, answers):
        calls = []

        def run(args, payload=None):
            calls.append((args, payload))
            return json.dumps(answers.pop(0))

        class Guard:
            @staticmethod
            def classify_pr_details(owner, repo, number):
                return "software", "ok", HEAD, "main", ["a.c"]

        return review_post.GitHub(run=run, guard=Guard), calls

    def test_state_reports_only_my_pending_reviews(self):
        github, _ = self.client([{"data": {
            "viewer": {"login": "me"},
            "repository": {"pullRequest": {
                "state": "OPEN", "isDraft": False, "headRefOid": HEAD, "baseRefOid": BASE,
                "author": {"login": "dev"},
                "reviews": {"nodes": [{"author": {"login": "other"}}, {"author": {"login": "me"}}]}}}}}])
        state = github.state("Org", "repo", 7)
        self.assertEqual((state["viewer"], state["head"], state["pending"], state["author"]),
                         ("me", HEAD, 1, "dev"))
        self.assertEqual(github.classify("Org", "repo", 7), ("software", "ok"))

    def test_a_graphql_error_is_not_mistaken_for_state(self):
        github, _ = self.client([{"errors": [{"message": "nope"}], "data": None}])
        with self.assertRaises(review_post.GitHubError):
            github.state("Org", "repo", 7)

    def test_file_lists_are_paged(self):
        full = [{"filename": f"f{n}.c"} for n in range(review_post.PAGE)]
        github, calls = self.client([full, [{"filename": "last.c"}]])
        self.assertEqual(len(github.pr_files("Org", "repo", 7)), review_post.PAGE + 1)
        self.assertEqual(calls[1][0], ["api", "repos/Org/repo/pulls/7/files?per_page=100&page=2"])

    def test_a_review_is_sent_as_one_request_body(self):
        github, calls = self.client([{"id": 9, "html_url": "https://github.com/r/9"}])
        payload = {"commit_id": HEAD, "event": "COMMENT", "body": "", "comments": []}
        self.assertEqual(github.create_review("Org", "repo", 7, payload),
                         {"id": 9, "url": "https://github.com/r/9"})
        args, sent = calls[0]
        self.assertEqual(args, ["api", "-X", "POST", "repos/Org/repo/pulls/7/reviews", "--input", "-"])
        self.assertEqual(json.loads(sent), payload)

    def test_an_unconfirmed_review_counts_as_failed(self):
        github, _ = self.client([{"message": "Validation Failed"}])
        with self.assertRaises(review_post.GitHubError):
            github.create_review("Org", "repo", 7, {})


class CommandLineTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "T-001-report.findings.json"
        self.path.write_text(json.dumps(document(finding())), encoding="utf-8")

    def run_main(self, *argv, github=None):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = review_post.main(list(argv), github=github)
        return code, out.getvalue(), err.getvalue()

    def test_validate_prints_the_summary(self):
        code, out, _ = self.run_main("validate", str(self.path))
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["verdicts"][0]["verdict"], "request-changes")

    def test_an_invalid_file_exits_with_usage_status(self):
        self.path.write_text("{}", encoding="utf-8")
        code, _, err = self.run_main("validate", str(self.path))
        self.assertEqual(code, 2)
        self.assertIn("schema must be 1", err)

    def test_plan_reads_only_and_hides_request_payloads(self):
        github = FakeGitHub()
        code, out, _ = self.run_main("plan", str(self.path), "--mode", "verdict",
                                     "--event", f"{URL}=comment", github=github)
        plan = json.loads(out)
        self.assertEqual((code, plan["prs"][0]["event"], github.reviews), (0, "COMMENT", []))
        self.assertNotIn("_payload", plan["prs"][0])

    def test_event_outside_verdict_mode_is_a_usage_error(self):
        code, _, err = self.run_main("plan", str(self.path), "--event", f"{URL}=approve",
                                     github=FakeGitHub())
        self.assertEqual(code, 2)
        self.assertIn("--mode verdict", err)

    def test_post_exit_status_follows_the_result(self):
        code, out, _ = self.run_main("post", str(self.path), "--mode", "comments",
                                     github=FakeGitHub())
        self.assertEqual((code, json.loads(out)["posted"]), (0, 1))
        code, _, _ = self.run_main("post", str(self.path), "--mode", "comments",
                                   github=FakeGitHub())
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
