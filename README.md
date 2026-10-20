<div align="center">

# Tingvia Server

**把 NAS 上的有声书、网课、剧集，变成一个点开就续播的私人书库。**

自托管服务端 · 配合 Tingvia App（iPhone / iPad / CarPlay / Apple TV）

[![CI](https://github.com/tingvia/tingvia/actions/workflows/ci.yml/badge.svg)](https://github.com/tingvia/tingvia/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-f0a640)](LICENSE)
[![Protocol: 1.0](https://img.shields.io/badge/protocol-1.0-0b0c0f)](spec/openapi.yaml)
![Status: beta](https://img.shields.io/badge/status-0.9%20beta-9a5a08)

[快速开始](#快速开始) · [功能](#功能) · [部署](#部署到-nas) · [常见问题](#常见问题) · [English](#english)

<br>

<img src="docs/images/app-home-dark.jpg" width="250" alt="继续收听">&nbsp;&nbsp;
<img src="docs/images/app-player-dark.jpg" width="250" alt="播放页">&nbsp;&nbsp;
<img src="docs/images/app-series-dark.jpg" width="250" alt="系列">

</div>

---

你的硬盘里大概有这样一些东西：几十部有声书、买过的网课视频、讲义 PDF、孩子听的故事。它们散落在文件夹里，用通用播放器打开，每次都要找上次听到哪一集、哪一分钟。

Tingvia 服务端读取这些文件夹，**不复制、不改动任何文件**，整理成作品、集和系列；Tingvia App 记住每部作品听到哪里，在手机、车上、电视上点开就接着放。

## 功能

### 书库：文件夹就是作品

- **只读扫描已有目录**。每个文件夹是一部作品，文件按自然顺序排成集（`第2章` 排在 `第10章` 前面）。媒体目录可以只读挂载，Tingvia 不会往里写任何东西。
- **改名、移动不丢进度**。文件和文件夹改名、挪到别的目录、拿走 30 天内再放回来，App 里的进度、书架、下载照常接上。
- **系列自动识别**。`作者/系列/1. 第一卷/`、`2. 第二卷/` 自动归成一个系列，按卷排序，听完一卷接着下一卷。
- **一集多种形式**。同名的 `第1课.mp4` 和 `第1课.m4a` 合并成同一集、共用进度：在家看视频，出门切成纯音频接着听。同名的 PDF / EPUB 作为讲义附件。
- **防误删**。硬盘没挂上、目录读不了时不做任何改动；一次要删掉大量作品时，先等你在后台确认。
- 支持 `mp3` `m4a` `m4b` `aac` `flac` `wav` `aiff` `caf`，视频 `mp4` `m4v` `mov`，文档 `pdf` `epub`。m4b 内嵌章节、内嵌封面都能读出来。

### 听：在哪儿都能接着放

Tingvia App 负责播放（App 单独发布，不在本仓库）：

- 每部作品单独记住听到哪一集、哪一秒；首页「继续收听」一点就放。
- CarPlay、锁屏控制、Siri 和快捷指令（「用 Tingvia 继续收听」）。
- 离线下载，倍速，睡眠定时（按分钟或本集结束）。
- PDF / EPUB 阅读器，可以用系统语音朗读。
- Apple TV 频道模式：给家里老人用，打开就放，遥控器上下键换台。
- 进度和书架只存在你自己的设备上（可以用 iCloud 在设备之间同步），**服务端不保存任何收听记录**。

### 连接：在家、在外都一样

- **邀请码加入**。后台生成二维码，家人用 App 扫一下就能加入，每台设备单独管理、随时移除。
- **一个服务端多个地址**。局域网地址和外网地址都写进二维码：在家走局域网（快、不耗流量），出门自动换到外网，换地址前会先验证对方真的是你的服务器。
- 外网访问用你自己的方案：Tailscale、群晖 / 绿联等 NAS 自带的远程访问、frp、自有域名加反向代理都可以。

<table>
  <tr>
    <td width="50%"><img src="docs/images/admin-libraries-light.png" alt="后台：媒体库"></td>
    <td width="50%"><img src="docs/images/admin-access-light.png" alt="后台：邀请二维码"></td>
  </tr>
  <tr>
    <td align="center">Web 管理后台：媒体库</td>
    <td align="center">扫码加入</td>
  </tr>
</table>

<div align="center">
<img src="docs/images/app-home-light.jpg" width="250" alt="浅色：继续收听">&nbsp;&nbsp;
<img src="docs/images/app-work-dark.jpg" width="250" alt="作品页">&nbsp;&nbsp;
<img src="docs/images/app-player-light.jpg" width="250" alt="浅色：播放页">
<br><sub>深色和浅色都有。没有封面的作品，App 会按类型画一张书封。</sub>
</div>

## 快速开始

需要一台装了 Docker 的机器（NAS、迷你主机、树莓派都可以，支持 amd64 和 arm64）。

```bash
docker run -d --name tingvia --restart unless-stopped \
  -p 8080:8080 \
  -v /path/to/tingvia-data:/data \
  -v /path/to/有声书:/media:ro \
  -e TINGVIA_ADMIN_PASSWORD='换成你自己的密码' \
  ghcr.io/tingvia/tingvia-server:latest
```

1. 打开 `http://<机器的地址>:8080/admin/`，用上面的密码登录。`/media` 下的文件夹会自动扫描成作品。
2. 在「设备与邀请」里生成一个邀请，出现二维码。
3. 在 Tingvia App 里扫码加入。家人也扫同一个码（邀请码可以设使用次数和有效期）。

<details>
<summary>用 docker compose</summary>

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
      - /volume1/有声书:/media/有声书:ro
      - /volume1/课程:/media/课程:ro
    environment:
      TINGVIA_ADMIN_PASSWORD: "换成你自己的密码"
      TINGVIA_LIBRARIES: "/media/有声书;/media/课程"
      # 外网地址（写进二维码）和局域网地址
      # TINGVIA_PUBLIC_URL: "https://audio.example.com"
      # TINGVIA_LAN_URL: "http://192.168.1.10:8080"
```

完整的模板见 [`deploy/docker-compose.yml`](deploy/docker-compose.yml)。
</details>

<details>
<summary>不用 Docker：单文件二进制</summary>

在 [Releases](https://github.com/tingvia/tingvia/releases) 下载对应平台的文件（`linux-x64`、`linux-arm64`、`darwin-arm64`），自带数据库、管理后台，不需要装任何依赖：

```bash
gunzip tingvia-server-*-linux-x64.gz && chmod +x tingvia-server-*-linux-x64
TINGVIA_DATA_DIR=/var/lib/tingvia TINGVIA_LIBRARIES=/volume1/有声书 ./tingvia-server-*-linux-x64
```

x64 版本不要求 AVX2，群晖 J4125、威联通赛扬 / 凌动都能运行。
</details>

## 文件夹怎么放

默认每个一级文件夹是一部作品。按「作者 / 书名」或「作者 / 系列 / 书名」组织的，在后台把媒体库的作品层级改成 2 或 3：

```
有声书/                          ← 媒体库（作品层级 2：作者/书名）
├── 鲁迅/
│   ├── 呐喊/                    ← 一部作品，作者「鲁迅」
│   │   ├── cover.jpg            ← 封面（没有就用音频内嵌的）
│   │   ├── 01 自序.m4a
│   │   └── 02 狂人日记.m4a
│   └── 朝花夕拾.m4b             ← 单个文件也是一部作品，m4b 的内嵌章节照常显示
└── Arthur Conan Doyle/
    └── Sherlock Holmes/         ← 子文件夹带卷号：自动成为系列
        ├── 1. A Study in Scarlet/
        └── 2. The Sign of the Four/

课程/
└── 古典诗词十讲/
    ├── 01 诗经.mp4              ← 视频（主资源）
    ├── 01 诗经.m4a              ← 同名音频：同一集，共用进度
    └── 01 诗经.pdf              ← 同名讲义：附件
```

完整规则见 [`server/README.md`](server/README.md#媒体库只读扫描已有的媒体目录)。不想整理文件夹的，也可以在后台直接上传。

## 部署到 NAS

| 平台 | 方式 |
|---|---|
| 群晖 DSM 7 | 原生套件（SPK）或 Container Manager |
| 威联通 QTS / QuTS | 原生套件（QPKG）或 Container Station |
| Unraid | Community Applications 模板 |
| TrueNAS SCALE | 自定义应用 |
| CasaOS / ZimaOS | 自定义安装（导入 compose） |
| Umbrel | 社区应用商店 |
| 飞牛 fnOS、绿联、极空间 | Docker |

每个平台的步骤见 [`docs/deploy-nas.md`](docs/deploy-nas.md)。

**从外网访问**：iOS 要求外网地址使用 HTTPS。最省事的是 [Tailscale](https://tailscale.com)；也可以用 Caddy / Nginx / 群晖反向代理加证书，或 Cloudflare Tunnel。放在反向代理后面时请设置 `TINGVIA_TRUST_PROXY=1`。详见 [`server/README.md`](server/README.md#从外网访问)。

## 常见问题

<details>
<summary><b>要付费吗？</b></summary>

服务端永远免费、开源，没有功能阉割，也没有账号和授权码。Tingvia App 免费下载，核心功能（连接服务端、续播、书架、CarPlay、阅读）免费；另有可选的 Pro 功能，只在 App 里购买，与服务端无关。
</details>

<details>
<summary><b>我的文件和收听记录会上传到哪里吗？</b></summary>

不会。服务端跑在你自己的机器上，没有遥测、不连接任何第三方服务。App 直接连你的服务端，收听进度只保存在你的设备和你自己的 iCloud 里。
</details>

<details>
<summary><b>和 Audiobookshelf、Jellyfin、Plex 有什么不同？</b></summary>

它们都很好。Tingvia 更窄、更专注：有声书、课程、讲义这类「要记住听到哪里」的内容；一集可以同时有视频、音频、讲义并共用进度；服务端只读你的目录，不需要整理成特定格式；App 为 iPhone、CarPlay、Apple TV 做了深度适配。
</details>

<details>
<summary><b>可以用别的客户端，或者自己写一个服务端吗？</b></summary>

可以。客户端和服务端之间的协议是公开的：[`spec/openapi.yaml`](spec/openapi.yaml)（MIT 许可）。实现了这份协议的服务端都能被 Tingvia App 接入；协议的兼容规则见其中「兼容与版本」。
</details>

<details>
<summary><b>需要多少资源？</b></summary>

一个进程加一个 SQLite 文件。小型书库空闲时内存 40～60 MB，不转码，空闲时不占 CPU。默认每天做一次全量对账，其余时间靠文件监听，机械硬盘可以正常休眠。
</details>

<details>
<summary><b>怎么升级、备份？</b></summary>

拉新镜像后重启即可；有数据库变更时会先自动备份旧库。需要备份的只有数据目录（`/data`），见 [`server/README.md`](server/README.md#升级与备份)。
</details>

## 参与

- 遇到问题、想要新功能：[提 issue](https://github.com/tingvia/tingvia/issues)
- 安全问题请走私密渠道：[SECURITY.md](SECURITY.md)
- 贡献代码：[CONTRIBUTING.md](CONTRIBUTING.md)（第一次提交 PR 时需要签署 [CLA](CLA.md)）

```bash
cd server && bun install
bun run dev      # http://localhost:8080/admin/
bun test         # 单元、接口、协议一致性、升级测试
```

## 许可

| 目录 | 内容 | 许可 |
|---|---|---|
| `server/`、`deploy/`、`scripts/` | 服务端、打包模板、脚本 | [AGPL-3.0](LICENSE) |
| `spec/` | 客户端协议、导入规则用例 | [MIT](spec/LICENSE) |

可以自由使用、修改、部署；把修改过的服务端作为网络服务提供给别人时，需要同样公开源代码。Tingvia App 是独立的闭源应用。

截图中的作品均为公版作品，音频为静音示例。

---

## English

**Tingvia Server** turns the audiobooks, courses and video series already sitting on your NAS into a private library that remembers where you left off. It scans your folders read-only (a folder is a work, files become episodes, numbered sub-folders become a series), never modifies your files, and keeps IDs stable across renames and moves so progress survives reorganizing. A video and an audio file with the same name become one episode with a shared timeline: watch at home, keep listening in the car.

It pairs with the **Tingvia app** for iPhone, iPad, CarPlay and Apple TV (distributed separately). Family members join by scanning an invite QR code; each device can be revoked individually. One server can advertise several addresses (LAN + internet) and the app switches automatically, verifying the server's identity before sending credentials. Listening progress lives only on your devices (optionally synced through your own iCloud) — the server keeps no listening history and has no telemetry.

```bash
docker run -d --name tingvia -p 8080:8080 \
  -v ./data:/data -v /path/to/audiobooks:/media:ro \
  -e TINGVIA_ADMIN_PASSWORD='change-me' \
  ghcr.io/tingvia/tingvia-server:latest
```

Then open `http://<host>:8080/admin/`. Single-file binaries for linux-x64 / linux-arm64 / macOS are on the Releases page; NAS packages and templates (Synology, QNAP, Unraid, TrueNAS, CasaOS, Umbrel) are in [`deploy/`](deploy).

The client protocol is open ([`spec/openapi.yaml`](spec/openapi.yaml), MIT) — any server implementing it works with the app. The server is licensed under AGPL-3.0. The UI and docs are currently Chinese-first; English contributions are welcome.
