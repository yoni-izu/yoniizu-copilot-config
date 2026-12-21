"""GET-only Confluence reader: storage to text, newest child / newest section."""
from __future__ import annotations

import io
import json
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

LIB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(LIB))
import confluence_reader as cr  # noqa: E402
import jira_client  # noqa: E402

SITE = "https://example.atlassian.net"

ROLLING = """
<h1>1:1 Lead / Member</h1>
<h2><time datetime="2026-11-02" /></h2>
<h3>Topics</h3><ul><li>Older topic about the bench</li></ul>
<h2>2026-11-16</h2>
<h3>Topics</h3>
<ul><li>Fixture rework<ul><li>Second board arrives next week</li></ul></li>
<li><ac:structured-macro ac:name="jira" ac:schema-version="1">
<ac:parameter ac:name="server">System Jira</ac:parameter>
<ac:parameter ac:name="serverId">abc-123</ac:parameter>
<ac:parameter ac:name="key">DEMO-42</ac:parameter></ac:structured-macro> needs a decision</li></ul>
<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Green</ac:parameter>
<ac:parameter ac:name="title">On track</ac:parameter></ac:structured-macro>
<table><tbody><tr><th>Item</th><th>Owner</th></tr><tr><td>Lab slot</td><td>Member</td></tr></tbody></table>
<ac:task-list><ac:task><ac:task-id>7</ac:task-id><ac:task-status>incomplete</ac:task-status>
<ac:task-body>Book the lab &amp; confirm by <time datetime="2026-11-30" /></ac:task-body></ac:task></ac:task-list>
<h2>Parking lot</h2><p>Undated tail</p>
"""


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeOpener:
    def __init__(self, replies):
        self.replies = replies
        self.requests = []

    def open(self, request, timeout=None):
        self.requests.append(request)
        path = request.full_url[len(SITE):]
        reply = self.replies.get(path)
        if reply is None:
            raise urllib.error.HTTPError(request.full_url, 404, "Not Found", {}, None)
        if isinstance(reply, Exception):
            raise reply
        return FakeResponse(json.dumps(reply).encode())


def page(ident, title, storage, version=3):
    return {"id": ident, "title": title, "version": {"number": version, "createdAt": "2026-11-16T09:00:00Z"},
            "body": {"storage": {"value": storage}}}


class ReaderCase(unittest.TestCase):
    def reader(self, replies):
        self.opener = FakeOpener(replies)
        with mock.patch.object(cr.jira_client, "credentials", return_value=("lead@example.com", "tok")):
            return cr.ConfluenceReader(SITE, opener=self.opener)


class TextTest(unittest.TestCase):
    def test_page_id(self):
        self.assertEqual(cr.page_id(SITE + "/wiki/pages/viewpage.action?pageId=1234"), "1234")
        self.assertEqual(cr.page_id(SITE + "/wiki/spaces/~x/pages/987/One+on+one"), "987")
        self.assertIsNone(cr.page_id(SITE + "/wiki/pages/viewpage.action?pageId=12ab"))
        self.assertIsNone(cr.page_id(SITE + "/wiki/spaces/~x/overview"))
        self.assertIsNone(cr.page_id(None))

    def test_dated(self):
        self.assertEqual(cr.dated("1:1: Member - 2026-11-16"), "2026-11-16")
        self.assertEqual(cr.dated("2.11.2026 and 16/11/2026"), "2026-11-16")
        self.assertIsNone(cr.dated("2026-13-40"))
        self.assertIsNone(cr.dated("Parking lot"))

    def test_storage_to_text(self):
        text = cr.storage_to_text(ROLLING)
        self.assertIn("# 1:1 Lead / Member", text)
        self.assertIn("## 2026-11-02", text)
        self.assertIn("- Fixture rework", text)
        self.assertIn("  - Second board arrives next week", text)
        self.assertIn("DEMO-42 needs a decision", text)
        self.assertIn("On track", text)
        self.assertIn("| Lab slot | Member", text)
        self.assertIn("Book the lab & confirm by 2026-11-30", text)
        for hidden in ("System Jira", "abc-123", "Green", "incomplete\n7"):
            self.assertNotIn(hidden, text)
        self.assertNotIn("\n\n\n", text)
        self.assertEqual(cr.storage_to_text(None), "")

    def test_cdata_body_is_kept(self):
        text = cr.storage_to_text(
            '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[make bench]]>'
            "</ac:plain-text-body></ac:structured-macro>")
        self.assertEqual(text, "make bench")

    def test_newest_section(self):
        heading, text = cr.newest_section(cr.storage_to_text(ROLLING))
        self.assertEqual(heading, "2026-11-16")
        self.assertTrue(text.startswith("## 2026-11-16"))
        self.assertIn("### Topics", text)
        self.assertIn("Book the lab", text)
        self.assertNotIn("Older topic", text)
        self.assertNotIn("Undated tail", text)
        self.assertIsNone(cr.newest_section("# Notes\n- no dates here"))


class ReaderTest(ReaderCase):
    def test_child_pages_pick_the_newest_date(self):
        reader = self.reader({
            "/wiki/api/v2/pages/100/children?limit=250": {
                "results": [{"id": "102", "title": "1:1: Member - 2026-11-16"},
                            {"id": "101", "title": "1:1: Member - 2026-11-02"}],
                "_links": {"next": "/wiki/api/v2/pages/100/children?limit=250&cursor=abc"}},
            "/wiki/api/v2/pages/100/children?limit=250&cursor=abc": {
                "results": [{"id": "103", "title": "1:1: Member - 2026-11-30"},
                            {"id": "104", "title": "Template"}]},
            "/wiki/api/v2/pages/103?body-format=storage": page("103", "1:1: Member - 2026-11-30",
                                                               "<p>Bring the bench plan</p>", 5),
        })
        got = cr.prep(reader, SITE + "/wiki/pages/viewpage.action?pageId=100")
        self.assertEqual((got["mode"], got["page_id"], got["version"]), ("child", "103", 5))
        self.assertEqual(got["text"], "Bring the bench plan")
        self.assertEqual(got["url"], SITE + "/wiki/pages/viewpage.action?pageId=103")
        self.assertFalse(got["truncated"])

    def test_rolling_page_uses_the_newest_section(self):
        reader = self.reader({
            "/wiki/api/v2/pages/200/children?limit=250": {"results": []},
            "/wiki/api/v2/pages/200?body-format=storage": page("200", "1:1 Lead / Member", ROLLING),
        })
        got = cr.prep(reader, SITE + "/wiki/pages/viewpage.action?pageId=200")
        self.assertEqual((got["mode"], got["section"]), ("section", "2026-11-16"))
        self.assertNotIn("Older topic", got["text"])

    def test_undated_page_is_read_whole_within_the_budget(self):
        reader = self.reader({
            "/wiki/api/v2/pages/300/children?limit=250": {"results": [{"id": "301", "title": "Template"}]},
            "/wiki/api/v2/pages/300?body-format=storage": page("300", "Notes", "<p>" + "bench " * 50 + "</p>"),
        })
        got = cr.prep(reader, SITE + "/wiki/pages/viewpage.action?pageId=300", budget=40)
        self.assertEqual(got["mode"], "page")
        self.assertEqual(len(got["text"]), 40)
        self.assertTrue(got["truncated"])

    def test_only_get_requests_to_the_pages_api(self):
        reader = self.reader({
            "/wiki/api/v2/pages/200/children?limit=250": {"results": []},
            "/wiki/api/v2/pages/200?body-format=storage": page("200", "Notes", ROLLING),
        })
        cr.prep(reader, SITE + "/wiki/pages/viewpage.action?pageId=200")
        self.assertEqual(len(self.opener.requests), 2)
        for request in self.opener.requests:
            self.assertEqual(request.get_method(), "GET")
            self.assertIsNone(request.data)
            self.assertTrue(request.full_url.startswith(SITE + "/wiki/api/v2/pages/"))
        with self.assertRaises(cr.ConfluenceError):
            reader._get("/wiki/rest/api/content")

    def test_foreign_or_malformed_urls_are_rejected_without_a_request(self):
        reader = self.reader({})
        for url in ("https://other.example.com/wiki/pages/viewpage.action?pageId=200",
                    SITE + "/wiki/spaces/~x/overview", ""):
            with self.assertRaises(cr.ConfluenceError):
                cr.prep(reader, url)
        with self.assertRaises(cr.ConfluenceError):
            reader.page("12/../34")
        self.assertEqual(self.opener.requests, [])

    def test_a_foreign_next_link_is_not_followed(self):
        reader = self.reader({
            "/wiki/api/v2/pages/100/children?limit=250": {
                "results": [{"id": "101", "title": "A"}],
                "_links": {"next": "https://other.example.com/wiki/api/v2/pages/1/children"}},
        })
        self.assertEqual(reader.children("100"), [{"id": "101", "title": "A"}])
        self.assertEqual(len(self.opener.requests), 1)

    def test_failures_become_errors_without_credentials(self):
        reader = self.reader({
            "/wiki/api/v2/pages/401/children?limit=250": urllib.error.HTTPError("u", 401, "no", {}, None),
            "/wiki/api/v2/pages/302/children?limit=250": jira_client.JiraError("redirect"),
            "/wiki/api/v2/pages/500/children?limit=250": OSError("down"),
        })
        for ident, needle in (("401", "HTTP 401"), ("302", "redirected"), ("500", "down"), ("404", "HTTP 404")):
            with self.assertRaises(cr.ConfluenceError) as caught:
                reader.children(ident)
            self.assertIn(needle, str(caught.exception))
            self.assertNotIn("tok", str(caught.exception))

    def test_site_must_be_plain_https(self):
        for site in ("http://example.atlassian.net", "https://user:pw@example.atlassian.net", "nonsense"):
            with mock.patch.object(cr.jira_client, "credentials", return_value=("a", "b")):
                with self.assertRaises(cr.ConfluenceError):
                    cr.ConfluenceReader(site)


if __name__ == "__main__":
    unittest.main()
