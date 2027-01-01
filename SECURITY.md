# Security Policy

**English** · [简体中文](SECURITY.zh-CN.md)

## Reporting a vulnerability

**Please don't report security issues in public issues.**

Use GitHub's private vulnerability reporting instead: repository page → Security → Report a vulnerability.
We'll reply within 7 days, release a fix as soon as possible once the issue is confirmed, and, if you'd like, credit you publicly after the fix is out.

If you can, please include: the affected version, how it's deployed (Docker / binary / NAS package), steps to reproduce, and the possible impact.

## Supported versions

| Version | Security fixes |
|---|---|
| Latest 0.13.x | ✅ |
| Earlier versions | ❌ |

## Deployment recommendations

- When exposing it to the internet, use an HTTPS reverse proxy (Nginx, Caddy, Synology's reverse proxy, Cloudflare Tunnel) or Tailscale; don't expose port 8080 directly.
- Reverse proxies on the same machine or local network are recognized automatically: rate limits use the real client IP and session cookies are marked `Secure`. Set `TINGVIA_TRUST_PROXY=1` only if your proxy connects from a public or Tailscale (`100.x`) address, and only if nobody can reach the server without going through it; otherwise clients can spoof their IP.
- Mount media folders read-only (`:ro`).
- Change the admin password in the admin console soon after the first start; if `TINGVIA_ADMIN_PASSWORD` isn't set, the initial password is printed in the log.
- Treat the key of an AI agent like a password: with it, anyone can read your library list and make the changes you allowed. Give an agent only the permissions it needs, connect over HTTPS except on a network you trust, and disconnect agents you no longer use.
- Resetting the admin password signs out the admin console, but doesn't disconnect devices, AI agents or computers. If you think someone else got in, disconnect the ones you don't recognize too, and revoke invites you didn't create.
