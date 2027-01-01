import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { isHttps, isSameOrigin } from "../src/lib/browser";
import { clientIp, isLanClient, sharesProxyIp } from "../src/lib/client-ip";

// getConnInfo（hono/bun）从 env 里的 Bun server 拿 socket 地址：测试里给一个假的
const fakeServer = (address: string) => ({ requestIP: () => ({ address, family: address.includes(":") ? "IPv6" : "IPv4", port: 50000 }) });

async function lan(address: string, headers: Record<string, string> = {}, trustProxy = false): Promise<boolean> {
  const app = new Hono();
  app.get("/", (c) => c.json(isLanClient(c, trustProxy)));
  const res = await app.request("http://tingvia.test/", { headers }, { server: fakeServer(address) });
  return (await res.json()) as boolean;
}

describe("isLanClient", () => {
  test("socket 地址在局域网里算局域网", async () => {
    expect(await lan("192.168.1.20")).toBe(true);
    expect(await lan("203.0.113.9")).toBe(false);
  });

  test("没开 TRUST_PROXY 却带着代理头：看不出真实来源，不算局域网", async () => {
    expect(await lan("172.17.0.1", { "x-forwarded-for": "203.0.113.9" })).toBe(false);
    expect(await lan("127.0.0.1", { "cf-connecting-ip": "203.0.113.9" })).toBe(false);
    expect(await lan("10.0.0.2", { forwarded: "for=203.0.113.9" })).toBe(false);
  });

  test("开了 TRUST_PROXY：按最后一跳判断", async () => {
    expect(await lan("172.17.0.1", { "x-forwarded-for": "192.168.1.30" }, true)).toBe(true);
    expect(await lan("172.17.0.1", { "x-forwarded-for": "203.0.113.9" }, true)).toBe(false);
  });
});

/** 没设 TRUST_PROXY 时，服务端怎么看这个请求 */
async function seen(address: string, headers: Record<string, string>) {
  const app = new Hono();
  app.get("/", (c) => c.json({ ip: clientIp(c), https: isHttps(c, false), sameOrigin: isSameOrigin(c, false), shared: sharesProxyIp(c) }));
  return (await (await app.request("http://tingvia.test/", { headers }, { server: fakeServer(address) })).json()) as any;
}

describe("自动识别反向代理", () => {
  const headers = { "x-forwarded-for": "198.51.100.1, 203.0.113.9", "x-forwarded-proto": "https", "x-forwarded-host": "books.example", origin: "https://books.example" };

  test("从本机或内网连过来的代理：按最后一跳区分访客，认 https 和对外的主机名", async () => {
    for (const proxy of ["127.0.0.1", "::1", "172.17.0.1", "::ffff:192.168.1.2", "fd00::2"])
      expect([proxy, await seen(proxy, headers)]).toEqual([proxy, { ip: "203.0.113.9", https: true, sameOrigin: true, shared: false }]);
  });

  test("从公网直接连进来的：代理头一概不信", async () => {
    for (const ip of ["203.0.113.77", "100.64.0.5", "2001:db8::1"])
      expect([ip, await seen(ip, headers)]).toEqual([ip, { ip, https: false, sameOrigin: false, shared: true }]);
  });

  test("代理没给访客地址、给的不是 IP：还用代理的地址，算共用", async () => {
    expect(await seen("127.0.0.1", { "x-real-ip": "203.0.113.9" })).toMatchObject({ ip: "127.0.0.1", shared: true });
    expect(await seen("127.0.0.1", { "x-forwarded-for": "unknown" })).toMatchObject({ ip: "127.0.0.1", shared: true });
  });

  test("伪造成内网地址也不算局域网", async () => {
    expect(await lan("172.17.0.1", { "x-forwarded-for": "192.168.1.30" })).toBe(false);
  });
});
