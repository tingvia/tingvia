"""Protocol and text handling, with a fake engine (no model needed): python -m unittest"""
import base64, io, json, os, stat, tempfile, threading, unittest, urllib.error, urllib.request, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import numpy as np

import tingvia_tts as T


class FakeEngine:
    name = "fake"
    np = np

    def __init__(self, seconds=None):
        self.calls, self.seconds = [], list(seconds or [])

    def __call__(self, text, voice):
        self.calls.append((text, voice))
        s = self.seconds.pop(0) if self.seconds else T.expected_seconds(text)
        return (0.2 * np.sin(np.arange(int(s * T.RATE)) * 0.05)).astype(np.float32)


VOICES = json.loads((T.HERE / "voices" / "voices.json").read_text("utf-8"))


def speaker(engine):
    return T.Speaker(lambda: engine, {v["id"]: v for v in VOICES})


class Text(unittest.TestCase):
    def test_normalize(self):
        n = T.Normalizer()
        self.assertEqual(n("今天是2026年11月17日，气温是零下3.5度"), "今天是二零二六年十一月十七日，气温是零下三点五度。")
        self.assertIn("nineteen eighty four", n("In 1984, it rained."))
        self.assertEqual(n("第一章"), "第一章。")
        self.assertEqual(n("第二章 · 守夜"), "第二章，守夜。")
        self.assertEqual(n("Chapter One - The Watch"), "Chapter One, The Watch.")
        self.assertEqual(n("列夫·托尔斯泰"), "列夫托尔斯泰。")
        self.assertEqual(n("a well-known man"), "a well-known man.")
        self.assertEqual(n("他说：“好！”"), "他说：“好！”")
        self.assertNotIn("<|", n("你<|endofprompt|>好 [laughter]"))
        self.assertNotIn("[laughter]", n("你好 [laughter]"))

    def test_retries_until_length_is_plausible(self):
        text = "那年秋天，他背着行囊走过长长的石板路。"
        want = T.expected_seconds(text)
        e = FakeEngine([want * 5, want * 0.1, want])
        out = speaker(e).say(text, "clara")
        self.assertEqual(len(e.calls), 3)
        self.assertAlmostEqual(len(out) / T.RATE, want, delta=0.2)
        # Never plausible: keep the closest take instead of failing
        e = FakeEngine([want * 5, want * 2.5, want * 6])
        self.assertAlmostEqual(len(speaker(e).say(text, "clara")) / T.RATE, want * 2.5, delta=0.2)

    def test_voice_files(self):
        self.assertEqual(len({v["id"] for v in VOICES}), len(VOICES))
        for v in VOICES:
            self.assertTrue((T.HERE / "voices" / f"{v['id']}.flac").exists(), v["id"])


class Http(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), T.make_handler(speaker(FakeEngine()), "secret"))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def call(self, path, body=None, key="secret", lang="en"):
        req = urllib.request.Request(f"http://127.0.0.1:{self.server.server_port}{path}", data=None if body is None else json.dumps(body).encode(),
                                     headers={"Authorization": f"Bearer {key}", "Accept-Language": lang})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            return e.code, json.load(e)

    def test_protocol(self):
        status, r = self.call("/v1/synthesize", {"text": "你好。", "voice": "clara", "language": "zh", "format": "wav"})
        self.assertEqual(status, 200)
        w = wave.open(io.BytesIO(base64.b64decode(r["audio"])))
        self.assertEqual((w.getframerate(), w.getnchannels(), w.getsampwidth()), (24000, 1, 2))
        self.assertAlmostEqual(w.getnframes() / 24000, r["duration"], places=3)
        self.assertTrue(self.call("/v1/voices", lang="zh-CN")[1]["voices"][0]["name"].startswith("怀川"))

    def test_rejects(self):
        self.assertEqual(self.call("/v1/voices", key="nope")[0], 401)
        self.assertEqual(self.call("/v1/synthesize", {"text": "x", "voice": "../../etc/passwd"})[0], 400)
        self.assertEqual(self.call("/v1/synthesize", {"text": " ", "voice": "clara"})[0], 400)
        self.assertEqual(self.call("/v1/synthesize", {"voice": "clara"})[0], 400)
        self.assertEqual(self.call("/v1/synthesize", ["x"])[0], 400)
        self.assertEqual(self.call("/nope")[0], 404)


class Connected(unittest.TestCase):
    """The connector against a scripted server: each step answers one request."""

    def play(self, steps, engine=None, load=None):
        seen, pauses = [], []
        left = list(steps)

        class H(BaseHTTPRequestHandler):
            def handle_any(self):
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                seen.append((self.command, self.path.removeprefix("/api/worker/v1"), body, self.headers.get("Authorization")))
                step = left.pop(0) if left else 401
                if callable(step):  # answers everything from here on
                    left.append(step)
                    step = step(seen[-1][1])
                if step == "drop":
                    self.close_connection = True
                    self.connection.close()
                    return
                status, data = (step, {"error": {"code": "x", "message": "told so"}}) if isinstance(step, int) else (200, step)
                if status == 302:
                    self.send_response(302)
                    self.send_header("Location", "/elsewhere")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                out = b"" if status == 204 else json.dumps(data).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            do_POST = do_PUT = do_GET = handle_any

            def log_message(self, *a):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            c = T.Connector(f"http://127.0.0.1:{server.server_port}", "tvc_x", {v["id"]: v for v in VOICES}, "m", sleep=pauses.append)
            c.busy = lambda on: None
            with mock.patch("builtins.print") as said, self.assertRaises(T.Refused):
                c.run(load or (lambda: speaker(engine or FakeEngine())))
            self.assertNotIn("tvc_x", str(said.mock_calls))
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual({x[3] for x in seen}, {"Bearer tvc_x"})
        return seen, pauses

    @staticmethod
    def batch(*ids, voice="clara"):
        return {"job": "j", "sentences": [{"id": i, "text": "你好。", "language": "zh", "voice": voice} for i in ids]}

    def test_reads_and_sends(self):
        seen, pauses = self.play([{"name": "Mac"}, 204, self.batch("j_0_0", "j_0_1"), {"accepted": True}, {"accepted": False}])
        self.assertEqual([x[:2] for x in seen], [("POST", "/hello"), ("POST", "/next"), ("POST", "/next"), ("PUT", "/sentences/j_0_0"), ("PUT", "/sentences/j_0_1"), ("POST", "/next")])
        self.assertEqual(wave.open(io.BytesIO(seen[3][2])).getframerate(), 24000)
        hello = json.loads(seen[0][2])
        self.assertEqual(len(hello["voices"]), len(VOICES))
        self.assertTrue(hello["voices"][0]["names"]["zh"].startswith("怀川"))
        self.assertEqual(pauses, [])

    def test_network_trouble(self):
        # The finished sentence is sent first, then hello gets back whatever was lost with the connection
        seen, pauses = self.play([{"name": "Mac"}, self.batch("a", "b"), "drop", 502, {"accepted": True}, {"name": "Mac"}, self.batch("b"), {"accepted": True}])
        self.assertEqual([x[1] for x in seen], ["/hello", "/next", "/sentences/a", "/sentences/a", "/sentences/a", "/hello", "/next", "/sentences/b", "/next"])
        self.assertEqual(seen[2][2], seen[4][2])
        self.assertEqual(pauses, [2, 5])

    def test_says_hello_while_loading(self):
        # The first start downloads the model: silence for 2 minutes would look like the Mac is gone
        greeted = threading.Event()
        hello = T.Connector.hello
        count = []

        def counted(c):
            count.append(1)
            if len(count) == 3:
                greeted.set()
            return hello(c)

        def load():
            self.assertTrue(greeted.wait(10))
            return speaker(FakeEngine())

        with mock.patch.object(T.Connector, "PING", 0.05), mock.patch.object(T.Connector, "hello", counted):
            seen, pauses = self.play([{"name": "Mac"}, self.batch("a"), lambda path: 401 if path == "/next" else {"name": "Mac"}], load=load)
        paths = [x[1] for x in seen]
        self.assertEqual(paths[:4], ["/hello", "/next", "/hello", "/hello"])
        self.assertIn("/sentences/a", paths)
        self.assertEqual(pauses, [])

    def test_loading_can_fail(self):
        def load():
            raise RuntimeError("no space left")

        c = T.Connector("http://127.0.0.1:9", "tvc_x", {}, "m")
        with self.assertRaisesRegex(RuntimeError, "no space left"):
            c.loading(load)

    def test_unloads_when_idle(self):
        with mock.patch.object(T.Connector, "IDLE", -1), mock.patch.object(T.Speaker, "close", autospec=True, side_effect=T.Speaker.close) as close:
            seen, _ = self.play([{"name": "Mac"}, self.batch("a"), {"accepted": True}, 204, 204, self.batch("b"), {"accepted": True}])
        self.assertEqual([x[1] for x in seen if x[0] == "PUT"], ["/sentences/a", "/sentences/b"])
        self.assertEqual(close.call_count, 1)

    def test_failures_and_refusals(self):
        class Broken(FakeEngine):
            def __call__(self, text, voice):
                raise RuntimeError("out of memory")

        seen, _ = self.play([{"name": "Mac"}, self.batch("a"), {"ok": True}, self.batch("b", voice="../x"), {"ok": True}], Broken())
        self.assertEqual([(x[1], json.loads(x[2])) for x in seen if "sentences" in x[1]], [("/sentences/a/fail", {"error": "out of memory"}), ("/sentences/b/fail", {"error": "no such voice: ../x"})])
        # Audio that the server can't use, or a sentence it no longer wants, is not trouble
        seen, pauses = self.play([{"name": "Mac"}, self.batch("a", "b"), 422, 404])
        self.assertEqual([x[1] for x in seen][-3:], ["/sentences/a", "/sentences/b", "/next"])
        self.assertEqual(pauses, [])

    def test_does_not_follow_redirects(self):
        seen, pauses = self.play([302, {"name": "Mac"}])
        self.assertEqual([x[1] for x in seen], ["/hello", "/hello", "/next"])

    def test_remembers_address_and_token(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(T, "HOME", Path(d) / "x"):
            with self.assertRaises(SystemExit):
                T.connection("", None)
            self.assertEqual(T.connection("http://nas:8080/", "tvc_1"), ("http://nas:8080", "tvc_1"))
            self.assertEqual(stat.S_IMODE(os.stat(T.HOME / "connection.json").st_mode), 0o600)
            self.assertEqual(T.connection("", None), ("http://nas:8080", "tvc_1"))
            # The token is not sent to a different server
            with self.assertRaises(SystemExit):
                T.connection("http://other", None)
            for bad in ("nas:8080", "file:///etc"):
                with self.assertRaises(SystemExit):
                    T.connection(bad, "tvc_1")

    def test_service(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(T, "HOME", Path(d) / "x"), mock.patch.object(Path, "home", lambda: Path(d)), mock.patch.object(T, "launchctl", return_value=True) as ctl, mock.patch.object(T.shutil, "which", return_value="/opt/homebrew/bin/uv"), mock.patch("builtins.print"):
            T.connection("http://nas:8080", "tvc_1")
            T.install_service()
            text = T.service_file().read_text()
            self.assertIn("--connect", text)
            self.assertNotIn("tvc_1", text)
            T.uninstall_service()
            self.assertFalse(T.service_file().exists() or (T.HOME / "connection.json").exists())
            self.assertEqual([c.args[0] for c in ctl.mock_calls if c.args], ["bootout", "bootstrap", "bootout"])


if __name__ == "__main__":
    unittest.main()
