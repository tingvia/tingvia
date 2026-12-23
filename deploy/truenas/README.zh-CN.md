# TrueNAS SCALE（24.10 及以后，基于 Docker）

[English](README.md) · **简体中文**

应用 →「发现应用」→ 右上角「自定义应用」→「通过 YAML 安装」，粘贴 [`../docker-compose.yml`](../docker-compose.yml)，把两处路径改成数据集路径：

```yaml
    volumes:
      - /mnt/tank/apps/tingvia:/data
      - /mnt/tank/media:/media:ro
```

- 数据目录的数据集会交给运行服务端的用户：沿用它现在的属主，属主是 root 就用 1000。想用系统自带的 `apps` 用户，就设 `PUID: "568"`、`PGID: "568"`，并给它媒体数据集的读取权限。
- 进 TrueNAS 官方目录需要向 `truenas/apps` 仓库提 PR（`app.yaml` + `questions.yaml` + 模板），以后再做。
