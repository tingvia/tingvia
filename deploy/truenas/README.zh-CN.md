# TrueNAS SCALE（24.10 及以后，基于 Docker）

[English](README.md) · **简体中文**

应用 →「发现应用」→ 右上角「自定义应用」→「通过 YAML 安装」，粘贴 [`../docker-compose.yml`](../docker-compose.yml)，把两处路径改成数据集路径：

```yaml
    volumes:
      - /mnt/tank/apps/tingvia:/data
      - /mnt/tank/media:/media:ro
```

- 数据目录的数据集要允许容器用户写入（默认 root 运行）。
- 进 TrueNAS 官方目录需要向 `truenas/apps` 仓库提 PR（`app.yaml` + `questions.yaml` + 模板），以后再做。
