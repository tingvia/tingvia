import { randomToken, sha256 } from "./crypto";

/**
 * 网页扫码登录的请求（spec/openapi.yaml `/auth/web-login`）：浏览器发起，已加入的手机扫码确认，浏览器轮询取结果。
 * 只放内存：几分钟就过期，服务端重启丢了让浏览器刷新二维码即可，不值得进数据库。
 *
 * - `id` 在二维码里，谁看到二维码都知道；只能拿来「查看」和「确认」，确认要已加入设备的令牌。
 * - `secret` 只给发起的浏览器，轮询时带上才能取走结果，看到二维码的人拿不到令牌。
 * - 确认后存的是一次性加入码（和 `/auth/pair` 一样记在邀请里），浏览器取走时用它加入，拿到它自己的令牌。
 */
export type WebLoginStatus = "pending" | "approved" | "denied";

export type WebLoginRequest = {
  id: string;
  secretHash: string;
  /** 浏览器描述，如「Windows Chrome」；认不出时为空 */
  browser: string;
  /** 发起请求的是不是局域网里的电脑（手机确认时提示用） */
  lan: boolean;
  /** 发起方的限流键（IP，IPv6 按 /64），按它限制同时进行中的请求数；看不出真实来源时为 null */
  owner: string | null;
  createdAt: number;
  expiresAt: number;
  status: WebLoginStatus;
  /** 确认后生成的一次性加入码 */
  code?: string;
  /** 确认的设备名 */
  approvedBy?: string;
};

export const WEB_LOGIN_TTL_MS = 5 * 60_000;
/** 同时进行中的请求上限：没鉴权的接口，不能让人刷满内存 */
const MAX_PENDING = 1000;
/** 同一来源同时进行中的请求上限（正常一个浏览器只有一个，过期后换新的）：几个地址占不满总数 */
export const MAX_PENDING_PER_OWNER = 5;

export class WebLoginStore {
  private items = new Map<string, WebLoginRequest>();

  constructor(private now: () => number = Date.now) {}

  /**
   * 新建请求。同一来源（owner）同时等待中的请求到了上限、或总数满了，返回 null（429），不淘汰别人的请求：
   * 淘汰会让正在扫码的人悄悄失败。owner 为 null（在没设 TRUST_PROXY 的代理后面，所有人共用一个 IP）时不按来源限
   */
  create(browser: string, lan: boolean, owner: string | null): { request: WebLoginRequest; secret: string } | null {
    this.prune();
    if (this.items.size >= MAX_PENDING) return null;
    if (owner != null) {
      let mine = 0;
      for (const r of this.items.values()) if (r.owner === owner && r.status === "pending") mine++;
      if (mine >= MAX_PENDING_PER_OWNER) return null;
    }
    const now = this.now();
    const secret = randomToken();
    const request: WebLoginRequest = {
      id: randomToken().slice(0, 32),
      secretHash: sha256(secret),
      browser,
      lan,
      owner,
      createdAt: now,
      expiresAt: now + WEB_LOGIN_TTL_MS,
      status: "pending",
    };
    this.items.set(request.id, request);
    return { request, secret };
  }

  /** 还没过期的请求 */
  get(id: string): WebLoginRequest | undefined {
    const r = this.items.get(id);
    if (!r) return undefined;
    if (r.expiresAt <= this.now()) {
      this.items.delete(id);
      return undefined;
    }
    return r;
  }

  /** 浏览器带 secret 来取：对不上当作不存在 */
  owned(id: string, secret: string): WebLoginRequest | undefined {
    const r = this.get(id);
    return r && r.secretHash === sha256(secret) ? r : undefined;
  }

  delete(id: string) {
    this.items.delete(id);
  }

  private prune() {
    const now = this.now();
    for (const [id, r] of this.items) if (r.expiresAt <= now) this.items.delete(id);
  }
}
