// 书封：有封面图就用图；没有就和 App 一样，用竖排书名 + 印章生成（颜色按作品 id 固定）
import { coverSrc } from "../api";
import { ART } from "./artFiles";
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

/** 藏书室书封底（赭石布、深棕纸、靛青布、灰绿布）和压在上面的字色；没出图的不参与挑选。
 *  底图是 2:3 竖版、图案在下方，后台书封是正方形：贴底裁，留住下面的山和声波 */
const BASES = (
  [
    ["cover-ochre", "#2b1d0e"],
    ["cover-umber", "#f1e2c4"],
    ["cover-indigo", "#ece3cf"],
    ["cover-sage", "#1f2a22"],
  ] as const
).flatMap(([name, fg]) => (ART[name] ? [{ src: ART[name]!, fg }] : []));

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

type CoverWork = { id: string; title: string; author?: string | null; coverUrl: string | null; updatedAt?: string | null };

const SIZES = {
  sm: { title: "text-[11px]", flat: "text-[10px] leading-[1.15]", pad: "p-1.5", seal: "hidden" },
  md: { title: "text-[20px]", flat: "text-[19px] leading-[1.12]", pad: "p-4", seal: "left-3.5 bottom-3.5 size-5 text-[11px]" },
  lg: { title: "text-2xl", flat: "text-[23px] leading-[1.12]", pad: "p-[18px]", seal: "left-[18px] bottom-[18px] size-6 text-[13px]" },
};

/** 书名里有汉字、假名、谚文才竖排；英文等拉丁字母竖排后要歪头看，改成横排 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function Cover({ work, size = "md", className }: { work: CoverWork; size?: keyof typeof SIZES; className?: string }) {
  const src = coverSrc(work);
  const s = SIZES[size];
  const shell = cx("relative aspect-square overflow-hidden rounded-xl shadow-[0_1px_2px_rgb(26_25_22/0.08),0_8px_24px_-12px_rgb(26_25_22/0.35)]", className);
  if (src) return <img src={src} alt="" className={cx(shell, "bg-chip object-cover")} />;
  const h = hash(work.id);
  const base = BASES.length ? BASES[h % BASES.length] : undefined;
  const [bg, fg] = base ? [`center bottom / cover no-repeat url("${base.src}")`, base.fg] : PALETTE[h % PALETTE.length]!;
  // 印章取作者的第一个汉字；作者不是中文就取书名的；都没有汉字就用书名首字母
  const han = (text: string | null | undefined) => [...(text ?? "")].find((c) => /\p{Script=Han}/u.test(c));
  const initial = [...work.title].find((c) => /[\p{L}\p{N}]/u.test(c))?.toUpperCase();
  const seal = han(work.author) ?? han(work.title) ?? initial ?? "听"; // i18n-ignore 品牌印章字
  if (!CJK.test(work.title))
    return (
      // 横排：书名靠上、左对齐，像西文书封；右上一道细线收住，印章仍在左下
      <div aria-hidden className={cx(shell, "flex flex-col", s.pad)} style={{ background: bg, color: fg }}>
        <span aria-hidden className="mb-[8%] block h-px w-[28%] self-start opacity-50" style={{ background: fg }} />
        <span className={cx("line-clamp-4 overflow-hidden font-serif font-bold tracking-[0.01em] break-words hyphens-auto", s.flat)}>
          {work.title}
        </span>
        <span className={cx("absolute grid place-items-center rounded-[3px] bg-seal font-serif font-bold text-on-seal", s.seal)}>{seal}</span>
      </div>
    );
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
      听{/* i18n-ignore 品牌标志，英文界面也用这个字 */}
    </span>
  );
}
