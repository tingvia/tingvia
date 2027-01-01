import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { isIP } from "node:net";
import { addressScope } from "../context";

/** socket 对面的地址；测试环境下没有 Bun server 实例，返回 null */
function socketIp(c: Context): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/** IPv4 映射地址（::ffff:192.168.1.5）按 IPv4 算 */
const unmapV4 = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/i, "");

const isLanIp = (ip: string) => addressScope(`http://${ip.includes(":") ? `[${ip}]` : ip}`) === "lan";

/**
 * 代理头（X-Forwarded-*）能不能采用。
 * - 设了 TINGVIA_TRUST_PROXY：总是采用。
 * - 没设：直接连过来的是本机或内网地址时采用，反向代理、隧道几乎都在这些位置；从公网直接连进来的，头里写什么都不信。
 *
 * 自动采用的头，内网设备（或源地址被 Docker 改写成网关的外网请求）仍可能伪造，所以只用来区分来源、判断 https，
 * 不能让请求得到更多信任：`isLanClient` 照样算「不在局域网」，各处按来源的限流之外还要有总数上限。
 */
export function usesForwarded(c: Context, trustProxy: boolean): boolean {
  if (trustProxy) return true;
  const ip = socketIp(c);
  return ip != null && isLanIp(unmapV4(ip));
}

/** X-Forwarded-For 的最后一跳，也就是我们前面那层代理看到的地址；不能采用、没有时为 null（自动采用的还要真是 IP） */
function forwardedIp(c: Context, trustProxy: boolean): string | null {
  const hop = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
  return hop && (trustProxy || isIP(hop)) && usesForwarded(c, trustProxy) ? hop : null;
}

/** 请求方 IP：能采用代理头时取 X-Forwarded-For 的最后一跳，否则是 socket 地址 */
export function clientIp(c: Context, trustProxy = false): string {
  return forwardedIp(c, trustProxy) ?? socketIp(c) ?? "unknown";
}

/** 反向代理、隧道常加的来源头 */
const PROXY_HEADERS = ["x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "true-client-ip"];

/** 没设 TRUST_PROXY 却带着代理加的头：多半在反向代理 / 隧道后面，但头可能是伪造的，来源不能当真 */
export function behindUntrustedProxy(c: Context, trustProxy = false): boolean {
  return !trustProxy && PROXY_HEADERS.some((h) => c.req.header(h) != null);
}

/** 经过代理、又取不到访客地址：所有访客看起来是同一个 IP，不能按来源限数量 */
export function sharesProxyIp(c: Context, trustProxy = false): boolean {
  return behindUntrustedProxy(c, trustProxy) && forwardedIp(c, trustProxy) == null;
}

/**
 * 请求方是否在局域网里。只看 socket 地址（或设了 TRUST_PROXY 时的最后一跳），所以服务端在不加来源头的代理、
 * 或会改写源地址的 Docker 端口转发后面时，外网请求也会被当成局域网的（README「从外网访问」）
 */
export function isLanClient(c: Context, trustProxy = false): boolean {
  // 来源不能当真时按「不在局域网」算：扫码登录不显示「局域网电脑」，后台登录不免全局限流，不把内网地址告诉外人
  if (behindUntrustedProxy(c, trustProxy)) return false;
  const ip = unmapV4(clientIp(c, trustProxy));
  return ip !== "unknown" && isLanIp(ip);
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
