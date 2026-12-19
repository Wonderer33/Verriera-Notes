"""Run with python -m unittest discover -s tests. Never import the live vault."""
import asyncio
from collections import ChainMap
import json
import os
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch


class Request:
    def __init__(self, data, method="POST", params=None):
        self.data = data
        self.method = method
        self.path_params = params or {}

    async def json(self):
        return self.data


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        project = Path(__file__).resolve().parents[1]
        server = Path(temp.name) / "server.py"
        shutil.copyfile(project / "server.py", server)
        shutil.copytree(project / "verriera_notes", Path(temp.name) / "verriera_notes",
                        ignore=shutil.ignore_patterns("__pycache__"))
        # VERRIERA_NOTES_DATA wins over the script folder, so point it at the temporary folder too:
        # an inherited value must never let the tests touch someone's real vault.
        env = patch.dict(os.environ, {"VERRIERA_NOTES_DATA": temp.name})
        env.start()
        self.addCleanup(env.stop)
        # Import a fresh copy of the package from the temporary folder, so every test gets its own vault.
        self._forget_package()
        self.addCleanup(self._forget_package)
        self.addCleanup(lambda: sys.path.remove(temp.name) if temp.name in sys.path else None)
        runpy.run_path(str(server))
        # One namespace with every backend name, e.g. self.app["save_settings"] or self.app["api_memos"].
        modules = [m for name, m in sorted(sys.modules.items()) if name.split(".")[0] == "verriera_notes"]
        self.app = ChainMap(*(vars(m) for m in modules))
        vault = self.app["VAULT_DIR"].resolve()
        if Path(temp.name).resolve() not in vault.parents:
            raise RuntimeError(f"Refusing to test against a vault outside the test folder: {vault}")

    @staticmethod
    def _forget_package():
        for name in [n for n in sys.modules if n.split(".")[0] == "verriera_notes"]:
            del sys.modules[name]

    def api(self, name, data, status=200, **kwargs):
        result = asyncio.run(self.app["api_" + name](Request(data, **kwargs)))
        self.assertEqual(result.status_code, status, result.body)
        return json.loads(result.body)

    def test_create_update_delete(self):
        for kind, plural in (("note", "notes"), ("canvas", "canvases")):
            title = "Long Title " * 10
            first = self.api(plural, {"title": title, "body": "first"}, 201)[kind]
            second = self.api(plural, {"title": title, "body": "second"}, 201)[kind]
            self.assertNotEqual(first["id"], second["id"])
            params = {kind + "_id": first["id"]}
            self.api(kind + "_detail", {"title": "Changed"}, method="PUT", params=params)
            self.api(kind + "_detail", {}, method="DELETE", params=params)
            self.api(kind + "_detail", {}, 404, method="PUT", params=params)

    def test_preserve_partial_vault(self):
        day = self.app["today_str"]()
        self.app["save_daily_note"](day, {"body": "Keep me"})
        self.app["CHANNELS_FILE"].unlink()
        self.app["seed_vault_if_empty"]()
        self.assertEqual(self.app["get_daily_note"](day)["body"].strip(), "Keep me")

    def test_failed_write_preserves_previous_file(self):
        path = self.app["SETTINGS_FILE"]
        old = path.read_bytes()
        with patch.object(Path, "replace", side_effect=OSError), self.assertRaises(OSError):
            self.app["save_settings"]({"lanAccess": True})
        self.assertEqual(old, path.read_bytes())

    def test_pack_import(self):
        a = self.app
        before = a["list_memos"]()
        pack = self.api("share_export", {"all": True})["pack"]
        self.assertEqual(pack["format"], "verriera-notes-share")
        self.api("share_import", pack)
        pack["format"] = "atrium-share"
        self.api("share_import", pack)
        self.assertEqual(a["list_memos"](), before)
        self.api("share_import", {"format": pack["format"], "includes": {"notes": 1}}, 400)
        self.api("share_import", {"format": pack["format"], "includes": {"notes": [
            {"id": "test", "body": "one"}, {"id": "test", "body": "two"}
        ]}})
        self.assertTrue({"test", "test-2"}.issubset({n["id"] for n in a["list_notes"]()}))

    def test_memo_collision(self):
        self.api("memos", {"id": "local-id", "body": "first"}, 201)
        self.api("memos", {"id": "local_id", "body": "second"}, 400)
        self.assertEqual(self.app["list_memos"](query="first", channel="inbox")[-1]["body"], "first")

    def test_private_defaults(self):
        settings = self.app["load_settings"]()
        self.assertFalse(settings["lanAccess"])
        self.assertFalse(settings["richLinkPreviews"])
        self.api("cloud_whisper_config",
                 {"provider": "groq", "apiKey": "sample-only"})
        self.api("cloud_whisper_config", {"provider": "openai"}, 400)
        self.assertEqual(self.app["load_cloud_config"]()["provider"], "groq")
        self.assertNotIn("sample-only", json.dumps(self.api("share_export", {"all": True})))

    def test_scoped_export(self):
        data = self.api("share_export", {"dailies": [self.app["today_str"]()]})
        self.assertEqual(data["pack"]["includes"]["memos"], [])
        self.assertEqual(data["pack"]["attachments"], {})
        self.assertEqual(len(data["pack"]["includes"]["dailies"]), 1)

    def test_folder_import(self):
        src = self.app["APP_ROOT"] / "examples"
        for sub in ("a", "b"):
            (src / sub).mkdir(parents=True)
            (src / sub / "entry.md").write_text(sub, encoding="utf-8")
        self.api("import_obsidian", {"path": str(src)})
        notes = self.app["list_notes"]()
        self.assertEqual({n["body"].strip() for n in notes if n["id"].startswith("imp-entry")}, {"a", "b"})

    def test_request_boundaries(self):
        from starlette.requests import Request as HTTPRequest
        from starlette.responses import Response

        middleware = self.app["_LanAuthMiddleware"](self.app["app"])

        async def ok(_):
            return Response(status_code=204)

        def status(path, client="127.0.0.1", origin=b"http://localhost:4177", cookie=b""):
            req = HTTPRequest({
                "type": "http", "method": "POST", "scheme": "http", "path": path,
                "server": ("127.0.0.1", 4177), "client": (client, 8000), "query_string": b"",
                "headers": [(b"host", b"localhost:4177"), (b"origin", origin), (b"cookie", cookie)],
            })
            return asyncio.run(middleware.dispatch(req, ok)).status_code

        self.assertEqual(status("/api/memos"), 204)
        self.assertEqual(status("/api/memos", origin=b"https://example.org"), 403)
        remote = "192.0.2.1"
        self.assertEqual(status("/api/memos", remote), 403)
        self.app["save_settings"]({"lanAccess": True})
        self.assertEqual(status("/api/memos", remote), 401)
        token = self.app["_load_lan_auth"]()["token"]
        cookie = ("verriera_notes_lan=" + token).encode()
        self.assertEqual(status("/api/memos", remote, cookie=cookie), 204)
        self.assertEqual(status("/api/vault/import", remote, cookie=cookie), 403)
        self.app["_rotate_lan_auth"]()
        self.assertEqual(status("/api/memos", remote, cookie=cookie), 401)

    def test_security_hardening(self):
        import os
        from starlette.requests import Request as HTTPRequest
        from starlette.responses import Response

        # 1. Cloud key encryption at rest via Windows DPAPI (plaintext never stored on Windows)
        self.api("cloud_whisper_config", {"provider": "groq", "apiKey": "dpapi-test-secret"})
        raw_cfg = self.app["CLOUD_KEY_FILE"].read_text(encoding="utf-8")
        if os.name == "nt":
            self.assertNotIn("dpapi-test-secret", raw_cfg)
            self.assertIn('"dpapi": true', raw_cfg)
        self.assertEqual(self.app["load_cloud_config"]()["apiKey"], "dpapi-test-secret")

        # 2. LAN Host allowlist accepts detected LAN IP when bound to 0.0.0.0 with lanAccess=True
        middleware = self.app["_LanAuthMiddleware"](self.app["app"])
        lan_ip = self.app["_detect_lan_ip"]()

        async def ok(_):
            return Response(status_code=204)

        self.app["save_settings"]({"lanAccess": True})
        req_lan = HTTPRequest({
            "type": "http", "method": "GET", "scheme": "http", "path": "/api/auth/status",
            "server": ("0.0.0.0", 4177), "client": (lan_ip, 50000), "query_string": b"",
            "headers": [(b"host", f"{lan_ip}:4177".encode())],
        })
        self.assertEqual(asyncio.run(middleware.dispatch(req_lan, ok)).status_code, 204)
        req_bad = HTTPRequest({
            "type": "http", "method": "GET", "scheme": "http", "path": "/api/auth/status",
            "server": ("0.0.0.0", 4177), "client": (lan_ip, 50000), "query_string": b"",
            "headers": [(b"host", b"evil.example:4177")],
        })
        self.assertEqual(asyncio.run(middleware.dispatch(req_bad, ok)).status_code, 403)

        # 3. Graceful shutdown requires loopback + matching ephemeral token
        class DummyReq:
            def __init__(self, host, token):
                self.client = type("C", (), {"host": host})()
                self.headers = {"x-shutdown-token": token}

        with patch.dict(os.environ, {"VERRIERA_NOTES_SHUTDOWN_TOKEN": "tok-123"}):
            self.assertEqual(asyncio.run(self.app["api_shutdown"](DummyReq("127.0.0.1", "wrong"))).status_code, 403)
            self.assertEqual(asyncio.run(self.app["api_shutdown"](DummyReq("192.0.2.9", "tok-123"))).status_code, 403)
            self.assertEqual(asyncio.run(self.app["api_shutdown"](DummyReq("127.0.0.1", "tok-123"))).status_code, 200)

        # 4. Streaming body cap rejects oversized raw bodies
        class BigStreamReq:
            async def stream(self):
                for _ in range(3):
                    yield b"x" * 10

        self.assertIsNone(asyncio.run(self.app["_read_limited_body"](BigStreamReq(), 20)))
        self.assertEqual(len(asyncio.run(self.app["_read_limited_body"](BigStreamReq(), 30))), 30)

    def test_daily_note_heatmap(self):
        day = "2026-12-20"
        saved = self.api("daily", {"focus": "Test 123", "body": "Plan details"}, method="PUT", params={"day": day})
        self.assertEqual(saved["focus"], "Test 123")
        heat = saved["stats"]["heatmap"][day]
        self.assertTrue(heat["hasDaily"])
        self.assertEqual(heat["dailyFocus"], "Test 123")
        cleared = self.api("daily", {"focus": "", "body": ""}, method="PUT", params={"day": day})
        self.assertFalse(cleared["stats"]["heatmap"].get(day, {}).get("hasDaily", False))

    def test_request_body_limit(self):
        limiter_cls = self.app["_BodyLimitMiddleware"]

        async def echo(scope, receive, send):
            body = b""
            more = True
            while more:
                message = await receive()
                body += message.get("body", b"")
                more = message.get("more_body", False)
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": str(len(body)).encode()})

        def call(path, chunks, content_length=None):
            headers = [(b"content-length", str(content_length).encode())] if content_length is not None else []
            scope = {"type": "http", "method": "POST", "path": path, "headers": headers}
            messages = [{"type": "http.request", "body": c, "more_body": i < len(chunks) - 1}
                        for i, c in enumerate(chunks)]
            sent = []

            async def receive():
                return messages.pop(0) if messages else {"type": "http.disconnect"}

            async def send(message):
                sent.append(message)

            asyncio.run(limiter_cls(echo)(scope, receive, send))
            return sent[0]["status"], b"".join(m.get("body", b"") for m in sent[1:])

        with patch.dict(self.app["_BodyLimitMiddleware"].__call__.__globals__,
                        {"MAX_REQUEST_BODY_BYTES": 10, "MAX_IMPORT_BODY_BYTES": 20, "MAX_PAIR_BODY_BYTES": 4}):
            self.assertEqual(call("/api/memos", [b"12345", b"67890"]), (200, b"10"))
            self.assertEqual(call("/api/memos", [b"12", b"34", b"5"]), (200, b"5"))
            self.assertEqual(call("/api/memos", [b"123456", b"78901"])[0], 413)
            self.assertEqual(call("/api/memos", [b"1"], content_length=11)[0], 413)
            self.assertEqual(call("/api/share/import", [b"x" * 15]), (200, b"15"))
            self.assertEqual(call("/api/share/import", [b"x" * 21])[0], 413)
            self.assertEqual(call("/api/auth/pair", [b"1234"]), (200, b"4"))
            self.assertEqual(call("/api/auth/pair", [b"12345"])[0], 413)

    def test_disconnect_during_upload(self):
        # Both layers together, as in the real app: a client that leaves mid-upload must not
        # make the outer BaseHTTPMiddleware raise "No response returned".
        endpoint_called = False

        async def endpoint(scope, receive, send):
            nonlocal endpoint_called
            endpoint_called = True

        stack = self.app["_LanAuthMiddleware"](self.app["_BodyLimitMiddleware"](endpoint))
        messages = [{"type": "http.request", "body": b"partial", "more_body": True}, {"type": "http.disconnect"}]
        sent = []

        async def receive():
            return messages.pop(0) if messages else {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)

        scope = {"type": "http", "method": "POST", "scheme": "http", "path": "/api/memos", "query_string": b"",
                 "headers": [(b"host", b"127.0.0.1:4177")], "client": ("127.0.0.1", 5000),
                 "server": ("127.0.0.1", 4177)}
        asyncio.run(stack(scope, receive, send))
        self.assertFalse(endpoint_called)
        self.assertEqual(sent[0]["status"], 400)

    def test_voice_languages(self):
        auto_languages, pick_language = self.app["auto_languages"], self.app["pick_language"]
        self.assertEqual(auto_languages("bg"), ("en", "bg"))
        self.assertEqual(auto_languages("es"), ("en", "es"))
        self.assertIsNone(auto_languages("en"))
        probs = [("ru", 0.5), ("bg", 0.3), ("en", 0.1), ("es", 0.1)]
        # A Bulgarian interface keeps auto-detect on English/Bulgarian even when Russian scores higher.
        self.assertEqual(pick_language(probs, ("en", "bg"))[0], "bg")
        self.assertEqual(pick_language(probs)[0], "ru")
        self.assertEqual(pick_language([], None), ("en", 0.0))
        service = self.app["whisper_service"]
        with patch.object(type(service), "available", return_value=True):
            with self.assertRaisesRegex(RuntimeError, "Unsupported language"):
                service.transcribe(b"audio", "xx")

    def test_pair_endpoint_hardening(self):
        from starlette.requests import Request as HTTPRequest

        def pair(body, client="192.0.2.7"):
            sent = False

            async def receive():
                nonlocal sent
                if sent:
                    return {"type": "http.disconnect"}
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}

            req = HTTPRequest({"type": "http", "method": "POST", "path": "/api/auth/pair",
                               "headers": [], "client": (client, 5000)}, receive)
            return asyncio.run(self.app["api_auth_pair"](req)).status_code

        self.assertEqual(pair(b"not json"), 400)
        self.assertEqual(pair(b"[1, 2]"), 400)
        failed = self.app["_failed_pairs"]
        failed["198.51.100.1"] = [0.0]  # a failure from long ago
        self.assertEqual(pair(b'{"pin": "000000x"}'), 403)
        self.assertNotIn("198.51.100.1", failed)
        self.assertIn("192.0.2.7", failed)
        pin = self.app["_load_lan_auth"]()["pin"]
        self.assertEqual(pair(json.dumps({"pin": pin}).encode()), 200)
        self.assertNotIn("192.0.2.7", failed)
