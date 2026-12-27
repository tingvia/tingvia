// 只用来在浏览器里看界面（bun build.ts --preview）：preview 页的 ?view=…&lang=zh-CN|en 选画面，不进正式包
import type { State } from "./bridge";

const q = new URLSearchParams(location.search);
const base: State = {
  lang: q.get("lang") === "en" ? "en" : "zh-CN",
  version: "0.13.0",
  setup: null,
  status: { kind: "running" },
  port: 8080,
  addresses: ["http://192.168.1.23:8080"],
  autostart: true,
  networkDeclined: false,
  dataAtRisk: null,
  dataHint: false,
  closing: false,
};
const setup = { folders: [], oldData: null, oldDataAtRisk: false, autostart: true };
const views: Record<string, Partial<State>> = {
  setup: { setup: { ...setup, folders: [] } },
  folders: { setup: { ...setup, folders: ["D:\\有声书", "D:\\课程\\英语启蒙", "\\\\NAS\\media\\Audiobooks"] } },
  old: { setup: { ...setup, oldData: "D:\\tingvia\\data" } },
  oldrisk: { setup: { ...setup, oldData: "D:\\下载\\tingvia\\data", oldDataAtRisk: true } },
  risk: { dataAtRisk: "C:\\Users\\Lin\\Downloads\\tingvia\\data", dataHint: true },
  running: {},
  declined: { networkDeclined: true, addresses: ["http://192.168.1.23:8080", "http://10.0.0.8:8080"], autostart: false },
  offline: { addresses: [] },
  starting: { status: { kind: "starting", asking: false } },
  asking: { status: { kind: "starting", asking: true } },
  stopped: { status: { kind: "stopped" }, autostart: false },
  port: { status: { kind: "failed", reason: "port", detail: "8081" } },
  another: { status: { kind: "failed", reason: "another", detail: "" } },
  another2: { status: { kind: "failed", reason: "another", detail: "8081" } },
  data: { status: { kind: "failed", reason: "data", detail: "E:\\tingvia\\data" } },
  program: { status: { kind: "failed", reason: "program", detail: "" } },
  crashed: { status: { kind: "failed", reason: "crashed", detail: "" } },
  closing: { closing: true },
};
let state: State = { ...base, ...views[q.get("view") ?? "running"] };
let push = (_: State) => {};
const set = (s: Partial<State>) => push((state = { ...state, ...s }));

(window as any).__TAURI__ = {
  core: {
    invoke: async (cmd: string, args: any) => {
      console.log("invoke", cmd, args);
      if (cmd === "get_state") return state;
      if (cmd === "set_autostart") set({ autostart: args.on });
      if (cmd === "stop") set({ status: { kind: "stopped" } });
      if (cmd === "start" || cmd === "finish_setup") set({ setup: null, status: { kind: "running" } });
      if (cmd === "acknowledge_data") set({ dataHint: false });
      if (cmd === "close") set({ closing: true });
    },
  },
  event: { listen: async (_: string, f: (e: { payload: State }) => void) => ((push = (payload) => f({ payload })), () => {}) },
};
void import("./main");
