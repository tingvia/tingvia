// 飞牛桌面：后台在飞牛的窗口（iframe）里打开时，用飞牛 JS SDK（@trimjs/web-app）弹出系统的文件夹选择框，
// 管理员选好后系统直接把目录授权给 Tingvia（pickSharedFile，fnOS 1.2.0401 起）。
// 只在服务端说自己跑在飞牛上时才加载 SDK；在独立浏览器标签页里打开（不在 iframe 里）时连不上宿主，返回 null，
// 这时仍然用「应用设置 → 授权目录」。SDK 的 openAppAuth 在独立页面里会跳到本页同源的 /app-auth/，Tingvia 的端口上没有，不用。
import { useEffect, useState } from "react";

type PickResult = { code: number; msg: string; data: string[] } | undefined;
export type FnosHost = { pickSharedFile: (params: { title?: string; okText?: string; sidebarGroup?: string[] }) => Promise<PickResult> };

let host: Promise<FnosHost | null> | null = null;

function connect(): Promise<FnosHost | null> {
  // 不在 iframe 里就不用试：SDK 在顶层页面要等探测超时才判断成独立页面
  if (window.parent === window) return Promise.resolve(null);
  host ??= import("@trimjs/web-app")
    .then(async ({ TrimApp }) => {
      const sdk = new TrimApp({ appName: "tingvia" });
      await sdk.ready();
      return sdk.isWeb && !sdk.isStandaloneWeb ? (sdk as unknown as FnosHost) : null;
    })
    .catch(() => null);
  return host;
}

/** nas === "fnos" 时尝试连接飞牛宿主；连上返回可以调用 pickSharedFile 的对象 */
export function useFnosHost(nas: string | null): FnosHost | null {
  const [value, setValue] = useState<FnosHost | null>(null);
  useEffect(() => {
    if (nas !== "fnos") return;
    let live = true;
    void connect().then((h) => live && setValue(h));
    return () => {
      live = false;
    };
  }, [nas]);
  return value;
}
