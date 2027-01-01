# Changelog

**English** · [简体中文](CHANGELOG.zh-CN.md)

Versions follow [Semantic Versioning](https://semver.org/). Before 1.0.0, a minor version bump (0.x) may include changes that need your attention; they are called out here.
The client protocol has its own version (`protocolVersion`, see "Compatibility and versioning" in `spec/openapi.yaml`), independent of the server version.

## 0.13.3 (beta update)

**Changes**
- NAS packages and templates (Synology, fnOS, QNAP, Unraid, CasaOS): the icon now has rounded corners and a transparent background instead of being a black square.

## 0.13.2 (beta update)

**Changes**
- Reverse proxies and tunnels (Caddy, Nginx, Synology, Cloudflare Tunnel, Tailscale Serve) on the same machine or local network are recognized automatically, so `TINGVIA_TRUST_PROXY` no longer has to be set: sign-in and join limits count each visitor separately, and session cookies are marked `Secure` over https. Just enter the https address as the public address in Settings. Existing settings keep working; only a proxy that connects from a public or Tailscale address still needs the variable.
- Docker: several folders mounted under `/media` (such as `/media/audiobooks` and `/media/courses`) each become a library on first start, without `TINGVIA_LIBRARIES`. The default `/media` library can now be changed or deleted in the admin console, also on existing installations.
- Settings suggests the local address you're using to open the admin console, ready to add with one click. With Docker it no longer suggests addresses inside the container, which phones can't reach.

## 0.13.1 (beta update)

**Windows app**
- While someone is listening or an audiobook is being made, the computer no longer goes to sleep by itself (except on battery). A phone may buffer a whole chapter within minutes, so after the last audio is sent the computer stays awake for the length of that chapter: at least 10 minutes, at most an hour.
- Upgrading keeps "Start with Windows" and the desktop shortcut. The installer now installs over the old version by default and says that your library, progress and settings are kept.
- Setup offers "Start with Windows", on by default. Existing setups aren't changed.
- If the data folder is on a drive that isn't ready, the server starts by itself once the drive is back.
- If another account on the computer already runs Tingvia Server, you can switch to a free port. An older server that is still open is noticed before its data is touched.
- Folders that can't be used are pointed out while you pick them, and the "Other devices may not connect" notice goes away once Windows allows the connection.
- The window fits small or highly scaled screens, settings survive a power cut, and you get a reminder if your data is in Downloads, on the desktop or in a temporary folder.
- The admin sign-in page tells you which password to use and where to reset it.

**Fixes**
- The admin sign-in page explains that resetting the password doesn't disconnect devices, AI agents or computers.
- Logs no longer say that a folder was "granted by the NAS" on computers that aren't one.
- A folder of handouts that also contains one EPUB, such as a reference book, is no longer treated as that book with attachments: each document is an episode again. The EPUB is still the title's ebook when it has the same name as the folder, or when there are at most 3 other documents and they aren't a numbered set (Lesson 1, Lesson 2, Lesson 3). Existing folders of this kind change back at the next scan, and uploaded titles the next time they are edited. Progress isn't affected, titles whose documents you arranged yourself stay as they are, and an EPUB already turned into an audiobook remains the ebook.
- Undoing an agent's changes now rescans the libraries involved right away. If a folder had been renamed in the meantime, its title went back to the old folder name and the cover could go missing until the next scheduled scan.
- When an agent renames an uploaded title, or the rename is undone, the ebook is chosen again to match the title, as it already was when renaming in the admin console.
- Pairing an ebook with an audiobook no longer checks every existing pair, so pairing hundreds of titles in a row stays fast.
- Generating an audiobook again keeps your place in every chapter, even when the ebook was replaced by an edition with an extra chapter or the chapters are now split differently. Before, places could end up on the wrong chapter.
- Audiobook jobs recover from more trouble: a sentence file cut short by a power failure is made again, unusable audio from a speech service is asked for again, and a full disk stops the job with a message instead of leaving a chapter whose sound breaks off. Damaged audio sent by a computer no longer leaves the job waiting forever.
- If the database can't be written for a while, audiobook and follow-along jobs try again after half a minute instead of filling the log, and carry on by themselves.
- Clicking “Start” twice, or an agent starting the same book at the same moment, no longer queues it twice.
- Pausing or cancelling takes effect at once, also while a failed sentence is waiting to be tried again. Pausing during the voice model download and resuming right away no longer fails.
- A Mac that is still downloading or loading its voice model no longer shows as offline.
- Protected (encrypted) EPUBs are refused with a clear message, in the web reader too, instead of being read or shown as gibberish. Books that only protect their fonts still work.
- Ebooks that don't look like Chinese or English can still be converted, but the admin console and agents now say that they may not be read correctly.
- Following along no longer needs hundreds of megabytes of memory for some books that contain the same text twice.
- In a container with a memory limit, the built-in voice and follow along go by that limit instead of the memory of the whole machine.
- Working files of unfinished audiobooks are deleted 30 days after the ebook is gone.
- Admin console: “Add a computer” scrolls to the form and puts the cursor in the name field. In Settings, “Read aloud” is now “Audiobooks”: adding a computer comes first, and entering an address and key by hand is under Advanced. Voice sources are now called speech services; the ones you added are unchanged.
- Admin console: cancelled conversions are no longer listed. For a book that can't be converted, the page says whether it is encrypted, has no text or can't be opened, instead of offering voices; network errors can be retried.
- Web player: continuing a video from Home opens the player instead of playing only the sound. When the next chapter isn't ready yet, the player opens and says so.
- Web player: after a reload, restoring the last book no longer replaces the one you just started. Space no longer starts another book while you're reading. Listening in another tab no longer pulls your page away.
- Web reader: notes kept in a separate file open, with a button back to where you were, and dead links say so.
- Web reader: when the next chapter can't be loaded, the message is on screen and “Try again” goes to that chapter.
- Web reader: your place is saved even if you leave right after scrolling, and the browser is asked to keep saved progress.
- Web reader: clicking a sentence jumps there only while the book is playing; it no longer starts the sound by itself.
- Web reader: for books with your own recordings, the “Back to” button shows the chapter title. The table of contents works with the keyboard.

- Sentences sound more natural in English audiobooks. A sentence is now cut only when it is really long (about 300 letters instead of 120), after a comma or dash rather than in the middle of a phrase, and names like “Mr. Hall”, “J. Smith” or “No. 5” no longer cause a pause. In books we tried, 1.7% of English sentences are still cut, down from 29%. Audiobooks you already have keep working; generate them again to get the new reading. Books being generated during the update finish the way they started.
- After the update, titles with follow along are matched to their ebooks again by themselves. The recordings are not listened to again, so this takes seconds per title, not hours.

**Documentation**
- The server README explains how to connect an AI agent, what each permission allows, and how to undo its changes.
- Resetting the admin password doesn't disconnect devices, agents or computers. The README, the NAS guide and the security policy now say what else to do if you think someone got into the admin console.
- `spec/openapi.yaml`: episodes and assets can move to another title and keep their ids, for example when an ebook is paired or unpaired. The protocol is unchanged.

## 0.13.0 (beta update)

**Features**
- Windows app: `tingvia-server-<version>-windows-x64-setup.exe` installs Tingvia Server like any other program, with no command window. Pick your folders and set the admin password the first time; after that a small window shows the address for your phone and opens the admin console, and closing it leaves the server running in the tray. It can start with Windows, offers another port when one is taken, and can carry on with the `data` folder of the standalone exe. The installer isn't signed yet. The standalone exe is still available and works as before.
- Settings in the admin console now explains how to listen away from home, step by step: Tailscale for your own devices, or your own domain for the family. Invites say so when they only work on your home network, and an internet address over plain http gets a warning, because the iPhone app can't connect to it.

## 0.12.0 (beta update)

Protocol is now 1.4: titles gained `contents`, `conversion` and `itemCount`, episodes `role` and `text`, assets `scope`, `isBook`, `timelineUrl`, `aiGenerated` and `voice`, plus `/assets/{id}/timeline`. A title's own recordings can have a `timelineUrl` too, and `contents[].recorded` says where each chapter is in them. Only additions; older apps see generated chapters as ordinary episodes.

**Features**
- A title is now its contents, an ebook and attachments. Documents that belong to the whole title (the ebook, a glossary) no longer count as episodes; handouts named like an episode stay with it. Existing titles are sorted out on the first start and scan, without touching any files or progress. You can change where a document belongs, and later scans keep it.
- Turn a title's EPUB into an audiobook with a natural AI voice, free. Each chapter becomes an episode and can be played as soon as it is ready. Choose a voice in the admin console, listen to a preview, and follow, pause or resume the job; it continues after a restart. Generating again with another voice replaces the old one only when the new one is complete, and keeps your place. The audio is labeled as AI-generated.
- Built-in voice: the server can generate audiobooks by itself, with nothing else to set up (Kokoro on the CPU, 17 voices). The voice model (about 400 MB) and, where missing, ffmpeg are downloaded on first use, from a mirror if the original site is slow or unreachable. It runs at the lowest priority; long books take many hours on a NAS.
- New voice worker for Macs with an Apple chip (`tts-worker/`, CosyVoice2, 18 voices). It runs on your own network, so the text stays there. OpenAI-compatible APIs work as well.
- Computers can help: add one in the admin console and run the command it shows. The Mac connects to the server by itself, so it needs no open port, and it carries on after sleep or network trouble. Different computers and the server can each work on a book at the same time; a job whose computer is away waits for it and continues without a click.
- Let an AI agent tidy your library: connect one over MCP (`/mcp`) with a token created in the admin console. It can fix titles, authors, series and covers, set which document is the ebook, pair an ebook with its audiobook, and start audiobook jobs, depending on the permissions you give it. Every batch of changes is listed in the admin console and can be undone for 90 days; anything changed since then is left alone. An agent can't delete anything, touch your files, or see devices, invites or who is listening to what.
- Pair a separate ebook with an audiobook in the admin console, so they show as one title. Unpairing brings the ebook back.
- An AI agent connected over MCP can take a book and make the audio with a speech program on their own computer.
- Follow along with your own recordings: for a title with its own audio or video and an EPUB (its own or paired), the server listens to the recordings and finds where each sentence is read, so the text can follow the playback. Chapters may span files, share a file or come in another order; introductions and ads stay blank, and anything the server isn't sure about is left out. Start it for a title in the admin console or through an agent; it can be paused, continues after a restart, and redoes only what is affected when files change. Your files aren't changed, and nothing leaves the server. Chinese and English; the model (about 370 MB or 130 MB) is downloaded on first use.
- Generated audiobooks no longer read out Wikisource page headers and license notes, or the Project Gutenberg notices found in older files.
- Web player: listening and reading are one. EPUB ebooks open in the browser, and the sentence being read is highlighted; click a sentence to listen from there, look around without losing your place, and pick up in the book where you stopped listening, or the other way round. Chapters without audio yet can be read right away; playback stops in front of them and continues once they are ready. Titles show their contents, ebook, attachments and how far the audiobook is. As before, progress stays in the browser.

## 0.11.0 (beta update)

Protocol is now 1.3: `mediaType` gained `docx`, `text` and `subtitle` (see "Compatibility and versioning"). Older apps list these files as generic attachments.

**Changes**
- Word documents (`.docx`) are recognized like PDF and EPUB: an attachment when the name matches an audio or video file, otherwise an episode of their own.
- Text files (`.txt`) are attachments when the name matches. In titles without any audio or video each one is an episode; next to audio or video, unrelated ones (`readme.txt`) are ignored, including loose ones next to title folders.
- Subtitles (`.srt`, `.vtt`, `.lrc`) are attached to the audio or video with the same name, with or without a language code (`01.zh.srt`, `01.en.vtt`). Unmatched ones are ignored.
- Word, text and subtitle files uploaded in the admin console with an earlier version get the right type the first time this version starts; their roles (such as attachment) stay the same.
- Rescanning an existing library keeps all title, episode and file IDs, so progress is not affected. Series detection does not change because of these files.
- Web player: text files open in the page (UTF-8, UTF-16 and GBK / GB18030). Word documents can be downloaded.
- Text files and subtitles are sent with a `charset` only when the encoding is certain.

## 0.10.8 (beta update)

Protocol is still 1.2.

**Fixes**
- Invites created with the admin console opened at `localhost` (which is how the Windows version opens it) put `localhost` in the QR code, so phones couldn't connect. They now use the computer's local network address when no address is set in Settings. Containers are unchanged, since they can't see the host's address.

## 0.10.7 (beta update)

Protocol is still 1.2.

**Needs your attention**
- Docker: the server no longer runs as root. At startup the container hands `/data` to an ordinary user (the owner of the data or media folder, otherwise 1000) and switches to it. Existing installs need no changes; set `PUID` and `PGID` to choose the user. Details: "Which user it runs as" in `docs/deploy-nas.md`.

**Changes**
- Cover art, streams and downloads now carry an `ETag` and are revalidated before each use (304 when unchanged), so a browser that has signed out can no longer read them from its cache. `If-Range` is supported: resuming a download of a file that has since changed returns the whole new file instead of joining two versions.
- Web player: image attachments open inside the player. The video progress bar works with the keyboard and the audio one with screen readers.
- Admin console: when a page can't load, it shows why and offers a retry. A failed refresh keeps what you were editing.
- Admin console: files that fail in a bulk upload are listed and can be retried in their original position, with no empty episodes left behind. Closing the page during an upload asks first.
- "Re-read metadata" keeps current details until new ones are read.
- Library scan statistics include skipped symbolic links and files.
- Large libraries block the server far less while scanning. Folder watching scans at least every 5 minutes while files keep changing.
- Dependencies updated (Hono, and esbuild in the development tools) to fix published security advisories.

**Fixes**
- Web player: an old tab no longer overwrites newer progress, and idle tabs follow the one that is playing. Stopping after the last episode no longer clears "finished".
- Web player: choosing the episode that is already playing pauses or resumes it instead of reloading. Opening the full player moves keyboard focus into it.
- Web player: full screen is left when audio follows a video, and the screen lock stays on when the next video starts by itself.
- Web player: a missing file, an expired sign-in and a lost connection are no longer reported as an unsupported format or a missing title. When the server doesn't respond, the installed app opens after a few seconds instead of waiting.
- Signing out while the server can't be reached now says so instead of looking signed out (web player and admin console).
- Admin console: double-clicking no longer submits a form twice, and Enter while composing with an input method no longer submits.
- Uploading two covers for the same title at once no longer fails or leaves stray files.
- Progress now follows the file when episodes are renumbered (e.g. inserting a new 01) or two files swap names.
- Files that can't be read (disk offline, no permission) are no longer treated as having no metadata: existing details are kept, the library shows how many failed, and they are retried on the next scan.
- If a disk disconnects during a scan, the library is marked offline and its titles are kept. Folder watching is restored by the next scan after the disk is remounted.
- Moving only part of a title to another library no longer makes the two libraries take episodes from each other. A file moved while metadata is being read is no longer pulled back.
- Titles with more than 65,535 files no longer fail to scan.
- A full disk or unwritable cache no longer aborts a scan because of covers. Replaced embedded covers update, and unused cached covers are cleaned up.
- Pre-upgrade database backups are written atomically and never overwrite an earlier backup.

## 0.10.6 (beta update)

Protocol is still 1.2.

**Changes**
- The Tingvia iOS app is now on the App Store. On iPhone and iPad, the invite and join pages link to it instead of saying it is coming soon.

## 0.10.5 (beta update)

Protocol is still 1.2. No changes to the server itself.

**Changes**
- Releases now include the Windows build (`tingvia-server-<version>-windows-x64.exe`, 64-bit Windows 10 / 11). Download it and double-click to run; see the server README's Windows section. 0.10.4's Windows changes are in this build.

## 0.10.4 (beta update)

Protocol is still 1.2.

**Changes**
- Windows: on first run the exe asks once for administrator permission (UAC) to add a firewall rule, so phones, tablets and TVs on your home network can connect without changing firewall settings by hand. The rule allows only devices on the local subnet, on any network type (Windows often marks home Wi-Fi as "Public", where its own prompt's default doesn't allow access). Inbound rules Windows created for the exe earlier, including block rules from dismissing its prompt, are replaced. If you click "No", Windows' own prompt appears as before. Set `TINGVIA_FIREWALL=0` to skip this.
- Windows: the console window lists the addresses other devices on your network can use.

## 0.10.3 (beta update)

Protocol is still 1.2.

**Changes**
- Invite QR codes and copied invite links now open a page on your server (`/invite#…`) instead of a `tingvia://` link, so people who don't have the app yet can scan them too. On iPhone and iPad the page offers "Open in the Tingvia app" and points to the App Store; on a computer it offers to listen in the browser and shows a QR code for opening the invite on a phone. Opening the page no longer uses up the invite; only choosing to listen in the browser does. The invite parameters come after `#`, so the invite code never reaches your server's, proxy's or CDN's access logs. The page only passes on addresses the server itself reports, and the iOS app connects only to the page's own address (other addresses arrive with the first sync), so a link edited to point elsewhere can't use your server's name to send the app to another server. The iOS app accepts both link forms.
- The web player's sign-in page mentions the app download.
- Umbrel: Umbrel's sign-in page no longer sits in front of Tingvia, so invited people (who have no Umbrel account) can open the invite page and the web player. The admin console is protected by its own password, as on every other platform. The server now trusts app_proxy's `X-Forwarded-For` (`TINGVIA_TRUST_PROXY`), so sign-in limits apply per visitor.
- fnOS package: the admin console can now be embedded only by the fnOS desktop ports (5666, 5667, or 80 / 443) on the same hostname, not by any port, so another app on the NAS can't embed it. If you open the fnOS desktop on another port (changed in fnOS or forwarded by your router), enter it under "fnOS desktop port" in App settings.

**Fixes**
- Media libraries: when an episode moved from one title to another, the title it left could keep its old update time, so apps syncing incrementally kept showing the moved episode under it.
- Media libraries: while one library's disk was unmounted, another library could claim its files (same name and size), and the first library's titles were deleted; their progress was lost when the disk came back. Files of a library whose folder is unreadable or empty are no longer claimed.
- Media libraries: a library whose folder became empty stayed "offline" forever, even when the files really were deleted. It now waits for confirmation like other large deletions, and "Confirm removal" removes its titles.
- Media libraries: deleting or disabling a library during a scan could leave a file watcher running.
- Malformed fields in join, admin sign-in and episode reorder requests now return 400 instead of 500.
- fnOS package: after you changed the admin password in the admin console, changing authorized folders in App settings could reset it back to the password entered earlier in the settings wizard, because the wizard still sends its old value. The settings script now hands the value to the server (`wizard-admin-password`), which remembers the last wizard value (argon2-hashed, in the database) and resets only when it changes. To reset again through App settings, enter a password different from the last one entered there. The old `reset-admin-password.applied` file, which held an unsalted SHA-256 of the password, is removed.
- If `reset-admin-password` couldn't be read and you then fixed its permissions as the log suggested, the reset waited for a server restart. It now takes effect within 15 seconds.
- Behind a reverse proxy or tunnel without `TINGVIA_TRUST_PROXY`, every request looked like it came from the local network: the app's QR sign-in prompt said "on your local network" for any browser, and `/server/info` listed LAN addresses to anyone. Requests carrying proxy headers are no longer treated as local in that case.
- QR sign-in: a few addresses could fill the 1,000 pending requests and block QR sign-in for everyone. Each address can now have at most 5 pending requests (not counted per address behind a proxy that isn't trusted, where everyone shares one address).
- Web player: Markdown links with a tab, newline or control character inside `javascript:` are now blocked like other unsafe links.

## 0.10.2 (beta update)

Protocol is still 1.2.

**Changes**
- Web player: video controls redesigned to match the iOS app. Inline, only picture-in-picture and full-screen buttons sit on the picture. Full screen has a top bar, transport buttons and one control bar (time, progress, remaining, speed, episodes, next, exit full screen), placed in the letterbox bands when there is room. Touch devices get a screen lock (hold to unlock); press and hold the picture to play at 2× for a moment; pinch to fill the screen.
- English is now the primary language of the project. The README, CONTRIBUTING, SECURITY, server README, NAS deployment guide and this changelog are in English, each with a Simplified Chinese version (`*.zh-CN.md`). The CLA is now version 1.1, with the English text authoritative; the Chinese translation is for reference only.
- Server log messages meant for people (the generated admin password, placeholder-password warning, password resets, the listening address, scan summaries, pre-upgrade backups, startup errors in the Windows window) are now in English.
- The admin console and web player now follow only the browser's first preferred language: Chinese if it starts with `zh`, English otherwise. Previously, Chinese was shown whenever Chinese appeared anywhere in the browser's language list. This matches how the server picks the language from `Accept-Language`.
- NAS templates and wizards (Unraid, CasaOS, Umbrel, QNAP, Synology, fnOS) show English by default; fnOS wizards, which have no localization support, show English and Chinese together.
- fnOS package: resetting the admin password in App settings is more reliable. A reset clears the sign-in attempt limit, so earlier wrong guesses no longer block the new password for 15 minutes. Entering the same password as an earlier reset works again once the password has been changed in the admin console (the record of submitted passwords moved to `var/data/reset-admin-password.applied`, and the server deletes it when the password changes). If the settings script runs as root, the files it writes are handed to the app user so the server can read them. If the server can't read `reset-admin-password`, it now logs why instead of silently doing nothing.
- English UI wording polished across the admin console, web player and server messages. The admin console's "Home page" section is now called "App Home".

## 0.10.1 (beta update)

Protocol is still 1.2.

**Features**
- Resetting a forgotten admin password no longer requires SSH. On fnOS, enter a new password in App Center → Tingvia → App settings. On Synology, enter it in the upgrade wizard, or run a one-line script as root from Task Scheduler. For other deployments, write the new password to a `reset-admin-password` file in the data directory. The server resets the password within 15 seconds (no restart needed), deletes the file, and signs out all admin sessions. "Forgot password?" on the sign-in page shows the steps for your system.
- The fnOS and Synology install / settings / upgrade wizards reject the placeholder passwords from the examples (password, changeme, change-me, your-password, etc., case-insensitive) with a clear message. Previously the wizard accepted them, and the server then silently switched to a random password or skipped the reset.

**Fixes**
- Synology package: the initial admin password from the install wizard is no longer spliced into `var/env` (a single quote in the password broke `. env` and the service failed to start; `$` and backticks were interpreted by the shell). It is now written to a separate `var/initial-password`, which the start script passes to the server verbatim and the server deletes once it starts listening. On upgrade, the `TINGVIA_ADMIN_PASSWORD` line is removed from the old `env` (moved into `initial-password` if the server has never started successfully; left alone if `env` contains `TINGVIA_RESET_ADMIN_PASSWORD`). The port field only accepts digits.
- fnOS package: startup and the App settings callback no longer exit partway when `port` or `reset-password-applied` is an empty file.
- A file or folder being deleted or renamed during a scan no longer marks the whole library "Offline". Entries that disappear after being listed are skipped and picked up on the next scan; only real read failures (permissions, I/O errors) count as offline.
- Files and covers uploaded in the admin console are now stored as paths relative to the data directory's `media` folder, so playback and covers keep working after the whole data directory moves (new disk, new mount point, NAS migration). Existing data is converted to relative paths at startup based on the upload directory layout (`<title>/cover.*`, `<title>/<episode>/<file id>.*`), including data directories that have already been moved. After this conversion you can't downgrade to 0.10.0 or earlier (uploaded content would not be found after downgrading).
- Web player: closing the page right after opening it or switching episodes, before the duration has loaded, no longer saves progress as 0. After the last episode finishes and is marked as finished, closing the page or switching to the background no longer overwrites it as unfinished. A dropped network connection no longer shows "Your browser can't play this format"; it now shows "Can't reach the server" with a retry that resumes from where playback stopped. When the server can't be reached on the title list, on Home or at startup, the reason and a retry are shown instead of an endless spinner, "No titles here yet" or a jump to the join page. Playback stops when the device is removed.
- Admin settings: if no public address has been set, saving other settings no longer stores the address you currently have the admin console open at as the public address (the settings API adds `publicUrlSaved` and `publicUrlDefault`; the default address is shown as placeholder text).
- fnOS folder picker: when none of the selected folders can be added, the specific reason for each folder is shown (previously only "Request failed (400)"). If they are all libraries already, you're told so.

## 0.10.0 (beta update)

Protocol bumped to 1.2 (optional additions only; older clients are unaffected).

**Features**
- Web player: the server ships with a web player at the server address `/` (the admin console is still at `/admin`). Join by entering an invite code or opening a link that includes one. Home (Continue Listening, Announcements, Featured, recently updated), title list (filter by type, search), and title details. Audio and video play directly without transcoding, and switching between audio and video versions continues from the same second. Chapters, speed, skip forward/back, sleep timer, picture-in-picture, in-page full screen, keyboard shortcuts, Media Session. PDF and Markdown reading, with video and handouts side by side on wide screens. Formats the browser can't play show a prompt to play them in the app, plus a download link. Installable as a PWA. English and Chinese, follows light/dark mode. Progress is stored only in the browser (IndexedDB) and is not shared with the app.
- Animations (admin and web player): going one level deeper pushes the new page in from the right, going back reverses it. Book covers fly from the list into title details, and from the mini player into the player. The player rises from the bottom and can be dragged down to close on phones. The selection highlight slides in navigation and segmented controls. Cards fade in one after another, and covers lift on hover. Buttons spring back when pressed, and the play ⇄ pause icons morph into each other. Dialogs scale in and out. Skeleton screens show while loading. Uses the browser's View Transitions; browsers without support switch pages directly. Everything is turned off when the system's Reduce Motion setting is on.
- Web player look: the most recent item in Continue Listening is shown as a large card; announcements are gold-foil-framed notes; title and player pages get a wash of the cover's colors; progress bar, speed and sleep timer use themed controls; episode type labels only appear on titles that mix audio and video.
- Watching video in the web player: tapping a video opens the player with the picture visible, and it goes full screen automatically 2.5 seconds after playback starts (fills the page when the browser doesn't allow full screen; landscape video also locks to landscape on phones). When collapsed, it keeps playing in the mini player, and it doesn't pop up when the next episode starts automatically. Video controls are now custom (no longer the browser's built-in controls): tap to show/hide, auto-hide after 3 seconds while playing, back / play / forward in the middle, and progress bar, speed, next episode, picture-in-picture and full screen at the bottom. Double-tap the left or right half to skip back or forward (repeated taps add up). Drag horizontally anywhere on the picture to scrub; the change accumulates with distance, and the further your finger is from the bottom edge, the finer the control (four levels: fast / medium / slow / fine, with the time, the change and the level shown in the middle of the picture). Swipe down in full screen to exit full screen. F toggles full screen; Esc exits theater mode.
- QR code sign-in for the web player: the join page shows a QR code. Scan it with an app that has already joined (the system Camera, or "+ → Scan QR Code" in the app), confirm on the phone, and the web page signs in automatically, with no need to copy an invite code. The browser gets its own token, appears separately in the admin console's device list, and can be removed on its own. It shares a switch with device pairing (Settings → "Let joined devices pair new devices"), which is off by default in private mode; in that case only invite codes work. Requires the latest app.
- Protocol: added `/auth/web-login` (start, poll, and view and confirm from the app); see "Web QR sign-in" in `spec/openapi.yaml`.
- Protocol: `/auth/join` adds an optional `cookie: true` parameter. The token goes into an HttpOnly cookie and does not appear in the response body, and when no device name is given, one is generated from the browser (e.g. "Browser · Windows Chrome"). Client APIs accept this cookie when there is no `Authorization` header, and `/auth/leave` also deletes the cookie.
- Easier media folder authorization on NAS: in the Synology install wizard, pick a shared folder from a drop-down list. Tingvia gets read-only access automatically during install, and the folder becomes the first library and starts scanning, with no trip to Control Panel; you can also switch to another folder when upgrading. On fnOS, after you authorize a folder in App settings → authorized folders, Tingvia automatically adds newly authorized folders as libraries, so there's no need to go back to the admin console to add them. From fnOS 1.2.0401 you can also click "Choose folder…" in the Tingvia admin console to open fnOS's own folder picker; the chosen folder is authorized and added as a library (Tingvia now opens in a window on the fnOS desktop).
- "Browse…" when adding a folder in the admin console: on Synology it lists all shared folders directly, and on fnOS it lists authorized folders, so you no longer have to drill down from the root. Folders that can't be read are marked "No access"; clicking one shows the authorization steps for that system. Click "Refresh" after granting access.

**Security**
- QR code sign-in: the QR code contains only a request id, and the token is only issued to the page that started the sign-in (retrieved with a secret that exists only in that page). Sign-in requests expire after 5 minutes, with at most 10 per IP per minute. The confirmation screen in the app shows the browser name and whether it's on the local network or the internet, and reminds you to confirm only the computer in front of you.
- Write requests authenticated by cookie must come from a same-origin page (`Sec-Fetch-Site: same-origin`; older browsers compare `Origin` and `Host`), otherwise `403 csrf`. Join requests with `cookie: true` are checked the same way.
- Web player pages send a CSP: only same-origin scripts are allowed, and covers and media all load from the same origin.

## 0.9.1 (beta update)

Protocol is still 1.1 (optional additions only; older clients are unaffected).

**Features**
- "Amber library" look for the admin console: headings use LXGW Neo ZhiSong (GB2312 subset, renamed Tingvia Song, IPA license) and Cormorant Garamond, with paper texture on pages, book cloth and a bookplate in the sidebar, a study illustration on the sign-in page, illustrations for empty states and page header ornaments on each page, four cover designs for titles without a cover, invite cards with brass corner protectors and a ribbon (printed the same way), and hand-drawn line icons. Fonts and images are bundled with the server and display without internet access.
- English and Chinese: the admin console follows the browser language by default and can be set to Chinese or English in Settings. The `message` in API errors is returned in Chinese or English based on the `Accept-Language` request header (Chinese for values starting with `zh`, English for anything else or when absent); `error.code` is unchanged.
- Protocol: added `markdown` to the file `mediaType` values; clients treat unknown types as `other`.

**Security**
- If `TINGVIA_ADMIN_PASSWORD` is still a placeholder password from the examples, it is not used; a random password is generated instead, with a warning in the log.
- In private mode, each invite code can be used only once, including multi-use invite codes created before switching to private.
- Forgotten admin password: starting with `TINGVIA_RESET_ADMIN_PASSWORD=1` resets it and signs out all admin sessions.

**Stability**
- Scanning large libraries (tens of thousands of episodes) no longer stalls the whole server: looking up existing titles and episodes now uses indexes (previously quadratic).
- Scan requests for the same library are merged, so when a network mount hangs, watch and scheduled scans can't grow the scan queue without limit. ffprobe waits at most 60 seconds. When no chapters were found, ffprobe is only called for containers that may carry chapters (m4a / m4b / mp4 / mkv, etc.).
- When a cover image in a folder is overwritten by a file with the same name, the title's `updatedAt` and `coverUrl` change with it, and the app switches to the new cover.
- An overly large `TINGVIA_SCAN_INTERVAL` is capped at about 24 days (it used to overflow into continuous scanning).
- Deleting a library with more than 65535 episodes, or listing tens of thousands of titles in the admin console, no longer fails (SQLite parameter limit).
- Admin API requests whose body isn't JSON or has fields of the wrong type now return 400 instead of 500.
- On SIGTERM / SIGINT, the server stops accepting new requests and stops watching and scheduled scans before exiting (`docker stop` no longer waits 10 seconds and force-kills it). Leftover temporary files from incomplete uploads are cleaned up at startup.

## 0.9.0 (public beta)

First public release. Protocol 1.1.

**Features**
- Title / episode / file model: an episode can have multiple files (a main video file plus an audio-only variant sharing progress, and handout attachments); embedded chapters in m4b.
- Libraries: read-only scanning of existing folders on your NAS, where each folder is a title; folder layout of 1 to 3 levels (author / series / title), with series and book numbers detected automatically; renaming or moving doesn't lose progress; file watching plus scheduled reconciliation; protection against accidental deletion (nothing is deleted while offline, large deletions require confirmation).
- Web admin: titles, episodes, files and cover uploads, plus management of devices, invite codes and libraries. Same "Ink & Amber" style as the app, with paper and ink appearances (follows the system by default). Titles without a cover get a cover with a vertical title and a seal. Episodes and Featured items can be reordered by dragging (keyboard works too). Invites can copy a join link or print a card. Libraries show scan progress and the changes from each scan. Usable at phone width.
- App Home: in the admin console, pick titles, write a blurb, set start and end times and drag to reorder; the app shows a Featured carousel at the top of Home. Server announcements (title + body, can link to a title, can be scheduled and taken down) show at the very top of Home in the app, and stay hidden on each device once dismissed. A live preview of the app's Home is shown on the right. API `GET /api/v1/home` (capability `home`).
- Access modes: invite only (reusable invite codes) / private (one-time codes) / public (read-only, no token). Joined devices can generate a one-time pairing code for a new device (such as Apple TV).
- One server, multiple addresses (local network + internet): clients pick the best one automatically, and verify it's the same server with HMAC before switching addresses.
- Deployment: Docker image (amd64 / arm64), single-file binaries (linux-x64 / linux-arm64 / darwin-arm64), Synology SPK, QNAP QPKG project, and Unraid / TrueNAS / CasaOS / Umbrel / fnOS templates.

**Security**
- All JSON APIs limit request body size, so unauthenticated endpoints can't be made to exhaust memory with oversized requests.
- Files and covers must still be inside a library or the data directory after resolving symlinks.
- Added `TINGVIA_TRUST_PROXY`: behind a reverse proxy, rate limiting uses the real client IP, and session cookies are marked `Secure` behind an https proxy.
- Internet sign-ins also have a global rate limit (local network requests don't count toward it, so you can still sign in on the local network when the internet quota is exhausted); IPv6 is rate-limited per /64; the rate-limit table has a size cap; 429 responses include `Retry-After`.
- The admin console sends CSP and `X-Frame-Options`; all responses send `nosniff` and `Referrer-Policy: no-referrer`.
- `/server/info` only reveals local network addresses to joined devices and requests from the local network.
- The database is backed up automatically before migrations (`tingvia.db.before-<migration name>`).

**Known limitations**
- Single admin; multiple users are not supported.
- The Synology SPK and QNAP QPKG have not yet been tested by installing on real hardware; the app store templates have not been submitted yet.
- Switching to private mode doesn't revoke reusable invite codes issued earlier; revoke them manually under Invites in the admin console if needed.
