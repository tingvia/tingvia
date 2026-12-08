# 安全政策

[English](SECURITY.md) · **简体中文**

## 报告漏洞

**请不要在公开 issue 里报告安全问题。**

请通过 GitHub 的私密漏洞报告提交：仓库页面 → Security → Report a vulnerability。
我们会在 7 天内回复，确认后尽快发布修复版本，并在修复发布后公开致谢（如果你愿意）。

报告里请尽量包含：受影响的版本、部署方式（Docker / 二进制 / NAS 套件）、复现步骤、可能的影响。

## 支持的版本

| 版本 | 安全修复 |
|---|---|
| 最新的 0.10.x | ✅ |
| 更早的版本 | ❌ |

## 部署建议

- 暴露到公网时，用 HTTPS 反向代理（Nginx、Caddy、群晖反向代理、Cloudflare Tunnel）或 Tailscale，不要直接暴露 8080 端口。
- 在反向代理后面运行时设置 `TINGVIA_TRUST_PROXY=1`，限流才能按真实客户端 IP 计算，会话 Cookie 才会带 `Secure`。**不在代理后面时不要设置**，否则客户端可以伪造 IP。
- 媒体目录以只读方式挂载（`:ro`）。
- 首次启动后尽快在后台修改管理员密码；没设置 `TINGVIA_ADMIN_PASSWORD` 时初始密码会打印在日志里。
