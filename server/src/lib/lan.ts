import { existsSync } from "node:fs";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

type Interfaces = Record<string, NetworkInterfaceInfo[] | undefined>;

/** 虚拟网卡：别的设备连不到它上面的地址。Windows 上 VirtualBox 的网卡名就是「以太网 2」，要靠 MAC 前缀认 */
const VIRTUAL_NAME = /vethernet|virtualbox|vmware|vmnet|vboxnet|hyper-v|wsl|docker|podman|^(br-|veth|virbr|bridge|utun|tun|tap|wg|zt)|tailscale|zerotier|wireguard|vpn/i;
const VIRTUAL_MAC = /^(0a:00:27|00:50:56|00:15:5d|02:42)/i;
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** 网卡上的私有 IPv4：真实网卡在前，虚拟网卡（虚拟机、WSL、VPN）在后 */
export function lanIPv4(interfaces: Interfaces = networkInterfaces()): { address: string; virtual: boolean }[] {
  const out: { address: string; virtual: boolean }[] = [];
  for (const [name, list] of Object.entries(interfaces))
    for (const a of list ?? [])
      if (a.family === "IPv4" && !a.internal && PRIVATE.test(a.address))
        out.push({ address: a.address, virtual: VIRTUAL_NAME.test(name) || VIRTUAL_MAC.test(a.mac) });
  return out.sort((a, b) => Number(a.virtual) - Number(b.virtual));
}

/** 只在本机有效的地址：localhost、127.x、::1 */
export function isLoopback(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || /^127\./.test(host);
}

/** 容器里看到的网卡地址是容器自己的，别的设备连不上 */
const inContainer = () => existsSync("/.dockerenv") || existsSync("/run/.containerenv");

/**
 * 后台「局域网地址」下面的建议。排第一的是正在用来打开后台的地址（origin）：手机在同一个网络里也打得开。
 * 再加这台电脑网卡上的地址和 主机名.local（Bonjour，DHCP 换 IP 也能用）；容器里这两种都是容器自己的，不列，
 * 除非用的是 host 网络（能看到 docker0、veth 这些网卡）。
 */
export function lanSuggestionUrls(
  origin: string | null,
  port: string,
  host: string,
  interfaces: Interfaces = networkInterfaces(),
  container = inContainer(),
): string[] {
  const out = new Set<string>(origin ? [origin] : []);
  const ownNetwork = container && !Object.keys(interfaces).some((n) => /^(docker\d|br-|veth)/.test(n));
  if (ownNetwork) return [...out];
  const name = host.replace(/\.local$/, "");
  if (name && !/^[0-9a-f]{12}$/.test(name)) out.add(`http://${name}.local:${port}`); // 12 位十六进制是 Docker 容器 id
  for (const a of lanIPv4(interfaces)) if (!container || !a.virtual) out.add(`http://${a.address}:${port}`);
  return [...out];
}

/**
 * 在服务端那台电脑上用 localhost 打开后台时（Windows 版启动后自动打开的就是），邀请里该写的局域网地址；
 * 写 localhost 的话手机扫了连的是手机自己。真实网卡的地址都给（有线、无线各一个，App 会挑能连上的）；
 * 只有虚拟网卡时给第一个（Hyper-V 外部交换机会把真实网卡显示成 vEthernet）。不知道时返回空数组。
 */
export function lanFallbackUrls(port: number, interfaces?: Interfaces, container = inContainer()): string[] {
  if (container) return [];
  const all = lanIPv4(interfaces);
  const real = all.filter((a) => !a.virtual);
  return (real.length ? real : all.slice(0, 1)).map((a) => `http://${a.address}:${port}`);
}
