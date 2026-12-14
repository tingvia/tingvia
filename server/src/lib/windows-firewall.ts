import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Windows 双击 exe 运行时，开始监听之前先给自己加一条入站放行规则（弹一次 UAC）。
// 不先加的话 Windows 会在第一次监听时弹「Windows 安全中心警报」：默认只勾专用网络，
// 家里网络被识别成「公用」时照样连不上；点了取消还会生成阻止规则，比没有规则更难排查。
// 规则按程序放行（换端口也有效），只允许本地子网（remoteip=localsubnet），所以三种网络类型都开也不会暴露到外网。
// 已有同名、同路径的规则就什么都不做；用户在 UAC 里点「否」就退回系统自己的弹窗。

const RULE = "Tingvia Server";

async function run(cmd: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const out = await new Response(p.stdout).text();
  const code = await p.exited;
  clearTimeout(timer);
  return { code, out };
}

/** 本程序是否已有我们加的放行规则（netsh 输出会本地化，但程序路径原样出现） */
async function hasRule(exe: string): Promise<boolean> {
  const { code, out } = await run(["netsh", "advfirewall", "firewall", "show", "rule", `name=${RULE}`, "dir=in", "verbose"], 10_000);
  return code === 0 && out.toLowerCase().includes(exe.toLowerCase());
}

export async function ensureFirewallRule(exe = process.execPath): Promise<"exists" | "added" | "declined" | "failed"> {
  try {
    if (await hasRule(exe)) return "exists";
    console.log("[tingvia] Asking Windows to let other devices on your network connect (click Yes)...");
    // 先删掉这个程序已有的入站规则（包括系统弹窗点取消时生成的阻止规则），再加我们的
    const dir = await mkdtemp(join(tmpdir(), "tingvia-"));
    const bat = join(dir, "firewall.cmd");
    const q = exe.replace(/%/g, "%%");
    await writeFile(
      bat,
      [
        "@echo off",
        `netsh advfirewall firewall delete rule name=all dir=in program="${q}" >nul 2>&1`,
        `netsh advfirewall firewall add rule name="${RULE}" dir=in action=allow program="${q}" enable=yes profile=any remoteip=localsubnet >nul`,
        "",
      ].join("\r\n"),
    );
    const ps = `Start-Process -FilePath '${bat.replace(/'/g, "''")}' -Verb RunAs -Wait -WindowStyle Hidden`;
    // UAC 里点「否」时 Start-Process 报错，退出码非 0
    const { code } = await run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], 120_000);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (code !== 0) {
      console.log("[tingvia] Firewall permission not granted. If Windows asks, allow access so phones and TVs can connect");
      return "declined";
    }
    return (await hasRule(exe)) ? "added" : "failed";
  } catch (err) {
    console.error("[tingvia] Could not add firewall rule:", err instanceof Error ? err.message : err);
    return "failed";
  }
}
