# Deploying Tingvia Server on a NAS

**English** · [简体中文](deploy-nas.zh-CN.md)

> The `ghcr.io/tingvia/tingvia-server` image (amd64 / arm64), the single-file binaries, the Synology SPK and the fnOS FPK are built by GitHub Actions for every release; download the binaries and packages from the Releases page. Nothing has been submitted to the app stores yet, so import one of the templates below yourself for now. You can also build the image yourself with `docker build -t tingvia-server .` in `server/`, or compile a single-file binary with `scripts/build-server.sh`.

The following applies to every method:

- The **data directory** (database, uploaded files, cache) must be writable; the **media folders** only need to be readable. Tingvia never writes anything to them.
- On first start, set the admin password with `TINGVIA_ADMIN_PASSWORD` (if you don't, a random one is generated and printed to the log), then open `http://<NAS address>:8080/admin/`.
- Media folders can be added on the Libraries page in the admin console. With Docker, or when you run the binary directly, you can also set them with the `TINGVIA_LIBRARIES` environment variable (separated by semicolons). By default each top-level folder is one title; see [`server/README.md`](../server/README.md#media-libraries) for the rules.
- Access from the internet: iOS requires HTTPS (except for local network addresses); see [Access from the internet](../server/README.md#access-from-the-internet) in `server/README.md`.

| Method | Good for | Files |
|---|---|---|
| Docker / docker compose | Any NAS with Docker: Synology Container Manager, QNAP Container Station, fnOS, TrueNAS SCALE, Unraid, CasaOS, Umbrel, plain Linux, cloud servers | [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) |
| Synology native package (SPK) | DSM 7; for models where you'd rather not install Container Manager | [`deploy/synology/`](../deploy/synology) |
| fnOS native package (FPK) | fnOS, manual install, no Docker needed | [`deploy/fnos/`](../deploy/fnos) |
| QNAP native package (QPKG) | QTS 5 / QuTS hero | [`deploy/qnap/`](../deploy/qnap) |
| Single-file binary | Other Linux, macOS | `scripts/build-server.sh` |

Supported CPUs: x86-64 (no AVX2 required) and ARM64. **32-bit ARM isn't supported** (such as the DS218j and older QNAP ARM models), which can't run Docker either.

## Docker / docker compose

```bash
cp deploy/docker-compose.yml ./ && vi docker-compose.yml    # set the admin password and media folder paths
docker compose up -d
```

Just mount your media folder at `/media` with `:ro`. For several folders, mount them at `/media/audiobooks` and `/media/courses`: on first start each mount becomes its own library (as long as every one of them contains subfolders; otherwise `/media` as a whole is one library). After that you can rename them, change the layout or folder, or delete them in the admin console, and they won't come back. For a folder you mount later, use Libraries → Add folder. You can still set `TINGVIA_LIBRARIES` to fix the list in your deployment configuration.

The image includes ffmpeg / ffprobe: metadata is read first with the built-in music-metadata, ffprobe fills in duration and chapters when that fails, and ffmpeg grabs a frame when a video has no cover.

### Which user it runs as

The server in the container doesn't run as root. At startup the container hands `/data` over to an ordinary user and switches to it:

- By default that's the owner of the data folder, or `1000:1000` if root owns it. If that user can't read your media folders, the owner of a media folder is used instead. The log shows the result: `Running as user 1000:1000`.
- To choose the user yourself, set `PUID` and `PGID` (run `id` on the host to find them). That user needs read access to the media folders.
- If no suitable user is found, the server keeps running as root and logs a warning, so upgrading doesn't take titles offline. Set `PUID` and `PGID` to fix it. `PUID=0` runs as root on purpose.
- With `docker run --user` (or `user:` in compose) nothing is changed; the data folder must already be writable by that user. Use this if you drop all capabilities (`cap_drop: ALL`).
- With host networking, an ordinary user can't use ports below 1024.

### Synology Container Manager

Project → Create → choose a folder for the compose file → "Create docker-compose.yml" and paste the file above. Use `/volume1/<shared folder>` for the media folder.

### QNAP Container Station

Applications → Create → paste the compose file. Use `/share/<shared folder>` for the media folder.

### fnOS

Docker → Compose → Add project → paste the compose file. Use `/vol1/1000/<folder>` for the media folder (use the actual path shown in File Manager).

### TrueNAS SCALE, Unraid, CasaOS, Umbrel

- TrueNAS SCALE 24.10+: [`deploy/truenas/README.md`](../deploy/truenas/README.md) (Custom App → Install via YAML).
- Unraid: put [`deploy/unraid/tingvia.xml`](../deploy/unraid/tingvia.xml) in `/boot/config/plugins/dockerMan/templates-user/` and pick it under Docker → Add Container. Listing on Community Applications needs a template repository and a forum support thread.
- CasaOS / ZimaOS: App Store → Custom Install → import [`deploy/casaos/docker-compose.yml`](../deploy/casaos/docker-compose.yml). Getting into the official store means opening a PR against `IceWhaleTech/CasaOS-AppStore`.
- Umbrel: [`deploy/umbrel/`](../deploy/umbrel) is in the community app store format (`umbrel-app.yml` + compose); media goes in the `Tingvia` folder in Home. `app_proxy` lets `/api/*` through so the app can connect with its own token.

### Cloud server

No computer or NAS that stays on? You can rent a Linux cloud server instead. Your family can connect from anywhere; the trade-offs are a monthly fee and having to upload your files first.

**What to look for**

- Ubuntu or Debian, x86-64 or ARM64. Anything that runs Docker will do.
- Check **disk space** and **data transfer** first: a 128 kbps audiobook takes about 58 MB per hour, so 100 hours is about 6 GB; video courses are much larger. Listening to something once uses about as much transfer as its file size.
- You need a domain name. iOS requires HTTPS for internet addresses, and certificates are issued to domains.
- If the server is in mainland China, the domain needs an ICP filing before you can serve web traffic on it. Servers in Hong Kong or elsewhere don't need one.

**Steps**

1. At your domain provider, add an A record such as `audio.example.com` pointing to the server's public IP address. In the cloud provider's firewall (security group), allow only ports 80 and 443 besides SSH. **Don't open 8080.**
2. Install Docker and start the server. The port is bound to the machine itself, so outside traffic has to go through HTTPS:

   ```bash
   docker run -d --name tingvia --restart unless-stopped \
     -p 127.0.0.1:8080:8080 \
     -v /srv/tingvia/data:/data \
     -v /srv/tingvia/media:/media:ro \
     -e TINGVIA_ADMIN_PASSWORD='your-own-strong-password' \
     -e TINGVIA_PUBLIC_URL='https://audio.example.com' \
     ghcr.io/tingvia/tingvia-server:latest
   ```

3. Install [Caddy](https://caddyserver.com/docs/install), which gets and renews certificates for you. Change `/etc/caddy/Caddyfile` to the following, then run `sudo systemctl reload caddy`:

   ```
   audio.example.com {
       reverse_proxy localhost:8080
   }
   ```

4. Open `https://audio.example.com/admin/` and sign in. You can upload audiobooks right in the admin console. For a large collection, run `rsync -av audiobooks/ user@server:/srv/tingvia/media/` on your own computer, then rescan on the Libraries page (that user needs write access to `/srv/tingvia/media`).
5. Create a QR code under Devices & invites and scan it with your phone.

The server is on the public internet, so keep access set to invite code or private rather than public, and only add content you have the right to use.

## Synology native package (SPK)

Each [release](https://github.com/tingvia/tingvia/releases) has ready-made `tingvia-<version>-<revision>-x86_64.spk` and `-armv8.spk` attached. To build them yourself:

```bash
scripts/build-server.sh linux-x64 linux-arm64
deploy/synology/build-spk.sh           # outputs server/dist/tingvia-<version>-<revision>-x86_64.spk and -armv8.spk
```

Installing:

1. Package Center → Manual Install (top right) → choose the `.spk` for your architecture (x86_64 for Intel / AMD models, armv8 for ARM64 models such as RTD1619B). DSM warns about unsigned third-party packages; confirm to continue.
2. In the install wizard, choose **the shared folder that holds your media** (the drop-down lists this NAS's shared folders), then enter the admin password and port. During installation, DSM uses `data-share` in `conf/resource` to automatically give the system internal user `tingvia` **read-only** access to that folder, so you don't need to go into Control Panel. The package runs as `tingvia` (not root) and can only read the shared folders granted to it, so it's read-only at the system level.
3. Click Open in Package Center, or click the Tingvia icon in the DSM main menu, to open the admin console. The shared folder you chose is already the first library and is being scanned (the start script resolves the actual volume path from `/var/packages/tingvia/shares/<name>` and hands it to the server to add; see below). When the scan finishes, create an invite QR code in the admin console and scan it with Tingvia on your phone to join.
4. **Adding more folders**: in the admin console, Libraries → Add folder → Browse… lists all shared folders. Folders Tingvia can't read are marked "No access"; click one to see how to grant access (Control Panel → Shared Folder → Edit → Permissions → System internal user → `tingvia` → Read only); once granted, click Refresh to pick it. When you upgrade the package, the wizard asks for a shared folder again; a new one is granted and added as a library automatically in the same way, and existing libraries are kept. You can also type the actual volume path (e.g. `/volume2/Audiobooks`) or go directly to `http://<NAS local IP>:<port>/admin/`.

- Details of the automatic grant (DSM 7 data-share): if the shared folder already exists, it only adds read-only access for `tingvia` and leaves other users alone. `once` isn't enabled, so it's reapplied on every start (if you remove it in Control Panel, it comes back on the next start). Uninstalling the package **doesn't** revoke this permission or delete the shared folder; remove `tingvia` manually in Control Panel if needed.
- The shared folder name chosen in the wizard is stored in `var/media-share` (the default for the upgrade wizard); `var/media-share.pending` means it hasn't been handed to the server yet. When the server sees `pending-libraries` (one path per line) in the data directory, it adds them as regular libraries and deletes the file. Libraries deleted in the admin console aren't added back.

- The database and files uploaded through the web are in `/var/packages/tingvia/var/data`. DSM links the package's `var` to `@appdata/tingvia` on the install volume. The port setting is in `var/env` and the log in `var/tingvia.log`. The initial admin password from the install wizard doesn't go in `env`; it's written separately to `var/initial-password` (readable only by the package user) and deleted once the server has started successfully for the first time (and saved it in the database). The line that 0.10.0 and earlier wrote to `env` is removed automatically on upgrade. Package upgrades keep all of this data. You keep managing the shared folders for your libraries yourself; Tingvia only scans them read-only. Libraries registered by the install wizard in older versions can be edited directly in the admin console.
- Firewall: the package declares port 8080 (`tingvia.sc`), so you can allow it by application under Control Panel → Security → Firewall.
- **Forgot the admin password**: click "Forgot password?" on the sign-in page for the same steps. DSM 7 has no settings wizard for packages, so there are two ways:
  - Control Panel → Task Scheduler → Create → Triggered Task → User-defined script. Under General, set the user to `root`; under Task Settings, enter the script `printf '%s' 'new-password' > /var/packages/tingvia/var/data/reset-admin-password` (no single quotes in the password). Save, select the task and click Run. The server resets the password within 15 seconds, deletes the file and signs out all admin sessions. Delete the task afterwards (the script contains the password in plain text).
  - When upgrading the package, fill in the upgrade wizard's second field, "New admin password" (leave it empty to keep the current one). `deploy/synology/scripts/postupgrade` writes it to the same file, and the password is reset at startup.
  - If you think someone else got into the admin console, disconnect agents, computers and devices you don't recognize as well: resetting the password doesn't do that (see "Security" in the [server README](../server/README.md#security)).
- QuickConnect doesn't support third-party packages. For access from the internet, use a reverse proxy (built into DSM under Login Portal → Advanced → Reverse Proxy) or Tailscale.

## fnOS native package (FPK)

Each [release](https://github.com/tingvia/tingvia/releases) has ready-made `tingvia-<version>-fnos-x86.fpk` and `-fnos-arm.fpk` attached (unsigned until the project has an fnOS developer certificate). To build them yourself:

To build, put [the official fnOS fnpack](https://developer.fnnas.com/) on your PATH, or point `FNPACK` at its absolute path. Since fnpack 1.3, packages are signed with a developer certificate by default (run `fnpack cert import -key developer.key -crt developer.crt` first). If you don't have a certificate yet, `FNPACK_NOSIGN=1` builds an unsigned package. That's only for local debugging; fnOS may warn about it or refuse to install it.

```bash
scripts/build-server.sh linux-x64 linux-arm64
deploy/fnos/build-fpk.sh
```

The packages are written to `server/dist/`. Use `tingvia-<version>-fnos-x86.fpk` for Intel / AMD and `tingvia-<version>-fnos-arm.fpk` for ARM64. You can also pass `x86` or `arm` to the build script to build only that architecture. The package declares fnOS 1.1.8 as the minimum system version, because the desktop entry uses the port entered in the install wizard.

1. In fnOS, open App Center → Manual install and choose the right FPK. In the install wizard, enter the server port (8080 by default; pick another if it's taken) and the initial admin password.
2. Open Tingvia from the fnOS desktop (it opens in an fnOS window; the entry is `type: iframe` in `app/ui/config`) and sign in with the password you set during installation.
3. **Grant access to your media folders in either of two ways:**
   - **Pick directly in Tingvia (fnOS 1.2.0401 or later, admin accounts only)**: Libraries → Add folder → Browse… → Choose folder… opens fnOS's own folder picker. Once you choose, fnOS grants the folder to Tingvia, and Tingvia immediately adds it as a library and scans it.
   - **Grant in the app settings**: go to Tingvia's App settings → authorized folders, add the folder and choose read-only. When the grants change, fnOS calls `cmd/config_callback`, and `app/sync-paths.sh` writes `TRIM_DATA_ACCESSIBLE_PATHS` to `var/accessible-paths` and appends **newly granted** folders to `var/data/pending-libraries`. The server adds them as libraries and scans them within 15 seconds (without restarting the service).
4. When the scan finishes, create an invite QR code in the admin console and scan it with Tingvia on your phone to join. After that, Add folder → Browse… starts from the authorized folders. Revoking access doesn't delete the library; scans just report that it can't be read.

The fnOS install wizard has no folder picker, and entering a path there doesn't grant access, so granting can only be done after installation.

**How the fnOS folder picker is wired up** (`server/admin/src/fnos.ts`):
- `manifest` sets `micro_app=true`, and `config/resource` declares `api-scope: ["trim.file.sharedAccess"]`.
- When the admin console runs inside an fnOS window (iframe), it uses the fnOS JS SDK `@trimjs/web-app` to handshake with the desktop and calls `pickSharedFile`; the folder it returns goes to `POST /admin/api/libraries/import` to be added as a library. When the server has `TINGVIA_NAS=fnos` set, the admin console's CSP allows embedding only by the fnOS desktop on the same hostname (ports 5666 / 5667, or 80 / 443 without a port; `frame-ancestors 'self' http://<host> https://<host> http://<host>:5666 …`), so other sites and other apps on the NAS can't embed it. If the fnOS desktop is opened on another port (changed in fnOS or forwarded by a router), enter it under "fnOS desktop port" in App settings: the callback writes it to `var/desktop-ports` (`TINGVIA_NAS_DESKTOP_PORTS_FILE`), which the server reads on every request.
- The authorized folders in the browse list = `var/accessible-paths` (from App settings) + the open API `trim.file.getSharedAccessibleFolders` (folders granted through the picker; the server calls it over `/var/run/trim_open_gateway_apiscope.socket`, using the `TRIM_API_TOKEN` injected at startup).
- A separate browser tab (going directly to `http://<NAS>:<port>/admin/`) can't reach the fnOS desktop, so there's no "Choose folder…" button; it tells you to open Tingvia from the fnOS desktop. The SDK's `openAppAuth` redirects a standalone page to `/app-auth/` on the page's own origin, which doesn't exist on Tingvia's port, so it isn't used. Using it would mean switching to the unified gateway (`/app/tingvia`), which this version doesn't do.
- **Known limitation**: when you access fnOS over https (e.g. port 5667 or FN Connect), the browser blocks the http iframe inside the https page, so the Tingvia window won't open. In that case, go directly to `http://<NAS>:<port>/admin/` and grant access through App settings.
- End-to-end test: `scripts/fnos-e2e.sh` (Docker; a fake fnOS simulates the open API and the desktop's penpal handshake, and Playwright drives the UI inside the iframe. If Docker Hub / npm aren't reachable, use the `BUN_IMAGE`, `PW_IMAGE` and `NPM_REGISTRY` environment variables to switch mirrors).

The database, uploaded files and cache are in `/var/apps/tingvia/var/data`; the port setting and service log are in `var/port` and `var/tingvia.log`. The app runs as a dedicated package user. Upgrades keep the existing data, port and admin password. You can change the password in the Tingvia admin console.

**Forgot the admin password**: go to App Center → Tingvia → App settings, enter a new password (at least 8 characters) under "Reset admin password" and confirm. The password changes within 15 seconds and all admin sessions are signed out, no restart needed (if the service isn't running, the reset happens on the next start). **To reset it there again later, enter a password different from the last one you entered there**; the same one is ignored, even if you have changed the password in the admin console since. The reason: this is the `wizard/config` wizard, and fnOS may pass its value again every time it calls `cmd/config_callback` (for example, when you change authorized folders). The script writes the value to `var/data/wizard-admin-password`, and the server deletes that file after handling it. The server remembers the last value entered there (only as an argon2 hash in the database), so a repeated call doesn't change your password back. A reset also clears the sign-in attempt limit, so earlier wrong guesses don't block the new password. Reinstalling doesn't help: the existing database keeps the old password. If you think someone else got into the admin console, disconnect agents, computers and devices you don't recognize as well: resetting the password doesn't do that (see "Security" in the [server README](../server/README.md#security)).

## QNAP native package (QPKG)

See [`deploy/qnap/README.md`](../deploy/qnap/README.md). Building requires QNAP's QDK; installing an unsigned package on QTS 5 must first be allowed in App Center settings. QTS packages run as admin, so the system doesn't restrict them to read-only (Tingvia itself doesn't write to media folders); for read-only at the system level, use Container Station + `:ro`.

## What's been verified, and what still needs a real NAS

Verified locally (macOS + Docker Desktop):

- Docker image: after `docker compose up`, the health check passes, the sample folder is scanned at startup, and the container can't write to the media folder mounted `:ro`.
- Single-file binary: the linux-arm64 build runs as non-root in a debian:10 container; scanning and file watching work and the media folder isn't written to (`scripts/binary-docker-smoke.sh`). The app, running in the simulator, joined a server running the darwin-arm64 build and played from it.
- SPK: package structure. In a debian container simulating DSM's folders and environment variables, ran the install wizard scripts (writing config, not overwriting on upgrade) and start / status / stop as the `tingvia` user.
- QPKG: `tingvia.sh` simulated start, config generation and stop in a container.
- FPK: built with the official fnpack; checked the manifest, archive and binary for x86-64 and ARM64. Both architectures were tested as a non-root user in a Debian 10 container for config, start/stop, admin sign-in, port conflicts and restart after upgrade (x86-64 under emulation).

Can only be verified on a real NAS:

- SPK: manual install on DSM 7, the install wizard UI, the Open button in Package Center, the `arch` string (especially whether ARM64 models accept `armv8`), firewall port rules (`port-config` in `conf/resource`), keeping data across upgrade / uninstall, whether read-only access for the system internal user `tingvia` takes effect; the install wizard's shared folder drop-down (`SYNO.Core.Share`), automatic grants via `data-share`, the `/var/packages/tingvia/shares/` links, switching shared folders in the upgrade wizard, the upgrade wizard's "New admin password", and whether the server can read and delete a file written to the package data directory by a Task Scheduler task running as root.
- QPKG: building with `qbuild`, installing an unsigned package on QTS 5, start / stop / start at boot in App Center.
- Running the x64 build on CPUs without AVX2 (J4125, Celeron, Atom) (local amd64 emulation has AVX2).
- FPK: manual install on fnOS, the install wizard, whether the `wizard/config` wizard in App settings shows up next to the authorized folders, whether `config_callback` includes `wizard_reset_password` after submitting, port substitution in the desktop iframe entry, read-only folder grants, whether `config_callback` includes the new `TRIM_DATA_ACCESSIBLE_PATHS` after granting (automatic library adding depends on it), the SDK handshake with the real desktop and `pickSharedFile` under `micro_app` (the fake fnOS follows the SDK 0.7.0 protocol), whether `api-scope` causes installation to be refused on systems before 1.2.0401, and data handling after upgrade and uninstall.
- Actual installation from each app store template (Unraid, TrueNAS, CasaOS, Umbrel); whether the app can connect directly once Umbrel's `app_proxy` lets `/api/*` through.
- Performance on real hardware: time and memory for the first scan of a large folder, hard drive sleep vs. scheduled scans, the inotify watch limit (`fs.inotify.max_user_watches`).
