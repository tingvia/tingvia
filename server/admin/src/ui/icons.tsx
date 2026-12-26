// 线条图标（24 网格，跟随文字颜色）。只放后台用到的。
// 导航和设备图标有手绘版（iconsHand.ts，藏书室风格）就用手绘的，其余仍是这里的线条
import type { SVGProps } from "react";
import { HAND_ICONS, HAND_VIEWBOX } from "./iconsHand";

type P = SVGProps<SVGSVGElement> & { size?: number };

const base = (size: number, props: SVGProps<SVGSVGElement>) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  ...props,
});

const icon = (paths: React.ReactNode, hand?: string) => {
  const h = hand ? HAND_ICONS[hand] : undefined;
  if (h)
    return function Icon({ size = 18, ...props }: P) {
      return (
        <svg width={size} height={size} viewBox={HAND_VIEWBOX} fill="currentColor" aria-hidden {...props}>
          <path transform={h.transform} d={h.d} />
        </svg>
      );
    };
  return function Icon({ size = 18, ...props }: P) {
    return <svg {...base(size, props)}>{paths}</svg>;
  };
};

export const IconBooks = icon(<><path d="M4 19V5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z" /><path d="M4 19a2 2 0 0 0 2 2h12" /><path d="M9 7h5" /></>, "IconBooks");
export const IconMegaphone = icon(<><path d="M3 10v4a1 1 0 0 0 1 1h3l6 4V5L7 9H4a1 1 0 0 0-1 1z" /><path d="M17 9a4 4 0 0 1 0 6" /></>, "IconMegaphone");
export const IconFolder = icon(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />, "IconFolder");
export const IconDevices = icon(<><rect x="3" y="4" width="13" height="10" rx="2" /><rect x="15" y="9" width="6" height="11" rx="1.5" /><path d="M7 18h5" /></>, "IconDevices");
export const IconSliders = icon(<><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" /><circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="18" r="2" /></>, "IconSliders");
export const IconLogout = icon(<><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 8l-4 4 4 4M6 12h10" /></>, "IconLogout");
export const IconSearch = icon(<><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /></>);
export const IconPlus = icon(<path d="M12 5v14M5 12h14" />);
export const IconUpload = icon(<path d="M12 16V4M7 9l5-5 5 5M5 20h14" />);
export const IconTrash = icon(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />);
export const IconBack = icon(<path d="M15 6l-6 6 6 6" />);
export const IconCheck = icon(<path d="M5 12.5l4.5 4.5L19 7" />);
export const IconClose = icon(<path d="M6 6l12 12M18 6L6 18" />);
export const IconAlert = icon(<><path d="M12 3l9.5 17h-19z" /><path d="M12 10v4M12 17.5v.5" /></>);
export const IconLock = icon(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>);
export const IconPhone = icon(<><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 18h2" /></>, "IconPhone");
export const IconTablet = icon(<><rect x="4" y="3" width="16" height="18" rx="2.5" /><path d="M11 18h2" /></>, "IconTablet");
export const IconTv = icon(<><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M8 20h8" /></>, "IconTv");
export const IconLaptop = icon(<><rect x="4" y="5" width="16" height="11" rx="1.5" /><path d="M2 19h20" /></>, "IconLaptop");
export const IconChevron = icon(<path d="M9 6l6 6-6 6" />);
export const IconRefresh = icon(<><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20v-4h-4" /></>);
export const IconWave = icon(<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" />);
export const IconPlay = icon(<path d="M7 5l12 7-12 7z" />);
export const IconPause = icon(<path d="M8 5v14M16 5v14" />);
export const IconHeadphones = icon(<><path d="M4 15v-3a8 8 0 0 1 16 0v3" /><rect x="3.5" y="14" width="4" height="6" rx="1.5" /><rect x="16.5" y="14" width="4" height="6" rx="1.5" /></>);
export const IconBookOpen = icon(<path d="M12 6c-2-1.5-5-2-9-2v14c4 0 7 .5 9 2 2-1.5 5-2 9-2V4c-4 0-7 .5-9 2zM12 6v14" />);
export const IconClip = icon(<path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7" />);
export const IconSpark = icon(<><path d="M11 4c.8 5 2 6.2 7 7-5 .8-6.2 2-7 7-.8-5-2-6.2-7-7 5-.8 6.2-2 7-7z" /><path d="M19 16v5M16.5 18.5h5" /></>);
export const IconImage = icon(<><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="M21 16l-5-5-9 9" /></>);

export function IconDots({ size = 18, ...props }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="19" cy="12" r="1.6" />
    </svg>
  );
}

export function IconGrip(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor" aria-hidden {...props}>
      {[3, 9, 15].map((y) => (
        <g key={y}>
          <circle cx="3" cy={y} r="1.5" />
          <circle cx="9" cy={y} r="1.5" />
        </g>
      ))}
    </svg>
  );
}
