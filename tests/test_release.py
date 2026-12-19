"""Run with python -m unittest discover -s tests. Never import the live vault."""
import asyncio
from collections import ChainMap
import json
import os
from pathlib import Path
import re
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

    def test_home_checks_migrate_without_replacing_newer_changes(self):
        day = "2026-03-01"

        def change(payload, expected=200):
            req = Request(payload, method="PATCH")
            req.query_params = {"day": day}
            res = asyncio.run(self.app["api_checks"](req))
            self.assertEqual(res.status_code, expected)
            return json.loads(res.body)

        legacy = {"legacy": {day: {"routine": {"0": True}}, "2026-02-28": {"custom": {"w:3": True}}}}
        self.assertTrue(change(legacy)["routine"]["0"])
        change({"changes": {"routine": {"0": False}, "custom": {"a:0": True}}})
        self.assertEqual(change(legacy), {"routine": {"0": False}, "custom": {"a:0": True}})
        before = self.app["CHECKS"].read_bytes()
        self.assertTrue(json.loads(before)["2026-02-28"]["custom"]["w:3"])
        change({"changes": {"routine": {"1": "yes"}}}, 400)
        self.assertEqual(self.app["CHECKS"].read_bytes(), before)

    def test_backup_contents_rotation_and_host_access(self):
        from types import SimpleNamespace
        import zipfile
        storage = self.app["api_storage"]
        req = Request({})
        req.client = SimpleNamespace(host="192.0.2.3")
        self.assertEqual(asyncio.run(storage(req)).status_code, 403)
        directory = self.app["BACKUPS"]
        self.assertFalse(directory.exists())
        req.client.host = "127.0.0.1"
        for key in ("CLOUD_KEY_FILE", "LAN_AUTH_FILE"):
            self.app[key].write_text("private", encoding="utf-8")
        vault = self.app["VAULT_DIR"]
        (vault / "example.md").write_text("original", encoding="utf-8")
        result = asyncio.run(storage(req))
        self.assertEqual(result.status_code, 200, result.body)
        manual, = directory.glob("manual-*.zip")
        with zipfile.ZipFile(manual) as z:
            self.assertEqual(z.read("vault/example.md"), b"original")
            self.assertNotIn("vault/cloud_key.json", z.namelist())
            self.assertNotIn("vault/lan_auth.json", z.namelist())
        for n in range(1, 8):
            with zipfile.ZipFile(directory / f"auto-2001-01-0{n}.zip", "w") as old:
                old.comment = self.app["_MARKER"]
        self.app["_snapshot"](True)
        self.app["_snapshot"](True)
        self.assertEqual(len(list(directory.glob("auto-*.zip"))), 7)
        self.assertFalse((directory / "auto-2001-01-01.zip").exists())
        self.assertTrue(manual.is_file())
        with patch.object(zipfile.ZipFile, "write", side_effect=OSError("Disk full")):
            self.assertEqual(asyncio.run(storage(req)).status_code, 503)
        self.assertEqual(list(directory.glob("manual-*.zip")), [manual])

    def test_offline_import_and_retry_share_one_entry(self):
        item = {"id": "offline-123-abc", "body": "unsynced", "channel": "inbox"}
        pack = {"format": "verriera-notes-share", "includes": {"memos": [item]}}
        self.api("memos", item, 201)
        self.assertEqual(self.api("share_import", pack)["imported"]["skipped"], 1)
        self.assertEqual(self.api("memos", item)["memo"]["body"].strip(), "unsynced")
        self.api("memos", dict(item, body="different"), 409)
        item["id"] = "offline-124-abc"
        self.assertEqual(self.api("share_import", pack)["imported"]["memos"], 1)
        self.assertEqual(self.api("memos", item)["memo"]["body"].strip(), "unsynced")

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

    @unittest.skipUnless(os.name == "nt", "Windows CUDA runtime")
    def test_missing_cublas_disables_cuda(self):
        from types import SimpleNamespace
        service = self.app["whisper_service"]
        gpu = SimpleNamespace(get_cuda_device_count=lambda: 1)
        with patch.dict(sys.modules, {"ctranslate2": gpu}), \
                patch.dict(service.cuda_available.__globals__, {"_add_cuda_dlls": lambda: None}), \
                patch("ctypes.WinDLL", side_effect=OSError("missing cuBLAS")):
            self.assertFalse(service.cuda_available())

    def test_english_only_models(self):
        service = self.app["whisper_service"]
        service_type = type(service)
        calls = []

        class FakeInfo:
            language = "en"
            all_language_probs = [("es", 0.9), ("en", 0.1)]

        class FakeSegment:
            text = "hello there"

        class FakeModel:
            def transcribe(self, audio, language=None, **kwargs):
                calls.append(language)
                return [FakeSegment()], FakeInfo()

        one_second = [0.0] * self.app["SAMPLE_RATE"]
        with patch.object(service_type, "available", return_value=True), \
                patch.object(service_type, "_ensure", return_value=FakeModel()), \
                patch.dict(service_type.transcribe.__globals__, {"decode_audio": lambda data: one_second}):
            # An explicit non-English language is refused instead of silently transcribing English.
            with self.assertRaisesRegex(RuntimeError, "only understands English"):
                service.transcribe(b"audio", "es", model_name="base.en")
            self.assertEqual(calls, [])
            # Auto with an English-only model means English: no detection pass, honest result.
            result = service.transcribe(b"audio", "auto", model_name="base.en", mixed=True)
            self.assertEqual((result["language"], result["text"]), ("en", "hello there"))
            self.assertEqual(calls, ["en"])
            # A multilingual model reports the language the engine actually used.
            calls.clear()
            self.assertEqual(service.transcribe(b"audio", "es", model_name="base")["language"], "en")
            self.assertEqual(calls, ["es"])

            with patch.dict(service_type.transcribe.__globals__, {"MAX_SECONDS": 1, "decode_audio": lambda data: one_second * 2}):
                limited = service.transcribe(b"audio", "en", model_name="base")
                self.assertTrue(limited["truncated"])
                self.assertEqual(limited["audioSeconds"], 1)

        with patch.object(service_type, "installed_models", return_value=["small.en", "base"]):
            self.assertEqual(self.app["default_settings"]()["whisperModel"], "base")
        with patch.object(service_type, "installed_models", return_value=["base.en"]):
            status = service.status()
        self.assertTrue(any(not m.endswith(".en") for m in status["models"]))
        self.assertEqual(status["languages"], ["auto", *self.app["WHISPER_LANGUAGES"]])

    def test_language_lists_match(self):
        source = (Path(__file__).resolve().parents[1] / "app/src/lib/languages.ts").read_text(encoding="utf-8")
        block = source[source.index("WHISPER_LANGUAGES = ["):source.index("] as const")]
        frontend = re.findall(r"'([a-z]+)'", block)
        self.assertEqual(tuple(frontend), self.app["WHISPER_LANGUAGES"])
        self.assertEqual(len(set(frontend)), 100)

    def test_caption_language_preference(self):
        score = self.app["score_caption_track"]
        tracks = [{"languageCode": "en"}, {"languageCode": "bg"}, {"languageCode": "es-MX"},
                  {"languageCode": "de", "kind": "asr"}]
        best = lambda pref: max(tracks, key=lambda tr: score(tr, pref))["languageCode"]
        self.assertEqual(best("es"), "es-MX")
        self.assertEqual(best("de"), "de")
        self.assertEqual(best("bg"), "bg")
        self.assertEqual(best("auto"), "en")
        self.assertEqual(best("fr"), "en")
        self.assertEqual(best("jw"), "en")
        self.assertEqual(score({"languageCode": "jv"}, "jw"), 110)

    def test_pasted_transcript_is_complete_and_protected(self):
        url = "https://www.youtube.com/watch?v=abcdefghijk"
        lines = [{"start": i, "text": str(i)} for i in range(2001)]
        payload = {"url": url, "lines": lines}
        for _ in range(2):  # Retrying the identical save is safe.
            self.assertEqual(self.api("youtube_transcript_save", payload)["lines"], lines)
        self.api("youtube_transcript_save", {"url": url, "lines": lines[:1]}, 409)
        self.assertEqual(self.app["fetch_youtube_transcript"](url, "de")["lines"], lines)

    def test_caption_cache_follows_language(self):
        fetch = self.app["fetch_youtube_transcript"]
        cache_file = self.app["_transcript_cache_file"]
        url = "https://www.youtube.com/watch?v=abcdefghijk"
        vid = "abcdefghijk"

        def save(path, language, text, **extra):
            path.write_text(json.dumps({"videoId": vid, "available": True, "language": language,
                                        "lines": [{"t": 0, "text": text}], **extra}), encoding="utf-8")

        # No network: anything not cached comes back as "no captions".
        with patch.dict(fetch.__globals__, {"_http_get_text": lambda *a, **k: ""}):
            save(cache_file(vid, "es"), "es", "hola")
            self.assertEqual(fetch(url, "es")["lines"][0]["text"], "hola")
            self.assertFalse(fetch(url, "de")["available"])  # a Spanish cache never answers German
            # A transcript cached by an older version (shared file) is reused only for its own language.
            save(cache_file(vid), "en", "hello")
            self.assertEqual(fetch(url, "auto")["lines"][0]["text"], "hello")
            self.assertEqual(fetch(url, "en")["lines"][0]["text"], "hello")
            self.assertEqual(fetch(url, "es")["lines"][0]["text"], "hola")
            # A pasted transcript wins for every language and is never replaced by a fetch.
            save(cache_file(vid), "saved", "pasted text", source="pasted")
            for language in ("auto", "es", "de"):
                self.assertEqual(fetch(url, language)["lines"][0]["text"], "pasted text")

    def test_voice_settings_error_is_400(self):
        from starlette.requests import Request as HTTPRequest

        sent = False

        async def receive():
            nonlocal sent
            if sent:
                return {"type": "http.disconnect"}
            sent = True
            return {"type": "http.request", "body": b"audio", "more_body": False}

        req = HTTPRequest({"type": "http", "method": "POST", "path": "/api/whisper/transcribe", "headers": [],
                           "query_string": b"language=es&model=base.en"}, receive)
        with patch.object(type(self.app["whisper_service"]), "available", return_value=True):
            response = asyncio.run(self.app["api_whisper_transcribe"](req))
        self.assertEqual(response.status_code, 400)
        self.assertIn("only understands English", json.loads(response.body)["error"])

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
