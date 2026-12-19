/**
 * Tingvia iOS App 的下载地址（加入页、邀请页的「下载 App」用）。
 * 为 null 时页面上改成「即将上架」的说明，引导先在浏览器里收听。2026-12 已上架（中国大陆区暂未上架）
 */
export const APP_STORE_URL: string | null = "https://apps.apple.com/app/id6826154505";

/** iPhone、iPad（iPadOS 默认用 Mac 的 User-Agent，靠触摸点数认出来） */
export function isAppleMobile(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}
