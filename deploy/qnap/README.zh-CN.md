# 威联通 QPKG

[English](README.md) · **简体中文**

QDK 工程：`qpkg.cfg` + `shared/tingvia.sh`（服务脚本）+ 各架构的二进制（`x86_64/`、`arm_64/`，由 `build-qpkg.sh` 从 `server/dist/` 拷贝）。

```bash
scripts/build-server.sh linux-x64 linux-arm64
deploy/qnap/build-qpkg.sh        # 需要 QDK 的 qbuild（Linux / QNAP 上安装）
```

- **安装**：App Center → 右上角「手动安装」→ 选 `.qpkg`。QTS 5 默认只允许安装有数字签名的应用：未签名的包要先在 App Center 设置里打开「允许安装没有有效数字签名的应用」。正式发布要向威联通申请签名。
- **配置**：第一次启动后生成 `<安装目录>/tingvia.conf`（媒体目录、端口、管理员密码），改完在 App Center 停止再启动；也可以直接在管理后台「媒体库」页添加目录。
- **权限**：QTS 的套件以 admin（root）运行，系统层面不会限制成只读，只能靠 Tingvia 本身不写媒体目录（代码保证，有测试）。想要系统层面也只读，用 Container Station 跑 Docker 镜像并以 `:ro` 挂载（见 `../docker-compose.yml`）。
- 本机没有 QDK，`qbuild` 出包、在 QTS 上安装都还没验证；`shared/tingvia.sh` 的启动 / 停止已在 Linux 容器里模拟测试。
