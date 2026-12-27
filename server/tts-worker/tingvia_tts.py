# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "mlx-audio-plus==0.1.8; sys_platform == 'darwin' and platform_machine == 'arm64'",
#   "wetext>=0.0.4",
#   "soundfile>=0.13",
#   "numpy>=1.26",
# ]
# ///
"""Tingvia TTS worker: natural speech for "Generate audiobook" in Tingvia Server.

Runs CosyVoice2-0.5B (Apache-2.0) on a computer with an Apple chip. The server sends it one sentence at a time.

    uv run tingvia_tts.py --connect http://192.168.1.10:8080 --token tvc_...   # connects to the server
    uv run tingvia_tts.py              # waits for the server instead: prints the address and key to enter there
    uv run tingvia_tts.py --say "你好" out.wav

Connected, it fetches sentences from /api/worker/v1 and sends the audio back (class Connector).
Waiting, it speaks this protocol (JSON over HTTP, `Authorization: Bearer <key>`):
    GET  /v1/voices       -> {"voices": [{"id", "name", "language", "gender"}]}
    POST /v1/synthesize   {"text", "language", "voice"} -> {"audio": <base64 WAV>, "duration": seconds}
"""
import argparse, base64, fcntl, gc, hashlib, hmac, http.client, io, json, os, platform, plistlib, re, secrets, shutil, signal, socket, subprocess, sys, threading, time
import urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor, wait
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "2"
HERE = Path(__file__).resolve().parent
RATE = 24_000
MODEL = "mlx-community/CosyVoice2-0.5B-4bit"
MODEL_REVISION = "cb3383463f173cb5c630ab2c8eebe35c7333bd20"
MAX_TEXT = 600
MAX_BODY = 64 * 1024
HAN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")


class Normalizer:
    """Numbers, dates and units to words: the model itself misreads them."""

    def __init__(self):
        from wetext import Normalizer as N

        self.zh = N(lang="zh", operator="tn")
        self.en = N(lang="en", operator="tn")

    def __call__(self, text: str) -> str:
        text = re.sub(r"\s+", " ", text).strip()
        # Control tokens such as <|endofprompt|> or [laughter] in a book must stay plain text
        text = re.sub(r"<\|[^|>]*\|>|</?(?:strong|laughter)>", " ", text)
        text = re.sub(r"\[([a-z_-]+)\]", r"(\1)", text)
        # "Chapter 2 · The Watch": the model garbles the word after a separator, so read it as a pause.
        # Without spaces it joins a foreign name (列夫·托尔斯泰) and is simply dropped
        text = re.sub(r"\s+[·•・|｜—–-]+\s+", "，" if HAN.search(text) else ", ", text)
        text = re.sub(r"(?<=\w)[·•・](?=\w)", "", text)
        if re.search(r"\d|[%℃$¥€£]|[A-Z][a-z]{0,2}\.", text):
            text = (self.zh if HAN.search(text) else self.en).normalize(text) or text
        # Sentences that stop without punctuation tend to be cut off or run on
        return text if re.search(r"[。！？.!?…]['\"”’」』）)]*$", text) else text + ("。" if HAN.search(text) else ".")


def expected_seconds(text: str) -> float:
    """Rough speaking time. Used only to notice when the model skipped or repeated something."""
    han = len(HAN.findall(text))
    other = len(re.findall(r"[^\W_]", HAN.sub("", text)))
    return han / 4.6 + other / 14 + 0.18 * len(re.findall(r"[，、；：,;:。！？.!?]", text))


def clean(audio, np):
    """Trim silence at both ends and bring every sentence to the same loudness."""
    hop = RATE // 100
    frames = audio[: len(audio) // hop * hop].reshape(-1, hop)
    if len(frames) == 0:
        return audio
    level = np.sqrt((frames**2).mean(1))
    loud = np.flatnonzero(level > 0.02 * max(level.max(), 1e-6))
    a, b = max(0, loud[0] - 3) * hop, min(len(frames), loud[-1] + 8) * hop
    out = audio[a:b].copy()
    speech = level[level > 0.1 * level.max()]
    gain = min(0.09 / max(float(np.sqrt((speech**2).mean())), 1e-4), 0.95 / max(float(np.abs(out).max()), 1e-4), 6.0)
    out *= gain
    fade = min(hop, len(out) // 2)
    out[:fade] *= np.linspace(0, 1, fade)
    out[-fade:] *= np.linspace(1, 0, fade)
    return out


class CosyVoiceMLX:
    """CosyVoice2 on Apple silicon. The reference voice is analysed once per voice, not once per sentence."""

    name = "CosyVoice2-0.5B"

    def __init__(self, voices: dict):
        import mlx.core as mx
        import numpy as np
        from huggingface_hub import snapshot_download
        from mlx_audio.tts.utils import load_model

        self.mx, self.np, self.voices = mx, np, voices
        # Without a limit, buffers of many sizes pile up to 4 GB and more while a sentence is made; it isn't faster
        mx.set_cache_limit(1 << 30)
        path = snapshot_download(MODEL, revision=MODEL_REVISION)
        self.wrapper = load_model(Path(path))
        self.wrapper._ensure_model_loaded()
        self.wrapper._ensure_tokenizers_loaded()
        self.prompts: dict[str, dict] = {}

    def _tokens(self, text: str):
        ids = self.wrapper._tokenizer.encode(text, add_special_tokens=False)
        return self.mx.array([ids], dtype=self.mx.int32), self.mx.array([len(ids)], dtype=self.mx.int32)

    def _prompt(self, voice: str) -> dict:
        if voice in self.prompts:
            return self.prompts[voice]
        import soundfile as sf
        from mlx_audio.codec.models.s3gen.mel import mel_spectrogram
        from mlx_audio.codec.models.s3tokenizer import log_mel_spectrogram_compat
        from scipy.signal import resample_poly

        mx, np, v = self.mx, self.np, self.voices[voice]
        a, sr = sf.read(HERE / "voices" / f"{voice}.flac", dtype="float32")
        assert sr == RATE and a.ndim == 1
        a16 = mx.array(resample_poly(a, 2, 3).astype(np.float32))
        mel = mx.expand_dims(log_mel_spectrogram_compat(a16, n_mels=128), 0)
        tok, tok_len = self.wrapper._s3_tokenizer(mel, mx.array([mel.shape[2]]))
        feat = mel_spectrogram(mx.array(a), n_fft=1920, num_mels=80, sampling_rate=RATE, hop_size=480, win_size=1920, fmin=0, fmax=8000, center=False)
        feat = mx.swapaxes(feat, 1, 2)
        n = min(int(tok_len[0]), feat.shape[1] // 2)  # exactly two mel frames per speech token
        text, text_len = self._tokens(v["text"])
        p = dict(
            prompt_text=text, prompt_text_len=text_len,
            prompt_speech_token=tok[:, :n], prompt_speech_token_len=mx.array([n], dtype=mx.int32),
            prompt_mel=feat[:, : n * 2, :], prompt_mel_len=mx.array([n * 2], dtype=mx.int32),
            speaker_embedding=self.wrapper._speaker_encoder(a16, sample_rate=16000),
        )
        mx.eval(list(p.values()))
        self.prompts[voice] = p
        return p

    def __call__(self, text: str, voice: str):
        ids, n = self._tokens(text)
        audio = self.wrapper._model.synthesize_zero_shot(text=ids, text_len=n, **self._prompt(voice))
        out = self.np.array(audio, dtype=self.np.float32).reshape(-1)
        self.mx.clear_cache()
        return out


class Speaker:
    """Serializes synthesis on one thread (the GPU does one sentence at a time) and retries bad takes."""

    def __init__(self, engine_factory, voices: dict):
        self.voices = voices
        self.pool = ThreadPoolExecutor(1)
        self.engine = self.pool.submit(engine_factory).result()
        self.normalize = self.pool.submit(Normalizer).result()

    def say(self, text: str, voice: str):
        return self.pool.submit(self._say, text, voice).result()

    def _say(self, text: str, voice: str):
        np = self.engine.np
        text = self.normalize(text)
        want = expected_seconds(text)
        best, best_off = None, None
        for _ in range(3):
            audio = clean(self.engine(text, voice), np)
            ratio = (len(audio) / RATE + 0.15) / (want + 0.15)
            off = abs(np.log(max(ratio, 1e-3)))
            if best is None or off < best_off:
                best, best_off = audio, off
            if 0.5 < ratio < 1.9:
                break
        return best


    def close(self):
        """Give the memory back. The engine is loaded again when there is something to read."""
        def drop():
            mx = getattr(self.engine, "mx", None)
            self.engine = None
            gc.collect()
            if mx:
                mx.clear_cache()

        self.pool.submit(drop).result()
        self.pool.shutdown()


def wav_bytes(audio) -> bytes:
    import soundfile as sf

    b = io.BytesIO()
    sf.write(b, audio, RATE, format="WAV", subtype="PCM_16")
    return b.getvalue()


def make_handler(speaker, key: str):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        timeout = 60

        def reply(self, status: int, body: dict):
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            if status >= 400:
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()
            self.wfile.write(data)

        def fail(self, status: int, message: str):
            self.reply(status, {"error": {"message": message}})

        def authorized(self) -> bool:
            given = self.headers.get("Authorization", "").removeprefix("Bearer ").strip()
            if hmac.compare_digest(given.encode(), key.encode()):
                return True
            self.fail(401, "Wrong key. The worker prints its key when it starts")
            return False

        def do_GET(self):
            if not self.authorized():
                return
            if self.path != "/v1/voices":
                return self.fail(404, "Not found")
            zh = self.headers.get("Accept-Language", "").lower().startswith("zh")
            lang = "zh" if zh else "en"
            self.reply(200, {"model": speaker.engine.name, "voices": [
                {"id": v["id"], "name": label(v, lang), "language": v["language"], "gender": v["gender"]} for v in speaker.voices.values()]})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/v1/synthesize":
                return self.fail(404, "Not found")
            try:
                n = int(self.headers.get("Content-Length", ""))
                if not 0 < n <= MAX_BODY:
                    return self.fail(413, "Request too large")
                body = json.loads(self.rfile.read(n))
                text, voice = body["text"], body["voice"]
                assert isinstance(text, str) and isinstance(voice, str)
            except (ValueError, KeyError, TypeError, AssertionError):
                return self.fail(400, "Expected JSON with text and voice")
            if voice not in speaker.voices:
                return self.fail(400, f"No such voice: {voice[:80]}")
            if not text.strip() or len(text) > MAX_TEXT:
                return self.fail(400, f"Text must be 1 to {MAX_TEXT} characters")
            try:
                audio = speaker.say(text, voice)
            except Exception as e:
                print(f"[tingvia-tts] Synthesis failed: {e!r}", file=sys.stderr)
                return self.fail(500, f"Synthesis failed: {e}")
            self.reply(200, {"audio": base64.b64encode(wav_bytes(audio)).decode(), "duration": len(audio) / RATE})

        def log_message(self, *args):
            pass

    return Handler


class Refused(Exception):
    """The server does not accept the token (any more)."""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would take the token to another address."""

    def redirect_request(self, *args):
        return None


class Connector:
    """Fetches sentences from the server and sends the audio back, until it is stopped.

    Network trouble, a server restart or the Mac sleeping only cause a pause: finished audio is kept and sent
    first, then /hello makes the server hand out again whatever was lost.
    """

    IDLE = 600  # seconds without work until the model is unloaded
    DELAYS = (2, 5, 10, 20, 30)
    PING = 30  # seconds between signs of life while the model loads; the server gives up on us after 2 minutes

    def __init__(self, url: str, token: str, voices: dict, model: str, sleep=time.sleep):
        self.base, self.token, self.voices, self.model, self.sleep = url + "/api/worker/v1", token, voices, model, sleep
        self.opener = urllib.request.build_opener(NoRedirect)
        self.failures = 0
        self.awake = None

    def call(self, method: str, path: str, data: bytes = b"{}", headers={}):
        kind = "application/json" if method == "POST" else "audio/wav"
        req = urllib.request.Request(self.base + path, data, {"Authorization": f"Bearer {self.token}", "Content-Type": kind, "User-Agent": f"tingvia-tts/{VERSION}", **headers}, method=method)
        try:
            with self.opener.open(req, timeout=60) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            body = e.read(2000)
            if e.code in (401, 403):
                raise Refused(message(body)) from None
            if e.code in (400, 404, 413, 422):
                return e.code, body
            raise OSError(f"HTTP {e.code}") from None

    def hello(self):
        info = {"program": "tingvia-tts", "version": VERSION, "model": self.model, "voices": [
            {"id": v["id"], "name": label(v, "en"), "names": {"zh": label(v, "zh"), "en": label(v, "en")}, "language": v["language"], "gender": v["gender"]} for v in self.voices.values()]}
        status, body = self.call("POST", "/hello", json.dumps(info).encode())
        if status != 200:
            sys.exit(f"[tingvia-tts] This address doesn't answer like a Tingvia Server (HTTP {status}). It may need an update.")
        return json.loads(body)

    def patiently(self, what):
        """Run one request, however long the server is away. Returns its result and whether there was trouble."""
        trouble = False
        while True:
            try:
                result = what()
                if self.failures:
                    print("[tingvia-tts] Connected again", flush=True)
                self.failures = 0
                return result, trouble
            except (OSError, http.client.HTTPException, ValueError) as e:
                trouble = True
                delay = self.DELAYS[min(self.failures, len(self.DELAYS) - 1)]
                if self.failures == 0:
                    self.busy(False)
                    print(f"[tingvia-tts] Can't reach the server ({getattr(e, 'reason', None) or e}). Trying again until it is back", flush=True)
                self.failures += 1
                self.sleep(delay)

    def busy(self, on: bool):
        """Keep the Mac from going to sleep on its own while there is a book to read."""
        if on and self.awake is None and sys.platform == "darwin":
            self.awake = subprocess.Popen(["/usr/bin/caffeinate", "-i", "-w", str(os.getpid())])
        elif not on and self.awake is not None:
            self.awake.terminate()
            self.awake.wait()
            self.awake = None

    def loading(self, load):
        """Load the model without going silent: the first time, the download takes many minutes."""
        pool = ThreadPoolExecutor(1)
        speaker = pool.submit(load)
        pool.shutdown(wait=False)
        # hello also ends the leases of a batch in hand, but nothing is handed out again until the next /next
        while not wait([speaker], timeout=self.PING).done:
            self.patiently(self.hello)
        return speaker.result()

    def run(self, load, speaker=None):
        """load() makes a Speaker"""
        job, count, used = None, 0, time.monotonic()
        while True:
            self.patiently(self.hello)
            trouble = False
            while not trouble:
                (status, body), trouble = self.patiently(lambda: self.call("POST", "/next", b'{"max": 4}'))
                if trouble:
                    break
                if status == 204:
                    self.busy(False)
                    if speaker and time.monotonic() - used > self.IDLE:
                        speaker.close()
                        speaker = None
                    continue
                batch = json.loads(body)
                self.busy(True)
                if not speaker:
                    speaker = self.loading(load)
                    self.busy(True)
                if batch["job"] != job and batch["job"] != "preview":
                    job, count = batch["job"], 0
                    print("[tingvia-tts] Reading a book", flush=True)
                for s in batch["sentences"]:
                    trouble = self.sentence(speaker, s) or trouble
                    count += 1
                    if count % 100 == 0:
                        print(f"[tingvia-tts] {count} sentences", flush=True)
                    used = time.monotonic()
                    if trouble:
                        break

    def sentence(self, speaker, s: dict) -> bool:
        path = "/sentences/" + urllib.parse.quote(s["id"], safe="")
        try:
            if s["voice"] not in self.voices:
                raise ValueError(f"no such voice: {s['voice'][:80]}")
            if not s["text"].strip() or len(s["text"]) > MAX_TEXT:
                raise ValueError(f"text must be 1 to {MAX_TEXT} characters")
            audio = wav_bytes(speaker.say(s["text"], s["voice"]))
        except Exception as e:
            print(f"[tingvia-tts] Synthesis failed: {e!r}", file=sys.stderr, flush=True)
            reason = json.dumps({"error": str(e)[:300]}).encode()
            return self.patiently(lambda: self.call("POST", path + "/fail", reason))[1]
        (status, body), trouble = self.patiently(lambda: self.call("PUT", path, audio))
        if status == 422:
            print(f"[tingvia-tts] {message(body)}", flush=True)
        return trouble


def message(body: bytes) -> str:
    try:
        return str(json.loads(body)["error"]["message"])
    except (ValueError, KeyError, TypeError):
        return "no details"


def label(voice: dict, lang: str) -> str:
    return f"{voice['name'][lang]} · {voice['note'][lang]}"


HOME = Path.home() / ".tingvia-tts"
SERVICE = "app.tingvia.tts"


def save_private(f: Path, text: str):
    f.parent.mkdir(mode=0o700, exist_ok=True)
    with os.fdopen(os.open(f, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as out:
        os.fchmod(out.fileno(), 0o600)
        out.write(text)


def connection(url: str, token: str | None) -> tuple[str, str]:
    """The address and token to use. Given ones are remembered, so that later starts need neither."""
    f = HOME / "connection.json"
    saved = json.loads(f.read_text()) if f.exists() else {}
    url = url.strip().rstrip("/") or saved.get("url", "")
    if not re.match(r"https?://[^/\s]+", url):
        sys.exit("Give the address of your Tingvia Server, for example --connect http://192.168.1.10:8080")
    # A remembered token only goes to the server it was made for
    token = (token or "").strip() or (saved.get("token", "") if saved.get("url") == url else "")
    if not token.startswith("tvc_"):
        sys.exit("Give the token too: --token tvc_... You get it in the admin console when you add a computer")
    if saved != {"url": url, "token": token}:
        save_private(f, json.dumps({"url": url, "token": token}))
    return url, token


def service_file() -> Path:
    return Path.home() / "Library" / "LaunchAgents" / f"{SERVICE}.plist"


def service_plist() -> dict:
    uv = shutil.which("uv")
    if not uv:
        sys.exit("uv was not found in PATH")
    log = str(HOME / "worker.log")
    keep = {k: os.environ[k] for k in ("HF_HOME", "HF_HUB_CACHE", "UV_CACHE_DIR") if k in os.environ}
    return {
        "Label": SERVICE,
        "ProgramArguments": [uv, "run", "--script", str(Path(__file__).resolve()), "--connect", "--service"],
        "EnvironmentVariables": {"PATH": f"{Path(uv).parent}:/usr/bin:/bin:/usr/sbin:/sbin", "PYTHONUNBUFFERED": "1", **keep},
        "RunAtLoad": True,
        # Started again after a crash, but not after "this computer was removed"
        "KeepAlive": {"SuccessfulExit": False},
        "ThrottleInterval": 30,
        "ProcessType": "Background",
        "StandardOutPath": log,
        "StandardErrorPath": log,
    }


def launchctl(*args: str) -> bool:
    return subprocess.run(["/bin/launchctl", *args], capture_output=True).returncode == 0


def install_service():
    f = service_file()
    HOME.mkdir(mode=0o700, exist_ok=True)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(plistlib.dumps(service_plist()))
    launchctl("bootout", f"gui/{os.getuid()}/{SERVICE}")
    # bootout returns before the old one is gone
    for _ in range(20):
        if launchctl("bootstrap", f"gui/{os.getuid()}", str(f)):
            print(f"[tingvia-tts] Installed. It now runs in the background and starts when you log in.\n  Log:    {HOME / 'worker.log'}\n  Remove: uv run {Path(__file__).resolve()} --uninstall")
            return
        time.sleep(0.5)
    sys.exit(f"launchctl could not start the service. The file is {f}")


def uninstall_service():
    was_running = launchctl("bootout", f"gui/{os.getuid()}/{SERVICE}")
    existed = service_file().exists()
    service_file().unlink(missing_ok=True)
    (HOME / "connection.json").unlink(missing_ok=True)
    print("[tingvia-tts] Removed: it no longer runs in the background, and the saved address and token are deleted" if was_running or existed else "[tingvia-tts] It wasn't installed")


def only_one():
    """Two of them would load the model twice and share the same work."""
    HOME.mkdir(mode=0o700, exist_ok=True)
    lock = open(HOME / "connect.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        sys.exit("[tingvia-tts] Already running on this Mac, perhaps in the background (--uninstall removes that)")
    return lock


def again(url: str) -> str:
    return f"curl -fsSL {url}/tts-worker.sh | sh -s -- --connect {url}" + (" --install" if service_file().exists() else "")


def connect(a, voices: dict, engine_factory):
    def stop(*_):
        print("\n[tingvia-tts] Stopped. Start it again to go on where it left off", flush=True)
        # A sentence may be half done on the GPU thread; there is nothing to save, so don't wait for it
        os._exit(0)

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    url, token = connection(a.connect, a.token)
    lock = only_one()
    c = Connector(url, token, voices, CosyVoiceMLX.name)
    try:
        # Check address and token before loading (or downloading) the model
        info = c.patiently(c.hello)[0]
        name = info["name"]
        if info.get("program") not in (None, hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:16]):
            print(f"[tingvia-tts] Your server has a different version of this program. To get it: {again(url)}", flush=True)
        print(f"[tingvia-tts] Connected to {url} as “{name}”. Loading CosyVoice2 (the first start downloads about 1.3 GB)", flush=True)
        load = lambda: Speaker(engine_factory, voices)
        # In the background, wait with the memory until there is a book
        speaker = None if a.service else c.loading(load)
        print("[tingvia-tts] Ready. Books that you give to this computer in the admin console are read here. Ctrl-C stops", flush=True)
        if not a.service:
            print(f"[tingvia-tts] To run it in the background instead, also after a restart: stop it, then uv run {Path(__file__).resolve()} --install", flush=True)
        c.run(load, speaker)
    except Refused as e:
        print(f"[tingvia-tts] The server refused the connection: {e}", file=sys.stderr, flush=True)
        c.busy(False)
        # launchd must not keep restarting it
        os._exit(0 if a.service else 1)
    finally:
        lock.close()


def saved_key() -> str:
    f = HOME / "key"
    if f.exists() and f.read_text().strip():
        return f.read_text().strip()
    key = secrets.token_urlsafe(18)
    save_private(f, key)
    return key


def lan_address() -> str:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))  # sends nothing, only picks the outgoing interface
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def main():
    p = argparse.ArgumentParser(description="Natural speech for Tingvia Server (CosyVoice2)")
    p.add_argument("--connect", nargs="?", const="", metavar="ADDRESS", help="connect to this Tingvia Server and read the books it hands out (address and token are remembered)")
    p.add_argument("--token", default=os.environ.get("TINGVIA_TTS_TOKEN"), help="with --connect: the token from the admin console")
    p.add_argument("--install", action="store_true", help="with --connect: run in the background from now on, also after logging in")
    p.add_argument("--uninstall", action="store_true", help="undo --install and forget the address and token")
    p.add_argument("--service", action="store_true", help=argparse.SUPPRESS)
    p.add_argument("--host", default="0.0.0.0", help="address to listen on (127.0.0.1: only this computer)")
    p.add_argument("--port", type=int, default=8790)
    p.add_argument("--key", default=os.environ.get("TINGVIA_TTS_KEY"), help="key the server must send (default: generated once and remembered)")
    p.add_argument("--voice", default="clara")
    p.add_argument("--say", metavar="TEXT", help="synthesize one text and exit")
    p.add_argument("out", nargs="?", default="out.wav")
    a = p.parse_args()
    if not (sys.platform == "darwin" and platform.machine() == "arm64"):
        sys.exit("This worker needs a Mac with an Apple chip (M1 or later)")
    if a.uninstall:
        return uninstall_service()
    if a.install and a.connect is None:
        a.connect = ""
    voices = {v["id"]: v for v in json.loads((HERE / "voices" / "voices.json").read_text("utf-8"))}
    if a.voice not in voices:
        sys.exit(f"No such voice: {a.voice}. Available: {', '.join(voices)}")
    if a.install:
        url, token = connection(a.connect, a.token)
        try:
            Connector(url, token, voices, CosyVoiceMLX.name).hello()
        except Refused as e:
            sys.exit(f"[tingvia-tts] The server refused the connection: {e}")
        except OSError as e:
            sys.exit(f"[tingvia-tts] Can't reach {url}: {getattr(e, 'reason', None) or e}")
        return install_service()
    if a.connect is not None:
        return connect(a, voices, lambda: CosyVoiceMLX(voices))
    print("[tingvia-tts] Loading CosyVoice2 (the first start downloads about 1.3 GB)", flush=True)
    speaker = Speaker(lambda: CosyVoiceMLX(voices), voices)
    if a.say:
        t = time.time()
        audio = speaker.say(a.say, a.voice)
        Path(a.out).write_bytes(wav_bytes(audio))
        print(f"{a.out}: {len(audio) / RATE:.1f} s of audio in {time.time() - t:.1f} s")
        return
    key = a.key or saved_key()
    server = ThreadingHTTPServer((a.host, a.port), make_handler(speaker, key))
    host = lan_address() if a.host == "0.0.0.0" else a.host
    print(f"[tingvia-tts] Ready. In Tingvia Server, open Settings → Audiobooks → Advanced, choose Add speech service and enter:\n  Address: http://{host}:{server.server_port}\n  Key:     {key}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
