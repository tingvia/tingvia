// 选书来转：挑一本电子书，再选谁来转、用谁的声音；开始后回到「有声版」看进度
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { api, ApiError, coverSrc } from "../api";
import { fmtAbout, fmtSize, fmtTotal } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useTtsJobs, useTtsSources, useWork, useWorks } from "../queries";
import type { TtsEstimate, TtsJob, TtsSources, Voice, WorkDetail } from "../types";
import { Cover } from "../ui/Cover";
import { useConfirm } from "../ui/feedback";
import { IconBack, IconPause, IconPlay, IconSearch } from "../ui/icons";
import { LoadError, QueryError } from "../ui/LoadError";
import { Button, Card, cx, Empty, Input } from "../ui/kit";
import { useSubmit } from "../ui/submit";
import { jobStatus } from "./TtsJobs";
import { ANY_ID, choicesOf, FfmpegMissing, type Choice, useVoices, useVoiceSample, voiceTraits } from "./ttsShared";

/** 转出来的音频是单声道 64 kbps（server/src/tts/audio.ts） */
const BYTES_PER_SECOND = 8000;
/** 没展开时先列几个声音 */
const FEW_VOICES = 3;
/** 书本身的问题，重试也没用（错误码见 server/src/routes/tts.ts） */
const UNREADABLE: Record<string, Key | undefined> = {
  encrypted: "这本书有加密，读不出里面的文字，转不了。",
  no_text: "这本书里没有能念的文字，可能整本都是图片，转不了。",
  unreadable: "这本书的文件打不开，可能不完整，或者已经不在了。换一份再试。",
};

export function ConvertPage({ id }: { id: string | null }) {
  return (
    <>
      <Link href="/tts" className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-medium text-amber-text">
        <IconBack size={16} />
        {t("回到有声版")}
      </Link>
      {id ? <Convert id={id} /> : <PickBook />}
    </>
  );
}

// ───────────── 选书 ─────────────

function PickBook() {
  const query = useWorks();
  const jobs = useTtsJobs().data?.items ?? [];
  const [text, setText] = useState("");
  const books = useMemo(() => (query.data ?? []).filter((w) => w.convertible), [query.data]);
  const shown = useMemo(() => {
    const q = text.trim().toLowerCase();
    return books.filter((w) => !q || [w.title, w.author, w.seriesName].some((s) => s?.toLowerCase().includes(q)));
  }, [books, text]);
  if (!query.data) return <QueryError queries={[query]} />;
  return (
    <Card className="flex flex-col gap-5 p-5 sm:p-7" data-testid="pick-book">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="ink-title font-serif text-[28px] leading-tight tracking-[0.04em]">{t("选一本来转")}</h1>
          <p className="text-sm text-muted">{t("这里列的是有 EPUB 电子书、还没有自己录音的作品。")}</p>
        </div>
        {books.length > 0 && (
          <label className="flex h-11 w-full min-w-0 items-center gap-2 rounded-xl border border-line bg-sunken px-3.5 text-muted focus-within:border-amber sm:w-64">
            <IconSearch size={16} />
            <input type="search" aria-label={t("搜索作品")} placeholder={t("输入书名或作者")} value={text} onChange={(e) => setText(e.target.value)} className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-faint" />
          </label>
        )}
      </div>
      {books.length === 0 ? (
        <Empty>{t("现在没有能转的书。先在「作品」里上传一本 EPUB，或者把放电子书的文件夹加成媒体库。")}</Empty>
      ) : shown.length === 0 ? (
        <Empty>{t("没有找到")}</Empty>
      ) : (
        <ul className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((w) => {
            const job = jobs.find((j) => j.workId === w.id && j.status !== "done" && j.status !== "cancelled");
            const note = job ? t(jobStatus(job.offline ? "offline" : job.status, job.sourceKind)[0]) : w.itemCount > 0 && t("已有有声书，可以换个声音");
            return (
            <li key={w.id} className="min-w-0">
              <Link href={`/tts/new/${w.id}`} data-testid="book-option" className="flex h-full items-center gap-3 rounded-xl border border-line p-2.5 hover:border-amber hover:bg-amber-wash">
                <Cover work={w} src={coverSrc(w)} size="sm" className="w-12 shrink-0 rounded-md" />
                <span className="flex min-w-0 flex-col">
                  <span className="line-clamp-2 text-sm font-medium break-words">{w.title}</span>
                  <span className="truncate text-xs text-muted">{[w.author, note].filter(Boolean).join(" · ")}</span>
                </span>
              </Link>
            </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ───────────── 选谁来转、用谁的声音 ─────────────

function Convert({ id }: { id: string }) {
  const work = useWork(id);
  const sources = useTtsSources();
  const jobs = useTtsJobs();
  if (!work.data || !sources.data || !jobs.data) return <QueryError queries={[work, sources, jobs]} />;
  const w = work.data;
  const job = jobs.data.items.find((j) => j.id === w.sound.jobId);

  const stop = (text: string, link: ReactNode) => (
    <Card className="flex max-w-[760px] flex-col items-start gap-4 p-5 sm:p-7" data-testid="cannot-convert">
      <Head work={w} />
      <p className="text-sm text-ink-2">{text}</p>
      {link}
    </Card>
  );
  const textLink = "inline-flex min-h-9 items-center text-sm font-medium text-amber-text";
  if (!w.ebook || !w.sound.convertible) {
    return stop(
      w.sound.reason?.message ?? t("这部作品还没有电子书，先上传一份 EPUB，或者在作品页把附件里的 EPUB 设成电子书。"),
      <Link href={`/works/${w.id}`} className={textLink}>
        {t("去作品页")}
      </Link>,
    );
  }
  // 停下的、排着队的可以换一台重来；正在转的先别动它
  if (job?.status === "running") {
    return stop(
      t("这本书已经在转了。想换声音，先在「有声版」里取消。"),
      <Link href="/tts" className={textLink}>
        {t("看进度")}
      </Link>,
    );
  }
  return <Form work={w} assetId={w.ebook.assetId} sources={sources.data} stopped={job} />;
}

function Head({ work, note, again }: { work: WorkDetail; note?: ReactNode; again?: boolean }) {
  return (
    <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-3">
      <Cover work={work} src={coverSrc(work)} size="sm" className="w-16 shrink-0 sm:w-[84px]" />
      <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1">
        <h1 className="ink-title font-serif text-[24px] leading-tight tracking-[0.03em] break-words sm:text-[28px]">
          {again ? t("把《{name}》重新转一遍", { name: work.title }) : t("把《{name}》转成有声书", { name: work.title })}
        </h1>
        {note}
      </div>
      <Link href="/tts/new" className="press inline-flex h-10 items-center rounded-[10px] border border-line-strong px-4 text-sm hover:bg-sunken">
        {t("换一本")}
      </Link>
    </div>
  );
}

function Form({ work, assetId, sources, stopped }: { work: WorkDetail; assetId: string; sources: TtsSources; stopped?: TtsJob }) {
  /** 有以前完整转好的一份；停下的那次转好的几章不算 */
  const complete = work.episodes.some((ep) => ep.assets.some((a) => a.generated && a.generated.jobId !== stopped?.id));
  const act = useAct();
  const confirm = useConfirm();
  const [, navigate] = useLocation();
  const [busy, submit] = useSubmit();
  const choices = choicesOf(sources);
  // 一上来选：在线的电脑，没有就用自己添加的来源、这台服务器
  const first = choices.find((s) => s.computer?.online) ?? choices.find((s) => s.kind !== "computer" && s.kind !== "any") ?? choices.find((s) => s.kind === "any") ?? null;
  const [sourceId, setSourceId] = useState<string | null>(null);
  const source = choices.find((s) => s.id === sourceId) ?? first;
  const any = source?.id === ANY_ID;
  const asked = useVoices(source && !source.computer && !any ? source.id : null);
  // 电脑连上来时报过有哪些声音，不用再问
  const voices = { data: source?.computer?.voices ?? asked.data, error: source?.computer ? null : asked.error };
  const [voice, setVoice] = useState(source?.voice ?? "");
  const touched = useRef(false);
  const estimate = useQuery({ queryKey: ["tts", "estimate", assetId], queryFn: () => api<TtsEstimate>(`/tts/estimate/${assetId}`), staleTime: 60_000 });
  const e = estimate.data;
  // 这台服务器第一次用要先下载模型：试听会等很久，先不给试听
  const needsDownload = source?.id === sources.builtin.id && sources.builtin.state !== "ready";

  // 电脑不在线：试听没人念
  const canSample = !needsDownload && (!source?.computer || source.computer.online);

  const pick = (s: Choice) => {
    if (s.id === source?.id) return;
    touched.current = false;
    setSourceId(s.id);
    setVoice(s.voice ?? "");
  };
  // 没自己选过时：用来源的默认声音；它的语言和书对不上（中文声音读英文书）就换成第一个对得上的
  useEffect(() => {
    const list = voices.data;
    if (!list?.length || touched.current) return;
    const now = list.find((v) => v.id === (voice || source?.voice)) ?? (voice ? null : list[0]!);
    const lang = e?.language;
    const wrong = lang && now?.language && !now.language.startsWith(lang);
    const next = wrong ? (list.find((v) => v.language?.startsWith(lang)) ?? now) : now;
    if (next && next.id !== voice) setVoice(next.id);
  }, [voices.data, e?.language, voice, source?.voice]);

  const start = async () => {
    if (stopped) {
      const ok = await confirm({
        title: t("从头转《{name}》？", { name: work.title }),
        body: [
          stopped.doneChapters > 0 ? t("这次已经转好的 {n} 章会删掉，不能撤销，再从第一章开始。", { n: stopped.doneChapters }) : t("没转完的那次会取消，从第一章开始。"),
          complete && t("以前完整转好的那份有声书不受影响，等新的全部转好再换掉。"),
        ]
          .filter(Boolean)
          .join(""),
        action: t("从头转"),
        danger: true,
      });
      if (!ok) return;
    }
    const voiceName = voices.data?.find((v) => v.id === voice)?.name;
    const job = await act(() => api<TtsJob>("/tts/jobs", { method: "POST", body: { assetId, sourceId: source!.id, ...(any ? {} : { voice: voice.trim(), voiceName }), replace: stopped != null } }), {
      ok: t("开始转了"),
      invalidate: [keys.ttsJobs, keys.work(work.id), keys.works],
    });
    if (job) navigate("/tts");
  };

  // 文字读不出来：选谁来转、用什么声音都没有意义，只说原因
  if (!e && estimate.error) {
    const reason = estimate.error instanceof ApiError && UNREADABLE[estimate.error.code ?? ""];
    return (
      <Card className="flex max-w-[760px] flex-col gap-4 p-5 sm:p-7" data-testid="cannot-convert">
        <Head work={work} />
        {reason ? (
          <p className="text-sm text-ink-2">{t(reason)}</p>
        ) : (
          <LoadError error={estimate.error} onRetry={() => void estimate.refetch()} retrying={estimate.isFetching} />
        )}
      </Card>
    );
  }

  return (
    <Card className="flex max-w-[760px] flex-col gap-6 p-5 sm:p-7" data-testid="convert-form">
      {!sources.ffmpeg && <FfmpegMissing />}
      <Head
        work={work}
        again={complete || stopped != null}
        note={
          <p className="text-sm text-muted" data-testid="estimate">
            {e ? (
              [t("{n} 章", { n: e.chapters }), t("转好后{duration}", { duration: fmtAbout(e.seconds) }), t("占 {size}", { size: fmtSize(e.seconds * BYTES_PER_SECOND) })].join(" · ")
            ) : (
              t("正在读取文字…")
            )}
            {e?.spoken === null && (
              <span className="mt-1 block text-amber-text" data-testid="foreign-language">
                {t("这本书看着不是中文或英文，念出来可能不对。")}
              </span>
            )}
          </p>
        }
      />
      {choices.length === 0 ? (
        <p className="text-sm text-ink-2" data-testid="no-sources">
          {sources.builtin.unsupported}{" "}
          <Link href="/tts/add" className="font-medium text-amber-text">
            {t("去「有声版」添加一台电脑")}
          </Link>
        </p>
      ) : (
        <>
          <fieldset className="flex min-w-0 flex-col gap-2.5">
            <legend className="mb-2.5 text-sm font-semibold">{t("谁来转")}</legend>
            {choices.map((s) => (
              <SourceOption key={s.id} source={s} sources={sources} audioSeconds={e?.seconds} checked={s.id === source?.id} onPick={() => pick(s)} />
            ))}
          </fieldset>

          <fieldset className="flex min-w-0 flex-col">
            <legend className="mb-2.5 text-sm font-semibold">{t("用谁的声音")}</legend>
            {any ? (
              <p className="text-sm text-muted" data-testid="any-voice">
                {t("哪台电脑先空出来就归哪台，声音按书的语言从它有的里面选。定下来以后整本都用它。")}
              </p>
            ) : voices.error ? (
              <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-text" data-testid="voices-error">
                {voices.error.message}
              </p>
            ) : voices.data?.length ? (
              <VoicePicker
                key={source!.id}
                voices={voices.data}
                language={e?.language}
                value={voice}
                sample={!canSample ? null : { assetId, sourceId: source!.id }}
                onChange={(v) => {
                  touched.current = true;
                  setVoice(v);
                }}
              />
            ) : voices.data ? (
              <Input name="voice" aria-label={t("用谁的声音")} value={voice} onChange={(ev) => setVoice(ev.target.value)} placeholder="alloy" />
            ) : (
              <p className="text-sm text-muted">{t("正在问有哪些声音…")}</p>
            )}
            {needsDownload && (
              <p className="mt-2.5 text-[13px] leading-relaxed text-muted" data-testid="builtin-help">
                {t("第一次会先下载约 {size} 的语音模型，下好后才能试听。", { size: fmtSize(sources.builtin.totalBytes) })}
              </p>
            )}
          </fieldset>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-5">
            <p className="flex-[1_1_260px] text-[13px] leading-relaxed text-muted">
              {complete ? t("现在的有声书先留着，新的全部转好后再换掉。") : t("转好一章就能听一章。没转好的，手机先用自己的声音读。")}{" "}
              {t("转出来的是 AI 合成的声音，会标明。")}
              {source?.kind === "openai" && " " + t("书里的文字会发给「{name}」，费用按对方的价格算。", { name: source.name })}
            </p>
            <div className="flex gap-3">
              <Button onClick={() => navigate("/tts")}>{t("取消")}</Button>
              <Button variant="primary" disabled={busy || !source || (!any && !voice.trim()) || !e || !!voices.error || !sources.ffmpeg} onClick={() => void submit(start)} data-testid="start-convert">
                {t("开始转")}
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

const optionClass = (checked: boolean) =>
  cx("relative flex cursor-pointer items-center rounded-xl border has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-amber", checked ? "border-amber bg-amber-wash shadow-[inset_0_0_0_1px_var(--c-amber)]" : "border-line-strong hover:bg-sunken");

function SourceOption({ source: s, sources, audioSeconds, checked, onPick }: { source: Choice; sources: TtsSources; audioSeconds?: number; checked: boolean; onPick: () => void }) {
  // 从没连上来过：不知道有哪些声音，还不能选
  const never = s.computer != null && s.computer.voices.length === 0;
  const hint = never
    ? t("还没连上来过，连上后就能选")
    : s.computer
      ? s.computer.online
        ? t("在线，转的时候要开着")
        : t("现在不在线，它连回来才会开始转")
      : s.kind === "any"
        ? t("在你添加的电脑里挑，不能指定声音")
        : s.id === sources.builtin.id
          ? t("声音普通一些，不用开电脑")
          : s.kind === "worker"
            ? t("声音更自然，转的时候要开着")
            : t("在线接口，可能按对方的价格收费");
  return (
    <label className={cx(optionClass(checked), "gap-3.5 px-4 py-3", never && "pointer-events-none opacity-60")} data-testid="source-option" data-source-id={s.id}>
      <input type="radio" name="source" value={s.id} checked={checked} disabled={never} onChange={onPick} className="size-[18px] shrink-0 accent-[var(--c-amber-text)] outline-none" />
      <span className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-0.5 sm:flex-row sm:items-center sm:justify-between">
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{s.name}</span>
          <span className="text-[13px] text-muted">{hint}</span>
        </span>
        <span className={cx("shrink-0 text-sm", s.secondsPerAudioHour ? "font-medium" : "text-[13px] text-muted")}>
          {never || s.kind === "any" ? null : !s.secondsPerAudioHour ? t("转过一本后会显示要多久") : audioSeconds != null && fmtAbout((audioSeconds / 3600) * s.secondsPerAudioHour)}
        </span>
      </span>
    </label>
  );
}

/** sample 是 null 时不能试听 */
function VoicePicker({ voices, language, value, sample, onChange }: { voices: Voice[]; language?: string; value: string; sample: { assetId: string; sourceId: string } | null; onChange: (id: string) => void }) {
  const listen = useVoiceSample();
  const [all, setAll] = useState(false);
  // 和书同一种语言的排前面；选中的那个没展开时也要看得见
  const sorted = useMemo(() => {
    const fits = (v: Voice) => !language || !v.language || v.language.startsWith(language);
    return [...voices.filter(fits), ...voices.filter((v) => !fits(v))];
  }, [voices, language]);
  const few = sorted.slice(0, FEW_VOICES);
  const chosen = sorted.find((v) => v.id === value);
  if (chosen && !few.includes(chosen)) few.splice(FEW_VOICES - 1, 1, chosen);
  const collapsed = !all && voices.length > FEW_VOICES + 1;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="voices">
      {(collapsed ? few : sorted).map((v) => {
        const status = sample ? listen.status({ ...sample, voice: v.id }) : "idle";
        return (
          <div key={v.id} className="relative" data-testid="voice-option" data-voice={v.id}>
            <label className={cx(optionClass(v.id === value), "h-full min-h-[60px] py-2 pr-3", sample ? "pl-11" : "pl-4")}>
              <input type="radio" name="voice" value={v.id} checked={v.id === value} onChange={() => onChange(v.id)} className="absolute size-px opacity-0" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{v.name}</span>
                <span className="truncate text-xs text-muted">{voiceTraits(v)}</span>
              </span>
            </label>
            {sample && (
              <button
                type="button"
                aria-label={status === "idle" ? t("试听「{name}」", { name: v.name }) : t("停下")}
                data-testid="sample-voice"
                data-listening={status}
                onClick={() => void listen.toggle({ ...sample, voice: v.id })}
                className={cx("absolute inset-y-0 left-1 my-auto grid size-10 place-items-center rounded-full text-amber-text", status === "loading" && "animate-pulse")}
              >
                {status === "idle" ? <IconPlay size={16} fill="currentColor" /> : <IconPause size={16} />}
              </button>
            )}
          </div>
        );
      })}
      {collapsed && (
        <button type="button" onClick={() => setAll(true)} className="press min-h-[60px] rounded-xl border border-line-strong px-3 text-sm font-medium hover:bg-sunken" data-testid="all-voices">
          {t("全部 {n} 个", { n: voices.length })}
        </button>
      )}
    </div>
  );
}
