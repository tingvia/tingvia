// 网页收听自己用到、后台没有的线条图标（24 网格，跟随文字颜色），风格和 admin/src/ui/icons.tsx 一致
import type { ReactNode, SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const icon = (paths: ReactNode, filled = false) =>
  function Icon({ size = 18, ...props }: P) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill={filled ? "currentColor" : "none"}
        stroke={filled ? "none" : "currentColor"}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        {...props}
      >
        {paths}
      </svg>
    );
  };

export const IconHome = icon(<><path d="M4 11l8-6.5 8 6.5" /><path d="M6 9.5V20h12V9.5" /><path d="M10 20v-5h4v5" /></>);
export const IconPlay = icon(<path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2z" />, true);
export const IconPause = icon(<><rect x="6.5" y="5" width="3.6" height="14" rx="1" /><rect x="13.9" y="5" width="3.6" height="14" rx="1" /></>, true);
export const IconDoc = icon(<><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /><path d="M10 13h6M10 17h6" /></>);
export const IconDownload = icon(<path d="M12 4v12M7 11l5 5 5-5M5 20h14" />);
export const IconVideo = icon(<><rect x="3" y="6" width="13" height="12" rx="2" /><path d="M16 10.5l5-3v9l-5-3" /></>);
export const IconHeadphones = icon(<><path d="M4 16v-3a8 8 0 0 1 16 0v3" /><rect x="3" y="15" width="4" height="6" rx="1.5" /><rect x="17" y="15" width="4" height="6" rx="1.5" /></>);
export const IconChevronDown = icon(<path d="M6 9l6 6 6-6" />);
export const IconChevronUp = icon(<path d="M6 15l6-6 6 6" />);
export const IconClose = icon(<path d="M6 6l12 12M18 6L6 18" />);
/** 后退 / 前进若干秒：圆弧箭头，中间写秒数 */
export function IconSkip({ dir, seconds, size = 26 }: { dir: -1 | 1; seconds: number; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <g transform={dir > 0 ? "translate(24 0) scale(-1 1)" : undefined}>
        <path d="M5.2 8.5A8 8 0 1 1 4 12.5" />
        <path d="M4.6 4.2v4.6h4.6" />
      </g>
      <text x="12" y="15.6" textAnchor="middle" fontSize="7.4" fontWeight="600" fill="currentColor" stroke="none" style={{ fontFamily: "system-ui, sans-serif" }}>
        {seconds}
      </text>
    </svg>
  );
}
export const IconPrevTrack = icon(<><path d="M6 5v14" /><path d="M18 5.8v12.4a.6.6 0 0 1-.9.5L8.6 12.5a.6.6 0 0 1 0-1l8.5-6.2a.6.6 0 0 1 .9.5z" fill="currentColor" /></>);
export const IconNextTrack = icon(<><path d="M18 5v14" /><path d="M6 5.8v12.4a.6.6 0 0 0 .9.5l8.5-6.2a.6.6 0 0 0 0-1L6.9 5.3a.6.6 0 0 0-.9.5z" fill="currentColor" /></>);
export const IconPip = icon(<><rect x="3" y="5" width="18" height="14" rx="2" /><rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor" stroke="none" /></>);
export const IconFullscreen = icon(<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />);
export const IconExitFullscreen = icon(<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />);
export const IconMoon = icon(<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" />);
export const IconList = icon(<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />);
export const IconLockOpen = icon(<><rect x="5" y="11" width="14" height="10" rx="2.2" /><path d="M8.5 11V7.5a3.5 3.5 0 0 1 6.8-1.2" /></>);
export const IconLock = icon(<><rect x="5" y="11" width="14" height="10" rx="2.2" /><path d="M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11" fill="none" stroke="currentColor" strokeWidth={2} /></>, true);
export const IconAirPlay = icon(<><path d="M7 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" /><path d="M12 15l5 6H7z" fill="currentColor" /></>);
export const IconBook = icon(<><path d="M12 6.5C10 5 7 4.5 3.5 4.8v13c3.5-.3 6.5.2 8.5 1.7 2-1.5 5-2 8.5-1.7v-13C17 4.5 14 5 12 6.5z" /><path d="M12 6.5v13" /></>);
