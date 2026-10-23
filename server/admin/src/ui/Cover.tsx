// 书封：有封面图就用图；没有就和 App 一样，用竖排书名 + 印章生成（颜色按作品 id 固定）
import { coverSrc } from "../api";
import { cx } from "./kit";

const PALETTE: [bg: string, fg: string][] = [
  ["#1f2a3a", "#f2e6cf"],
  ["#7a3b2e", "#f6e7d8"],
  ["#23392f", "#e8e2cf"],
  ["#d9cbb0", "#2b241a"],
  ["#3a3f4a", "#ede7da"],
  ["#b9852f", "#221707"],
  ["#4a2f3e", "#f1e3e6"],
  ["#e8e0d0", "#2b241a"],
  ["#2e3b4e", "#e9e1cf"],
  ["#5b4a36", "#f2e8d6"],
  ["#8c2f27", "#f7e6d4"],
  ["#2f4a48", "#e3eae4"],
];

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

type CoverWork = { id: string; title: string; author?: string | null; coverUrl: string | null; updatedAt?: string | null };

const SIZES = {
  sm: { title: "text-[11px]", pad: "p-1.5", seal: "hidden" },
  md: { title: "text-[20px]", pad: "p-4", seal: "left-3.5 bottom-3.5 size-5 text-[11px]" },
  lg: { title: "text-2xl", pad: "p-[18px]", seal: "left-[18px] bottom-[18px] size-6 text-[13px]" },
};

export function Cover({ work, size = "md", className }: { work: CoverWork; size?: keyof typeof SIZES; className?: string }) {
  const src = coverSrc(work);
  const s = SIZES[size];
  const shell = cx("relative aspect-square overflow-hidden rounded-xl shadow-[0_1px_2px_rgb(26_25_22/0.08),0_8px_24px_-12px_rgb(26_25_22/0.35)]", className);
  if (src) return <img src={src} alt="" className={cx(shell, "bg-chip object-cover")} />;
  const [bg, fg] = PALETTE[hash(work.id) % PALETTE.length]!;
  // 印章取作者的第一个汉字；作者不是中文就取书名的
  const han = (text: string | null | undefined) => [...(text ?? "")].find((c) => /\p{Script=Han}/u.test(c));
  const seal = han(work.author) ?? han(work.title) ?? [...work.title][0] ?? "听";
  return (
    <div aria-hidden className={cx(shell, "flex justify-end", s.pad)} style={{ background: bg }}>
      <span className={cx("max-h-full overflow-hidden font-serif font-bold tracking-[0.12em] [writing-mode:vertical-rl]", s.title)} style={{ color: fg }}>
        {work.title}
      </span>
      <span className={cx("absolute grid place-items-center rounded-[3px] bg-seal font-serif font-bold text-on-seal", s.seal)}>{seal}</span>
    </div>
  );
}

/** 「听」字印章标志 */
export function Seal({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cx("grid shrink-0 place-items-center rounded-[9px] bg-seal font-serif font-bold text-on-seal", className)}>
      听
    </span>
  );
}
