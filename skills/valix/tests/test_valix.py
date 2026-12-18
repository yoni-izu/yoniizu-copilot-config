import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
VALIX = ROOT / "bin" / "valix"
TOKEN = "valix-test-only-token-0123456789"
RACKS = {"racks": [{"rack": "pd01", "trays": [0, 1, 2, 3], "mapping_revision": 1},
                   {"rack": "a03", "trays": [0, 1, 2], "mapping_revision": 4}]}
JOB = "ab" * 16


class ValixHandler(BaseHTTPRequestHandler):
    seen = []

    def log_message(self, fmt, *args):
        pass

    def respond(self, status, payload, headers=None):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def handle_any(self):
        type(self).seen.append((self.command, self.path, self.headers.get("Authorization")))
        if self.command != "GET":
            self.respond(405, {"error": "the client must never send this"})
        elif self.path == "/api/v1/enumeration/racks":
            self.respond(200, RACKS)
        elif self.path == "/api/v1/redirect":
            self.send_response(302)
            self.send_header("Location", "https://other.invalid/api/v1/enumeration/racks")
            self.end_headers()
        elif self.path == "/api/v1/echo":
            self.respond(403, {"error": "denied " + TOKEN})
        elif self.path == "/api/v1/racks/pd01/current-enumeration/" + JOB:
            self.respond(200, {"job": {"id": JOB, "status": "completed"}})
        elif self.path.startswith("/api/v1/racks/pd01/current-enumeration/"):
            self.respond(404, {"error": "Inspection not found."})
        elif self.path.startswith("/api/v1/racks/a03/current-enumeration/"):
            self.respond(503, {"error": "Database operation failed; inspect application logs."})
        elif self.path.startswith("/api/v1/racks/"):
            self.respond(403, {"error": "Not authorized for this rack."})
        else:
            self.respond(401, {"error": "Sign in with Microsoft to continue."})

    do_GET = do_POST = do_PUT = do_DELETE = handle_any


class ValixClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), ValixHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = "http://127.0.0.1:%d" % cls.server.server_port

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        self.env = dict(os.environ)
        self.env["HOME"] = str(self.home)
        self.env["VALIX_URL"] = self.url
        self.env["VALIX_TOKEN"] = TOKEN
        for name in ("VALIX_TOKEN_FILE", "VALIX_CA_FILE", "VALIX_TIMEOUT"):
            self.env.pop(name, None)
        ValixHandler.seen = []

    def tearDown(self):
        self.temp.cleanup()

    def run_valix(self, *args, **overrides):
        env = dict(self.env)
        for name, value in overrides.items():
            if value is None:
                env.pop(name, None)
            else:
                env[name] = value
        return subprocess.run([sys.executable, str(VALIX), *args], env=env,
                              capture_output=True, text=True, timeout=30)

    def token_file(self, content, mode=0o600):
        path = self.home / ".copilot-private" / "valix" / "token"
        path.parent.mkdir(parents=True)
        path.write_text(content)
        path.chmod(mode)
        return path

    def test_racks_sends_bearer_token_to_the_listing(self):
        result = self.run_valix("racks")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), RACKS)
        self.assertEqual(ValixHandler.seen,
                         [("GET", "/api/v1/enumeration/racks", "Bearer " + TOKEN)])

    def test_job_reads_one_operation_result(self):
        result = self.run_valix("job", "current-enumeration", "pd01", JOB)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["job"]["status"], "completed")

    def test_job_quotes_rack_and_job_and_rejects_unknown_operations(self):
        result = self.run_valix("job", "tray-vpd", "pd01/../x", "a?b")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(ValixHandler.seen[0][1], "/api/v1/racks/pd01%2F..%2Fx/tray-vpd/a%3Fb")
        result = self.run_valix("job", "stop", "pd01", JOB)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(len(ValixHandler.seen), 1)

    def test_grants_maps_probe_statuses_without_starting_anything(self):
        result = self.run_valix("grants")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["pd01"], {"current-enumeration": "authorized",
                                          "enumeration": "not authorized",
                                          "tray-vpd": "not authorized"})
        self.assertTrue(report["a03"]["current-enumeration"].startswith("unknown: "))
        self.assertEqual({method for method, _, _ in ValixHandler.seen}, {"GET"})
        self.assertEqual(len(ValixHandler.seen), 7)

    def test_grants_refuses_a_rack_the_token_does_not_list(self):
        result = self.run_valix("grants", "pd09")
        self.assertEqual(result.returncode, 1)
        self.assertIn("pd09", result.stderr)
        self.assertEqual(len(ValixHandler.seen), 1)

    def test_get_is_limited_to_api_v1_without_a_query(self):
        for path in ("/api/openapi.json", "/api/pods", "/api/v1/enumeration/racks?x=1",
                     "//other.invalid/api/v1/x"):
            result = self.run_valix("get", path)
            self.assertEqual(result.returncode, 1, path)
        self.assertEqual(ValixHandler.seen, [])

    def test_redirects_are_not_followed(self):
        result = self.run_valix("get", "/api/v1/redirect")
        self.assertEqual(result.returncode, 1)
        self.assertIn("HTTP 302", result.stderr)
        self.assertEqual(len(ValixHandler.seen), 1)

    def test_token_is_redacted_from_server_errors(self):
        result = self.run_valix("get", "/api/v1/echo")
        self.assertEqual(result.returncode, 1)
        self.assertIn("[REDACTED]", result.stderr)
        self.assertNotIn(TOKEN, result.stdout + result.stderr)

    def test_token_file_is_used_when_private(self):
        self.token_file(TOKEN + "\n")
        result = self.run_valix("racks", VALIX_TOKEN=None)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(ValixHandler.seen[0][2], "Bearer " + TOKEN)

    def test_broad_or_missing_token_file_is_refused(self):
        result = self.run_valix("racks", VALIX_TOKEN=None)
        self.assertIn("not found", result.stderr)
        self.token_file(TOKEN, mode=0o644)
        result = self.run_valix("racks", VALIX_TOKEN=None)
        self.assertIn("permissions are too broad", result.stderr)
        self.assertEqual(ValixHandler.seen, [])

    def test_mis_saved_token_file_is_never_sent_or_echoed(self):
        self.token_file("( umask 077; read -rsp 'Valix token: " + TOKEN + "'")
        result = self.run_valix("racks", VALIX_TOKEN=None)
        self.assertEqual(result.returncode, 1)
        self.assertIn("invalid format", result.stderr)
        self.assertNotIn(TOKEN, result.stdout + result.stderr)
        self.assertEqual(ValixHandler.seen, [])

    def test_plain_http_is_refused_off_loopback(self):
        result = self.run_valix("racks", VALIX_URL="http://valix.elmnt.local")
        self.assertEqual(result.returncode, 1)
        self.assertIn("must use HTTPS", result.stderr)

    def test_explicit_missing_ca_file_fails_closed(self):
        result = self.run_valix("racks", VALIX_URL="https://127.0.0.1:1",
                                VALIX_CA_FILE=str(self.home / "absent.pem"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("VALIX_CA_FILE not found", result.stderr)


if __name__ == "__main__":
    unittest.main()
