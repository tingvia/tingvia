# TrueNAS SCALE (24.10 and later, Docker-based)

**English** · [简体中文](README.zh-CN.md)

Apps → Discover Apps → Custom App (top right) → Install via YAML, paste [`../docker-compose.yml`](../docker-compose.yml), and change the two paths to your dataset paths:

```yaml
    volumes:
      - /mnt/tank/apps/tingvia:/data
      - /mnt/tank/media:/media:ro
```

- The dataset for the data directory must be writable by the container user (it runs as root by default).
- Getting into the official TrueNAS catalog means opening a PR against the `truenas/apps` repository (`app.yaml` + `questions.yaml` + templates); that's for later.
