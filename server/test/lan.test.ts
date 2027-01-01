import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createContext, type AppContext } from "../src/context";
import { isLoopback, lanFallbackUrls, lanSuggestionUrls } from "../src/lib/lan";

const nic = (address: string, mac = "a4:bb:6d:00:00:01", internal = false) =>
  [{ address, mac, internal, family: "IPv4", netmask: "255.255.255.0", cidr: `${address}/24` }] as NetworkInterfaceInfo[];

test("认出只在本机有效的地址", () => {
  for (const u of ["http://localhost:8080/admin/", "http://127.0.0.1:8080", "http://[::1]:8080"]) expect([u, isLoopback(u)]).toEqual([u, true]);
  for (const u of ["http://192.168.1.10:8080", "http://nas.local", "https://localhost.example.com"]) expect([u, isLoopback(u)]).toEqual([u, false]);
});

test("局域网地址：跳过虚拟机、WSL、VPN 的网卡，真实网卡都给", () => {
  expect(
    lanFallbackUrls(8080, {
      "vEthernet (WSL)": nic("172.24.0.1", "00:15:5d:01:02:03"),
      "以太网 2": nic("192.168.56.1", "0a:00:27:00:00:10"), // VirtualBox
      Loopback: nic("127.0.0.1", "00:00:00:00:00:00", true),
      Tailscale: nic("100.101.102.103"),
      以太网: nic("192.168.1.10"),
      WLAN: nic("192.168.1.11"),
    }, false),
  ).toEqual(["http://192.168.1.10:8080", "http://192.168.1.11:8080"]);
  // Hyper-V 外部交换机：真实网卡的地址挂在 vEthernet 上
  expect(lanFallbackUrls(8080, { "vEthernet (External)": nic("192.168.1.10") }, false)).toEqual(["http://192.168.1.10:8080"]);
  expect(lanFallbackUrls(8080, {}, false)).toEqual([]);
  expect(lanFallbackUrls(8080, { eth0: nic("172.17.0.2") }, true)).toEqual([]);
});

test("局域网地址建议：正在用的地址排第一；容器自己的地址不列", () => {
  const origin = "http://192.168.1.10:8080";
  const bridge = { eth0: nic("172.17.0.2", "02:42:ac:11:00:02") };
  expect(lanSuggestionUrls(origin, "8080", "1a2b3c4d5e6f", bridge, true)).toEqual([origin]);
  expect(lanSuggestionUrls(null, "8080", "tingvia", bridge, true)).toEqual([]);
  // host 网络：看到的是主机的网卡，去掉 Docker 自己的
  expect(lanSuggestionUrls(null, "8080", "nas", { docker0: nic("172.17.0.1"), eth0: nic("192.168.1.10") }, true)).toEqual(["http://nas.local:8080", origin]);
  // 不在容器里：和正在用的地址重复的只列一次
  expect(lanSuggestionUrls(origin, "8080", "nas.local", { eth0: nic("192.168.1.10"), eth1: nic("192.168.1.11") }, false)).toEqual([origin, "http://nas.local:8080", "http://192.168.1.11:8080"]);
});

describe("在本机用 localhost 打开后台时的邀请地址", () => {
  const PASSWORD = "test-password-123";
  // 跑测试的机器可能没有局域网地址（CI 容器）：那时照旧是 localhost
  const expected = lanFallbackUrls(18080)[0] ?? "http://localhost:18080";
  let dir: string;
  let ctx: AppContext;
  let app: ReturnType<typeof createApp>;
  let cookie = "";
  const admin = async (path: string, init: RequestInit = {}, base = "http://localhost:18080"): Promise<any> =>
    (await app.request(`${base}/admin/api${path}`, { ...init, headers: { cookie, "x-tingvia-admin": "1", "content-type": "application/json" } })).json();
  const invite = (base?: string) => admin("/invites", { method: "POST", body: "{}" }, base);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "tingvia-lan-"));
    ctx = await createContext(loadConfig({ TINGVIA_DATA_DIR: dir, TINGVIA_ADMIN_PASSWORD: PASSWORD, PORT: "18080" }), () => {});
    app = createApp(ctx);
    const res = await app.request("http://localhost:18080/admin/api/login", { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
    cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("没设置过地址：邀请用局域网地址，设置页显示的一致，但不存下来", async () => {
    const inv = await invite();
    expect(new URL(inv.inviteUrl).origin).toBe(expected);
    expect(new URL(inv.joinUrl).searchParams.get("url")).toBe(expected);
    const s = await admin("/settings");
    expect(s.publicUrl).toBe(expected);
    expect(s.addresses[0].url).toBe(expected);
    expect(s.publicUrlSaved).toBe("");
  });

  test("局域网地址建议：用内网地址打开时排第一，localhost、域名、经 https 代理的不算", async () => {
    const first = async (base: string) => (await admin("/settings", {}, base)).lanSuggestions[0];
    expect(await first("http://192.168.77.7:18080")).toBe("http://192.168.77.7:18080");
    for (const base of ["http://localhost:18080", "http://audio.example.com", "https://192.168.77.7"]) expect(await first(base)).not.toBe(base);
  });

  test("从别的地址打开后台：用那个地址", async () => {
    expect(new URL((await invite("http://nas.local:18080")).inviteUrl).origin).toBe("http://nas.local:18080");
  });

  test("/server/info 不变：用 localhost 连的客户端继续用 localhost", async () => {
    const r: any = await (await app.request("http://localhost:18080/api/v1/server/info")).json();
    for (const a of r.addresses ?? []) expect(a.url).toBe("http://localhost:18080");
  });

  test("设置了地址：照设置的来", async () => {
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ lanUrls: ["http://192.168.9.9:18080"] }) });
    expect(new URL((await invite()).inviteUrl).origin).toBe("http://192.168.9.9:18080");
    await admin("/settings", { method: "PATCH", body: JSON.stringify({ publicUrl: "https://audio.example.com" }) });
    expect(new URL((await invite()).inviteUrl).origin).toBe("https://audio.example.com");
  });
});
