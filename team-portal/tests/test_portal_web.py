"""Response packing, asset caching, the cross-site write check and the downtime record."""
from datetime import datetime, timedelta
import gzip
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import automations
import portal


def handler_class():
    """The request handler ``cmd_serve`` builds, without opening a port."""
    captured = {}

    class CaptureServer:
        def __init__(self, address, handler):
            captured["handler"] = handler
            raise RuntimeError("captured")

    with patch("http.server.ThreadingHTTPServer", CaptureServer), \
            patch.object(portal, "_server_running", return_value=None):
        try:
            portal.cmd_serve(SimpleNamespace(status=False, stop=False, port=0))
        except RuntimeError:
            pass
    return captured["handler"]


class WebTests(unittest.TestCase):
    def handler(self, path, **headers):
        cls = handler_class()
        h = cls.__new__(cls)
        h.path, h.headers, h.wfile, h.sent = path, headers, io.BytesIO(), {}
        h.send_response = lambda code: h.sent.update(code=code)
        h.send_header = lambda key, value: h.sent.__setitem__(key, value)
        h.end_headers = lambda: None
        return h

    def test_large_text_is_packed_only_for_clients_that_can_read_it(self):
        body = json.dumps({"x": "word " * 2000})
        h = self.handler("/api/x", **{"Accept-Encoding": "gzip, br"})
        h._send(200, body)
        self.assertEqual(h.sent["Content-Encoding"], "gzip")
        self.assertEqual(int(h.sent["Content-Length"]), len(h.wfile.getvalue()))
        self.assertEqual(gzip.decompress(h.wfile.getvalue()).decode(), body)
        h = self.handler("/api/x")
        h._send(200, body)
        self.assertNotIn("Content-Encoding", h.sent)
        self.assertEqual(h.wfile.getvalue().decode(), body)

    def test_only_the_current_asset_version_is_kept_by_the_browser(self):
        for query, kept in ((f"?v={portal.asset_stamp()}", True), ("?v=1", False), ("", False)):
            h = self.handler("/assets/portal.js" + query)
            h._send(200, "x", "application/javascript")
            self.assertEqual("immutable" in h.sent["Cache-Control"], kept, query)

    def test_writes_from_other_websites_are_refused_before_any_route(self):
        own = "127.0.0.1:8787"
        for headers in ({"Host": own, "Origin": "http://evil.example"},
                        {"Host": own, "Origin": "null"},
                        {"Host": own, "Sec-Fetch-Site": "cross-site"},
                        {"Host": "evil.example:8787", "Origin": "http://evil.example:8787"}):
            h = self.handler("/api/pr-ci", **headers)
            h.do_POST()
            self.assertEqual(h.sent["code"], 403, headers)
        for headers in ({"Host": own}, {"Host": "localhost:9000", "Origin": "http://localhost:9000",
                                        "Sec-Fetch-Site": "same-origin"}, {}):
            self.assertEqual(self.handler("/api/pr-ci", **headers)._foreign(), "")


class DowntimeTests(unittest.TestCase):
    def test_a_restart_leaves_no_trace_and_an_outage_has_both_ends(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(automations, "RUNS_DIR", Path(tmp) / "runs"):
            start = datetime(2026, 12, 21, 21, 0).astimezone()
            up = MagicMock()
            up.__enter__.return_value.status = 200

            def minute(n, answers):
                with patch.object(automations.urllib.request, "urlopen",
                                  **({"return_value": up} if answers
                                     else {"side_effect": OSError("refused")})):
                    automations.watch_portal(start + timedelta(minutes=n))
            for n, answers in enumerate((True, False, True)):
                minute(n, answers)
            self.assertEqual(automations.portal_outages(), [])
            for n, answers in enumerate((False, False, False, True), 10):
                minute(n, answers)
            found = automations.portal_outages()
            self.assertEqual(len(found), 1)
            self.assertIn("21:10", found[0]["since"])
            self.assertIn("21:13", found[0]["until"])


if __name__ == "__main__":
    unittest.main()
