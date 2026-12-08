import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { addressScope } from "../context";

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

/** 反向代理、隧道常加的来源头 */
const PROXY_HEADERS = ["x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "true-client-ip"];

/**
 * 没开 TRUST_PROXY 却带着代理加的头：多半在反向代理 / Cloudflare 隧道后面，socket 地址是代理的地址，
 * 所有访客看起来是同一个 IP，也看不出是不是局域网
 */
export function behindUntrustedProxy(c: Context, trustProxy = false): boolean {
  return !trustProxy && PROXY_HEADERS.some((h) => c.req.header(h) != null);
}

/** IPv4 映射地址（::ffff:192.168.1.5）按 IPv4 算 */
const unmapV4 = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/i, "");

/**
 * 请求方是否在局域网里。只看 socket 地址（或信任代理时的最后一跳），所以服务端在没设 TRUST_PROXY 的反向代理、
 * 或会改写源地址的 Docker 端口转发后面时，外网请求也会被当成局域网的（README「从外网访问」）
 */
export function isLanClient(c: Context, trustProxy = false): boolean {
  // 看不出真实来源时按「不在局域网」算：扫码登录不显示「局域网电脑」，后台登录不免全局限流，不把内网地址告诉外人
  if (behindUntrustedProxy(c, trustProxy)) return false;
  const ip = unmapV4(clientIp(c, trustProxy));
  if (ip === "unknown") return false;
  return addressScope(`http://${ip.includes(":") ? `[${ip}]` : ip}`) === "lan";
}

/** 限流用的键：IPv6 按 /64 算（一个家庭宽带通常就分到一个 /64，换地址绕不过去） */
export function rateKey(ip: string): string {
  const v6 = unmapV4(ip);
  if (!v6.includes(":")) return v6;
  const [head = "", tail = ""] = v6.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = v6.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
