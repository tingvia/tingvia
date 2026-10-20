# Tingvia Server

自托管的有声书、课程、剧集内容服务端，配合 Tingvia App（iPhone / iPad / CarPlay / Apple TV）使用。
把 NAS 上已有的有声书、网课、视频目录直接变成可以续播的书库：文件夹就是作品，改名、移动都不丢进度。

*Self-hosted server for audiobooks, courses and series. Point it at the folders you already have on your NAS; the Tingvia app picks up where you left off. The protocol is open — any server that implements [`spec/openapi.yaml`](spec/openapi.yaml) works with the app.*

> **状态：公开测试版（0.9）。** 协议 1.0 已冻结（只加不改）；服务端还在收集真实 NAS 上的反馈，升级前会自动备份数据库。

## 特点

- **只读扫描已有目录**：不复制、不改动你的文件。一集可以同时有视频和纯音频版（共用进度），讲义 PDF / EPUB 作为附件。
- **系列识别**：`作者/系列/1. 书名/` 自动成系列，按卷排序。
- **一个服务端多个地址**：局域网和外网地址都写进二维码，App 在家走局域网、出门走外网，自动切换。
- **轻量**：单个进程 + SQLite。Docker 镜像，或者不装任何依赖的单文件二进制（群晖、威联通原生套件）。
- **Web 管理后台**：作品、设备、邀请码、媒体库都在浏览器里管理。

## 快速开始

```bash
docker run -d --name tingvia -p 8080:8080 \
  -v ./data:/data -v /你的媒体目录:/media:ro \
  -e TINGVIA_ADMIN_PASSWORD='换成你的密码' \
  ghcr.io/tingvia/tingvia-server:latest
```

打开 `http://<NAS 地址>:8080/admin/`，在「邀请」里生成二维码，用 App 扫码加入。

更多部署方式（docker compose、群晖、威联通、Unraid、TrueNAS、CasaOS、Umbrel、飞牛）见 [`docs/deploy-nas.md`](docs/deploy-nas.md)，环境变量和媒体库规则见 [`server/README.md`](server/README.md)。

## 目录

| 目录 | 内容 | 许可 |
|---|---|---|
| `server/` | 服务端（Bun + Hono + SQLite） | AGPL-3.0 |
| `spec/` | 客户端协议（OpenAPI）和导入规则用例 | MIT |
| `deploy/` | 各 NAS 平台的打包和模板 | AGPL-3.0 |
| `scripts/` | 构建和测试脚本 | AGPL-3.0 |

## 许可

服务端以 [GNU AGPL-3.0](LICENSE) 发布：可以自由使用、修改、自己部署；如果你把修改过的版本作为网络服务提供给别人，需要同样公开源代码。
协议文档 `spec/` 以 MIT 发布，欢迎实现自己的服务端或客户端。

Tingvia App 是独立的闭源应用，不在本仓库。

## 参与

- 问题和建议：[Issues](https://github.com/tingvia/tingvia/issues)
- 安全问题请不要公开提 issue，见 [SECURITY.md](SECURITY.md)
- 提交代码前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)（需要签署 [CLA](CLA.md)）
