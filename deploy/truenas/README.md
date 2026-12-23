# TrueNAS SCALE (24.10 and later, Docker-based)

**English** · [简体中文](README.zh-CN.md)

Apps → Discover Apps → Custom App (top right) → Install via YAML, paste [`../docker-compose.yml`](../docker-compose.yml), and change the two paths to your dataset paths:

```yaml
    volumes:
      - /mnt/tank/apps/tingvia:/data
      - /mnt/tank/media:/media:ro
```

- The dataset for the data directory is handed to the user the server runs as: its current owner, or 1000 if that is root. To use the built-in `apps` user, set `PUID: "568"` and `PGID: "568"` and give that user read access to the media dataset.
- Getting into the official TrueNAS catalog means opening a PR against the `truenas/apps` repository (`app.yaml` + `questions.yaml` + templates); that's for later.
