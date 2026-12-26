/** 进程内固定窗口限流，用于登录和加入接口防爆破。 */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private limit: number,
    private windowMs: number,
    private maxKeys = 10_000,
  ) {}

  /** 返回 true 表示允许 */
  take(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      // 先删再插：过期后重新计数的键要排到最后，淘汰时才不会被当成最早的
      this.hits.delete(key);
      if (this.hits.size >= this.maxKeys) this.evict(now);
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  /** 退还一次：成功的不算（登录只数密码错误的） */
  refund(key: string) {
    const entry = this.hits.get(key);
    if (entry && entry.count > 0) entry.count--;
  }

  /** 被拒绝后多少秒能重试（Retry-After） */
  retryAfter(key: string, now = Date.now()): number {
    const entry = this.hits.get(key);
    return entry ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 1;
  }

  /** 全部清零（管理员密码被重设后，之前试错的次数不该再拦住新密码） */
  clear() {
    this.hits.clear();
  }

  /** 先清过期的；还是满就丢最早进来的，表不会无限增长 */
  private evict(now: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    for (const k of this.hits.keys()) {
      if (this.hits.size < this.maxKeys) break;
      this.hits.delete(k);
    }
  }
}
