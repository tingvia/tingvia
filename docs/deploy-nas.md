# 在 NAS 上部署 Tingvia 服务端

> 镜像 `ghcr.io/tingvia/tingvia-server`（amd64 / arm64）和单文件二进制在每次发布时由 GitHub Actions 构建，二进制在 Releases 页下载。各应用商店还没有提交，先用下面的模板自己导入。也可以在 `server/` 里 `docker build -t tingvia-server .` 自己构建，或者用 `scripts/build-server.sh` 编译单文件二进制。

所有方式都一样：

- **数据目录**（数据库、上传的文件、缓存）要可写；**媒体目录**只读就够了，Tingvia 不会往里写任何东西。
- 第一次启动用 `TINGVIA_ADMIN_PASSWORD` 设管理员密码（不设会随机生成，打印在日志里），然后打开 `http://<NAS 地址>:8080/admin/`。
- 媒体目录可以用环境变量 `TINGVIA_LIBRARIES`（分号分隔）指定，也可以之后在后台「媒体库」页添加。每个一级文件夹是一部作品，规则见 [`server/README.md`](../server/README.md#媒体库只读扫描已有的媒体目录)。
- 外网访问：iOS 要求 HTTPS（局域网地址除外），见 `server/README.md` 的「从外网访问」。

| 方式 | 适合 | 文件 |
|---|---|---|
| Docker / docker compose | 有 Docker 的 NAS：群晖 Container Manager、威联通 Container Station、飞牛 fnOS、TrueNAS SCALE、Unraid、CasaOS、Umbrel、普通 Linux | [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) |
| 群晖原生套件（SPK） | DSM 7，不想装 Container Manager 的机型 | [`deploy/synology/`](../deploy/synology) |
| 威联通原生套件（QPKG） | QTS 5 / QuTS hero | [`deploy/qnap/`](../deploy/qnap) |
| 单文件二进制 | 其他 Linux、macOS | `scripts/build-server.sh` |

支持的 CPU：x86-64（不要求 AVX2）、ARM64。**不支持 32 位 ARM**（如 DS218j、老的威联通 ARM 机型），这些机型也跑不了 Docker。

## Docker / docker compose

```bash
cp deploy/docker-compose.yml ./ && vi docker-compose.yml    # 改管理员密码、媒体目录路径
docker compose up -d
```

镜像默认 `TINGVIA_LIBRARIES=/media`，把媒体目录以 `:ro` 挂到 `/media` 即可。多个目录就挂到 `/media/有声书`、`/media/课程`，并设置 `TINGVIA_LIBRARIES=/media/有声书;/media/课程`（或者在后台分别添加，作品层级可以不同）。

镜像里没有 ffmpeg（元数据用内置的 music-metadata 读取）。有特殊格式读不出时长时，可以基于它加一层 `RUN apk add --no-cache ffmpeg`。

### 群晖 Container Manager

「项目」→「新增」→ 选一个放 compose 的文件夹 → 「创建 docker-compose.yml」粘贴上面的文件。媒体目录写 `/volume1/<共享文件夹>`。

### 威联通 Container Station

「应用程序」→「创建」→ 粘贴 compose。媒体目录写 `/share/<共享文件夹>`。

### 飞牛 fnOS

「Docker」→「Compose」→「新增项目」→ 粘贴 compose。媒体目录写 `/vol1/1000/<文件夹>`（以「文件管理」里显示的实际路径为准）。fnOS 应用中心的原生套件格式还没有研究，暂时只提供 compose。

### TrueNAS SCALE、Unraid、CasaOS、Umbrel

- TrueNAS SCALE 24.10+：[`deploy/truenas/README.md`](../deploy/truenas/README.md)（自定义应用 → 通过 YAML 安装）。
- Unraid：把 [`deploy/unraid/tingvia.xml`](../deploy/unraid/tingvia.xml) 放进 `/boot/config/plugins/dockerMan/templates-user/`，在「Docker → 添加容器」里选它。上架 Community Applications 需要一个模板仓库和论坛支持帖。
- CasaOS / ZimaOS：应用商店 →「自定义安装」→ 导入 [`deploy/casaos/docker-compose.yml`](../deploy/casaos/docker-compose.yml)。进官方商店要向 `IceWhaleTech/CasaOS-AppStore` 提 PR。
- Umbrel：[`deploy/umbrel/`](../deploy/umbrel) 是社区应用商店的格式（`umbrel-app.yml` + compose），媒体放在 Home 里的 `Tingvia` 文件夹。`app_proxy` 对 `/api/*` 放行，App 才能用自己的令牌访问。

## 群晖原生套件（SPK）

```bash
scripts/build-server.sh linux-x64 linux-arm64
deploy/synology/build-spk.sh           # 输出 server/dist/tingvia-<版本>-x86_64.spk、-armv8.spk
```

安装：

1. 套件中心 → 右上角「手动安装」→ 选对应架构的 `.spk`（Intel / AMD 机型用 x86_64，RTD1619B 等 ARM64 机型用 armv8）。未签名的第三方套件会弹出警告，确认后继续。
2. 安装向导里填媒体目录（可留空，之后在后台添加）、管理员密码、端口。
3. **给套件读媒体目录的权限（只读）**：「控制面板 → 共享文件夹」→ 选中媒体所在的共享文件夹 →「编辑 → 权限」→ 左上角下拉选「系统内部用户」→ 找到 `tingvia` → 勾「只读」→ 保存。套件以系统用户 `tingvia` 运行（不是 root），只能读到授权给它的共享文件夹，系统层面就是只读的。
4. 套件中心里点「打开」进入管理后台。

- 数据在 `/var/packages/tingvia/var/data`，配置在 `/var/packages/tingvia/var/env`（媒体目录、端口；改完在套件中心停止再启动），日志在 `/var/packages/tingvia/var/tingvia.log`。升级套件时数据和配置都保留。
- 防火墙：套件声明了 8080 端口（`tingvia.sc`），可以在「控制面板 → 安全性 → 防火墙」里按应用放行。
- QuickConnect 不支持第三方套件，外网访问请用反向代理（DSM 自带「登录门户 → 高级 → 反向代理服务器」）或 Tailscale。

## 威联通原生套件（QPKG）

见 [`deploy/qnap/README.md`](../deploy/qnap/README.md)。打包需要 QNAP 的 QDK；QTS 5 安装未签名的包要先在 App Center 设置里允许。QTS 的套件以 admin 运行，系统层面不会限制成只读（Tingvia 本身不写媒体目录）；要系统层面只读请用 Container Station + `:ro`。

## 已经验证 / 只能在真 NAS 上验证

本机（macOS + Docker Desktop）已验证：

- Docker 镜像：`docker compose up` 后健康检查通过，启动扫描示例目录，容器里写不进 `:ro` 挂载的媒体目录。
- 单文件二进制：linux-arm64 产物在 debian:10 容器里以非 root 运行，扫描、文件监听、媒体目录未被写入（`scripts/binary-docker-smoke.sh`）；darwin-arm64 产物被模拟器里的 App 加入并播放。
- SPK：打包结构；在 debian 容器里模拟 DSM 的目录和环境变量，执行安装向导脚本（写配置、升级不覆盖）、以 `tingvia` 用户启动 / 状态 / 停止。
- QPKG：`tingvia.sh` 在容器里模拟启动、生成配置、停止。

只能在真 NAS 上验证：

- SPK：DSM 7 手动安装、安装向导界面、套件中心「打开」按钮、`arch` 字符串（尤其 ARM64 机型是否认 `armv8`）、防火墙端口规则（`conf/resource` 的 `port-config`）、升级 / 卸载保留数据、系统内部用户 `tingvia` 的只读授权是否生效。
- QPKG：`qbuild` 出包、QTS 5 上安装未签名包、App Center 启动 / 停止 / 开机自启。
- x64 产物在不支持 AVX2 的 CPU（J4125、赛扬、凌动）上运行（本机的 amd64 模拟带 AVX2）。
- 各应用商店模板（Unraid、TrueNAS、CasaOS、Umbrel、fnOS）的实际安装；Umbrel 的 `app_proxy` 放行 `/api/*` 后 App 能否直连。
- 真实硬件的性能：首次扫描大目录的耗时和内存、机械盘休眠与定时扫描、inotify 句柄上限（`fs.inotify.max_user_watches`）。
