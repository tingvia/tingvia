import { writeSync } from "node:fs";

// 被 Windows 小程序（deploy/windows）托管时（TINGVIA_MANAGED=1）和它说话的办法：标准输入收命令，标准输出报状态，都是一行一个 JSON。
// 走管道而不是环境变量、命令行或文件：密码不会落盘，也不会出现在进程列表里；标准输入一断（小程序没了）服务端就自己收尾退出。
// 状态行带前缀，其余输出照旧是日志。

export type ManagedCommand =
  /** 第一行：启动参数。给了密码就把管理员密码设成它（已有的数据也一样） */
  | { cmd: "start"; adminPassword?: string }
  | { cmd: "password"; password: string }
  | { cmd: "stop" };

export type ManagedEvent =
  | { event: "ready"; port: number; addresses: string[]; version: string }
  /** 换了网络，局域网地址变了 */
  | { event: "addresses"; addresses: string[] }
  | { event: "password"; ok: boolean }
  /** 有人在听、有转有声书或对齐的任务在跑（managed-busy.ts）。只在变化时报，一开始当作 false；旧的小程序不认识，只当日志记下 */
  | { event: "busy"; busy: boolean }
  /** 启动失败。port：端口被占用或系统不让用 */
  | { event: "failed"; reason: "port" | "other"; message: string };

export const EVENT_PREFIX = "@tingvia ";

/** 同步写：紧接着 process.exit 也不会丢 */
export function sendEvent(e: ManagedEvent) {
  try {
    writeSync(1, `${EVENT_PREFIX}${JSON.stringify(e)}\n`);
  } catch {
    // 小程序已经不在了
  }
}

/** 一行一个命令；读不懂的行跳过 */
export async function* readCommands(input: AsyncIterable<Uint8Array>): AsyncGenerator<ManagedCommand, void> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of input) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      try {
        const c = JSON.parse(line) as ManagedCommand;
        if (typeof c?.cmd === "string") yield c;
      } catch {}
    }
  }
}

export function failureOf(err: unknown): Extract<ManagedEvent, { event: "failed" }> {
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : String(err);
  // Windows 给 Hyper-V 等保留的端口段报 EACCES，不是 EADDRINUSE
  const port = code === "EADDRINUSE" || (code === "EACCES" && /listen|port/i.test(message));
  return { event: "failed", reason: port ? "port" : "other", message };
}
