import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { isLanClient } from "../src/lib/client-ip";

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
