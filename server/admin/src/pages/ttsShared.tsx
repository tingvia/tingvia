// 「有声版」几处共用的：声音列表和显示名、试听、缺 ffmpeg 的提示
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, apiBlob } from "../api";
import { fmtTotal } from "../format";
import { t } from "../i18n";
import type { TtsComputer, TtsSourceKind, TtsSources, Voice, WorkDetail } from "../types";
import { useToast } from "../ui/feedback";
import { IconAlert } from "../ui/icons";

/** 性别、语言是合成来源给的代码（female、zh-CN…），认得的换成界面语言，不认得的照写 */
export function voiceTraits(v: Voice): string {
  const g = v.gender?.toLowerCase();
  const l = v.language?.toLowerCase();
  const gender = g === "female" || g === "f" ? t("女声") : g === "male" || g === "m" ? t("男声") : v.gender;
  const language = l?.startsWith("zh") ? t("中文") : l?.startsWith("en") ? t("英文") : v.language;
  return [language, gender].filter(Boolean).join(" · ");
}
export const voiceLabel = (v: Voice) => [v.name, voiceTraits(v)].filter(Boolean).join(" · ");

/** 一个来源的声音列表。自己的电脑没开着时会报错，也用来看它在不在线 */
export const useVoices = (sourceId: string | null) =>
  useQuery({
    queryKey: ["tts", "voices", sourceId],
    queryFn: () => api<{ items: Voice[] }>(`/tts/sources/${sourceId}/voices`).then((r) => r.items),
    enabled: !!sourceId,
    staleTime: 60_000,
  });

/** 不指定哪台电脑：谁先空出来谁转 */
export const ANY_ID = "any";
export type Choice = { id: string; name: string; kind: TtsSourceKind | "computer" | "any"; voice: string | null; secondsPerAudioHour: number | null; computer?: TtsComputer };

/** 能用来转的：连上来的电脑在前，再是自己添加的来源（声音更自然），这台服务器在后；它跑不动时不列 */
export function choicesOf(s: TtsSources): Choice[] {
  const computers = s.computers.map((c): Choice => ({ id: c.id, name: c.name, kind: c.kind, voice: null, secondsPerAudioHour: c.secondsPerAudioHour, computer: c }));
  const any: Choice = { id: ANY_ID, name: t("谁先空出来谁转"), kind: "any", voice: null, secondsPerAudioHour: null };
  return [...computers, ...(computers.length ? [any] : []), ...s.items, ...(s.builtin.unsupported ? [] : [s.builtin])];
}

export const speedText = (secondsPerAudioHour: number | null) =>
  !secondsPerAudioHour ? t("转过一本后会显示要多久") : secondsPerAudioHour < 30 ? t("转出 1 小时的声音不到 1 分钟") : t("转出 1 小时的声音约要 {duration}", { duration: fmtTotal(secondsPerAudioHour) });

/** 试听：同一时间只放一段，再点一次停下。load 给音频地址，可能要先等服务器合成 */
export function useListen() {
  const toast = useToast();
  const [state, setState] = useState<{ key: string; playing: boolean } | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const wanted = useRef<string | null>(null);

  const stop = () => {
    wanted.current = null;
    audio.current?.pause();
    audio.current = null;
    setState(null);
  };
  useEffect(
    () => () => {
      wanted.current = null;
      audio.current?.pause();
    },
    [],
  );

  const toggle = async (key: string, load: () => string | Promise<string>) => {
    if (wanted.current === key) return stop();
    stop();
    wanted.current = key;
    setState({ key, playing: false });
    try {
      const url = await load();
      // 等的时候又点了别的，或者离开了页面
      if (wanted.current !== key) return;
      const el = new Audio(url);
      audio.current = el;
      el.onended = () => audio.current === el && stop();
      await el.play().catch(() => Promise.reject(new Error(t("这段声音放不出来，请重试"))));
      if (audio.current === el) setState({ key, playing: true });
    } catch (err) {
      if (wanted.current !== key) return;
      stop();
      toast.error(err);
    }
  };
  /** idle 没在放；loading 正在准备；playing 正在放 */
  const status = (key: string) => (state?.key !== key ? "idle" : state.playing ? "playing" : "loading");
  return { toggle, status };
}

/** 用某个声音合成一本书开头的一两句；听过的留着，再点不用重新合成 */
export function useVoiceSample() {
  const listen = useListen();
  const cache = useRef(new Map<string, string>());
  useEffect(
    () => () => {
      for (const url of cache.current.values()) URL.revokeObjectURL(url);
    },
    [],
  );
  type Sample = { assetId: string; sourceId: string; voice: string };
  const keyOf = (o: Sample) => [o.assetId, o.sourceId, o.voice].join("\n");
  return {
    status: (o: Sample) => listen.status(keyOf(o)),
    toggle: (o: Sample) =>
      listen.toggle(keyOf(o), async () => {
        const hit = cache.current.get(keyOf(o));
        if (hit) return hit;
        const url = URL.createObjectURL(await apiBlob("/tts/preview", o));
        cache.current.set(keyOf(o), url);
        return url;
      }),
  };
}

/** 转好的一章的音频地址（后台只放得了转出来的） */
export const chapterSrc = (work: Pick<WorkDetail, "episodes">, episodeId: string): string | null => {
  const a = work.episodes.find((e) => e.id === episodeId)?.assets.find((x) => x.origin === "generated");
  return a ? `/admin/api/assets/${a.id}/stream` : null;
};

export function FfmpegMissing() {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-text" data-testid="ffmpeg-missing">
      <IconAlert size={18} className="mt-0.5 shrink-0 text-danger" />
      <span>{t("服务端没有找到 ffmpeg，转有声书要用它合并音频。请先安装 ffmpeg；设置了环境变量 TINGVIA_FFMPEG 的，检查路径对不对。")}</span>
    </div>
  );
}
