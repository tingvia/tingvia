import type { AgentClient } from "./schema";

/** 命令、配置里密钥的占位：还没创建时给界面预览用 */
export const TOKEN_PLACEHOLDER = "{token}";

export type Snippet = { client: AgentClient; format: "shell" | "toml" | "json" | "text"; /** 粘贴到哪里（format 不是 shell 时） */ file: string | null; text: string };

const q = JSON.stringify;

/**
 * 各客户端的接入命令 / 配置。写法来自各自的文档（2026-12 查）：
 * - Claude Code：code.claude.com/docs/en/mcp「Add a remote HTTP server」
 * - Codex：developers.openai.com/codex/mcp「Streamable HTTP servers」（http_headers 直接放密钥，不用另设环境变量）
 * - Claude 桌面版的配置文件只能启动本机程序，用 mcp-remote 转一道；局域网是 http，要 --allow-http
 */
export function snippets(url: string, token = TOKEN_PLACEHOLDER): Snippet[] {
  return [
    { client: "claude-code", format: "shell", file: null, text: `claude mcp add --transport http tingvia ${url} --header "Authorization: Bearer ${token}"` },
    { client: "codex", format: "toml", file: "~/.codex/config.toml", text: `[mcp_servers.tingvia]\nurl = ${q(url)}\nhttp_headers = { Authorization = ${q(`Bearer ${token}`)} }` },
    {
      client: "claude-desktop",
      format: "json",
      file: "claude_desktop_config.json",
      text: JSON.stringify(
        {
          mcpServers: {
            tingvia: {
              command: "npx",
              // 头里不能有空格（Windows 上参数会被拆开），所以放进环境变量；--no-oauth：令牌失效时直接报错，不去打开浏览器登录
              args: ["-y", "mcp-remote", url, ...(url.startsWith("http://") ? ["--allow-http"] : []), "--no-oauth", "--header", "Authorization:${TINGVIA_AUTH}"],
              env: { TINGVIA_AUTH: `Bearer ${token}` },
            },
          },
        },
        null,
        2,
      ),
    },
    { client: "other", format: "text", file: null, text: `${url}\nAuthorization: Bearer ${token}` },
  ];
}

/** 每个地址一份：局域网的在前（Agent 多半和服务器在同一个网络里），第一个是界面默认用的 */
export function connectSnippetUrls(addresses: { url: string; scope: "lan" | "internet" }[], token?: string) {
  return [...addresses].sort((a, b) => Number(a.scope === "internet") - Number(b.scope === "internet")).map((a) => ({ url: `${a.url}/mcp`, scope: a.scope, snippets: snippets(`${a.url}/mcp`, token) }));
}
