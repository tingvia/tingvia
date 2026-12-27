// 自己画的标题栏：和页面同一张纸，左边是品牌字，右边是 Windows 样式的最小化 / 关闭。
// 窗口大小固定，所以没有最大化。拖动靠 data-tauri-drag-region。
import { useEffect, useState } from "react";
import { cx } from "../../../../server/admin/src/ui/kit";
import { call } from "./bridge";
import { t } from "./i18n";

export function TitleBar() {
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  return (
    // 按钮放在 DOM 最后一层：Tab 先到卡片里的操作
    <header data-tauri-drag-region className={cx("absolute inset-x-0 top-0 z-20 flex h-10 items-start justify-between transition-opacity duration-200", !focused && "opacity-50")}>
      <span data-tauri-drag-region className="flex h-10 items-center pl-5 font-display text-[17px] font-semibold tracking-[0.05em]">
        Tingvia Server
      </span>
      <span className="flex">
        <button type="button" className="caption" aria-label={t("最小化")} title={t("最小化")} onClick={() => call("minimize")}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden shapeRendering="crispEdges">
            <path d="M0 5.5h10" stroke="currentColor" fill="none" />
          </svg>
        </button>
        <button type="button" className="caption caption-close" aria-label={t("关闭")} title={t("关闭")} onClick={() => call("close")}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M.5.5l9 9M9.5.5l-9 9" stroke="currentColor" fill="none" />
          </svg>
        </button>
      </span>
    </header>
  );
}
