import type { Context } from "hono";
import { usesForwarded } from "./client-ip";

/**
 * 网页收听用到的浏览器相关工具：HTTPS 判断、同源校验（防 CSRF）、按 User-Agent 起设备名。
 */

/**
 * 请求在浏览器看来是不是 HTTPS。TLS 在反向代理上终止时请求本身是 http，能采用代理头时看 X-Forwarded-Proto。
 * 不按对外地址判断：在局域网里用 http 打开时，带 Secure 的 Cookie 浏览器不会发。
 */
export function isHttps(c: Context, trustProxy: boolean): boolean {
  return (
    new URL(c.req.url).protocol === "https:" ||
    (c.req.header("x-forwarded-proto")?.split(",").at(-1)?.trim() === "https" && usesForwarded(c, trustProxy))
  );
}

/**
 * 写请求是不是从本站页面发出的（Cookie 鉴权的写请求都要过这一关，防跨站请求伪造）。
 * 现代浏览器都带 Sec-Fetch-Site，以它为准；老浏览器退回比较 Origin 和 Host（能采用代理头时用 X-Forwarded-Host）。
 * 只比主机和端口，不比协议：TLS 在代理上终止时服务端看到的是 http。两个头都没有一律拒绝——浏览器的 POST 总会带 Origin。
 */
export function isSameOrigin(c: Context, trustProxy: boolean): boolean {
  const site = c.req.header("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = c.req.header("origin");
  if (!origin || origin === "null") return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const forwarded = usesForwarded(c, trustProxy) ? c.req.header("x-forwarded-host")?.split(",")[0]?.trim() : undefined;
  const host = forwarded || c.req.header("host") || new URL(c.req.url).host;
  return originHost.toLowerCase() === host.toLowerCase();
}

/** 「Windows Chrome」这类说明：系统 + 浏览器，认不出的部分省略，都认不出返回空串 */
export function describeBrowser(ua: string): string {
  const os =
    /iPhone/.test(ua) ? "iPhone"
    : /iPad/.test(ua) ? "iPad"
    : /Android/.test(ua) ? "Android"
    : /CrOS/.test(ua) ? "ChromeOS"
    : /Windows/.test(ua) ? "Windows"
    : /Macintosh|Mac OS X/.test(ua) ? "macOS"
    : /Linux/.test(ua) ? "Linux"
    : "";
  const browser =
    /\bEdg(A|iOS)?\//.test(ua) ? "Edge"
    : /\bOPR\//.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /\b(Firefox|FxiOS)\//.test(ua) ? "Firefox"
    : /\b(Chrome|CriOS|HeadlessChrome)\//.test(ua) ? "Chrome"
    : /\bVersion\/[\d.]+.*Safari\//.test(ua) ? "Safari"
    : "";
  return [os, browser].filter(Boolean).join(" ");
}
