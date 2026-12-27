# Tingvia TTS worker

Natural speech for [Generate audiobooks](../README.md#generate-audiobooks) in Tingvia Server. It runs [CosyVoice2-0.5B](https://github.com/FunAudioLLM/CosyVoice) on your Mac; the server sends it a book one sentence at a time.

**You need** a Mac with an Apple chip (M1 or later), 16 GB of memory recommended, about 2 GB of disk space, and [uv](https://docs.astral.sh/uv/).

## Connect to the server

In the admin console, add a computer and run the command it shows in Terminal on this Mac:

```sh
curl -fsSL http://192.168.1.10:8080/tts-worker.sh | sh -s -- --connect http://192.168.1.10:8080 --token tvc_…
```

It downloads this program from your server into `~/.tingvia-tts/app` and starts it. The first start also downloads the Python packages and the model (about 1.3 GB). When it says Ready, choose this Mac when you generate an audiobook. It fetches the text and sends back the audio, so nothing has to be opened in the firewall, and it works from outside too if your server has an `https://` address.

- The address and token are remembered in `~/.tingvia-tts/connection.json` (readable only by you). From then on `uv run ~/.tingvia-tts/app/tingvia_tts.py --connect` is enough. After updating the server, run the command again to get the matching version; the program tells you when it differs.
- **Interruptions are fine.** When the network drops, the server restarts or the Mac sleeps, it goes on by itself afterwards. Ctrl-C stops it; start it again and the book continues where it was.
- While it is reading a book it keeps the Mac from going to sleep on its own. Closing the lid still does.
- **Run in the background**: `uv run ~/.tingvia-tts/app/tingvia_tts.py --install` starts it now and every time you log in (log: `~/.tingvia-tts/worker.log`). It loads the model when there is a book (up to about 4 GB of memory) and frees the memory 10 minutes after. `--uninstall` instead of `--install` removes it and forgets the address and token.
- If you remove the computer in the admin console, its token stops working and the program ends.

## Let the server connect to the Mac instead

```sh
cd server/tts-worker
uv run tingvia_tts.py
```

It prints an address and a key. In the admin console open Settings → Audiobooks → Advanced → Add speech service, choose Your own Mac and enter both. macOS may ask whether to allow incoming connections; allow them if the server runs on another computer. Use this on your home network only: the connection is plain HTTP.

Keep the Mac awake while a book is being generated: `caffeinate -i uv run tingvia_tts.py`. If the worker stops, the server tries again every few minutes and continues when it is back.

## Speed and options

About 0.7 to 1.1 times the length of the audio on an M4 with 16 GB, so a 10-hour book takes roughly 7 to 11 hours.

| Option | |
|---|---|
| `--connect [ADDRESS]` `--token …` / `TINGVIA_TTS_TOKEN` | Connect to the server |
| `--install` / `--uninstall` | Run in the background, or stop doing so |
| `--port 8790` | Port to listen on |
| `--host 127.0.0.1` | Accept connections from this Mac only (when the server runs here too) |
| `--key …` / `TINGVIA_TTS_KEY` | Use your own key instead of the generated one, which is kept in `~/.tingvia-tts/key` |
| `--say "Hello" --voice claire out.wav` | Synthesize one text to a file and exit |

## Voices

The 18 voices in `voices/` are synthetic: they were designed from text descriptions with Qwen3-TTS VoiceDesign, not recorded from or modeled on a real person.

CosyVoice2 and Qwen3-TTS are licensed under Apache-2.0. The worker itself has the same license as the server.
