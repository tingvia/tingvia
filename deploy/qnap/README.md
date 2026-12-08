# QNAP QPKG

**English** · [简体中文](README.zh-CN.md)

QDK project: `qpkg.cfg` + `shared/tingvia.sh` (service script) + per-architecture binaries (`x86_64/`, `arm_64/`, copied from `server/dist/` by `build-qpkg.sh`).

```bash
scripts/build-server.sh linux-x64 linux-arm64
deploy/qnap/build-qpkg.sh        # requires QDK's qbuild (install it on Linux / QNAP)
```

- **Installing**: App Center → Install Manually (top right) → choose the `.qpkg`. By default QTS 5 only allows apps with a digital signature: for an unsigned package, first turn on "Allow installation of applications without a valid digital signature" in App Center settings. Official releases require applying to QNAP for a signature.
- **Configuration**: after the first start, `<install dir>/tingvia.conf` is created (media folders, port, admin password). After editing it, stop and start the app in App Center. You can also add folders directly on the Libraries page in the admin console.
- **Permissions**: QTS packages run as admin (root), so the system doesn't restrict them to read-only; read-only behavior relies on Tingvia itself never writing to media folders (guaranteed by the code and covered by tests). If you want read-only at the system level too, run the Docker image in Container Station and mount with `:ro` (see `../docker-compose.yml`).
- We don't have QDK set up yet, so building with `qbuild` and installing on QTS haven't been verified; start / stop in `shared/tingvia.sh` has been tested in a Linux container that simulates QTS.
