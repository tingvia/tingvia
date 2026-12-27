// 和 Rust 那边说话（src-tauri/src/main.rs）。状态整份推过来，页面自己不记
export type Reason = "port" | "another" | "data" | "program" | "crashed" | "other";
export type Status =
  | { kind: "stopped" | "running" | "stopping" }
  | { kind: "starting"; asking: boolean }
  | { kind: "failed"; reason: Reason; detail: string };

export type State = {
  lang: "zh-CN" | "en";
  version: string;
  setup: { folders: string[]; oldData: string | null; oldDataAtRisk: boolean; autostart: boolean } | null;
  status: Status;
  port: number;
  addresses: string[];
  autostart: boolean;
  networkDeclined: boolean;
  dataAtRisk: string | null;
  dataHint: boolean;
  closing: boolean;
};

type Tauri = {
  core: { invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  event: { listen: <T>(name: string, f: (e: { payload: T }) => void) => Promise<() => void> };
};

const tauri = () => (window as unknown as { __TAURI__: Tauri }).__TAURI__;

/** 失败时 reject 的是错误代号（字符串），见 i18n.ts 的 ERRORS */
export const call = <T = void>(cmd: string, args?: Record<string, unknown>) => tauri().core.invoke<T>(cmd, args);
export const onState = (f: (s: State) => void) => tauri().event.listen<State>("state", (e) => f(e.payload));
