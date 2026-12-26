import { t } from "../i18n";

/** 正在播放：三根跳动的小竖条 */
export function Equalizer() {
  return (
    <span aria-label={t("正在播放")} role="img" className="inline-flex h-3.5 items-end justify-end gap-[2px]">
      {[0, 0.2, 0.4].map((d) => (
        <span key={d} className="w-[3px] animate-[eq_0.9s_ease-in-out_infinite] rounded-full bg-amber" style={{ animationDelay: `${d}s`, height: "100%" }} />
      ))}
    </span>
  );
}
