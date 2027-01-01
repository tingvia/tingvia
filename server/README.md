# Tingvia Server

**English** · [简体中文](README.zh-CN.md)

The Tingvia content server. It hosts your titles and files and serves them to the Tingvia app.

## Quick start

```bash
# Docker
docker build -t tingvia-server .
docker run -d --name tingvia -p 8080:8080 -v ./data:/data -v /your/media/folder:/media:ro \
  -e TINGVIA_ADMIN_PASSWORD='change-me' \
  -e TINGVIA_PUBLIC_URL='https://audio.example.com' \
  tingvia-server

# Or run locally (requires Bun ≥ 1.4)
bun install
bun run dev        # builds the admin console first, then starts; rebuilds automatically when admin sources change
```

The admin console source lives in `admin/` and the web player in `web/` (both React + Tailwind; the web player reuses the admin console's theme, components and i18n). `bun run build:admin` builds both into `admin/dist` and `web/dist`, and the server serves the pages from there. Build once before running `bun src/index.ts` directly.

Open `http://localhost:8080/admin/` for the admin console. `http://localhost:8080/` is the web player: family members can enter an invite code in a browser on a computer or Android phone and start listening (progress is stored only in the browser and isn't shared with the app). If `TINGVIA_ADMIN_PASSWORD` isn't set, the first start prints a random initial password to the log.

## Single-file binary

If you don't want to install Bun or Docker (for example, for a native NAS package), you can use a single compiled executable. It includes SQLite, the admin console, the database migrations and the metadata reader:

```bash
scripts/build-server.sh                 # outputs to server/dist/: linux-x64 (baseline, no AVX2 required), linux-arm64, darwin-arm64
TINGVIA_DATA_DIR=/var/lib/tingvia TINGVIA_LIBRARIES=/volume1/Audiobooks ./tingvia-server-0.13.3-linux-x64
```

- Each binary is about 90 MB (Linux) / 60 MB (macOS), roughly a third of that when gzipped. The Linux builds run on any system with glibc 2.17 or later.
- 32-bit ARM / x86 isn't supported (Bun has no such targets).
- ffprobe isn't bundled. It's used if available (`PATH` or `TINGVIA_FFPROBE`); without it, duration, chapters and embedded covers are still read.
- Tests: `scripts/binary-smoke.sh` (runs the darwin build locally) and `scripts/binary-docker-smoke.sh` (runs the linux-arm64 build as non-root in a debian:10 container with the media folder mounted `:ro`, checking scan, watch and read-only behavior).

### Windows

Two downloads on [Releases](https://github.com/tingvia/tingvia/releases), both for 64-bit Windows 10 / 11 and both unsigned:

| File | For |
|---|---|
| `tingvia-server-<version>-windows-x64-setup.exe` (about 40 MB) | Most people. Installs the Tingvia Server app: a small window and a tray icon, no command window |
| `tingvia-server-<version>-windows-x64.exe` (about 90 MB) | Running the server from a command window or a script, with environment variables |

**The app** (source in [`deploy/windows`](../deploy/windows))

- Windows may say "Windows protected your PC" because the installer isn't signed. Click "More info → Run anyway". It installs for the current user and doesn't need administrator rights.
- The first time, pick the folders with your audiobooks (or skip this) and set the admin password. Windows then asks once to allow changes: this adds a firewall rule so phones and TVs on the local subnet can connect. If you choose "No", the server still runs. Windows may then show its own firewall prompt, where allowing access also works, and the window keeps an "Allow" button.
- The window shows whether the server is running and the address for other devices, and opens the admin console and the invite page. Closing it leaves the server running with a tray icon; "Stop Server and Quit" in the tray menu stops it. "Start with Windows" is on by default during setup; you can turn it off there or later in the window.
- While someone is listening or an audiobook is being made, the computer won't go to sleep by itself (except on battery). After listening stops, it stays awake for the length of the last chapter, between 10 minutes and an hour. Then it sleeps as set in Windows, and phones can't connect. To listen at any time, set sleep to "Never" while plugged in, under Settings → System → Power.
- Used the standalone exe before? Choose "I've used it before, keep my data" and point to its `data` folder. The data is used where it is, so don't move or delete that folder. Close the old window first.
- Data, settings and logs are in `%LOCALAPPDATA%\Tingvia Server Data`. Installing a newer version over the old one keeps them, and so does uninstalling (even with "Also clear the window's cache" checked). To remove everything, delete that folder yourself. The firewall rule "Tingvia Server" also stays after uninstalling; remove it in Windows Defender Firewall if you like.
- Port in use? The window offers a free one. The port, a new admin password, the data folder and the logs are under "More".
- The window uses Microsoft Edge WebView2, which comes with Windows 11 and most Windows 10 computers. If it's missing, the installer downloads it from Microsoft (this needs an internet connection).

**The standalone exe** (or build it with `scripts/build-server.sh windows-x64`)

- Double-click it. The command window that opens is the server; once it starts, it opens the admin console in your browser. The admin password for the first start is printed in this window. Closing the window stops the server.
- Data (database, uploaded files) goes in a `data` folder next to the exe; back up that folder. If `TINGVIA_DATA_DIR` is set, that takes precedence.
- If the port is in use, the window stays open showing the error; set the `PORT` environment variable to use another port. To stop it opening the browser, set `TINGVIA_OPEN_BROWSER=0`.
- On first run it asks for administrator permission once (UAC) to add the same firewall rule. If you click "No", allow access when Windows asks instead. The window lists the addresses other devices can use.
- An exe cross-compiled on Mac / Linux uses the default icon and has no version info (Bun can only set those when compiling on Windows).

With both, the folder picker for libraries in the admin console starts from the drives under "This PC", or you can type a path like `D:\Audiobooks`. Invites created in the admin console on this computer use its local network address.

For NAS deployment (Synology / QNAP packages, Unraid, TrueNAS, CasaOS, Umbrel, fnOS), see [`docs/deploy-nas.md`](../docs/deploy-nas.md).

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | Listening port (`TINGVIA_PORT` also works) |
| `TINGVIA_DATA_DIR` | `./data` (Windows exe: `data` next to the exe) | Directory for the database and uploaded files |
| `TINGVIA_DB_PATH` | `<data dir>/tingvia.db` | Use when the database file lives somewhere else |
| `TINGVIA_ADMIN_PASSWORD` | randomly generated | Only applies on the **first start**; change it in the admin console afterwards. If it's still a placeholder from the examples (such as "change-me" or "换成你的密码"), it's ignored and a random password is used instead |
| `TINGVIA_RESET_ADMIN_PASSWORD` | off | For a forgotten password: set it to `1` and start the server. The admin password is reset to `TINGVIA_ADMIN_PASSWORD` (or, if that isn't set, a random one printed to the log), and all admin sessions are signed out. Remove it once you can sign in. If changing environment variables is inconvenient, write the new password to a `reset-admin-password` file in the data directory instead (password only; a trailing newline is stripped). The server resets the password within 15 seconds and deletes the file, no restart needed. If you think someone else got into the admin console, also see "After resetting the password" under "Security" |
| `TINGVIA_PUBLIC_URL` | origin of the request | Public address put in invite QR codes; when set, it can't be changed in the admin console |
| `TINGVIA_SERVER_NAME` | `Tingvia` | Server name, **first start only** |
| `TINGVIA_LIBRARIES` | none (Docker: folders mounted at `/media` are added on first start) | Usually you add libraries in the admin console instead. Ones listed here can't be deleted there. Library folders, separated by semicolons (e.g. `/media/audiobooks;/media/courses`). Scanned read-only; see below |
| `TINGVIA_LAN_URL` | none | Local network addresses, separated by semicolons (e.g. `http://192.168.1.10:8080;http://nas.local:8080`); when set, they can't be changed in the admin console. See "One server, several addresses" |
| `TINGVIA_SCAN_INTERVAL` | `1440` | Interval in minutes for the scheduled full reconciliation of libraries; `0` turns it off. Walking the folders wakes sleeping drives, so the default is once a day. The maximum is about 24 days (35791 minutes); larger values are treated as 24 days |
| `TINGVIA_WATCH` | on | `0` turns off file system watching for libraries (watching is of no use on network mounts that don't deliver events) |
| `TINGVIA_WATCH_DEBOUNCE_MS` | `10000` | How long to wait after a file change before scanning |
| `PUID` / `PGID` | automatic | Docker only: the user and group the server runs as. By default the owner of the data or media folder, otherwise `1000:1000`. See "Which user it runs as" in [`docs/deploy-nas.md`](../docs/deploy-nas.md) |
| `TINGVIA_TRUST_PROXY` | automatic | Usually not needed: a reverse proxy on the same machine or local network is recognized automatically. Set it to `1` only if the proxy connects from a public or Tailscale (`100.x`) address, **and only if nobody can bypass the proxy**, or anyone can spoof their IP. See "Access from the internet" |
| `TINGVIA_NAS_DESKTOP_PORTS` | `5666,5667` | fnOS native app only: the ports of the fnOS desktop, which may embed the admin console (for its folder picker). Set this if you changed the fnOS desktop ports (the fnOS package sets it through "fnOS desktop port" in App settings instead) |
| `TINGVIA_FFPROBE` | `ffprobe` on `PATH` | Optional. Fills in duration / chapters when the built-in metadata reader (music-metadata) can't |
| `TINGVIA_FFMPEG` | `ffmpeg` on `PATH` | Grabs a video frame when a library item has no cover. Also used to generate audiobooks. Included in the Docker image; for other setups, the server downloads one when it generates the first audiobook |
| `TINGVIA_OPEN_BROWSER` | on | Windows exe only: `0` stops it opening the admin console after starting |
| `TINGVIA_FIREWALL` | on | Windows exe only: `0` stops it adding the firewall rule on first run |

## Media libraries

Turn folders already on your NAS into titles, without uploading them one by one.

- **The same rules as importing files to On This Device in the app** (sharing the test cases in [`spec/import-rules`](../spec/import-rules)): each top-level folder in a library is a title, and the files in it become episodes in natural sort order (`Chapter 2` before `Chapter 10`). Audio and video files with the same name (ignoring the extension) are merged into one episode (video as the main file, audio as a variant, with shared progress). A PDF, EPUB, Markdown or Word (`.docx`) file with the same name is an attachment; without a match it becomes its own episode. Text files and subtitles (`.srt`, `.vtt`, `.lrc`, optionally with a language code like `01.zh.srt`) are attached when the name matches and otherwise ignored; in titles without any audio or video, each `.txt` is an episode. `cover.jpg` / `folder.jpg` in the title's root folder is the cover; otherwise the embedded cover is used. Each single file directly in the library root is a one-episode title. Hidden files and Synology / QNAP system folders (`@eaDir`, `#recycle`, `#snapshot`, `@Recycle` …) are ignored.
- **Folder layout**: 1 level by default. For an `Author/Title/` structure, use 2 levels; the parent folder name is used as the author when the files have no embedded author (you can change this on the Libraries page). 3 levels is `Author/Series/Title/`. At any level, a title folder whose subfolders all carry a book number and name (`1. The Three-Body Problem/`, `2. The Dark Forest/`) is automatically split into a series, one title per book.
- **Renaming and moving keep your progress**: if you rename files or folders, move them to another library, or take them away and put them back within 30 days, the title / episode / file IDs stay the same, so progress, Saved and downloads in the app carry on. Progress also follows the file when you insert an episode and renumber the rest, or swap two file names.
- **Read-only**: nothing is ever written to the media folders. The cover cache (embedded covers and auto-extracted video frames) is in `$TINGVIA_DATA_DIR/cache`; if you delete it, it's rebuilt on the next scan. For Docker, mounting media folders with `:ro` is recommended.
- **Protection against accidental deletion**: if a folder is missing, unreadable or suddenly empty (drive not mounted, permissions changed), it's marked "Offline" and nothing is changed. If a scan would remove more than 20% of a library's files and more than 50 files, it holds off until an admin confirms in the admin console.
- **Works alongside uploads**: you can edit a library title's name, author, description and so on in the admin console (edited fields aren't overwritten by scans), and you can hide it. Episodes and files are determined by the folders and can't be added or removed in the admin console.
- **When scans happen**: once at startup; after file changes are detected (batched for 10 seconds, or up to 5 minutes while files keep changing); a full rescan once a day; and when you click "Scan now" on the Libraries page. Watching isn't available on network mounts (SMB / NFS) or when the inotify watch limit is reached; the admin console then shows "Scheduled scans only".
- **Libraries page in the admin console**: add folders (with a folder picker), name, folder layout, enable / disable, scan status and progress, confirm deletions, re-read metadata, delete a library (ones from environment variables can't be deleted), and restore hidden titles.

## Featured and announcements

The Featured and Announcements pages in the admin console edit what appears on the app's Home (only once the app has joined this server; WebDAV and on-device sources don't have this):

- **Featured**: pick a title, add a blurb (optional, up to 60 characters) and optional start / end times, and order them with ↑↓. They show in the featured carousel at the top of Home in the app. A title that's deleted or hidden stops showing automatically.
- **Announcements**: a heading, body (optional, up to 500 characters), an optional link to a title in your library (the app shows "Listen") and start / end times. You can withdraw and republish them. They show at the very top of Home in the app. Once a device has seen and dismissed one, it doesn't appear again on that device (not even if the content changes). When several are active, the app shows the newest one first.

The app fetches all of it on each sync via `GET /api/v1/home` (protocol 1.1, see `spec/openapi.yaml`).

## Generate audiobooks

Turn an EPUB into an audiobook with a natural AI voice. It's free and part of the server, and it runs in the background: a long book can take many hours on a NAS, and meanwhile the app reads aloud with the phone's own voice. Each chapter becomes an episode with its own m4a, ready to play as soon as it's done. The files are stored in the server's data folder; the media folder stays read-only.

1. **Choose what converts it**:
   - **This server** (nothing to set up): the server speaks by itself, using Kokoro on the CPU. The first time, it downloads the voice model (about 400 MB). It needs about 1 GB of free memory (2 GB in total) and runs at the lowest priority. Expect roughly 1.5 times the length of the audio on an Intel N100, so a 10-hour book takes about 15 hours; faster computers take less.
   - **Your own Mac** (best quality): choose Add a computer on the Audiobooks page of the admin console, then run the command it shows on a Mac with an Apple chip (more in [`tts-worker/`](tts-worker/README.md)). It uses CosyVoice2, which sounds natural in Chinese and English, and the text never leaves your network. The server itself can run anywhere, such as on your NAS. The Mac connects to the server, and carries on by itself after network trouble or sleep.
   - **The computer your AI agent runs on**: an agent that may convert books can take one and make the audio with any speech program on its computer.
   - **OpenAI-compatible API** (`POST {address}/audio/speech`; add it under Settings → Audiobooks → Advanced → Add speech service): OpenAI, or something you host yourself such as Kokoro-FastAPI. The text is sent to that address, and any cost is between you and the provider.
2. **Generate**: open a title, choose Turn into an audiobook, pick a voice and listen to the beginning first.
3. **Follow progress** on the Audiobooks page. You can pause, resume and cancel; each of them converts one book at a time, different ones work side by side, and a restart picks up where it stopped. While a computer is offline the job waits for it and continues by itself. If a sentence keeps failing, the job stops with the reason, and Resume continues from there.

- **Listening**: every client plays the chapters like any other episodes, older versions of the app too. In the protocol, the title's `contents` lists the ebook's chapters with their state, `conversion` has the progress, and each audio asset has a `timelineUrl` with the times of every sentence (see `spec/openapi.yaml`, 1.4).
- Only the title's ebook can be turned into an audiobook, and only if the title has no audio or video of its own. Cover, copyright page and table of contents are skipped.
- There is one generated audiobook at a time. Generating again keeps the old one until the new one is complete, then replaces it; your place is kept. If the EPUB disappears from the media folder, its audiobook goes with it, and comes back if the file returns within 30 days.
- The audio is labeled as AI-generated in the file's metadata, in the admin console and in the web player.
- ffmpeg is required. The Docker image includes it; for other setups the server downloads a static build the first time (about 30 MB) unless one is on `PATH` or set in `TINGVIA_FFMPEG`.
- "This server" works on Linux (x64, arm64), macOS and Windows x64. On Linux it needs glibc; the Docker image brings its own copy. On Alpine without Docker, use a computer or a speech service instead.
- What "This server" downloads is third-party software under its own license: Kokoro-82M v1.1-zh and sherpa-onnx (Apache-2.0), espeak-ng pronunciation data and the ffmpeg static build (GPL-3.0). They are fetched from their original sites or a mirror and checked against fixed checksums; none of them is included in the packages (the Docker image does include Alpine's ffmpeg).
- Only generate audio from books you have the right to use this way.

## Follow along with your own recordings

If a title has its own audio or video and an EPUB ebook (its own, or paired with it), the server can listen to the recordings and work out where each sentence of the book is read. The text then follows the playback, sentence by sentence, as it does with generated audiobooks.

- Open the title in the admin console and start it there, or ask an agent that may convert books. Nothing starts by itself. It runs in the background at the lowest priority and shares a queue with "This server" above: a 10-hour book takes a bit over an hour on an Intel N100. You can pause it, and a restart continues where it stopped.
- Files, chapters and order don't have to line up: one file can hold several chapters, a chapter can span files. Introductions, ads and passages that differ from the book stay blank. Sentences the server isn't sure about are left out, and a recording that doesn't match the book isn't used at all.
- Once a title is done it stays up to date: when recordings are added or replaced, or the ebook changes, only the affected files are redone.
- Your files aren't changed, and neither audio nor text leaves the server. Results are stored in the data folder and can be deleted in the admin console.
- Only books in Chinese and English for now. It needs at least 2 GB of memory in total (up to about 1.3 GB is used while it runs) and works on the same systems as "This server" above.
- The first time, it downloads third-party models, checked against fixed checksums and not included in the packages: for Chinese, [Zipformer CTC](https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-ctc-zh-int8-2025-07-03) (Apache-2.0, about 370 MB); for English, [Parakeet TDT-CTC 110M](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m) by NVIDIA and Suno.ai, licensed under [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) (converted to ONNX and quantized to 8 bits, about 130 MB); and [Silero VAD](https://github.com/snakers4/silero-vad) (MIT). They run on sherpa-onnx (Apache-2.0). The built-in pronunciation table is derived from [pinyin-data](https://github.com/mozillazg/pinyin-data) and [pypinyin](https://github.com/mozillazg/python-pinyin) (MIT) and [OpenCC](https://github.com/BYVoid/OpenCC) (Apache-2.0).

## Let an AI agent help

If you use an AI agent such as Claude Code, Codex or Claude Desktop, you can connect it to your library and ask for things like:

- "Fix the messy titles, and put each set of books into a series in the right order."
- "Which audiobooks also have an ebook as a separate title? Pair them."
- "Find covers for the books that don't have one."
- "Turn this ebook into an audiobook."

**What it can do** is up to you. You choose when you connect it:

| Permission | What it allows |
|---|---|
| View the library (always on) | See titles, authors, descriptions, and the names of folders and files |
| Organize | Change titles, authors, narrators, descriptions, tags, series and covers; pair an ebook with its audiobook; choose which document is the ebook and which episode a handout belongs to |
| Make audiobooks | Queue ebooks for this server or your own computers, or make the audio on its own computer, which receives the book's text for that. At most 5 books at a time, and never with a paid voice API. It can also start "Follow along" (above) |

**What it can't do**: delete anything, change your files, or see your devices, your invites or who is listening to what.

**Undo**: every edit is listed under Agents → Change history in the admin console, grouped by task. You can undo a whole group for 90 days. Anything you or another task changed after that is kept, and the page says so.

**Connect**

1. In the admin console, open Agents, choose the permissions and the agent you use.
2. Copy the generated command or configuration and paste it where the page says. It contains a key that is shown only once. If you lose it, disconnect the agent and connect it again.
3. Ask the agent to look at your library. The page shows when it has connected.

Other agents work too if they support MCP over HTTP: use the server's address followed by `/mcp`, with the header `Authorization: Bearer <key>`.

**Keep the key safe.** Anyone who has it can read your whole library list and use the permissions you gave it. Over plain `http://` the key isn't encrypted, so use that only on a network you trust, and use HTTPS from anywhere else. To cut an agent off, click Disconnect on the Agents page; its key stops working right away. Titles and descriptions come from your files, and an agent reads them, so look through the change history after a big cleanup.

## Access modes

Switch in Settings in the admin console:

- **Invite only** (default): invite codes can be used multiple times, with an optional usage limit and expiry. Scanning the code joins right away, without approving each device.
- **Private**: each invite code can be used only once.
- **Public**: no invite needed; anyone who knows the address can browse and play (read-only). The admin API always requires signing in.

Joined devices can be removed in the admin console at any time; their tokens stop working immediately.

## One server, several addresses

In Settings in the admin console, fill in the public address (internet) and local network addresses (you can click the suggested network interface addresses or `hostname.local`). Invite QR codes include all addresses, and `/api/v1/server/info` returns them too. At home the app automatically uses the local address (fast, no mobile data); away from home it switches to the public address, and switches back when you return. Before switching, it verifies that the other address really is this server (without sending the token). For the protocol, see "Multiple addresses" in `spec/openapi.yaml`.

With Docker, the server can't see the host's network interfaces. It suggests only the local address you're using to open the admin console, so open it at `http://<NAS local IP>:8080/admin/`.

## Access from the internet

iOS requires HTTPS (except for local network addresses). Options:

- **Tailscale**: the easiest for your own devices, with no public IP and no exposed ports. Install it on your phone and the server, sign in with the same account, and run `tailscale serve --bg 8080` on the server (with `sudo` on Linux and NAS; the first time it gives you a link to approve HTTPS). Then set the `https://<machine>.<tailnet>.ts.net` address it shows as the public address in Settings. Don't use `http://100.x.x.x:8080` directly: the iPhone app can't connect to internet addresses over plain http. Once HTTPS is on, the machine name appears in public certificate logs. Tailscale isn't in the App Store in mainland China; there you need an Apple Account from another region.
- **Caddy reverse proxy**: `audio.example.com { reverse_proxy localhost:8080 }`, with certificates obtained automatically.
- **Cloudflare Tunnel**: works without a public IP. Note that large uploads are subject to Cloudflare's per-request size limit.

With any of these, enter the https address as the public address in Settings. There is nothing else to set. When a request comes from the same machine or local network and carries `X-Forwarded-For`, the server treats it as coming through a reverse proxy: rate limits count each visitor by the last hop, and the session cookie is marked `Secure` when `X-Forwarded-Proto` is `https`. These headers can be forged from inside the network, so such requests never count as local, and they also share a global cap. If the proxy connects from a public or Tailscale (`100.x`) address, such as Caddy on a cloud server forwarding to your home, set `TINGVIA_TRUST_PROXY=1` and make sure the server can only be reached through the proxy.

If you skip the reverse proxy and map the Docker port straight to the internet, be careful too: Docker's IPv4 port mapping usually keeps the real source address, but requests forwarded through IPv6, rootless Docker or Docker Desktop appear to come from the Docker gateway (something like `172.17.0.1`), so requests from the internet look local and share one rate limit. In that case, use host networking, or put a reverse proxy in front.

Without signing in, `/api/v1/server/info` returns only the public address. Local addresses are returned only with a valid token or when the request already comes from the local network.

Admin sign-in is limited to 10 attempts per IP per 15 minutes. Sign-in requests from the internet or through a reverse proxy also share a global cap across all IPs (100 per 15 minutes). If the internet quota is used up, you can still sign in from the local network.

## Upgrades and backups

- Upgrading: swap in the new image / binary and restart; database migrations run automatically at startup. When there's a new migration, the old database is first backed up in full as `tingvia.db.before-<migration name>` (in the same folder as the database; an existing backup with different content is kept, and the new one gets a timestamp added to its name). If an upgrade goes wrong, stop the server, go back to the old version and replace `tingvia.db` with that file.
- Backups: the only thing to back up is the data directory (`TINGVIA_DATA_DIR`). Files for library titles stay in your own media folders, which Tingvia never changes; uploaded files are under `media/` in the data directory. To back up the database while the server is running, use `sqlite3 tingvia.db ".backup backup.db"` rather than copying a file that's being written.
- Progress and Saved live only in the app (they can sync via iCloud); the server doesn't store them, so reinstalling the server doesn't lose progress. As long as the media folders stay the same, the scanned title IDs stay the same too.

## Security

To report a vulnerability, see [`SECURITY.md`](../SECURITY.md) at the repository root. Protections already in place: tokens are stored only as hashes; the admin password uses argon2; sign-in and join are rate limited (429 with `Retry-After`); JSON request bodies are limited to 256 KB; files and covers must still be inside a library or the data directory after resolving symlinks; the admin console sends a CSP and can't be embedded by other sites (the fnOS native app sets `TINGVIA_NAS=fnos`, which allows embedding only by the fnOS desktop ports on the same hostname, see `TINGVIA_NAS_DESKTOP_PORTS`); write operations require the `X-Tingvia-Admin` header together with a `SameSite=Strict` cookie to prevent CSRF.

**After resetting the password**: a new password signs out the admin console everywhere, but devices, AI agents and computers that were already connected keep working. If you think someone else got into the admin console, also disconnect the agents (Agents page), the computers that make audiobooks (Audiobooks page) and the devices (Devices & invites page) you don't recognize, and revoke invites you didn't create. If in doubt, disconnect all of them and connect your own again.

## Development

```bash
bun test            # unit, API, protocol conformance (test/protocol.test.ts checks real responses against spec/openapi.yaml), and upgrade tests
bun run typecheck
bun run db:generate # generate a migration after changing src/db/schema.ts
```

The client protocol is in [`../spec/openapi.yaml`](../spec/openapi.yaml). The admin API (`/admin/api/*`) is only for the bundled admin console and isn't part of the public protocol: it uses cookie session auth, and write operations need the `X-Tingvia-Admin: 1` request header. To upload a file, use `PUT /admin/api/episodes/{id}/assets?fileName=...` with the raw file bytes as the request body; it's streamed to disk.

API errors look like `{ "error": { "code", "message" } }`: `code` never changes and is meant for programs; `message` follows the `Accept-Language` request header, Chinese if it starts with `zh`, English otherwise (including when it's missing). Library status messages and watch errors work the same way. Strings live in `src/i18n.ts` (the Chinese source text is the key and the English text is the value, with `{name}` interpolation; keys and parameters are type-checked). Any new user-facing text needs both languages, using the terms already established in `admin/src/i18n/en.ts` (作品 → title, 集 → episode, 媒体库 → library). Logs and comments don't need translating.
