import type { Context } from "hono";
import { getConnInfo } from "hono/bun";

/**
 * 请求方 IP。默认只认 socket 地址（X-Forwarded-For 谁都能伪造）；
 * `trustProxy` 时取 X-Forwarded-For 的最后一跳，也就是我们前面那层代理看到的地址。
 */
export function clientIp(c: Context, trustProxy = false): string {
  if (trustProxy) {
    const hop = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (hop) return hop;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    // 测试环境下没有 Bun server 实例
    return "unknown";
  }
}

/** 限流用的键：IPv6 按 /64 算（一个家庭宽带通常就分到一个 /64，换地址绕不过去） */
export function rateKey(ip: string): string {
  const v6 = ip.replace(/^::ffff:(?=\d+\.)/, "");
  if (!v6.includes(":")) return v6;
  const [head = "", tail = ""] = v6.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = v6.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
