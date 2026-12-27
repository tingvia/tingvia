/**
 * 看电子书（EPUB）。一次显示书里的一个文件，上下滚动；和播放器是同一次播放：
 * 正在放时逐句高亮、跟着声音走，点一句从那里听（没在放时点了不出声）；跳着看不改进度（状态机在 listenRead/browse.ts，换算在 listenRead/convert.ts）。
 * 「一页」按滚过一屏算
 */
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Link, useSearch } from "wouter";
import { useHistoryState } from "wouter/use-browser-location";
import { IconBack } from "../../../admin/src/ui/icons";
import { Button, cx, Empty } from "../../../admin/src/ui/kit";
import { ApiError } from "../api";
import { getLang, t } from "../i18n";
import { alignRecording, type Spoken } from "../listenRead/align";
import { newBrowse, reduceBrowse, savesPosition, settlesAt, type Browse, type BrowseAudio, type BrowseEvent } from "../listenRead/browse";
import { bookSpot, chapterTarget, listenTarget, mayMoveTo, openingBookSpot, type ListenTarget, type AudioSpot } from "../listenRead/convert";
import { hrefKey, matchSentence, type BookLocation } from "../listenRead/location";
import { chapterAt, chapterOfReading, chapterOnAir, chapterStarts, chaptersOf, chapterStart, episodeOfChapter, followsBook, hasOwnRecording, hasSound, isGenerated, isLinked, lastChapterOnAir, nextUp, spansOf } from "../listenRead/structure";
import { locationOf, nearestAt, speakingAt, type Timeline } from "../listenRead/timeline";
import { loadTimeline, timelineSoon, timelineKey } from "../listenRead/timelines";
import { getProgress, getReading, keepStorage, progressReady, readingReady, saveReading } from "../player/progress";
import { cue, cueUnready, flushProgress, getPlayer, pause, playEpisode, readyEpisode, toggle, usePlayer } from "../player/store";
import type { Asset, BookChapter, WorkDetail } from "../types";
import { Equalizer } from "../ui/Equalizer";
import { IconClose, IconDownload, IconHeadphones, IconList, IconPlay } from "../ui/icons";
import { LoadError } from "../ui/LoadError";
import { PopMenu } from "../ui/PopMenu";
import { RoundButton } from "../ui/RoundButton";
import { EncryptedBook, MissingPage, openBook, type Book } from "./epub/book";
import { pageSentences, rangeOf, type PageSentence } from "./epub/pageText";
import type { ReadState } from "./path";

const SIZES = [16, 18, 20, 22, 25] as const;
const SIZE_KEY = "tingvia-web-font";
const UNDO_MS = 10_000;
/** 滚动停下这么久再存位置 */
/** 这一句在录音里对不上时，往两边最多找几句 */
const NEAR_SENTENCES = 5;
const IDLE_MS = 400;

/** 正显示的一个文件 */
type Page = { href: string; sentences: PageSentence[] };
type Spot = AudioSpot & { playing: boolean };
type Line = { x: number; y: number; w: number; h: number };

const loadSize = () => {
  try {
    const n = Number(localStorage.getItem(SIZE_KEY));
    return (SIZES as readonly number[]).includes(n) ? n : 18;
  } catch {
    return 18;
  }
};

export function EpubReader({ work, asset }: { work: WorkDetail; asset: Asset }) {
  const q = useQuery({ queryKey: ["epub", asset.id, asset.fileSize], queryFn: () => openBook(asset), staleTime: Infinity, gcTime: 0 });
  useEffect(() => () => q.data?.close(), [q.data]);
  if (q.data) return <Pages work={work} asset={asset} book={q.data} />;
  return (
    <Frame work={work}>
      <div className="grid flex-1 place-items-center p-6">
        {!q.error ? (
          <p className="text-sm text-muted">{t("正在打开…")}</p>
        ) : q.error instanceof ApiError ? (
          <LoadError error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : (
          <div className="flex flex-col items-center gap-4">
            <Empty>{q.error instanceof EncryptedBook ? t("这本电子书有加密，打不开") : t("这本电子书打不开，文件可能不完整或者有加密")}</Empty>
            <a href={asset.downloadUrl} className="flex items-center gap-1.5 text-sm text-amber-text hover:underline">
              <IconDownload size={16} />
              {t("下载")}
            </a>
          </div>
        )}
      </div>
    </Frame>
  );
}

/** 占满顶栏和播放条之间；手机上连顶栏也盖住 */
function Frame({ work, title, actions, children }: { work: WorkDetail; title?: string; actions?: ReactNode; children: ReactNode }) {
  const bar = usePlayer((s) => s.work != null);
  return (
    <div className={cx("fixed inset-x-0 top-0 z-30 flex flex-col bg-bg sm:top-16 sm:z-20", bar ? "bottom-[calc(72px+env(safe-area-inset-bottom))]" : "bottom-0")}>
      <div className="mx-auto flex h-14 w-full max-w-[1180px] shrink-0 items-center gap-2 px-2 sm:px-8">
        <Link href={`/works/${work.id}`} className="flex h-10 min-w-0 max-w-[40%] items-center gap-1 rounded-lg px-1.5 text-sm text-muted hover:text-ink">
          <IconBack size={18} className="shrink-0" />
          <span className="truncate">{work.title}</span>
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-center font-serif text-[15px] tracking-[0.04em] text-ink-2">{title}</h1>
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
      </div>
      {children}
    </div>
  );
}

function Pages({ work, asset, book }: { work: WorkDetail; asset: Asset; book: Book }) {
  const chapters = chaptersOf(work);
  const linked = isLinked(work);
  const mine = usePlayer((s) => s.work?.id === work.id);
  const episode = usePlayer((s) => (s.work?.id === work.id ? s.episode : null));
  const audioAsset = usePlayer((s) => (s.work?.id === work.id ? s.asset : null));
  const playing = usePlayer((s) => s.playing && s.work?.id === work.id);
  const cued = usePlayer((s) => s.cued);
  const elsewhere = usePlayer((s) => s.elsewhere);
  const waiting = usePlayer((s) => (s.work?.id === work.id && !s.cued ? s.waitingFor : null));
  const expanded = usePlayer((s) => s.expanded);
  const follows = episode != null && followsBook(work, episode.id);
  /** 正在念第几章；自己的录音一集里可能有好几章，片头、广告这些空档里是 null */
  const listeningChapter = usePlayer((s) => (follows ? chapterOnAir(work, episode.id, s.time) : null));
  /** 空档里：前面最后念到的那章 */
  const lastChapter = usePlayer((s) => (follows ? lastChapterOnAir(work, episode.id, s.time) : null));
  // 这一集和书对不上（自己的录音没有对应的章）：各走各的
  const audio: BrowseAudio = !linked || (mine && !follows) ? "none" : playing ? "playing" : "paused";

  const scroller = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLElement>(null);
  const page = useRef<Page | null>(null);
  const [href, setHref] = useState<string | null>(null);
  /** 没打开的那一页；重试时去这里，不是停在原来的页 */
  const [failed, setFailed] = useState<{ error: Error; to: BookLocation; chapter?: number } | null>(null);
  /** 第一次就没打开：重试时整个重新打开（要接着上次的位置） */
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState<number | null>(null);
  const [toc, setToc] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [size, setSize] = useState(loadSize);
  const current = useRef({ work, chapters });
  current.current = { work, chapters };

  // ───────────── 浏览状态 ─────────────

  const [browse, setBrowse] = useState<Browse<Spot>>(() => newBrowse<Spot>(audio));
  const state = useRef(browse);
  /** 跳走之前看到哪；null = 回到正在听的那句 */
  const origin = useRef<(BookLocation & { chapter: number | null }) | null>(null);
  const send = useCallback((e: BrowseEvent<Spot>) => {
    const before = state.current;
    const next = reduceBrowse(before, e, Date.now());
    if (next === before) return;
    state.current = next;
    setBrowse(next);
    // 顺着翻了两页、停够了：真的在看，位置存下来
    if (before.browsing && !next.browsing && (e.type === "turned" || e.type === "tick")) saveHere();
  }, []);
  useEffect(() => send({ type: "audio", audio }), [audio]);
  useEffect(() => {
    const update = () => send({ type: "active", active: document.visibilityState === "visible" && !expanded });
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [expanded]);
  const settleAt = settlesAt(browse);
  useEffect(() => {
    if (settleAt == null) return;
    const id = setTimeout(() => send({ type: "tick" }), Math.max(0, settleAt - Date.now()) + 20);
    return () => clearTimeout(id);
  }, [settleAt]);
  useEffect(() => {
    if (!browse.undo) return;
    const id = setTimeout(() => send({ type: "undoGone" }), UNDO_MS);
    return () => clearTimeout(id);
  }, [browse.undo]);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  // ───────────── 页面 ─────────────

  const ticket = useRef(0);
  /** 上一次没打开是因为连不上服务器，不是书缺了这一页 */
  const unreachable = useRef(false);
  const fileOf = (target: string) => book.pages.find((h) => hrefKey(h) === hrefKey(target));
  /** 正看着的是不是阅读顺序里的文件；不是的（注释）只是点过去看一眼，不记位置 */
  const inOrder = () => page.current != null && book.spine.includes(page.current.href);
  const load = async (to: BookLocation, chapter?: number): Promise<Page | null> => {
    const file = fileOf(to.href);
    if (!file) return null;
    const mineTicket = ++ticket.current;
    unreachable.current = false;
    if (page.current?.href === file) {
      setFailed(null);
      return page.current;
    }
    try {
      const content = await book.page(file);
      if (mineTicket !== ticket.current || !host.current) return null;
      host.current.replaceChildren(content);
      const heads = current.current.chapters.flatMap((c) => (c.anchor?.before === "" && hrefKey(c.href) === hrefKey(file) ? [c.anchor.highlight] : []));
      page.current = { href: file, sentences: pageSentences(host.current, heads) };
      setLines([]);
      setHref(file);
      setFailed(null);
      return page.current;
    } catch (e) {
      if (mineTicket === ticket.current) setFailed({ error: e as Error, to, chapter });
      unreachable.current = e instanceof ApiError && !(e instanceof MissingPage);
      return null;
    }
  };

  const startsOf = useRef<{ page: Page; work: WorkDetail; list: ReturnType<typeof chapterStarts> } | null>(null);
  /** 这个文件里每一章从第几句开始 */
  const starts = (p: Page) => {
    const { work } = current.current;
    if (startsOf.current?.page !== p || startsOf.current.work !== work) startsOf.current = { page: p, work, list: chapterStarts(work, p.href, book.spine, p.sentences) };
    return startsOf.current.list;
  };
  /** 第几句在哪一章；分界找不到、在第一章之前是 null */
  const chapterOf = (p: Page, sentence: number): number | null => starts(p)?.findLast((s) => s.from <= sentence)?.chapter ?? null;

  const top = (i: number) => rangeOf(page.current!.sentences[i]!).getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top;
  /** 屏幕上第一句（完整露出来的）；这一页没有文字返回 null */
  const firstVisible = (): number | null => {
    const list = page.current?.sentences;
    if (!list?.length || !scroller.current) return null;
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (top(mid) >= 0) hi = mid;
      else lo = mid + 1;
    }
    // 新的一章就从这一行中间开始（章名和上一段挤在一起的书）：算新的一章
    const y = top(lo);
    const next = starts(page.current!)?.find((c) => c.from > lo);
    return next && next.from <= lo + 4 && Math.abs(top(next.from) - y) < 12 ? next.from : lo;
  };
  const locationAt = (i: number | null): (BookLocation & { chapter: number | null }) | null => {
    const p = page.current;
    if (!p) return null;
    if (i == null) {
      const chapter = chapterOf(p, 0);
      return { href: p.href, chapter, title: chapter == null ? undefined : current.current.chapters[chapter]?.title };
    }
    const { text, before, after } = p.sentences[i]!;
    const chapter = chapterOf(p, i);
    return { href: p.href, text: { highlight: text, before, after }, chapter, title: chapter == null ? undefined : current.current.chapters[chapter]?.title };
  };

  // 程序自己滚的不算用户在翻
  const auto = useRef(false);
  const autoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastTop = useRef(0);
  const pageTop = useRef(0);
  /** 屏幕上哪一句停在多高。插图是后来才显示的，前面一张张撑开时按它把页面拉回来 */
  const pin = useRef<{ page: Page; sentence: number; at: number } | null>(null);
  const holdPlace = () => {
    const p = pin.current;
    if (!p || p.page !== page.current) return;
    const off = top(p.sentence) - p.at;
    if (Math.abs(off) > 1) scrollTo(scroller.current!.scrollTop + off, false, p);
  };
  const scrollTo = (y: number, smooth = false, hold: typeof pin.current = null) => {
    pin.current = hold;
    const s = scroller.current!;
    // 很远的（整本书是一个文件，录音跳到了别的章）直接过去：慢慢滚要好几秒，后半程会被当成用户自己在翻
    if (Math.abs(y - s.scrollTop) > s.clientHeight * 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) smooth = false;
    auto.current = true;
    clearTimeout(autoTimer.current);
    autoTimer.current = setTimeout(() => (auto.current = false), smooth ? 900 : 120);
    s.scrollTo({ top: y, behavior: smooth ? "smooth" : "instant" });
    lastTop.current = pageTop.current = s.scrollTop;
    updateVisible();
  };
  const scrollToSentence = (i: number, at: number, smooth = false) => scrollTo(scroller.current!.scrollTop + top(i) - at, smooth, { page: page.current!, sentence: i, at });
  /** 上次停下来时屏幕上第一句 */
  const seen = useRef<ReturnType<typeof locationAt>>(null);
  const updateVisible = () => {
    const i = firstVisible();
    seen.current = locationAt(i);
    setVisible(page.current ? chapterOf(page.current, i ?? 0) : null);
  };

  /** 去书里的一个位置。对不上文字就停在这个文件开头 */
  const goTo = async (location: BookLocation, chapter?: number): Promise<boolean> => {
    const p = await load(location, chapter);
    if (!p) return false;
    const i = location.text ? matchSentence(location.text, p.sentences) : null;
    if (i == null) scrollTo(0);
    else scrollToSentence(i, 28);
    return true;
  };

  const goToChapter = async (chapter: number): Promise<boolean> => {
    const c = current.current.chapters[chapter];
    if (!c || !(await goTo(chapterStart(c), chapter))) return false;
    const from = starts(page.current!)?.find((s) => s.chapter === chapter)?.from;
    if (from === 0) scrollTo(0);
    else if (from != null) scrollToSentence(from, 28);
    return true;
  };

  // ───────────── 跟着声音 ─────────────

  const audioKey = audioAsset && timelineKey(audioAsset);
  const [timeline, setTimeline] = useState<{ key: string; value: Timeline | null } | null>(null);
  useEffect(() => {
    if (!audioAsset || !audioKey || !follows) return setTimeline(null);
    let gone = false;
    loadTimeline(audioAsset).then(
      (value) => !gone && setTimeline({ key: audioKey, value }),
      () => !gone && setTimeline({ key: audioKey, value: null }),
    );
    return () => {
      gone = true;
    };
  }, [audioKey, follows]);
  const lines_ = timeline && timeline.key === audioKey ? timeline.value : null;
  /** 正在念第几句；没有逐句时间、落在空档里是 -1 */
  const n = usePlayer((s) => (lines_ ? speakingAt(lines_, s.time) : -1));

  const aligned = useRef<{ page: Page; timeline: Timeline; map: (Spoken | null)[] } | null>(null);
  /** 录音里的第几句在页面上的哪些字 */
  const spokenAt = (line: number): Spoken | null => {
    const p = page.current;
    if (!p || !lines_ || line < 0 || !episode) return null;
    if (aligned.current?.page !== p || aligned.current.timeline !== lines_) {
      const from = (chapter: number) => starts(p)?.find((s) => s.chapter === chapter)?.from ?? 0;
      aligned.current = { page: p, timeline: lines_, map: alignRecording(lines_, p.href, p.sentences, (time) => chapterOnAir(work, episode.id, time), from) };
    }
    return aligned.current.map[line] ?? null;
  };
  /** 它在页面上第几句（从那句的中间开始也算） */
  const onPage = (line: number): number | null => spokenAt(line)?.first ?? null;
  /** 空档里：最近的那句，用来找回原来的地方 */
  const lineNow = () => (n >= 0 || !lines_ ? n : nearestAt(lines_, getPlayer().time)!);
  /** 它的开头比那句的开头低多少 */
  const lowerBy = (line: number) => {
    const s = spokenAt(line);
    return s?.from ? rangeOf(page.current!.sentences[s.first]!, s.from).getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top - top(s.first) : 0;
  };
  const inView = (i: number, margin = 0, lower = 0) => {
    const y = top(i) + lower;
    return y >= -4 && y < scroller.current!.clientHeight * (1 - margin) - 20;
  };

  /** 显示正在听的那句；已经在屏幕上就不动 */
  const follow = async (force = false) => {
    const chapter = listeningChapter ?? lastChapter;
    if (chapter == null && !lines_) return;
    // 空档里不翻页；用户点了「回到第 N 章」才去最近的那句
    if (lines_ && n < 0 && !force) return;
    // 逐句时间还没拿到：等一下，别先翻到章首又翻走
    if (!lines_ && audioAsset?.timelineUrl && timeline?.key !== audioKey) return;
    const at = lineNow();
    const line = lines_?.[at];
    // 一章可能跨几个文件：看这一句在哪个文件里
    const same = page.current != null && (line ? hrefKey(page.current.href) === hrefKey(line.href) : (starts(page.current)?.some((s) => s.chapter === chapter) ?? false));
    if (!line) {
      if (!same || force) await goToChapter(chapter!);
      return;
    }
    if (!same && !(await goTo(locationOf(line)))) return;
    const i = onPage(at);
    if (i == null) return;
    // 快到底了就往上推，正在读的一句停在上面三分之一的地方
    const lower = lowerBy(at);
    if (force || !same || !inView(i, 0.15, lower)) scrollToSentence(i, scroller.current!.clientHeight * 0.3 - lower, same);
    paint();
  };

  const opened = useRef(false);
  const lastSpot = useRef<string | null>(null);
  /** 没在放的时候，用户自己翻过 */
  const wandered = useRef(false);
  useEffect(() => {
    if (!opened.current) return;
    const spot = `${episode?.id}:${n}`;
    const first = lastSpot.current == null || (lastSpot.current === `${episode?.id}:-1` && !playing);
    const moved = spot !== lastSpot.current;
    lastSpot.current = spot;
    paint();
    if (playing) wandered.current = false;
    if (state.current.browsing || cued || !episode) return;
    // 别的标签页在放同一本：这边自己翻过了，就不拉回去
    if (elsewhere && wandered.current) return;
    // 刚打开、暂停着：停在打开的地方，不拉过去
    if (playing || (moved && !first)) void follow();
  }, [episode?.id, n, cued, playing, href]);

  // 高亮：句子每一行一块底色，垫在文字下面，不改动页面内容
  const [lines, setLines] = useState<Line[]>([]);
  const paint = () => {
    const s = cued ? null : spokenAt(n);
    const box = host.current?.getBoundingClientRect();
    if (!s || !box) return setLines((l) => (l.length ? [] : l));
    const merged: Line[] = [];
    const all = page.current!.sentences;
    const ranges = all.slice(s.first, s.last + 1).map((x, k) => rangeOf(x, k ? 0 : s.from, k === s.last - s.first ? s.to : undefined));
    for (const r of ranges.flatMap((x) => [...x.getClientRects()])) {
      if (r.width < 1) continue;
      const x = r.left - box.left;
      const y = r.top - box.top;
      const l = merged.find((m) => Math.min(m.y + m.h, y + r.height) - Math.max(m.y, y) > Math.min(m.h, r.height) / 2);
      if (!l) merged.push({ x, y, w: r.width, h: r.height });
      else {
        const right = Math.max(l.x + l.w, x + r.width);
        const bottom = Math.max(l.y + l.h, y + r.height);
        l.x = Math.min(l.x, x);
        l.y = Math.min(l.y, y);
        l.w = right - l.x;
        l.h = bottom - l.y;
      }
    }
    setLines(merged);
  };
  const paintRef = useRef(paint);
  paintRef.current = () => {
    holdPlace();
    paint();
  };
  useEffect(() => {
    const ro = new ResizeObserver(() => paintRef.current());
    ro.observe(host.current!);
    return () => ro.disconnect();
  }, []);

  // ───────────── 存位置，播放器跟着走 ─────────────

  /** 同一章里旁边几句，近的在前：这一句在录音里对不上时用 */
  const nearby = (i: number | null): BookLocation[] => {
    const p = page.current;
    if (!p || i == null || !hasOwnRecording(current.current.work)) return [];
    const chapter = chapterOf(p, i);
    return Array.from({ length: NEAR_SENTENCES * 2 }, (_, k) => i + (k % 2 ? 1 : -1) * ((k >> 1) + 1))
      .filter((x) => p.sentences[x] && chapterOf(p, x) === chapter)
      .map((x) => ({ href: p.href, text: { highlight: p.sentences[x]!.text, before: p.sentences[x]!.before, after: p.sentences[x]!.after } }));
  };

  const syncing = useRef(0);
  /** 滚过、还没存的：离开阅读器、切到后台时马上存，不等停稳 */
  const unsaved = useRef<(() => void) | null>(null);
  /** 把看到的地方存下来；播放器暂停着就跟过去，再按播放从这里开始 */
  const saveHere = () => {
    unsaved.current = null;
    if (!inOrder()) return;
    keepStorage();
    const i = firstVisible();
    const location = locationAt(i);
    if (!location) return;
    const { chapter, ...place } = location;
    const near = nearby(i);
    saveReading({ documentId: asset.id, workId: work.id, location: place, chapter: chapter ?? undefined, near: near.length ? near : undefined, updatedAt: Date.now() });
    void cueHere(place, chapter, near);
  };
  const cueHere = async (location: BookLocation, chapter: number | null, near?: BookLocation[]) => {
    const id = ++syncing.current;
    const { work } = current.current;
    if (getPlayer().work?.id !== work.id || !isLinked(work)) return;
    const target = await listenTarget(work, location, timelineSoon, { known: chapter, order: book.spine, saved: getProgress(work.id), near, prefer: getPlayer().episode?.id });
    if (id !== syncing.current || !target || state.current.browsing || getPlayer().work?.id !== work.id) return;
    if (target.kind === "unrecorded" || !mayMoveTo(work, target, getPlayer().episode?.id)) return;
    if (target.kind === "unready") cueUnready(target);
    else if (target.precision === "sentence" || target.episodeId !== getPlayer().episode?.id) cue(target.episodeId, target.position, undefined, true);
  };
  // 开始放了：还没换算完的作废
  useEffect(() => void syncing.current++, [playing]);

  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);
  // useLayoutEffect：清理时页面还在，量得出看到哪句
  useLayoutEffect(() => {
    const flush = () => unsaved.current?.();
    const onHide = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      clearTimeout(idle.current);
      flush();
    };
  }, []);
  const userMoved = () => {
    auto.current = false;
  };
  const jump = () => {
    if (!state.current.browsing) origin.current = playing ? null : locationAt(firstVisible());
    send({ type: "jumped" });
  };
  const onScroll = () => {
    const s = scroller.current;
    if (!s || !opened.current) return;
    const delta = s.scrollTop - lastTop.current;
    lastTop.current = s.scrollTop;
    clearTimeout(idle.current);
    if (auto.current) {
      pageTop.current = s.scrollTop;
      idle.current = setTimeout(updateVisible, IDLE_MS);
      return;
    }
    if (!playing) wandered.current = true;
    const first = s.scrollTop > 0 ? firstVisible() : null;
    pin.current = first == null ? null : { page: page.current!, sentence: first, at: top(first) };
    const heardAt = cued ? null : onPage(lineNow());
    const away = heardAt == null || !inView(heardAt);
    if (Math.abs(delta) > s.clientHeight * 2) {
      // 拖滚动条、Home / End：一下子跳出去很远
      if (!state.current.browsing) origin.current = playing ? null : seen.current;
      send({ type: "jumped" });
      pageTop.current = s.scrollTop;
    } else if (!state.current.browsing && playing) {
      // 正在听的那句还看得见，就只是挪一挪；看不见了才算自己翻走
      if (away && Math.abs(s.scrollTop - pageTop.current) > 40) {
        origin.current = null;
        send({ type: "turned", forward: delta > 0 });
        pageTop.current = s.scrollTop;
      }
    } else if (Math.abs(s.scrollTop - pageTop.current) >= s.clientHeight * 0.8) {
      send({ type: "turned", forward: s.scrollTop > pageTop.current });
      pageTop.current = s.scrollTop;
    }
    unsaved.current = () => {
      unsaved.current = null;
      if (savesPosition(state.current) && away) saveHere();
    };
    idle.current = setTimeout(() => {
      updateVisible();
      unsaved.current?.();
    }, IDLE_MS);
  };

  // ───────────── 打开 ─────────────

  const search = useSearch();
  const history = useHistoryState<ReadState>();
  const wanted = new URLSearchParams(search).get("chapter");
  useEffect(() => {
    let gone = false;
    void (async () => {
      opened.current = false;
      if (history?.follow) send({ type: "returned" });
      flushProgress();
      await Promise.all([progressReady, readingReady]);
      const { work, chapters } = current.current;
      const p = getPlayer();
      const live = p.work?.id === work.id && p.episode && p.playing ? { episodeId: p.episode.id, position: p.time } : null;
      const reading = getReading(asset.id);
      const spot = live ? await bookSpot(work, live, timelineSoon) : await openingBookSpot(work, getProgress(work.id), reading, timelineSoon);
      if (gone) return;
      const from: BookLocation = spot?.location ?? reading?.location ?? (chapters[0] ? chapterStart(chapters[0]) : { href: book.spine[0]! });
      const chapter = wanted != null ? chapters[Number(wanted)] : undefined;
      const here = spot?.chapter ?? (reading && from === reading.location ? (chapterOfReading(work, reading) ?? chapterAt(work, from, book.spine)) : chapterAt(work, from, book.spine));
      // 点目录里别的章：是跳着看。点的就是正在看的这章：接着看
      const jumpTo = chapter && (history?.read || here !== Number(wanted)) ? Number(wanted) : null;
      if (jumpTo != null && !history?.read && (spot || reading)) {
        origin.current = live ? null : { ...from, chapter: here };
        send({ type: "jumped" });
      }
      let ok = jumpTo != null ? await goToChapter(jumpTo) : await goTo(from);
      // 书里没有这一页才换成第一章；连不上服务器时停在错误提示，不然翻一下就把原来的位置盖掉了
      if (!ok && !unreachable.current) ok = (await goToChapter(0)) || (await goTo({ href: book.spine[0]! }));
      if (gone || !ok) return;
      if (spot && jumpTo == null && page.current) {
        const i = spot.location.text ? matchSentence(spot.location.text, page.current.sentences) : null;
        if (i != null) scrollToSentence(i, scroller.current!.clientHeight * 0.3);
      }
      opened.current = true;
      if (history?.read && savesPosition(state.current)) saveHere();
      else if (jumpTo == null && !spot && reading) void cueHere(reading.location, here, reading.near);
      paintRef.current();
      scroller.current?.focus({ preventScroll: true });
    })();
    return () => {
      gone = true;
    };
  }, [book, wanted, history?.follow, history?.read, attempt]);
  // ───────────── 操作 ─────────────

  /** 跳到别处看一眼：不改进度 */
  const jumpTo = async (location: BookLocation, anchor?: string, chapter?: number) => {
    // 书里的死链接：不动，也不算跳走
    const file = fileOf(location.href);
    if (!file) return setNotice(t("这个链接指向的内容不在书里"));
    // 从目录点的：焦点交给正文，接着就能用键盘翻
    if (toc) scroller.current?.focus({ preventScroll: true });
    setToc(false);
    setNotice(null);
    if (!book.spine.includes(file) && inOrder()) aside.current = { ...locationAt(firstVisible())!, browsing: state.current.browsing };
    jump();
    if (!(await (chapter != null ? goToChapter(chapter) : goTo(location)))) return;
    const el = anchor && host.current?.querySelector(`[data-id="${CSS.escape(anchor)}"]`);
    if (el) scrollTo(scroller.current!.scrollTop + el.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top - 28);
    const first = el ? firstVisible() : null;
    if (first != null) pin.current = { page: page.current!, sentence: first, at: top(first) };
    if (savesPosition(state.current)) saveHere();
  };
  /** 看注释之前看到哪、那时是不是已经在看别处 */
  const aside = useRef<(BookLocation & { browsing: boolean }) | null>(null);
  /** 注释看完了，回到点它的地方 */
  const leaveAside = async () => {
    const to = aside.current;
    if (!to) return void goTo({ href: book.spine[0]! });
    if (!to.browsing && playing) return goBack();
    if (!to.browsing) send({ type: "returned" });
    await goTo(to);
  };
  const goBack = async () => {
    const to = origin.current;
    wandered.current = false;
    unsaved.current = null;
    send({ type: "returned" });
    if (to && !playing) await goTo(to);
    else await follow(true);
  };
  /** 顺着读到上一个 / 下一个文件 */
  const turnFile = async (dir: 1 | -1) => {
    const to = book.spine[book.spine.indexOf(page.current?.href ?? "") + dir];
    if (!to || !page.current) return;
    // 这个文件从一章的开头开始：上一章也从它的开头看起（它可能有几个文件）
    const first = starts(page.current)?.[0];
    const chapter = dir < 0 && titleOf(page.current.href) && first ? first.chapter - 1 : -1;
    if (!state.current.browsing && playing) origin.current = null;
    if (!playing) wandered.current = true;
    send({ type: "turned", forward: dir > 0 });
    if (!(await (chapter >= 0 ? goToChapter(chapter) : goTo({ href: to })))) return;
    if (savesPosition(state.current)) saveHere();
  };
  const readOn = async (chapter: number) => {
    send({ type: "returned" });
    if ((await goToChapter(chapter)) && savesPosition(state.current)) saveHere();
  };

  const unready = (title: string | null) => (title ? t("「{title}」还没有声音，可以接着看文字", { title }) : t("这里还没有声音，可以接着看文字"));
  /** 从页面上这一句开始听 */
  const listenFrom = async (i: number | null) => {
    const location = locationAt(i);
    if (!location || !page.current) return;
    const target = await listenTarget(work, location, timelineSoon, { known: location.chapter, order: book.spine, saved: getProgress(work.id), near: nearby(i), prefer: episode?.id });
    playTarget(target);
  };
  const playTarget = (target: ListenTarget | null) => {
    if (!target) return setNotice(t("这里没有对应的声音"));
    if (target.kind === "unrecorded") return setNotice(target.title ? t("「{title}」没有录音，可以看文字", { title: target.title }) : t("这里没有对应的声音"));
    if (target.kind === "unready") return setNotice(unready(target.title));
    const p = getPlayer();
    const near = p.episode?.id === target.episodeId && Math.abs(p.time - target.position) < 10;
    const previous = p.work?.id === work.id && p.episode && !near ? { episodeId: p.episode.id, position: p.time, playing: p.playing } : null;
    playEpisode(work, target.episodeId, { at: target.position, reveal: false });
    send({ type: "listened", previous });
  };
  /** 目录里点播放：从这一章的开头听 */
  const listenChapter = (chapter: number) => {
    setToc(false);
    playTarget(chapterTarget(work, chapter, episode?.id));
  };
  const undo = () => {
    const to = state.current.undo;
    send({ type: "undoGone" });
    if (!to) return;
    if (!to.playing) pause();
    playEpisode(work, to.episodeId, { at: to.position, autoplay: to.playing, reveal: false });
  };

  /** 正在放时点一句从那里听；点书里的链接是跳过去看 */
  const onClick = (e: ReactMouseEvent) => {
    const link = (e.target as Element).closest<HTMLElement>("a");
    if (link?.dataset.href) return void jumpTo({ href: link.dataset.href }, link.dataset.anchor);
    // 没在听这本书、暂停着的时候只是看：点一下不出声（和 App 一样），要听用「从这里听」
    if (link || !linked || !playing || !page.current || !getSelection()?.isCollapsed) return;
    const at = caretAt(e.clientX, e.clientY);
    if (!at) return;
    const i = page.current.sentences.findIndex((s) => rangeOf(s).isPointInRange(at[0], at[1]));
    // 点在行尾的空白、页边上不算
    if (i >= 0 && [...rangeOf(page.current.sentences[i]!).getClientRects()].some((r) => e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4)) void listenFrom(i);
  };

  const setFont = (dir: 1 | -1) => {
    const next = SIZES[Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(size as (typeof SIZES)[number]) + dir))]!;
    // 字号变了，屏幕上第一句还留在屏幕上
    const keep = firstVisible();
    setSize(next);
    try {
      localStorage.setItem(SIZE_KEY, String(next));
    } catch {}
    requestAnimationFrame(() => keep != null && page.current && scrollToSentence(keep, 28));
  };

  const retry = async () => {
    if (!failed) return;
    if (!opened.current) return setAttempt(attempt + 1);
    if ((await (failed.chapter != null ? goToChapter(failed.chapter) : goTo(failed.to))) && savesPosition(state.current)) saveHere();
  };

  const at = href ? book.spine.indexOf(href) : -1;
  /** 从这个文件开头开始的章。没有（一章拆成几个文件，后面几个；新的一章从中间开始）是 null */
  const titleOf = (file: string | null | undefined) => {
    if (!file) return null;
    return (chapters.length ? chapters.find((c) => !c.anchor && hrefKey(c.href) === hrefKey(file)) : book.toc.find((c) => c.href === file))?.title ?? null;
  };
  // 跟着声音走时，显示的是正在听的章（屏幕顶上可能还是上一章的结尾）
  const shown = audio === "playing" && !cued && !browse.browsing ? (listeningChapter ?? visible) : visible;
  const visibleReady = visible != null && hasSound(work, visible);
  const visibleTimed = visible != null && (spansOf(work, visible).length > 0 || episodeOfChapter(work, visible)?.assets.some((a) => a.timelineUrl));
  const silent = visible == null ? t("这里没有对应的声音") : isGenerated(work) ? t("这一章还没有声音") : t("这一章没有录音");
  const backTitle = hasOwnRecording(work) ? (n: number) => t("回到「{title}」", { title: chapters[n]!.title }) : (n: number) => t("回到第 {n} 章", { n: n + 1 });
  const back = origin.current && !playing ? origin.current.chapter : (listeningChapter ?? lastChapter);
  const upNext = waiting && episode ? nextUp(work, episode.id) : null;
  const readOnChapter = upNext?.kind === "unready" ? upNext.chapter : null;
  const ready = usePlayer((s) => readyEpisode(s)?.id);

  return (
    <Frame
      work={work}
      title={(shown != null && chapters[shown]?.title) || titleOf(href) || ""}
      actions={
        <>
          {linked && !mine && (
            <RoundButton label={t("从这里听")} onClick={() => void listenFrom(firstVisible())}>
              <IconHeadphones size={20} />
            </RoundButton>
          )}
          <PopMenu label={t("字号")} side="down" button={<span className="font-serif text-[15px] leading-none">Aa</span>}>
            {() => (
              <div className="flex items-center justify-between gap-2 p-1">
                <Button size="sm" disabled={size === SIZES[0]} aria-label={t("小一点")} onClick={() => setFont(-1)}>
                  <span className="text-[13px]">A</span>
                </Button>
                <span className="text-sm text-muted tabular-nums">{size}</span>
                <Button size="sm" disabled={size === SIZES.at(-1)} aria-label={t("大一点")} onClick={() => setFont(1)}>
                  <span className="text-[19px]">A</span>
                </Button>
              </div>
            )}
          </PopMenu>
          <RoundButton label={t("目录")} pressed={toc} onClick={() => setToc(!toc)}>
            <IconList size={20} />
          </RoundButton>
        </>
      }
    >
      <div className="relative min-h-0 flex-1 border-t border-line-soft">
        <div
          ref={scroller}
          tabIndex={0}
          role="region"
          aria-label={t("正文")}
          data-reading={work.id}
          onScroll={onScroll}
          onWheel={userMoved}
          onTouchMove={userMoved}
          onPointerDown={userMoved}
          onKeyDown={(e) => {
            userMoved();
            const link = e.key === "Enter" ? (e.target as HTMLElement).closest<HTMLElement>("a[data-href]") : null;
            if (link) void jumpTo({ href: link.dataset.href! }, link.dataset.anchor);
          }}
          className="h-full overflow-y-auto overscroll-contain outline-none [overflow-anchor:none]"
        >
          <div className="mx-auto flex max-w-[calc(40em+3rem)] flex-col gap-10 px-6 pt-8 pb-40" style={{ fontSize: size }}>
            {failed && !href && <LoadError error={failed.error} onRetry={() => void retry()} />}
            <div className="relative isolate">
              <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
                {lines.map((l, i) => (
                  <span key={i} data-heard className="absolute rounded-[5px] bg-amber-soft" style={{ left: l.x - 2, top: l.y - 2, width: l.w + 4, height: l.h + 4 }} />
                ))}
              </div>
              <article ref={host} lang={getLang() === "zh" ? "zh-CN" : undefined} onClick={onClick} className={cx("book-doc", linked && playing && "book-doc-listen")} />
            </div>
            {href && at < 0 && (
              <Button size="sm" className="self-start" onClick={() => void leaveAside()}>
                {t("回到刚才的地方")}
              </Button>
            )}
            {at >= 0 && (
              <nav aria-label={t("翻页")} className="flex justify-between gap-3 border-t border-line-soft pt-6 text-sm">
                {at > 0 ? (
                  <Button size="sm" className="min-w-0" onClick={() => void turnFile(-1)}>
                    <span className="truncate">{titleOf(href) ? t("上一章") : t("上一页")}</span>
                  </Button>
                ) : (
                  <span />
                )}
                {at + 1 < book.spine.length && (
                  <Button size="sm" className="min-w-0" onClick={() => void turnFile(1)}>
                    <span className="truncate">{titleOf(book.spine[at + 1]) ? t("下一章：{title}", { title: titleOf(book.spine[at + 1])! }) : t("下一页")}</span>
                  </Button>
                )}
              </nav>
            )}
          </div>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex flex-col items-center gap-2 px-3">
          {failed && href && (
            <Card action={<BarAction onClick={() => void retry()}>{t("重试")}</BarAction>} onClose={() => setFailed(null)}>
              {failed.error.message}
            </Card>
          )}
          {notice && <Card onClose={() => setNotice(null)}>{notice}</Card>}
          {browse.undo && !notice && (
            <Card action={<BarAction onClick={undo}>{t("撤销")}</BarAction>} onClose={() => send({ type: "undoGone" })}>
              {t("改成从这里听了")}
            </Card>
          )}
          {waiting && !browse.browsing && (
            <WaitingCard
              title={waiting.title}
              action={
                ready ? (
                  <BarAction onClick={toggle}>{t("继续听")}</BarAction>
                ) : (
                  readOnChapter != null && visible !== readOnChapter && <BarAction onClick={() => void readOn(readOnChapter)}>{t("接着看文字")}</BarAction>
                )
              }
              ready={ready != null}
            />
          )}
          {browse.bar && (
            <div role="toolbar" aria-label={t("正在看别处")} className="menu-in pointer-events-auto flex w-full max-w-[420px] items-center gap-1 rounded-full border border-line bg-surface p-1.5 shadow-pop">
              <button type="button" onClick={() => void goBack()} className="press h-10 min-w-0 flex-1 truncate rounded-full bg-amber-soft px-4 text-sm font-semibold text-amber-text">
                {back != null ? backTitle(back) : t("回到刚才的地方")}
              </button>
              <button type="button" disabled={!visibleReady} onClick={() => void listenFrom(firstVisible())} className="press h-10 min-w-0 flex-1 truncate rounded-full px-3 text-sm font-semibold text-ink hover:bg-sunken disabled:font-normal disabled:text-muted">
                {!visibleReady ? silent : visibleTimed ? t("从这一段听") : t("从这一章听")}
              </button>
              <RoundButton label={t("收起|浏览条")} onClick={() => send({ type: "dismissed" })}>
                <IconClose size={16} />
              </RoundButton>
            </div>
          )}
        </div>

        {toc && (
          <Toc
            book={book}
            chapters={chapters}
            sound={linked ? (chapter) => hasSound(work, chapter) : undefined}
            generated={isGenerated(work)}
            onListen={listenChapter}
            visible={shown}
            listening={playing ? listeningChapter : null}
            file={href}
            onPick={(l, chapter) => void jumpTo(l, undefined, chapter)}
            onClose={() => setToc(false)}
          />
        )}
      </div>
    </Frame>
  );
}

/** 鼠标、手指点在哪个字上 */
function caretAt(x: number, y: number): [Node, number] | null {
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    return p && [p.offsetNode, p.offset];
  }
  const r = document.caretRangeFromPoint?.(x, y);
  return r ? [r.startContainer, r.startOffset] : null;
}

function BarAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="press h-9 shrink-0 rounded-full bg-amber-soft px-4 text-sm font-semibold text-amber-text">
      {children}
    </button>
  );
}

function Card({ children, action, onClose }: { children: ReactNode; action?: ReactNode; onClose?: () => void }) {
  return (
    <div role="status" className="menu-in pointer-events-auto flex w-full max-w-[420px] items-center gap-2 rounded-[18px] border border-line bg-surface py-2 pr-2 pl-4 text-sm text-ink shadow-pop">
      <div className="min-w-0 flex-1">{children}</div>
      {action}
      {onClose && (
        <RoundButton label={t("关闭")} onClick={onClose}>
          <IconClose size={16} />
        </RoundButton>
      )}
    </div>
  );
}

function WaitingCard({ title, ready, action }: { title: string | null; ready: boolean; action?: ReactNode }) {
  const [closed, setClosed] = useState(false);
  useEffect(() => setClosed(false), [title, ready]);
  if (closed) return null;
  return (
    <Card action={action} onClose={() => setClosed(true)}>
      <p className="font-semibold">{ready ? (title ? t("「{title}」转好了", { title }) : t("下一章转好了")) : title ? t("「{title}」还没有声音，先停在这里", { title }) : t("下一章还没有声音，先停在这里")}</p>
      {!ready && <p className="text-[13px] text-muted">{t("转好后可以接着听")}</p>}
    </Card>
  );
}

function Toc({ book, chapters, sound, generated, onListen, visible, listening, file, onPick, onClose }: { book: Book; chapters: BookChapter[]; /** 这一章能不能听；和声音对不上的书没有 */ sound?: (chapter: number) => boolean; generated: boolean; onListen: (chapter: number) => void; visible: number | null; listening: number | null; file: string | null; onPick: (l: BookLocation, chapter?: number) => void; onClose: () => void }) {
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    // 不能直接返回：新浏览器的 scrollIntoView 返回 Promise，会被 React 当成清理函数
    list.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "center" });
    // 焦点进目录，关掉时还回去（点了一章的，焦点已经在正文上了）
    const before = document.activeElement;
    const box = list.current?.parentElement;
    (box?.querySelector<HTMLElement>("[aria-current=true]") ?? box?.querySelector<HTMLElement>("li button") ?? box)?.focus({ preventScroll: true });
    return () => {
      if (box?.contains(document.activeElement) && before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // 服务端没给目录（还没读完、读不了）：用书里自己的
  const rows = chapters.length
    ? chapters.map((c, i) => ({ title: c.title, location: chapterStart(c), here: i === visible, note: !sound || sound(i) ? null : !generated ? t("没有录音") : c.state === "working" ? t("正在转") : t("还没有声音"), listen: sound?.(i) ?? false, playing: i === listening }))
    : book.toc.map((c) => ({ title: c.title, location: { href: c.href } as BookLocation, here: c.href === file, note: null, listen: false, playing: false }));
  return (
    <>
      <div aria-hidden onClick={onClose} className="absolute inset-0 z-10 bg-black/20" />
      <aside aria-label={t("目录")} tabIndex={-1} className="outline-none menu-in absolute inset-y-0 right-0 z-20 flex w-[340px] max-w-[88%] flex-col border-l border-line bg-surface shadow-pop">
        <h2 className="px-5 pt-5 pb-3 font-serif text-lg tracking-[0.06em]">{t("目录")}</h2>
        {rows.length === 0 && <p className="px-5 text-sm text-muted">{t("这本书没有目录")}</p>}
        <ol ref={list} className="min-h-0 flex-1 overflow-y-auto pb-6">
          {rows.map((r, i) => (
            <li key={i} className={cx("flex items-center border-b border-line-soft last:border-b-0", r.here ? "bg-amber-wash" : "hover:bg-sunken")}>
              <button type="button" aria-current={r.here} onClick={() => onPick(r.location, chapters.length ? i : undefined)} className="flex min-w-0 flex-1 items-center gap-3 px-5 py-3 text-left">
                <span className={cx("min-w-0 flex-1 text-[15px]", r.here ? "font-semibold text-amber-text" : "text-ink")}>{r.title}</span>
                {r.playing ? <Equalizer /> : r.note && <span className="shrink-0 text-xs text-faint">{r.note}</span>}
              </button>
              {r.listen && (
                <RoundButton label={t("从这一章听：{title}", { title: r.title })} onClick={() => onListen(i)} className="mr-2 text-muted">
                  <IconPlay size={16} />
                </RoundButton>
              )}
            </li>
          ))}
        </ol>
      </aside>
    </>
  );
}
