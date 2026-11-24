// 「琥珀藏书室」插画：装饰用（alt=""、aria-hidden），深浅各一张时按主题显示一张。
// 素材由 scripts/admin-assets.py 生成到 ART 里；缺的图返回 null，调用处退回纯 CSS
import { ART, type ArtName } from "./artFiles";
import { cx } from "./kit";

type Themed<S extends string> = S extends `${infer B}-light` ? B : never;
/** 有深浅两版的插画名（不带 -light / -dark） */
export type ThemedArt = Themed<ArtName>;

export const hasArt = (name: ThemedArt) => Boolean(ART[`${name}-light` as ArtName] || ART[`${name}-dark` as ArtName]);

export function Art({ name, className }: { name: ThemedArt; className?: string }) {
  const light = ART[`${name}-light` as ArtName];
  const dark = ART[`${name}-dark` as ArtName];
  if (!light && !dark) return null;
  // 只有一版就两种主题都用它
  if (!light || !dark) return <img src={(light ?? dark)!} alt="" aria-hidden draggable={false} className={className} />;
  return (
    <>
      <img src={light} alt="" aria-hidden draggable={false} className={cx("art-light", className)} />
      <img src={dark} alt="" aria-hidden draggable={false} className={cx("art-dark", className)} />
    </>
  );
}
