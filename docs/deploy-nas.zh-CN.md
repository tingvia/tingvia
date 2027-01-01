# 在 NAS 上部署 Tingvia 服务端

[English](deploy-nas.md) · **简体中文**

> 镜像 `ghcr.io/tingvia/tingvia-server`（amd64 / arm64）、单文件二进制、群晖 SPK 和飞牛 FPK 在每次发布时由 GitHub Actions 构建，二进制和安装包在 Releases 页下载。各应用商店还没有提交，先用下面的模板自己导入。也可以在 `server/` 里 `docker build -t tingvia-server .` 自己构建，或者用 `scripts/build-server.sh` 编译单文件二进制。

所有方式都一样：

- **数据目录**（数据库、上传的文件、缓存）要可写；**媒体目录**只读就够了，Tingvia 不会往里写任何东西。
- 第一次启动用 `TINGVIA_ADMIN_PASSWORD` 设管理员密码（不设会随机生成，打印在日志里），然后打开 `http://<NAS 地址>:8080/admin/`。
- 媒体目录可以在后台「媒体库」页添加。Docker 和直接启动的服务还可以用环境变量 `TINGVIA_LIBRARIES`（分号分隔）指定。每个一级文件夹默认是一部作品，规则见 [`server/README.zh-CN.md`](../server/README.zh-CN.md#媒体库只读扫描已有的媒体目录)。
- 外网访问：iOS 要求 HTTPS（局域网地址除外），见 [`server/README.zh-CN.md`](../server/README.zh-CN.md#从外网访问) 的「从外网访问」。

| 方式 | 适合 | 文件 |
|---|---|---|
| Docker / docker compose | 有 Docker 的 NAS：群晖 Container Manager、威联通 Container Station、飞牛 fnOS、TrueNAS SCALE、Unraid、CasaOS、Umbrel、普通 Linux、云服务器 | [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) |
| 群晖原生套件（SPK） | DSM 7，不想装 Container Manager 的机型 | [`deploy/synology/`](../deploy/synology) |
| 飞牛原生套件（FPK） | fnOS，手动安装，无需 Docker | [`deploy/fnos/`](../deploy/fnos) |
| 威联通原生套件（QPKG） | QTS 5 / QuTS hero | [`deploy/qnap/`](../deploy/qnap) |
| 单文件二进制 | 其他 Linux、macOS | `scripts/build-server.sh` |

支持的 CPU：x86-64（不要求 AVX2）、ARM64。**不支持 32 位 ARM**（如 DS218j、老的威联通 ARM 机型），这些机型也跑不了 Docker。

## Docker / docker compose

```bash
cp deploy/docker-compose.yml ./ && vi docker-compose.yml    # 改管理员密码、媒体目录路径
docker compose up -d
```

把媒体目录以 `:ro` 挂到 `/media` 即可。多个目录就分别挂到 `/media/有声书`、`/media/课程`，第一次启动时每个挂载点自动成为一个媒体库（里面都有子文件夹才会分开；有一个没有时，整个 `/media` 算一个）。之后在后台改名、改层级、改目录、删除都行，不会再被加回来；以后新挂的目录，到后台「媒体库 → 添加目录」里加。想固定写在部署配置里的，仍可以用 `TINGVIA_LIBRARIES`。

镜像里自带 ffmpeg / ffprobe：元数据先用内置的 music-metadata 读取，读不出时长、章节时用 ffprobe 补，视频没有封面时用 ffmpeg 取一帧。

### 以哪个用户运行

容器里的服务端不以 root 运行。容器启动时先把 `/data` 交给一个普通用户，再切换成它：

- 默认用数据目录现在的属主，属主是 root 就用 `1000:1000`；这个用户读不了媒体目录时，改用媒体目录的属主。结果写在日志里：`Running as user 1000:1000`。
- 想自己指定，就设 `PUID` 和 `PGID`（在主机上运行 `id` 查看），这个用户要能读媒体目录。
- 找不到合适的用户时仍以 root 运行，并在日志里警告，这样升级不会让作品突然离线；设好 `PUID` 和 `PGID` 就能解决。确实要用 root，设 `PUID=0`。
- 用 `docker run --user`（compose 里的 `user:`）时什么都不改，数据目录要事先允许这个用户写入。去掉了全部 capability（`cap_drop: ALL`）时用这种方式。
- 使用 host 网络时，普通用户不能监听 1024 以下的端口。

### 群晖 Container Manager

「项目」→「新增」→ 选一个放 compose 的文件夹 → 「创建 docker-compose.yml」粘贴上面的文件。媒体目录写 `/volume1/<共享文件夹>`。

### 威联通 Container Station

「应用程序」→「创建」→ 粘贴 compose。媒体目录写 `/share/<共享文件夹>`。

### 飞牛 fnOS

「Docker」→「Compose」→「新增项目」→ 粘贴 compose。媒体目录写 `/vol1/1000/<文件夹>`（以「文件管理」里显示的实际路径为准）。

### TrueNAS SCALE、Unraid、CasaOS、Umbrel

- TrueNAS SCALE 24.10+：[`deploy/truenas/README.zh-CN.md`](../deploy/truenas/README.zh-CN.md)（自定义应用 → 通过 YAML 安装）。
- Unraid：把 [`deploy/unraid/tingvia.xml`](../deploy/unraid/tingvia.xml) 放进 `/boot/config/plugins/dockerMan/templates-user/`，在「Docker → 添加容器」里选它。上架 Community Applications 需要一个模板仓库和论坛支持帖。
- CasaOS / ZimaOS：应用商店 →「自定义安装」→ 导入 [`deploy/casaos/docker-compose.yml`](../deploy/casaos/docker-compose.yml)。进官方商店要向 `IceWhaleTech/CasaOS-AppStore` 提 PR。
- Umbrel：[`deploy/umbrel/`](../deploy/umbrel) 是社区应用商店的格式（`umbrel-app.yml` + compose），媒体放在 Home 里的 `Tingvia` 文件夹。`app_proxy` 对 `/api/*` 放行，App 才能用自己的令牌访问。

### 云服务器

没有常开的电脑或 NAS，也可以租一台 Linux 云服务器。家人在哪里都能连，代价是每月的租金，而且文件要先传上去。

**怎么选**

- 系统选 Ubuntu 或 Debian，x86-64、ARM64 都行，能装 Docker 就可以。
- 先看**硬盘**和**流量**：128 kbps 的有声书每小时约 58 MB，100 小时约 6 GB；视频课大得多。听一遍就要走一遍同样大小的流量。
- 要有一个域名。iOS 连外网地址必须用 HTTPS，证书是发给域名的。
- 服务器在中国大陆时，域名要先完成 ICP 备案，才能用它对外提供网页服务；香港和海外的服务器不用备案。

**步骤**

1. 在域名服务商那里加一条 A 记录，比如 `audio.example.com`，指向服务器的公网 IP。云服务商的安全组（防火墙）除了 SSH，只放行 80 和 443，**不要放行 8080**。
2. 装好 Docker，启动服务端。端口只绑在本机，外面必须经过 HTTPS：

   ```bash
   docker run -d --name tingvia --restart unless-stopped \
     -p 127.0.0.1:8080:8080 \
     -v /srv/tingvia/data:/data \
     -v /srv/tingvia/media:/media:ro \
     -e TINGVIA_ADMIN_PASSWORD='换成你自己的强密码' \
     -e TINGVIA_PUBLIC_URL='https://audio.example.com' \
     ghcr.io/tingvia/tingvia-server:latest
   ```

3. 装 [Caddy](https://caddyserver.com/docs/install)，它会自动申请和续期证书。把 `/etc/caddy/Caddyfile` 改成下面这样，再运行 `sudo systemctl reload caddy`：

   ```
   audio.example.com {
       reverse_proxy localhost:8080
   }
   ```

4. 打开 `https://audio.example.com/admin/` 登录。有声书可以在后台直接上传；文件多的话，在自己电脑上用 `rsync -av 有声书/ 用户名@服务器:/srv/tingvia/media/` 传，传完在「媒体库」里重新扫描（这个用户要能写入 `/srv/tingvia/media`）。
5. 在「设备与邀请」里生成二维码，用手机扫。

服务器在公网上，访问方式请保持「邀请码」或「私密」，不要设成公开；只放你有权使用的内容。

## 群晖原生套件（SPK）

每个 [Release](https://github.com/tingvia/tingvia/releases) 都附带打好的 `tingvia-<版本>-<修订号>-x86_64.spk` 和 `-armv8.spk`。自己打包：

```bash
scripts/build-server.sh linux-x64 linux-arm64
deploy/synology/build-spk.sh           # 输出 server/dist/tingvia-<版本>-<修订号>-x86_64.spk、-armv8.spk
```

安装：

1. 套件中心 → 右上角「手动安装」→ 选对应架构的 `.spk`（Intel / AMD 机型用 x86_64，RTD1619B 等 ARM64 机型用 armv8）。未签名的第三方套件会弹出警告，确认后继续。
2. 安装向导里选**媒体所在的共享文件夹**（下拉列表列出本机的共享文件夹），再填管理员密码和端口。安装时 DSM 按 `conf/resource` 的 `data-share` 自动给系统内部用户 `tingvia` 这个文件夹的**只读**权限，不用再去控制面板。套件以 `tingvia` 运行（不是 root），只能读到授权给它的共享文件夹，系统层面就是只读的。
3. 套件中心里点「打开」，或从 DSM 主菜单点击 Tingvia 图标，进入管理后台。选的共享文件夹已经是第一个媒体库，正在扫描（启动脚本从 `/var/packages/tingvia/shares/<名字>` 解析出实际卷路径，交给服务端加上，见下）。扫描完成后在后台生成邀请二维码，用手机 Tingvia 扫码加入。
4. **再加别的文件夹**：后台「媒体库 → 添加目录 → 浏览…」直接列出所有共享文件夹，没授权的标「未授权」，点开有授权步骤（控制面板 → 共享文件夹 → 编辑 → 权限 → 系统内部用户 → `tingvia` → 只读），授权后点「刷新」就能选。升级套件时向导也会再问一次共享文件夹，换一个新的会同样自动授权并加成媒体库，原来的媒体库保留。也可以手填实际卷路径（如 `/volume2/有声书`）或直接访问 `http://<NAS 局域网 IP>:<端口>/admin/`。

- 自动授权的细节（DSM 7 data-share）：共享文件夹已存在时只追加 `tingvia` 的只读权限，不动其他用户的；`once` 没开，所以每次启动都会重新套用（在控制面板拿掉后下次启动会加回来）。卸载套件**不会**收回这个权限，也不会删共享文件夹，需要时到控制面板手动拿掉 `tingvia`。
- 向导选的共享文件夹名记在 `var/media-share`（升级向导的默认值）；`var/media-share.pending` 表示还没交给服务端。服务端在数据目录里看到 `pending-libraries`（一行一个路径）就加成普通媒体库并删掉这个文件，后台删掉的媒体库不会被加回来。

- 数据库和网页上传文件在 `/var/packages/tingvia/var/data`。DSM 将套件的 `var` 链接到安装卷的 `@appdata/tingvia`。端口配置在 `var/env`，日志在 `var/tingvia.log`。安装向导填的初始管理员密码不进 `env`，单独写在 `var/initial-password`（只有套件用户可读），服务端第一次启动成功（存进数据库）后删掉；0.10.0 及以前写进 `env` 的那一行在升级时自动拿掉。套件升级沿用这些数据。媒体库的共享文件夹继续由用户维护，Tingvia 只读扫描。旧版安装向导登记过的媒体库可在后台直接修改。
- 防火墙：套件声明了 8080 端口（`tingvia.sc`），可以在「控制面板 → 安全性 → 防火墙」里按应用放行。
- **忘记管理员密码**：登录页点「忘记密码？」有同样的步骤。DSM 7 没有给套件的设置向导，所以有两条路：
  - 「控制面板 → 任务计划 → 新增 → 触发的任务 → 用户定义的脚本」，「常规」里用户选 `root`，「任务设置」的脚本填 `printf '%s' '新密码' > /var/packages/tingvia/var/data/reset-admin-password`（密码里不要有单引号），保存后选中它点「运行」。服务端 15 秒内重设、删掉这个文件，所有后台登录失效。完事把这个任务删掉（脚本里有明文密码）。
  - 升级套件时，升级向导第二项「新管理员密码」填上（留空不改），`deploy/synology/scripts/postupgrade` 把它写进同一个文件，启动时重设。
  - 怀疑有别人进过后台时，还要去断开不认识的 AI 助手、电脑和设备，重设密码不会断开它们（见[服务端 README](../server/README.zh-CN.md#安全)「安全」一节）。
- QuickConnect 不支持第三方套件，外网访问请用反向代理（DSM 自带「登录门户 → 高级 → 反向代理服务器」）或 Tailscale。

## 飞牛原生套件（FPK）

每个 [Release](https://github.com/tingvia/tingvia/releases) 都附带打好的 `tingvia-<版本>-fnos-x86.fpk` 和 `-fnos-arm.fpk`（项目还没有飞牛开发者证书，目前是不签名的包）。自己打包：

构建时将[飞牛官方 fnpack](https://developer.fnnas.com/) 加入 PATH，或用 `FNPACK` 指定其绝对路径。fnpack 1.3 起默认用开发者证书签名（先 `fnpack cert import -key developer.key -crt developer.crt`）；还没有证书时可以 `FNPACK_NOSIGN=1` 打不签名的包，只适合本地调试，飞牛系统安装时可能提示或拒绝。

```bash
scripts/build-server.sh linux-x64 linux-arm64
deploy/fnos/build-fpk.sh
```

安装包生成在 `server/dist/`。Intel / AMD 选 `tingvia-<版本>-fnos-x86.fpk`，ARM64 选 `tingvia-<版本>-fnos-arm.fpk`。也可给打包脚本传入 `x86` 或 `arm`，只生成对应架构。套件声明的最低系统版本为 fnOS 1.1.8，因为桌面入口使用安装向导填写的端口。

1. 打开飞牛「应用中心 → 手动安装」，选择对应的 FPK。在安装向导中输入服务端口（默认 8080，已占用时可换一个）和初始管理员密码。
2. 从飞牛桌面打开 Tingvia（在飞牛的窗口里打开，入口是 `app/ui/config` 的 `type: iframe`），用安装时设置的密码登录。
3. **授权媒体文件夹，两种方式任选：**
   - **在 Tingvia 里直接选（fnOS 1.2.0401 起，管理员）**：「媒体库 → 添加目录 → 浏览… → 选择文件夹授权…」弹出飞牛自己的文件夹选择框，选好后飞牛直接把目录授权给 Tingvia，Tingvia 马上把它加成媒体库并扫描。
   - **在应用设置里授权**：到 Tingvia 的「应用设置 → 授权目录」添加文件夹，权限选「只读」。授权变化时飞牛调用 `cmd/config_callback`，`app/sync-paths.sh` 把 `TRIM_DATA_ACCESSIBLE_PATHS` 写进 `var/accessible-paths`，**新授权的**目录追加到 `var/data/pending-libraries`，服务端 15 秒内加成媒体库并扫描（服务不重启）。
4. 扫描完成后在后台生成邀请二维码，用手机 Tingvia 扫码加入。之后「添加目录 → 浏览…」从已授权的文件夹开始列；取消授权不会删媒体库，只是扫描时报读不到。

飞牛的安装向导没有文件夹选择组件，填路径也不会授权，所以授权只能在装好之后做。

**飞牛文件夹选择框是怎么接的**（`server/admin/src/fnos.ts`）：
- `manifest` 写 `micro_app=true`，`config/resource` 声明 `api-scope: ["trim.file.sharedAccess"]`。
- 后台在飞牛窗口（iframe）里时，用飞牛 JS SDK `@trimjs/web-app` 和桌面握手，调 `pickSharedFile`，返回的目录交给 `POST /admin/api/libraries/import` 加成媒体库。服务端设了 `TINGVIA_NAS=fnos` 时，后台的 CSP 只允许同一主机名上的飞牛桌面嵌入（5666 / 5667 端口，或不带端口的 80 / 443；`frame-ancestors 'self' http://<主机> https://<主机> http://<主机>:5666 …`），别的网站和 NAS 上别的应用都嵌不进来。用别的端口打开飞牛桌面（在飞牛里改过，或路由器转发）时，在「应用设置」的「飞牛桌面端口」里填：回调写进 `var/desktop-ports`（`TINGVIA_NAS_DESKTOP_PORTS_FILE`），服务端每次现读。
- 浏览列表里的已授权目录 = `var/accessible-paths`（应用设置）+ 开放 API `trim.file.getSharedAccessibleFolders`（选择框授权的；服务端经 `/var/run/trim_open_gateway_apiscope.socket` 调用，令牌用启动时注入的 `TRIM_API_TOKEN`）。
- 单独的浏览器标签页（直接访问 `http://<NAS>:<端口>/admin/`）连不上飞牛桌面，没有「选择文件夹授权…」按钮，提示到飞牛桌面里打开。SDK 的 `openAppAuth` 在独立页面里会跳到本页同源的 `/app-auth/`，Tingvia 的端口上没有这个地址，所以不用；要用得改成统一网关（`/app/tingvia`），这一版没做。
- **已知限制**：用 https 访问飞牛（如 5667 端口、FN Connect）时，浏览器会拦下 https 页面里的 http iframe，Tingvia 窗口打不开；这时直接访问 `http://<NAS>:<端口>/admin/`，用「应用设置」授权。
- 端到端测试：`scripts/fnos-e2e.sh`（Docker，假飞牛模拟开放 API 和桌面的 penpal 握手，Playwright 在 iframe 里操作；连不上 Docker Hub / npm 时用环境变量 `BUN_IMAGE`、`PW_IMAGE`、`NPM_REGISTRY` 换镜像源）。

数据库、上传文件和缓存放在 `/var/apps/tingvia/var/data`，端口配置和服务日志分别在 `var/port` 和 `var/tingvia.log`。应用以专用套件用户运行。升级沿用已有数据、端口和管理员密码。密码可在 Tingvia 后台修改。

**忘记管理员密码**：到「应用中心 → Tingvia → 应用设置」，在「重设管理员密码」里填新密码（至少 8 个字符）并确定。15 秒内生效，所有后台登录失效，不用重启（服务没在运行就下次启动时重设）。**以后要在这里再次重设，请填一个和上次在这里填的不同的密码**：填一样的不会生效，中间在后台改过密码也一样。原因是：这是 `wizard/config` 向导，飞牛之后每次调 `cmd/config_callback`（比如改授权目录）都可能还带着这个值。脚本把它写进 `var/data/wizard-admin-password`，服务端处理完就删掉；服务端记得上次在这里填的值（数据库里只存 argon2 哈希），重复的回调不会把密码改回去。重设后登录次数限制也随之清零，之前试错的次数不会挡住新密码。重装没用：已有数据库会沿用原密码。怀疑有别人进过后台时，还要去断开不认识的 AI 助手、电脑和设备，重设密码不会断开它们（见[服务端 README](../server/README.zh-CN.md#安全)「安全」一节）。

## 威联通原生套件（QPKG）

见 [`deploy/qnap/README.zh-CN.md`](../deploy/qnap/README.zh-CN.md)。打包需要 QNAP 的 QDK；QTS 5 安装未签名的包要先在 App Center 设置里允许。QTS 的套件以 admin 运行，系统层面不会限制成只读（Tingvia 本身不写媒体目录）；要系统层面只读请用 Container Station + `:ro`。

## 已经验证 / 只能在真 NAS 上验证

本机（macOS + Docker Desktop）已验证：

- Docker 镜像：`docker compose up` 后健康检查通过，启动扫描示例目录，容器里写不进 `:ro` 挂载的媒体目录。
- 单文件二进制：linux-arm64 产物在 debian:10 容器里以非 root 运行，扫描、文件监听、媒体目录未被写入（`scripts/binary-docker-smoke.sh`）；darwin-arm64 产物被模拟器里的 App 加入并播放。
- SPK：打包结构；在 debian 容器里模拟 DSM 的目录和环境变量，执行安装向导脚本（写配置、升级不覆盖）、以 `tingvia` 用户启动 / 状态 / 停止。
- QPKG：`tingvia.sh` 在容器里模拟启动、生成配置、停止。
- FPK：使用官方 fnpack 出包，核对 x86-64 和 ARM64 的清单、归档及二进制。两个架构均在 Debian 10 容器内以非 root 用户模拟配置、启停、后台登录、端口冲突和升级后重启（x86-64 使用模拟运行）。

只能在真 NAS 上验证：

- SPK：DSM 7 手动安装、安装向导界面、套件中心「打开」按钮、`arch` 字符串（尤其 ARM64 机型是否认 `armv8`）、防火墙端口规则（`conf/resource` 的 `port-config`）、升级 / 卸载保留数据、系统内部用户 `tingvia` 的只读授权是否生效；安装向导的共享文件夹下拉列表（`SYNO.Core.Share`）、`data-share` 自动授权、`/var/packages/tingvia/shares/` 链接、升级向导换共享文件夹、升级向导的「新管理员密码」、任务计划以 root 写进套件数据目录的文件服务端能否读到并删掉。
- QPKG：`qbuild` 出包、QTS 5 上安装未签名包、App Center 启动 / 停止 / 开机自启。
- x64 产物在不支持 AVX2 的 CPU（J4125、赛扬、凌动）上运行（本机的 amd64 模拟带 AVX2）。
- FPK：fnOS 手动安装、安装向导、「应用设置」里的 `wizard/config` 向导是否显示在授权目录旁边、提交后 `config_callback` 是否带上 `wizard_reset_password`、桌面 iframe 入口的端口替换、只读目录授权、授权后 `config_callback` 是否带上新的 `TRIM_DATA_ACCESSIBLE_PATHS`（自动加媒体库靠它）、`micro_app` 下 SDK 和真桌面的握手与 `pickSharedFile`（假飞牛按 SDK 0.7.0 的协议模拟）、`api-scope` 在 1.2.0401 以前的系统上会不会被拒装、升级与卸载后的数据处理。
- 各应用商店模板（Unraid、TrueNAS、CasaOS、Umbrel）的实际安装；Umbrel 的 `app_proxy` 放行 `/api/*` 后 App 能否直连。
- 真实硬件的性能：首次扫描大目录的耗时和内存、机械盘休眠与定时扫描、inotify 句柄上限（`fs.inotify.max_user_watches`）。
