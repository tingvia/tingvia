/**
 * 阅读器里「跳着看不算进度」的状态机，和 App 的 ReadingBrowse.swift 一致。
 * 纯函数、不碰时钟：时间都由调用方传进来。
 *
 * - 正常：跟着读，位置照存（正在播放时不用存：进度由声音那边记）
 * - 浏览：点目录、链接、拖滚动条跳走以后。不写阅读位置，底部有「回到第 N 章 / 从这一段听 / 收起」
 *   - 正在播放：只有点「从这一段听」才改进度，给一次撤销
 *   - 没在播放：顺着翻 2 页、或停留 30 秒，就算真的在看，转为正常
 *   - 没有任何音频：不进浏览，位置照存
 */
export type BrowseAudio = "playing" | "paused" | "none";

export type Browse<U = unknown> = {
  readonly audio: BrowseAudio;
  readonly browsing: boolean;
  /** 底部那一条要不要显示：收起以后还在浏览，只是不显示；再跳一次又出来 */
  readonly bar: boolean;
  /** 刚点过「从这一段听」，可以撤销回到这个位置 */
  readonly undo: U | null;
  readonly pages: number;
  /** 从什么时候起停在这一页（ms）；看不见阅读器时是 null */
  readonly stillSince: number | null;
  readonly active: boolean;
};

export type BrowseEvent<U = unknown> =
  /** 跳走了：目录、书内链接、拖滚动条 */
  | { type: "jumped" }
  /** 顺着翻了一页；往回翻不算顺着看 */
  | { type: "turned"; forward: boolean }
  /** 时间到了看一眼（见 settlesAt） */
  | { type: "tick" }
  | { type: "audio"; audio: BrowseAudio }
  /** 阅读器看得见 / 看不见（切到别的标签页、被播放页盖住）：看不见的时间不算停留 */
  | { type: "active"; active: boolean }
  /** 「回到第 N 章」 */
  | { type: "returned" }
  /** 「收起」：还在浏览，不写位置 */
  | { type: "dismissed" }
  /** 「从这一段听」：进度改到这里，previous 是原来听到哪 */
  | { type: "listened"; previous: U | null }
  /** 点了撤销、或撤销的提示消失了：只给一次 */
  | { type: "undoGone" };

export const PAGES_TO_SETTLE = 2;
export const DWELL_MS = 30_000;

export const newBrowse = <U>(audio: BrowseAudio): Browse<U> => ({ audio, browsing: false, bar: false, undo: null, pages: 0, stillSince: null, active: true });

/** 现在该不该把看到的位置存成阅读位置 */
export const savesPosition = (s: Browse) => !s.browsing && s.audio !== "playing";

/** 什么时候会因为停留够久转为正常（ms）；不会就是 null。界面据此定时发 tick */
export const settlesAt = (s: Browse) => (s.browsing && s.audio === "paused" && s.stillSince != null ? s.stillSince + DWELL_MS : null);

const settled = <U>(s: Browse<U>): Browse<U> => ({ ...s, browsing: false, bar: false, pages: 0, stillSince: null });

export function reduceBrowse<U>(s: Browse<U>, e: BrowseEvent<U>, now: number): Browse<U> {
  switch (e.type) {
    case "jumped":
      return s.audio === "none" ? s : { ...s, browsing: true, bar: true, pages: 0, stillSince: s.active ? now : null };
    case "turned": {
      // 正在放着，用户自己把页翻走：页面不再跟着声音，也算在浏览
      if (!s.browsing) return s.audio === "playing" ? reduceBrowse(s, { type: "jumped" }, now) : s;
      const pages = e.forward ? s.pages + 1 : 0;
      if (s.audio === "paused" && pages >= PAGES_TO_SETTLE) return settled(s);
      return { ...s, pages, stillSince: s.active ? now : null };
    }
    case "tick": {
      const at = settlesAt(s);
      return at != null && now >= at ? settled(s) : s;
    }
    case "audio": {
      if (e.audio === s.audio) return s;
      // 停下来那一刻起才算停留
      const next = { ...s, audio: e.audio, pages: 0, stillSince: s.browsing && s.active ? now : null };
      return e.audio === "none" ? settled(next) : next;
    }
    case "active":
      return e.active === s.active ? s : { ...s, active: e.active, stillSince: e.active && s.browsing ? now : null };
    case "returned":
      return settled(s);
    case "dismissed":
      return { ...s, bar: false };
    case "listened":
      return { ...settled(s), undo: e.previous };
    case "undoGone":
      return { ...s, undo: null };
  }
}
