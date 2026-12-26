import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { SERVER_VERSION } from "../context";
import { ToolError } from "../agents/errors";
import { INSTRUCTIONS, TOOLS, type Call } from "./tools";

// MCP 协议部分用官方 SDK。createMcpHandler 在同一个地址上无状态地服务
// 2026-07-28 规范（每个请求自带版本）和更早的（先 initialize）客户端；这里只管列工具、调工具。

/** 一次请求体的上限：200 部作品带上简介也够 */
const MAX_BODY = 4 * 1024 * 1024;

/** 发给客户端的工具定义，启动时算一次 */
const DEFINITIONS = TOOLS.map((t) => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(t.input, { io: "input" });
  return {
    permission: t.permission,
    definition: { name: t.name, title: t.title, description: t.description, inputSchema: inputSchema as { type: "object" }, annotations: { ...t.hints, destructiveHint: false, openWorldHint: false } },
  };
});

const failure = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

async function callTool(call: Call, name: string, args: unknown) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool "${name}". Available tools: ${TOOLS.map((t) => t.name).join(", ")}`);
  if (tool.permission && !call.agent.permissions.includes(tool.permission)) {
    return failure(`This connection doesn't have the "${tool.permission}" permission. Ask the user to add a new connection with it in the Tingvia admin page, under Agent.`);
  }
  const parsed = tool.input.safeParse(args ?? {});
  if (!parsed.success) return failure(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error).slice(0, 2000)}`);
  try {
    const result = await tool.run(call, parsed.data as never);
    // 换了电子书、配对、归属：跟着录音走的文字要重新对
    if (!tool.hints.readOnlyHint) call.ctx.follow.sync();
    return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
  } catch (e) {
    if (e instanceof ToolError) return failure(e.message);
    // 不是预料中的错：详情只进服务端日志，不给 Agent
    console.error(`[tingvia] MCP tool ${name} failed:`, e);
    return failure("Something went wrong on the server. The details are in the server log.");
  }
}

/** 已经查过令牌的请求 → 响应。call 由 routes/mcp.ts 给 */
export function mcpHandler(log: (message: string) => void = console.error) {
  const handler = createMcpHandler(
    ({ authInfo }) => {
      const call = authInfo!.extra!.call as Call;
      const server = new Server({ name: "tingvia", title: "Tingvia", version: SERVER_VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
      // 只列有权限的；没权限的照样能调到，得到的是「缺哪个权限、怎么办」
      server.setRequestHandler("tools/list", () => ({ tools: DEFINITIONS.filter((d) => !d.permission || call.agent.permissions.includes(d.permission)).map((d) => d.definition) }));
      server.setRequestHandler("tools/call", (req) => callTool(call, req.params.name, req.params.arguments));
      return server;
    },
    {
      maxRequestBodySize: MAX_BODY,
      // 被拒绝的请求只记原因；SDK 默认会把整个错误对象打进 console
      onerror: (e) => log(`[tingvia] MCP: ${JSON.stringify(e.message).slice(0, 300)}`),
      logger: { debug() {}, warn() {} },
    },
  );
  return (request: Request, call: Call) =>
    // token 不往里传：工具用不到，也免得出现在 SDK 的报错里
    handler.fetch(request, { authInfo: { token: "", clientId: call.agent.id, scopes: call.agent.permissions, extra: { call } } });
}
