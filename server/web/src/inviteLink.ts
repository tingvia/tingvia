// 邀请页 /invite 的链接参数（pages/Invite.tsx）
/** 邀请参数：新链接放在 #（不进访问日志），老链接放在 ?；两处都有时以 # 为准 */
export function inviteParams(search: string, hash: string): URLSearchParams {
  const h = hash.replace(/^#/, "");
  return new URLSearchParams(h.includes("=") ? h : search);
}

function sameAddress(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
}

/** 链接里的地址只留下服务器自己报过的或这个页面自己的；一个都不剩时用这个页面的地址（App 加入后第一次同步会拿到完整列表） */
export function trustedAddresses(linked: string[], known: string[], here: string): string[] {
  const allowed = [...known, here];
  const out = linked.filter((u) => allowed.some((k) => sameAddress(u, k)));
  return out.length ? out : [here];
}
