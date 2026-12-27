<div align="center">

# Tingvia Server

**Turn the audiobooks, courses and shows on your NAS into a private library that picks up right where you left off.**

Self-hosted server · works with the Tingvia app (iPhone / iPad / CarPlay / Apple TV)

<a href="https://apps.apple.com/app/id6826154505"><img src="docs/images/app-store-badge.svg" height="44" alt="Download on the App Store"></a>

[![CI](https://github.com/tingvia/tingvia/actions/workflows/ci.yml/badge.svg)](https://github.com/tingvia/tingvia/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-f0a640)](LICENSE)
[![Protocol: 1.4](https://img.shields.io/badge/protocol-1.4-0b0c0f)](spec/openapi.yaml)
![Status: beta](https://img.shields.io/badge/status-0.13%20beta-9a5a08)

[Quick start](#quick-start) · [Features](#features) · [Deploy](#deploy-to-a-nas) · [FAQ](#faq)

**English** · [简体中文](README.zh-CN.md)

<br>

<img src="docs/images/app-home-dark.jpg" width="250" alt="Home">&nbsp;&nbsp;
<img src="docs/images/app-player-dark.jpg" width="250" alt="Player">&nbsp;&nbsp;
<img src="docs/images/app-series-dark.jpg" width="250" alt="Series">

</div>

---

Somewhere on your NAS there's probably a pile like this: a few dozen audiobooks, video courses you paid for, PDF handouts, bedtime stories for the kids. It's all scattered across folders, and with a general-purpose player you have to hunt for the episode and the minute you stopped at, every single time.

Tingvia Server reads those folders — **without copying or changing a single file** — and organizes them into titles, episodes and series. The Tingvia app remembers where you are in every title, so whether you're on your phone, in the car or in front of the TV, one tap picks up where you stopped.

## Features

### Library: every folder is a title

- **Read-only scanning of the folders you already have.** Each folder is a title, and its files become episodes in natural order (`Chapter 2` comes before `Chapter 10`). Media folders can be mounted read-only; Tingvia never writes anything to them.
- **Rename and move things without losing progress.** Rename files or folders, move them somewhere else, or remove them and put them back within 30 days — your progress, Saved titles and downloads in the app stay intact.
- **Series are detected automatically.** `Author/Series/1. Book One/`, `2. Book Two/` are grouped into one series and sorted by book number; when you finish one book, the next one is up.
- **One episode, several formats.** `Lesson 1.mp4` and `Lesson 1.m4a` with the same name become one episode with shared progress: watch the video at home, switch to audio when you head out. A PDF, EPUB or Word file with the same name is attached as a handout, and subtitles with the same name (`Lesson 1.en.srt`) go with the audio or video.
- **Protection against accidental deletion.** If a drive isn't mounted or a folder can't be read, nothing is changed; if a scan would remove a large number of titles, it waits for you to confirm in the admin console.
- Supported formats: audio `mp3` `m4a` `m4b` `aac` `flac` `wav` `aiff` `caf`, video `mp4` `m4v` `mov`, documents `pdf` `epub` `docx` `txt`, and subtitles `srt` `vtt` `lrc` (Word, text and subtitles need version 1.1 or later of the app). Embedded m4b chapters and embedded cover art are read too.

### Listening: pick up anywhere

Playback happens in the Tingvia app, [available on the App Store](https://apps.apple.com/app/id6826154505) (the app's source isn't in this repository):

- Each title keeps its own place, down to the episode and the second; tap **Continue Listening** on Home to resume.
- CarPlay, Lock Screen controls, Siri and Shortcuts ("Continue listening in Tingvia").
- Offline downloads, playback speed, sleep timer (by minutes or end of episode).
- PDF / EPUB reader that can read aloud with system voices.
- Apple TV channel mode for older relatives: it starts playing the moment it opens, and up/down on the remote changes channels.
- Progress and Saved live only on your own devices (optionally synced between them through iCloud). **The server keeps no listening history.**

### Web player: family members without an iPhone can listen too

The server comes with a web player — just open the server's address in a browser. On an Android phone, a Windows PC or a tablet, enter an invite code to join; there's nothing to install. Each browser shows up in the admin console's device list as something like "Browser · Windows Chrome" and can be removed at any time:

- Browse and search titles, play audio and video directly; switching between a course's video and audio versions continues from the same second, and on wide screens the video and PDF handout sit side by side.
- Chapters, speed, skip forward / back, sleep timer, picture-in-picture; keyboard shortcuts and media keys, plus Android notification controls and system media controls on desktop.
- Read PDF and Markdown in the browser; use "Add to Home Screen" to open it like an app.
- Progress is stored only in that browser and isn't shared with the app; CarPlay, offline downloads, Read Aloud and notes are app-only.

<table>
  <tr>
    <td width="50%"><img src="docs/images/web-home-light.png" alt="Web player: Home"></td>
    <td width="50%"><img src="docs/images/web-player-light.png" alt="Web player: player"></td>
  </tr>
  <tr>
    <td align="center">Web player: Continue listening, Announcements, Featured</td>
    <td align="center">Player: episodes, speed, sleep timer</td>
  </tr>
</table>

### Connecting: the same at home and away

- **Join with an invite code.** Create a QR code in the admin console; family members scan it with the app to join. Each device is managed separately and can be removed at any time.
- **One server, several addresses.** Both the LAN and internet addresses go into the QR code: at home the app uses the LAN address (fast, no mobile data); when you're out it switches to the internet address automatically, after first verifying that it really is your server.
- Reach it from outside however you like: Tailscale, your NAS's built-in remote access (Synology, UGREEN, …), frp, or your own domain behind a reverse proxy.

<table>
  <tr>
    <td width="50%"><img src="docs/images/admin-libraries-light.png" alt="Admin: Libraries"></td>
    <td width="50%"><img src="docs/images/admin-access-light.png" alt="Admin: invite QR code"></td>
  </tr>
  <tr>
    <td align="center">Web admin: Libraries</td>
    <td align="center">Scan to join</td>
  </tr>
</table>

<div align="center">
<img src="docs/images/app-home-light.jpg" width="250" alt="Light: Home">&nbsp;&nbsp;
<img src="docs/images/app-work-dark.jpg" width="250" alt="Title page">&nbsp;&nbsp;
<img src="docs/images/app-player-light.jpg" width="250" alt="Light: player">
<br><sub>Dark and light modes. Titles without cover art get a book cover drawn by the app based on their type.</sub>
</div>

## Quick start

You need a machine with Docker (a NAS, a mini PC or a Raspberry Pi all work; amd64 and arm64 are supported).

```bash
docker run -d --name tingvia --restart unless-stopped \
  -p 8080:8080 \
  -v /path/to/tingvia-data:/data \
  -v /path/to/audiobooks:/media:ro \
  -e TINGVIA_ADMIN_PASSWORD='change-me' \
  ghcr.io/tingvia/tingvia-server:latest
```

Replace `change-me` with a password of your own — if you leave the placeholder, the server ignores it and prints a random password to the log instead.

1. Open `http://<server-ip>:8080/admin/` and sign in with that password. Folders under `/media` are scanned into titles automatically.
2. In **Devices & invites**, create an invite; a QR code appears.
3. Scan it in the Tingvia app to join. Family members scan the same code (an invite can be limited to a number of uses and given an expiry date).

<details>
<summary>With docker compose</summary>

```yaml
services:
  tingvia:
    image: ghcr.io/tingvia/tingvia-server:latest
    container_name: tingvia
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - ./data:/data
      - /volume1/audiobooks:/media/audiobooks:ro
      - /volume1/courses:/media/courses:ro
    environment:
      TINGVIA_ADMIN_PASSWORD: "change-me"
      TINGVIA_LIBRARIES: "/media/audiobooks;/media/courses"
      # Internet address (goes into the QR code) and LAN address
      # TINGVIA_PUBLIC_URL: "https://audio.example.com"
      # TINGVIA_LAN_URL: "http://192.168.1.10:8080"
```

See [`deploy/docker-compose.yml`](deploy/docker-compose.yml) for the full template.
</details>

<details>
<summary>Without Docker: single-file binary</summary>

Download the file for your platform (`linux-x64`, `linux-arm64`, `darwin-arm64`) from [Releases](https://github.com/tingvia/tingvia/releases). The database and admin console are built in, so there's nothing else to install:

```bash
gunzip tingvia-server-*-linux-x64.gz && chmod +x tingvia-server-*-linux-x64
TINGVIA_DATA_DIR=/var/lib/tingvia TINGVIA_LIBRARIES=/volume1/audiobooks ./tingvia-server-*-linux-x64
```

The x64 build doesn't require AVX2, so it runs on Synology models with a J4125 CPU and on QNAP Celeron / Atom models.

On Windows 10 / 11, download `tingvia-server-*-windows-x64-setup.exe` and install it. The Tingvia Server app asks for your audiobook folders and an admin password, then keeps the server running from the tray. The installer isn't signed, so Windows may warn you first. There is also a standalone exe without the app. See the [server README](server/README.md#windows) for details.
</details>

## Organizing your folders

By default, each top-level folder is a title. If you organize by "Author / Title" or "Author / Series / Title", set the library's folder layout to 2 or 3 levels in the admin console:

```
Audiobooks/                        ← library (folder layout: 2 levels, Author/Title)
├── Jane Austen/
│   ├── Pride and Prejudice/       ← a title, author "Jane Austen"
│   │   ├── cover.jpg              ← cover (falls back to the one embedded in the audio)
│   │   ├── 01 Chapter 1.m4a
│   │   └── 02 Chapter 2.m4a
│   └── Emma.m4b                   ← a single file is a title too; embedded m4b chapters show as usual
└── Arthur Conan Doyle/
    └── Sherlock Holmes/           ← numbered subfolders: become a series automatically
        ├── 1. A Study in Scarlet/
        └── 2. The Sign of the Four/

Courses/
└── Ten Lectures on Poetry/
    ├── 01 Introduction.mp4        ← video (main file)
    ├── 01 Introduction.m4a        ← audio with the same name: same episode, shared progress
    └── 01 Introduction.pdf        ← handout with the same name: attachment
```

Folder and file names can be in any language — Chinese titles like `鲁迅/呐喊/` work just as well. The full rules are in [`server/README.md`](server/README.md#media-libraries). If you'd rather not organize folders, you can upload files in the admin console instead.

## Deploy to a NAS

| Platform | How |
|---|---|
| Synology DSM 7 | Native package (SPK) or Container Manager |
| QNAP QTS / QuTS hero | Native package (QPKG) or Container Station |
| Unraid | Community Applications template |
| TrueNAS SCALE | Custom app |
| CasaOS / ZimaOS | Custom install (import compose) |
| Umbrel | Community app store |
| fnOS | Native app (FPK) or Docker |
| UGREEN, ZSpace | Docker |

Step-by-step instructions for each platform are in [`docs/deploy-nas.md`](docs/deploy-nas.md).

**Access from the internet**: iOS requires HTTPS for internet addresses. The easiest option is [Tailscale](https://tailscale.com); you can also use Caddy / Nginx / Synology's reverse proxy with a certificate, or Cloudflare Tunnel. Behind a reverse proxy, set `TINGVIA_TRUST_PROXY=1`. Details in [`server/README.md`](server/README.md#access-from-the-internet).

## FAQ

<details>
<summary><b>Does it cost anything?</b></summary>

The server is free and open source, forever: no feature limits, no accounts, no license keys. The Tingvia app is free to download, and its core features (connecting to a server, resuming playback, Saved, CarPlay, reading) are free. Optional Pro features are sold only in the app and are unrelated to the server.
</details>

<details>
<summary><b>Are my files or listening history uploaded anywhere?</b></summary>

No. The server runs on your own machine, has no telemetry and doesn't connect to any third-party service. The app talks directly to your server, and listening progress is stored only on your devices and in your own iCloud.
</details>

<details>
<summary><b>How is this different from Audiobookshelf, Jellyfin or Plex?</b></summary>

They're all great. Tingvia is narrower and more focused: audiobooks, courses and handouts — content where remembering your place matters. One episode can have video, audio and a handout that share progress; the server just reads your folders as they are, with no required layout or naming scheme; and the app is built specifically for iPhone, CarPlay and Apple TV.
</details>

<details>
<summary><b>Can I use another client, or write my own server?</b></summary>

Yes. The protocol between client and server is public: [`spec/openapi.yaml`](spec/openapi.yaml) (MIT licensed). Any server that implements it can be added to the Tingvia app; the compatibility rules are in its "Compatibility and versioning" section.
</details>

<details>
<summary><b>How much does it take to run?</b></summary>

One process and one SQLite file. With a small library it idles at 40–60 MB of memory and no CPU, and it never transcodes. By default it does one full rescan a day and relies on file watching the rest of the time, so your drives can still spin down.
</details>

<details>
<summary><b>How do I upgrade and back up?</b></summary>

Pull the new image and restart; if the database schema changes, the old database is backed up automatically first. The only thing to back up is the data directory (`/data`) — see [`server/README.md`](server/README.md#upgrades-and-backups).
</details>

## Contributing

- Found a bug or want a feature: [open an issue](https://github.com/tingvia/tingvia/issues)
- Security issues go through the private channel: [SECURITY.md](SECURITY.md)
- Contributing code: [CONTRIBUTING.md](CONTRIBUTING.md) (your first PR will ask you to sign the [CLA](CLA.md))

Issues and PRs are welcome in English or Chinese.

```bash
cd server && bun install
bun run dev      # http://localhost:8080/admin/
bun test         # unit, API, protocol conformance and upgrade tests
```

## License

| Directory | Contents | License |
|---|---|---|
| `server/`, `deploy/`, `scripts/` | Server, packaging templates, scripts | [AGPL-3.0](LICENSE) |
| `spec/` | Client protocol, import rule test cases | [MIT](spec/LICENSE) |

You're free to use, modify and deploy it; if you offer a modified server to others as a network service, you must make its source code available to its users under the same license. The Tingvia app is a separate, closed-source application.

The licenses cover the code only, not the names "Tingvia" and "听途" or the icon: if you publicly distribute a modified version or your own client, please give it a different name. See [TRADEMARK.md](TRADEMARK.md).

The titles shown in the screenshots are public-domain works, and the audio files are silent samples.
