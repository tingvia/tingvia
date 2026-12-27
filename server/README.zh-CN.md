# Tingvia Server

[English](README.md) · **简体中文**

Tingvia 内容服务端：托管作品和文件，供 Tingvia App 连接。

## 快速开始

```bash
# Docker
docker build -t tingvia-server .
docker run -d --name tingvia -p 8080:8080 -v ./data:/data -v /你的媒体目录:/media:ro \
  -e TINGVIA_ADMIN_PASSWORD='换成你的密码' \
  -e TINGVIA_PUBLIC_URL='https://audio.example.com' \
  tingvia-server

# 或本地运行（需要 Bun ≥ 1.4）
bun install
bun run dev        # 先打包管理后台再启动，改了后台源码会自动重新打包
```

管理后台的源码在 `admin/`、网页收听在 `web/`（都是 React + Tailwind，网页收听复用后台的主题、组件和 i18n），由 `bun run build:admin` 一起打包到 `admin/dist`、`web/dist`，服务端从那里提供页面。直接 `bun src/index.ts` 之前要先打包一次。

打开 `http://localhost:8080/admin/` 进入管理后台；`http://localhost:8080/` 是网页收听，家人在电脑、安卓手机的浏览器里输入邀请码就能听（进度只存在浏览器里，和 App 不互通）。如果没有设置 `TINGVIA_ADMIN_PASSWORD`，首次启动会在日志里打印一个随机初始密码。

## 单文件二进制

不想装 Bun / Docker 时（比如 NAS 的原生套件），可以用编译好的单个可执行文件，自带 SQLite、管理后台、数据库迁移和元数据读取：

```bash
scripts/build-server.sh                 # 输出到 server/dist/：linux-x64（baseline，不要求 AVX2）、linux-arm64、darwin-arm64
TINGVIA_DATA_DIR=/var/lib/tingvia TINGVIA_LIBRARIES=/volume1/有声书 ./tingvia-server-0.13.0-linux-x64
```

- 每个约 90 MB（linux）/ 60 MB（macOS），gzip 后约三分之一；在 glibc 2.17 起的系统上都能运行。
- 不支持 32 位 ARM / x86（Bun 没有这些目标）。
- 不带 ffprobe：有就用（`PATH` 或 `TINGVIA_FFPROBE`），没有也能读时长、章节、内嵌封面。
- 测试：`scripts/binary-smoke.sh`（本机运行 darwin 产物）、`scripts/binary-docker-smoke.sh`（在 debian:10 容器里以非 root 运行 linux-arm64 产物，媒体目录 `:ro`，检查扫描、监听、只读）。

### Windows

[Releases](https://github.com/tingvia/tingvia/releases) 里有两个文件，都要 Windows 10 / 11 64 位，都没有代码签名：

| 文件 | 给谁用 |
|---|---|
| `tingvia-server-<版本>-windows-x64-setup.exe`（约 40 MB） | 大多数人。安装 Tingvia Server 小程序：一个小窗口加托盘图标，没有命令行窗口 |
| `tingvia-server-<版本>-windows-x64.exe`（约 90 MB） | 想在命令行窗口或脚本里运行、用环境变量配置的人 |

**小程序**（源码在 [`deploy/windows`](../deploy/windows)）

- 安装包没有签名，Windows 可能提示「已保护你的电脑」，点「更多信息 → 仍要运行」。只装给当前用户，不需要管理员权限。
- 第一次打开时选放有声书的文件夹（可以跳过），再设管理员密码。然后 Windows 会问一次是否允许更改：这是在加防火墙规则，只放行本地子网，家里的手机、电视才连得上。点了「否」服务照样运行，Windows 可能再弹一次自己的防火墙询问，在那里点「允许」也行；窗口里还会留一个「允许连接」。
- 窗口显示是否在运行、其他设备用的地址，可以打开管理后台和邀请页。关掉窗口后服务继续运行，图标在托盘里；托盘菜单「停止服务并退出」才会停。窗口里有「开机自动启动」开关，默认关。
- 以前用过独立 exe 的，选「以前用过，接着用原来的数据」，指向它的 `data` 文件夹。数据留在原处使用，不要移动或删除那个文件夹；先把旧的黑色窗口关掉。
- 数据、设置和日志在 `%LOCALAPPDATA%\Tingvia Server Data`。覆盖安装新版、卸载都不会删它（卸载时勾「删除应用程序数据」也只清窗口的缓存）；想彻底删掉，自己删这个文件夹。防火墙规则「Tingvia Server」卸载后也还在，需要的话到「Windows Defender 防火墙」里删。
- 端口被占用时，窗口会给出一个能用的端口。改端口、重设管理员密码、数据文件夹和日志在「更多」里。
- 窗口用的是 Microsoft Edge WebView2，Windows 11 和大多数 Windows 10 自带。没有的话安装包会从微软下载安装（要联网）。

**独立 exe**（也可以用 `scripts/build-server.sh windows-x64` 自己编译）

- 双击运行：弹出的黑色窗口就是服务端，启动后自动在浏览器里打开管理后台；首次启动的管理员密码打印在这个窗口里。关掉窗口就停止服务。
- 数据（数据库、上传的文件）放在 exe 旁边的 `data` 文件夹，要备份就拷这个文件夹。设置了 `TINGVIA_DATA_DIR` 就以它为准。
- 端口被占用时窗口会停住显示报错，用环境变量 `PORT` 换个端口；不想自动打开浏览器设 `TINGVIA_OPEN_BROWSER=0`。
- 第一次运行会请求一次管理员权限（UAC），添加同样的防火墙规则。点了「否」的话，Windows 弹窗询问时允许访问即可。窗口里会列出其他设备可用的地址。
- 在 Mac / Linux 上交叉编译出来的 exe 用默认图标，没有版本信息（Bun 只在 Windows 上编译时才能设置）。

两种都一样：后台添加媒体库时，目录选择器从「此电脑」的盘符开始选，也可以直接填 `D:\有声书` 这样的路径；在这台电脑上打开后台生成的邀请，用的是它的局域网地址。

NAS（群晖 / 威联通套件、Unraid、TrueNAS、CasaOS、Umbrel、飞牛）的部署方式见 [`docs/deploy-nas.md`](../docs/deploy-nas.zh-CN.md)。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8080` | 监听端口（也可以写 `TINGVIA_PORT`） |
| `TINGVIA_DATA_DIR` | `./data`（Windows exe：exe 旁边的 `data`） | 数据库和上传文件的目录 |
| `TINGVIA_DB_PATH` | `<数据目录>/tingvia.db` | 数据库文件放在别处时用 |
| `TINGVIA_ADMIN_PASSWORD` | 随机生成 | **仅首次启动**时生效，之后在后台修改。还是示例里的占位密码（如「换成你的密码」「change-me」）时会被忽略、改用随机密码 |
| `TINGVIA_RESET_ADMIN_PASSWORD` | 关 | 忘记密码时用：设成 `1` 再启动，管理员密码重设为 `TINGVIA_ADMIN_PASSWORD`（没设就随机生成并打印在日志里），所有后台登录失效。能登录后去掉它。不方便改环境变量时，也可以把新密码写进数据目录里的 `reset-admin-password` 文件（只放密码，结尾换行会去掉），服务端 15 秒内重设并删掉这个文件，不用重启 |
| `TINGVIA_PUBLIC_URL` | 请求的 origin | 写进邀请二维码的对外地址；设置后后台不可改 |
| `TINGVIA_SERVER_NAME` | `Tingvia` | **仅首次启动**时的服务器名称 |
| `TINGVIA_LIBRARIES` | 无 | 媒体库目录，分号分隔（如 `/media/有声书;/media/课程`）。只读扫描，见下文 |
| `TINGVIA_LAN_URL` | 无 | 局域网地址，分号分隔（如 `http://192.168.1.10:8080;http://nas.local:8080`）；设置后后台不可改。见「一个服务端多个地址」 |
| `TINGVIA_SCAN_INTERVAL` | `1440` | 媒体库定时全量对账的间隔（分钟），`0` 关闭。遍历目录会唤醒休眠的硬盘，所以默认一天一次。最长约 24 天（35791 分钟），设得更大按 24 天算 |
| `TINGVIA_WATCH` | 开 | `0` 关闭媒体库的文件系统监听（网络挂载收不到事件时没有用处） |
| `TINGVIA_WATCH_DEBOUNCE_MS` | `10000` | 收到文件变化后等多久再扫描 |
| `PUID` / `PGID` | 自动 | 只用于 Docker：以哪个用户和组运行服务端。默认用数据目录或媒体目录的属主，都不合适就用 `1000:1000`。见 [`docs/deploy-nas.zh-CN.md`](../docs/deploy-nas.zh-CN.md)「以哪个用户运行」 |
| `TINGVIA_TRUST_PROXY` | 关 | `1`：服务端在反向代理后面。限流按 `X-Forwarded-For` 的最后一跳算客户端 IP，`X-Forwarded-Proto: https` 时会话 Cookie 带 `Secure`。**不在代理后面时不要开**，否则任何人都能伪造 IP。见「从外网访问」 |
| `TINGVIA_NAS_DESKTOP_PORTS` | `5666,5667` | 只用于飞牛原生应用：飞牛桌面的端口，允许它把后台嵌进页面（用飞牛的文件夹选择框）。改过飞牛桌面端口时设置（飞牛套件改用「应用设置」里的「飞牛桌面端口」） |
| `TINGVIA_FFPROBE` | `PATH` 里的 `ffprobe` | 可选。内置的元数据读取（music-metadata）读不出时长 / 章节时用它补 |
| `TINGVIA_FFMPEG` | `PATH` 里的 `ffmpeg` | 媒体库缺少封面时从视频取帧。Docker 镜像内置，其他部署第一次生成有声版时会自动下载 |
| `TINGVIA_OPEN_BROWSER` | 开 | 仅 Windows exe：`0` 启动后不自动打开管理后台 |
| `TINGVIA_FIREWALL` | 开 | 仅 Windows exe：`0` 第一次运行时不添加防火墙规则 |

## 媒体库（只读扫描已有的媒体目录）

把 NAS 上已有的文件夹直接变成作品，不用一个个上传。

- **规则和 App 的「本机导入」一样**（共用 [`spec/import-rules`](../spec/import-rules) 的用例）：媒体库下每个一级文件夹是一部作品，里面的文件按自然排序成集（`第2章` 在 `第10章` 前）；去掉扩展名后同名的音频和视频合并为一集（视频主资源、音频变体，进度互通）；同名的 PDF、EPUB、Markdown、Word（`.docx`）是附件，没有同名的单独成集；同名的 txt 和字幕（`.srt`、`.vtt`、`.lrc`，可以带语言后缀，如 `01.zh.srt`）也是附件，不同名的忽略，没有任何音视频的作品里每个 txt 是一集；根目录的 `cover.jpg` / `folder.jpg` 是封面，没有就用内嵌封面；媒体库根目录下的单个文件各自是一部单集作品。忽略隐藏文件和群晖 / 威联通的系统目录（`@eaDir`、`#recycle`、`#snapshot`、`@Recycle` …）。
- **作品层级**：默认 1。`作者/书名/` 这种结构用层级 2，上一级文件夹名在文件没有内嵌作者时当作者（后台媒体库页可改）。层级 3 是 `作者/系列/书名/`。不管哪个层级，子文件夹都带卷号和书名（`1. 三体/`、`2. 黑暗森林/`）的作品文件夹会自动拆成一个系列，每卷一部作品。
- **改名、移动不丢进度**：文件和文件夹改名、移到别的媒体库、拿走 30 天内再放回来，作品 / 集 / 资源的 id 都不变，App 里的进度、书架、下载照常接上。在前面插一集、后面整体重新编号，或者两个文件互换名字，进度也跟着文件走。
- **只读**：不会在媒体目录里写任何文件。封面缓存（内嵌封面和自动抽取的视频帧）在 `$TINGVIA_DATA_DIR/cache`，删掉会在下次扫描时重建。Docker 部署建议用 `:ro` 挂载媒体目录。
- **防误删**：目录不在、读不了或变成空的（磁盘没挂上、权限变了）时标记为「离线」，不做任何改动；一次扫描要删除超过 20% 且多于 50 个文件时先不删，等管理员在后台确认。
- **和上传共存**：媒体库作品在后台可以改标题、作者、简介等（改过的字段不会被扫描覆盖），可以隐藏；集和资源由文件夹决定，不能在后台增删。
- **什么时候扫描**：启动时一次；监听到文件变化后（攒 10 秒；一直有变化时最多攒 5 分钟）；每天一次全量对账；后台「媒体库」页的「立即扫描」。网络挂载（SMB / NFS）、inotify 句柄不够时监听不可用，后台会显示「只靠定时扫描」。
- **后台「媒体库」页**：添加目录（带目录选择器）、名称、作品层级、启用 / 停用、扫描状态和进度、确认删除、重新读取元数据、删除媒体库（环境变量里的不能删）、恢复隐藏的作品。

## 推荐和公告

后台「推荐」「公告」两页编辑 App 首页上的内容（App 加入这台服务器后才会看到，WebDAV、本机来源没有）：

- **推荐**：选一部作品、写一句推荐语（可选，最多 60 字）、可选的开始 / 结束时间，用 ↑↓ 排顺序。显示在 App 首页顶部的推荐轮播里；作品删掉或隐藏后自动不再显示。
- **公告**：标题、正文（可选，最多 500 字）、可选的链接作品（App 里显示「去听」）和开始 / 结束时间，可以撤下、重新发布。显示在 App 首页最上面，每台设备看过收起后同一条不再出现（改了内容也不会再弹出）；同时有几条时 App 先显示最新的一条。

App 每次同步时通过 `GET /api/v1/home` 整份拉取（协议 1.1，见 `spec/openapi.yaml`）。

## 生成有声版

用自然的 AI 声音把 EPUB 变成有声书。免费，服务端自带，在后台慢慢生成：NAS 上一本长书可能要十几个小时，没生成好的时候 App 先用手机自己的声音朗读。每一章就是一集（一个 m4a），转好一章就能听一章。文件存在服务端的数据目录里，媒体目录始终只读。

1. **选合成来源**：
   - **这台服务器**（不用设置）：服务端自己用 CPU 合成（Kokoro）。第一次用时下载语音模型，约 400 MB。需要约 1 GB 空闲内存（总内存 2 GB 以上），以最低优先级运行。Intel N100 上大约是成品时长的 1.5 倍，10 小时的书要 15 小时左右；更快的电脑用时更短。
   - **自己的 Mac**（音质最好，在后台「设置 → 朗读」里添加）：在 Apple 芯片的 Mac 上运行 [`tts-worker/`](tts-worker/README.md) 里的语音服务。用的是 CosyVoice2，中英文都自然，文字不出你的网络。服务端本身跑在哪里都行，比如 NAS。Mac 主动连服务器，断网、睡眠之后自己接着转。
   - **AI Agent 所在的电脑**：接了 Agent 并给了「转书」权限时，可以让它领一本，用那台电脑上的任何语音程序转。
   - **OpenAI 兼容 API**（`POST {地址}/audio/speech`，也在那里添加）：OpenAI，或自己部署的 Kokoro-FastAPI 等。文字会发给这个地址，费用按对方的价格算。
2. **生成**：打开作品，在 EPUB 旁边点「生成有声版」，选声音，可以先试听开头。
3. 在「有声版任务」页**看进度**，可以暂停、继续、取消。每个来源一次生成一本，不同来源可以同时进行，服务端重启后从断点继续。电脑离线时显示在等它，连回来自动接着转。某一句一直失败时任务会停下并写明原因，点「继续」接着做。

- **收听**：每一章和普通的一集一样播放，老版本 App 也能听。协议里作品的 `contents` 是电子书的目录和每章状态，`conversion` 是整体进度，每章音频的 `timelineUrl` 是逐句的时间（见 `spec/openapi.yaml`，1.4）。
- 只有作品的电子书能转，而且作品里没有自己的音频、视频。封面、版权页、目录页会跳过。
- 同时只有一份有声书。重新生成时旧的留到新的全部完成再换掉，听到哪不会丢。EPUB 从媒体目录里消失时有声版一起消失，30 天内放回来会一起恢复。
- 文件元数据、后台和网页收听里都注明 AI 合成。
- 需要 ffmpeg：Docker 镜像自带；其他部署方式，`PATH` 里没有、也没用 `TINGVIA_FFMPEG` 指定时，第一次用会自动下载一份静态版（约 30 MB）。
- 「这台服务器」支持 Linux（x64、arm64）、macOS 和 Windows x64。Linux 上需要 glibc，Docker 镜像自带一份；不用 Docker 的 Alpine 请选别的来源。
- 「这台服务器」下载的是第三方软件，各有自己的许可证：Kokoro-82M v1.1-zh 和 sherpa-onnx（Apache-2.0）、espeak-ng 发音数据和 ffmpeg 静态版（GPL-3.0）。从官方地址或镜像下载，核对固定的校验值；安装包里都不带（Docker 镜像里有 Alpine 的 ffmpeg）。
- 只为你有权这样使用的书生成。

## 文字跟着录音走

作品有自己的音频或视频，又有 EPUB 电子书（自带的，或者配对来的），服务端可以把录音听一遍，找出书里每句话念在哪里。之后播放时文字一句句跟着走，和生成的有声书一样。

- 在后台打开作品，从那里开始；也可以让有「转书」权限的 Agent 开始。不会自己开始。在后台以最低优先级运行，和上面的「这台服务器」排一个队：10 小时的书在 Intel N100 上一个多小时。可以暂停，服务端重启后接着做。
- 文件、章节、顺序不用对齐：一个文件可以有好几章，一章也可以分在几个文件里。片头、广告、和书不一样的段落留空。没把握的句子不标，和书对不上的录音整个不用。
- 做过的作品会一直保持最新：加了、换了录音，或者电子书变了，只重做受影响的文件。
- 不改你的文件，声音和文字都不出服务器。结果存在数据目录里，可以在后台删除。
- 现在只支持中文和英文的书。总内存至少 2 GB（运行时最多用约 1.3 GB），支持的系统和上面的「这台服务器」一样。
- 第一次用时下载第三方模型，核对固定的校验值，安装包里都不带：中文用 [Zipformer CTC](https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-ctc-zh-int8-2025-07-03)（Apache-2.0，约 370 MB）；英文用 NVIDIA 和 Suno.ai 的 [Parakeet TDT-CTC 110M](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m)，许可证是 [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)（转换成 ONNX 并量化成 8 位，约 130 MB）；还有 [Silero VAD](https://github.com/snakers4/silero-vad)（MIT）。运行库是 sherpa-onnx（Apache-2.0）。内置的读音表来自 [pinyin-data](https://github.com/mozillazg/pinyin-data)、[pypinyin](https://github.com/mozillazg/python-pinyin)（MIT）和 [OpenCC](https://github.com/BYVoid/OpenCC)（Apache-2.0）。

## 访问模式

在后台「设置」中切换：

- **邀请**（默认）：邀请码可多次使用，可限制次数和有效期。扫码即加入，不用逐个确认设备。
- **私密**：每个邀请码只能用一次。
- **公开**：不需要邀请，知道地址就能浏览和播放（只读）。管理接口始终需要登录。

已加入的设备可以在后台随时移除，移除后令牌立即失效。

## 一个服务端多个地址

在后台「设置」里填对外地址（外网）和局域网地址（可以点建议里的网卡地址、`主机名.local`）。邀请二维码会带上全部地址，`/api/v1/server/info` 也会返回它们：App 在家时自动用局域网地址（快、不走流量），离家后换成外网地址，回家再换回来；换地址前会先验证对方确实是这台服务器（不发送令牌）。协议见 `spec/openapi.yaml`「多个地址」。

用 Docker 的 bridge 网络时，后台看到的网卡地址是容器内的，请填 NAS 自己的局域网 IP。

## 从外网访问

iOS 要求 HTTPS（局域网地址除外）。可选方案：

- **Tailscale**：自己用最省事，不需要公网 IP，也不暴露端口。手机和服务器都装上、登录同一个账号，在服务器上运行 `tailscale serve --bg 8080`（Linux 和 NAS 上前面加 `sudo`；第一次会给一个网址，打开后同意启用 HTTPS），再把它显示的 `https://<机器名>.<网络名>.ts.net` 填成后台「设置」里的对外地址。不要直接填 `http://100.x.x.x:8080`：iPhone 上的 App 连不上 http 的外网地址。启用 HTTPS 后，机器名会出现在公开的证书记录里。中国大陆的 App Store 没有 Tailscale，要用其他地区的 Apple 账户下载。
- **Caddy 反向代理**：`audio.example.com { reverse_proxy localhost:8080 }`，自动申请证书。
- **Cloudflare Tunnel**：没有公网 IP 时可用。注意上传大文件受 Cloudflare 单请求大小限制。

用反向代理（Caddy、Nginx、群晖「反向代理服务器」、Cloudflare Tunnel）时设置 `TINGVIA_TRUST_PROXY=1`。不设置的话，所有请求在服务端看来都来自代理：登录、加入的限流对所有人共用一个额度；代理本身在局域网里时，外网来的请求也都像是来自局域网，未登录的请求也能拿到局域网地址。

不用反向代理、直接把 Docker 端口映射到外网时也要注意：Docker 的 IPv4 端口映射通常保留真实来源地址，但经 IPv6、rootless Docker、Docker Desktop 转发进来的请求，来源地址会变成 Docker 网关（`172.17.0.1` 之类），效果同上。这种情况下改用 host 网络，或在前面加一层反向代理并设置 `TINGVIA_TRUST_PROXY=1`。

不登录时，`/api/v1/server/info` 只返回外网地址；带有效令牌、或者请求本来就来自局域网时，才返回局域网地址。

管理后台登录按 IP 每 15 分钟限 10 次；外网来的登录请求另有一个全部 IP 共用的上限（每 15 分钟 100 次）。外网被刷满时，局域网里仍然可以登录。

## 升级与备份

- 升级：换新镜像 / 新二进制后重启即可，数据库迁移在启动时自动执行。有新迁移时会先把旧库完整备份成 `tingvia.db.before-<迁移名>`（和数据库在同一目录；已经有同名备份而内容不同时不覆盖，新的一份在名字后面加时间），升级出问题可以停掉服务、换回旧版本、用这个文件替换 `tingvia.db`。
- 备份：需要备份的只有数据目录（`TINGVIA_DATA_DIR`）。媒体库作品的文件在你自己的媒体目录里，Tingvia 不改动它们；上传的文件在数据目录的 `media/` 下。服务运行中备份数据库请用 `sqlite3 tingvia.db ".backup 备份.db"`，不要直接复制正在写的文件。
- 进度、书架只存在 App 里（可用 iCloud 同步），服务端不保存，重装服务端不会丢进度：只要媒体目录不变，扫描出的作品 id 也不变。

## 安全

报告漏洞见仓库根目录的 [`SECURITY.md`](../SECURITY.md)。服务端已经做的防护：令牌只存哈希；管理员密码用 argon2；登录、加入限流（429 带 `Retry-After`）；JSON 请求体限 256 KB；资源和封面解析符号链接后必须仍在媒体库或数据目录里；管理后台带 CSP、禁止被别的网站嵌入（飞牛原生应用设了 `TINGVIA_NAS=fnos`，只允许同一主机名上飞牛桌面的端口嵌入，见 `TINGVIA_NAS_DESKTOP_PORTS`）；写操作要求 `X-Tingvia-Admin` 头并配合 `SameSite=Strict` Cookie 防 CSRF。

## 开发

```bash
bun test            # 单元、接口、协议一致性（test/protocol.test.ts 按 spec/openapi.yaml 校验真实响应）、升级测试
bun run typecheck
bun run db:generate # 修改 src/db/schema.ts 后生成迁移
```

客户端协议见 [`../spec/openapi.yaml`](../spec/openapi.yaml)。管理接口（`/admin/api/*`）只供自带的管理后台使用，不属于对外协议：Cookie 会话鉴权，写操作需要 `X-Tingvia-Admin: 1` 请求头。上传资源用 `PUT /admin/api/episodes/{id}/assets?fileName=...`，请求体就是文件原始字节，流式写盘。

接口报错是 `{ "error": { "code", "message" } }`：`code` 固定不变，给程序判断；`message` 按请求头 `Accept-Language` 返回，`zh` 开头用中文，其他（包括没带）用英文。媒体库的状态说明、监听错误也一样。词条在 `src/i18n.ts`（中文原文为键、英文为值，`{name}` 插值，键和参数都有类型检查）；新增给人看的文字要两种语言都写，术语沿用 `admin/src/i18n/en.ts` 里已有的译法（作品 → title，集 → episode，媒体库 → library）。日志、注释不用翻译。
