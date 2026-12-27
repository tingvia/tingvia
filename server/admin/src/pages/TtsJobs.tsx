// 有声版：正在转的书（按章显示进度，暂停 / 继续 / 取消）和「谁来转」
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { api, coverSrc } from "../api";
import { fmtAbout, fmtAgo, fmtNum, fmtSize, fmtTotal } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useTtsJobs, useTtsSources, useWorks } from "../queries";
import type { ConversionStatus, FollowWork, JobSourceKind, TtsBuiltin, TtsJob, TtsJobStatus, TtsSource, WorkDetail } from "../types";
import { Cover } from "../ui/Cover";
import { useConfirm } from "../ui/feedback";
import { IconAlert, IconChevron, IconPause, IconPlay } from "../ui/icons";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { Badge, Button, Card, cx, Empty, PageHeader, Progress, type Tone } from "../ui/kit";
import { FOLLOW_STATUS, followProgress } from "./FollowAlong";
import { AddComputer, ComputerRow } from "./Computers";
import { chapterSrc, FfmpegMissing, speedText, useListen, useVoices } from "./ttsShared";

const JOB_STATUS: Record<TtsJobStatus | ConversionStatus, [Key, Tone]> = {
  queued: ["排队中", "off"],
  running: ["正在转", "scan"],
  paused: ["已暂停", "off"],
  offline: ["在等电脑", "bad"],
  error: ["停下了", "bad"],
  done: ["已转好", "ok"],
  cancelled: ["已取消", "off"],
};

/** 显示的状态。连不上的分三种：会自己接着转的写「在等电脑」，转它的那台没了写「要换一台」，在线接口写「停下了」 */
export function jobStatus(status: TtsJobStatus | ConversionStatus, sourceKind: JobSourceKind): [Key, Tone] {
  if (sourceKind === null && ["offline", "error", "paused", "queued"].includes(status)) return ["要换一台", "bad"];
  return JOB_STATUS[status === "offline" && sourceKind === "openai" ? "error" : status];
}

/** 停下来的是哪种：auto 连回来会自己接着转；manual 要点「继续」；gone 转它的那台已经没了，只能换一台 */
const stoppedKind = (j: TtsJob) => (j.sourceKind === null ? "gone" : j.offline && j.sourceKind !== "openai" ? "auto" : "manual");

const ACTIVE: TtsJobStatus[] = ["running", "queued", "paused", "error"];
const ORDER: Record<string, number> = { running: 0, error: 1, paused: 2, queued: 3 };

/** add：从别处点「添加一台电脑」过来的（/tts/add），直接打开表单 */
export function TtsJobsPage({ add }: { add: boolean }) {
  const query = useTtsJobs();
  const [, navigate] = useLocation();
  const [adding, setAdding] = useState(add);
  const closeAdd = () => {
    setAdding(false);
    if (add) navigate("/tts", { replace: true });
  };
  const data = query.data;
  if (!data) return <QueryError queries={[query]} />;
  // 排队的按先后排，下一本要转的在最上面
  const active = data.items.filter((j) => ACTIVE.includes(j.status)).sort((a, b) => ORDER[a.status]! - ORDER[b.status]! || a.createdAt.localeCompare(b.createdAt));
  // 取消了的什么也没留下，不列
  const history = data.items.filter((j) => !ACTIVE.includes(j.status) && j.status !== "cancelled");
  // 不同的来源同时各转一本，排队只和同一个来源的比
  const runningOn = (j: TtsJob) => active.find((r) => r.status === "running" && r.sourceId === j.sourceId);
  const aheadOf = (j: TtsJob) => active.filter((q) => q.status === "queued" && q.sourceId === j.sourceId).indexOf(j);
  // 这台服务器自己转书，和「文字跟着录音走」排一个队，先点的先做
  const followBefore = (j: TtsJob) => (j.sourceId === data.builtin.id ? data.follow.filter((f) => f.status !== "queued" || f.queuedAt < j.createdAt) : []);
  const card = (j: TtsJob) => <JobCard key={j.id} job={j} builtin={data.builtin} running={runningOn(j)} ahead={aheadOf(j)} follow={followBefore(j)} />;
  const waitsForFollow = active.some((j) => j.status === "queued" && followBefore(j).length > 0);
  return (
    <>
      <StaleNotice query={query} />
      <PageHeader
        title={t("有声版")}
        subtitle={t("把电子书转成有声书。转好一章，App 里就能听一章。")}
        actions={
          <Button variant="primary" onClick={() => navigate("/tts/new")} data-testid="convert-new">
            {t("选书来转")}
          </Button>
        }
      />
      {!data.ffmpeg && <FfmpegMissing />}
      {adding && <AddComputer onClose={closeAdd} />}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          {active.length + history.length === 0 && <Empty>{t("还没有转过书。点「选书来转」，挑一本电子书开始。")}</Empty>}
          {data.follow.length > 0 && <FollowQueue items={data.follow} blocking={waitsForFollow} />}
          {active.map(card)}
          {history.length > 0 && (
            <>
              {active.length > 0 && <h2 className="mt-3 text-[17px] font-semibold">{t("以前的")}</h2>}
              {history.map(card)}
            </>
          )}
        </div>
        <Workers jobs={data.items} follow={data.follow} onAdd={adding ? null : () => setAdding(true)} />
      </div>
    </>
  );
}

/** 占着这台服务器的「文字跟着录音走」：在作品页开始、暂停，这里只说明为什么转书在等 */
function FollowQueue({ items, blocking }: { items: FollowWork[]; blocking: boolean }) {
  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-5" data-testid="follow-queue">
      <div className="flex flex-col gap-0.5">
        <h2 className="font-semibold">{t("文字跟着录音走")}</h2>
        <p className="text-[13px] leading-relaxed text-muted">{blocking ? t("这台服务器一次只做一件事。下面标着「这台服务器」的书，要等排在前面的做完才开始转。") : t("这台服务器一次只做一件事。做的时候，它不能同时转书；别的电脑不受影响。")}</p>
      </div>
      <ul className="flex flex-col gap-2.5">
        {items.map((f) => (
          <li key={f.workId} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
            <Link href={`/works/${f.workId}`} className="font-medium break-words hover:text-amber-text">
              {f.workTitle}
            </Link>
            <Badge tone={FOLLOW_STATUS[f.status][1]}>{t(FOLLOW_STATUS[f.status][0])}</Badge>
            <span className="text-[13px] text-muted">{followProgress(f)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───────────── 一本书 ─────────────

function JobCard({ job: j, builtin, running, ahead, follow }: { job: TtsJob; builtin: TtsBuiltin; running?: TtsJob; ahead: number; follow: FollowWork[] }) {
  const act = useAct();
  const confirm = useConfirm();
  const work = useWorks().data?.find((w) => w.id === j.workId);
  const listen = useListen();
  const [open, setOpen] = useState(false);
  const control = (action: "pause" | "resume" | "cancel", ok?: string) =>
    act(() => api(`/tts/jobs/${j.id}/${action}`, { method: "POST" }), { ok, invalidate: [keys.ttsJobs, keys.workDetails, keys.works] });
  const stopped = stoppedKind(j);
  const [label, tone] = jobStatus(j.offline ? "offline" : j.status, j.sourceKind);
  const live = ACTIVE.includes(j.status);
  const title = j.workTitle ?? j.fileName ?? "—";
  const listening = listen.status(j.id);

  /** 这本转好的第一章。之后删掉了、又重新转过的，这次的声音已经不在 */
  const firstChapter = async () => {
    const w = await api<WorkDetail>(`/works/${j.workId}`);
    const first = w.episodes.find((e) => e.assets.some((a) => a.generated?.jobId === j.id));
    const src = first && chapterSrc(w, first.id);
    if (!src) throw new Error(t("这次转的声音已经删掉或换过了"));
    return src;
  };

  const note =
    j.status === "done"
      ? [j.finishedAt && t("{when}转好", { when: fmtAgo(j.finishedAt) }), fmtTotal(j.audioSeconds)]
      : j.status === "queued"
        ? follow.length > 0
          ? [t("要先等《{name}》的「文字跟着录音走」做完", { name: follow[0]!.workTitle }), ahead > 0 && t("前面还有 {n} 本", { n: ahead })]
          : [j.sourceKind === "any" ? t("等哪台电脑先空出来") : ahead > 0 ? t("前面还有 {n} 本", { n: ahead + (running ? 1 : 0) }) : running?.workTitle ? t("转完《{name}》就开始", { name: running.workTitle }) : t("马上开始")]
        : j.phase === "preparing"
          ? [
              j.sourceId === builtin.id && builtin.state === "downloading"
                ? t("正在下载语音模型 {done} / {total}", { done: fmtSize(builtin.downloadedBytes), total: fmtSize(builtin.totalBytes) })
                : t("正在准备…"),
            ]
          : j.status === "running" && j.remainingSeconds != null
            ? [t("全部转好还要{duration}", { duration: fmtAbout(j.remainingSeconds) })]
            : [];

  return (
    <Card as="article" className="flex flex-col gap-3 p-4 sm:p-5" data-testid="tts-job" data-job-status={j.status}>
      <div className="flex items-start gap-4">
        <Cover work={work ?? { id: j.workId ?? j.id, title }} src={work ? coverSrc(work) : null} size="sm" className="w-14 shrink-0 sm:w-[76px]" />
        <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {j.workId ? (
                <Link href={`/works/${j.workId}`} className="text-[17px] font-semibold break-words hover:text-amber-text">
                  {title}
                </Link>
              ) : (
                <span className="text-[17px] font-semibold break-words">{title}</span>
              )}
              <Badge tone={tone} data-testid="job-status">
                {[t(label), j.status === "queued" || j.status === "cancelled" ? null : j.status === "done" ? t("{n} 章", { n: j.totalChapters }) : t("{done} / {total} 章", { done: j.doneChapters, total: j.totalChapters })]
                  .filter(Boolean)
                  .join(" · ")}
              </Badge>
            </div>
            <span className="text-[13px] text-muted" data-testid="job-note">
              {[j.sourceName, j.voiceName, ...note].filter(Boolean).join(" · ")}
            </span>
            {j.status !== "cancelled" && <ChapterBar job={j} />}
          </div>
          <div className="flex flex-wrap gap-2 sm:flex-col sm:items-stretch">
            {(j.status === "running" || j.status === "queued" || (j.status === "error" && j.offline && stopped === "auto")) && (
              <Button size="sm" onClick={() => control("pause", t("已暂停"))} data-testid="pause-job">
                {t("暂停")}
              </Button>
            )}
            {((j.status === "paused" && stopped !== "gone") || (j.status === "error" && stopped === "manual")) && (
              <Button size="sm" variant="dark" onClick={() => control("resume")} data-testid="resume-job">
                {t("继续")}
              </Button>
            )}
            {(j.status === "error" || (j.status === "paused" && stopped === "gone")) && j.workId && (
              <Link href={`/tts/new/${j.workId}`} className="press inline-flex h-9 items-center justify-center rounded-[10px] border border-line-strong px-3 text-sm hover:bg-sunken" data-testid="restart-job">
                {t("换一台从头转")}
              </Link>
            )}
            {live && (
              <Button
                size="sm"
                data-testid="cancel-job"
                onClick={async () => {
                  const body = j.doneChapters > 0 ? t("这次转好的 {n} 章也会删掉，不能撤销；以后再转要从头开始。以前转好的那份有声书不受影响。", { n: j.doneChapters }) : t("以后随时可以再转。以前转好的那份有声书不受影响。");
                  if (!(await confirm({ title: t("不转《{name}》了？", { name: title }), body, action: t("不转了"), danger: true }))) return;
                  await control("cancel", t("已取消"));
                }}
              >
                {t("取消")}
              </Button>
            )}
            {j.status === "done" && j.workId && (
              <Button size="sm" icon={listening === "playing" ? <IconPause size={14} /> : <IconPlay size={14} />} onClick={() => listen.toggle(j.id, firstChapter)} data-testid="listen-job" data-listening={listening}>
                {listening === "idle" ? t("试听") : t("停下")}
              </Button>
            )}
          </div>
        </div>
      </div>

      {j.status === "error" && (
        <div role="status" className="flex items-start gap-3 rounded-xl bg-danger-soft px-4 py-3 text-[13px] leading-relaxed text-danger-text" data-testid={j.offline ? "job-offline" : "job-error"}>
          <IconAlert size={18} className="mt-0.5 shrink-0 text-danger" />
          <span className="min-w-0 break-words">
            {j.offline
              ? stopped === "gone"
                ? t("「{name}」已经断开了，这本停在这里。请换一台，声音会变，要从头转。", { name: j.sourceName })
                : stopped === "auto"
                  ? t("连不上「{name}」，先停在这里，已经转好的章都留着。它连回来会自动接着转。不想等可以换一台，声音会变，要从头转。", { name: j.sourceName })
                  : t("连不上「{name}」，先停在这里，已经转好的章都留着。能连上了再点「继续」，会从停下的地方接着转。换别的声音要从头转。", { name: j.sourceName })
              : j.error}
          </span>
        </div>
      )}

      {live && j.chapters.length > 0 && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-9 items-center -mb-2 gap-1.5 self-start text-[13px] text-muted hover:text-ink" data-testid="toggle-chapters">
            <IconChevron size={13} className={cx("transition", open && "rotate-90")} />
            {open ? t("收起") : t("看每一章")}
          </button>
          {open && (
            <ol className="max-h-80 overflow-y-auto rounded-xl border border-line-soft bg-sunken" data-testid="job-chapters">
              {j.chapters.map((c, i) => (
                <li key={i} className="flex items-center gap-3 border-b border-line-soft px-3.5 py-2 text-sm last:border-b-0">
                  <span className="w-7 shrink-0 font-mono text-xs text-muted">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <span className="hidden text-xs text-muted sm:inline">{t("{n} 字", { n: fmtNum(c.chars) })}</span>
                  <Badge tone={c.state === "ready" ? "ok" : c.state === "working" ? "scan" : "off"}>{c.state === "ready" ? t("已转好") : c.state === "working" ? t("正在转") : t("还没转")}</Badge>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </Card>
  );
}

/** 一章一格；章太多画不下就按字数画成一条 */
function ChapterBar({ job: j }: { job: TtsJob }) {
  const done = j.status === "done";
  const label = t("已转好 {done} / {total} 章", { done: done ? j.totalChapters : j.doneChapters, total: j.totalChapters });
  if (j.chapters.length === 0 || j.chapters.length > 40) return <Progress value={done ? 1 : j.totalChars > 0 ? j.doneChars / j.totalChars : 0} className="mt-1 h-2" label={label} />;
  return (
    <div role="img" aria-label={label} className="mt-1 flex gap-[3px]" data-testid="chapter-bar">
      {j.chapters.map((c, i) => (
        <span key={i} title={c.title} className={cx("h-2 min-w-0 flex-1 rounded-full", done || c.state === "ready" ? "bg-amber" : c.state === "working" ? "animate-pulse bg-amber/55" : "bg-line-strong/70")} />
      ))}
    </div>
  );
}

// ───────────── 谁来转 ─────────────

function Workers({ jobs, follow, onAdd }: { jobs: TtsJob[]; follow: FollowWork[]; onAdd: (() => void) | null }) {
  const query = useTtsSources();
  const data = query.data;
  if (!data) return <QueryError queries={[query]} />;
  return (
    <Card className="overflow-hidden" data-testid="workers">
      <div className="border-b border-line-soft px-5 py-4">
        <h2 className="font-semibold">{t("谁来转")}</h2>
        <p className="text-[13px] text-muted">{t("一本书从头到尾只用一台机器、一个声音。")}</p>
      </div>
      <ul>
        {[data.builtin, ...data.items].map((s) => (
          <WorkerRow key={s.id} source={s} builtin={s.id === data.builtin.id ? data.builtin : null} jobs={jobs} other={s.id === data.builtin.id && follow.some((f) => f.status !== "queued")} />
        ))}
        {data.computers.map((c) => (
          <ComputerRow key={c.id} computer={c} jobs={jobs} />
        ))}
      </ul>
      <div className="border-b border-line-soft px-5 py-3.5">
        <Button className="w-full" disabled={!onAdd} onClick={() => onAdd?.()} data-testid="open-add-computer">
          {t("添加一台电脑")}
        </Button>
      </div>
      <Link href="/settings" className="flex min-h-12 items-center justify-center px-5 text-sm font-medium text-amber-text hover:bg-sunken">
        {t("去设置里管理语音服务和在线接口")}
      </Link>
    </Card>
  );
}

function WorkerRow({ source: s, builtin, jobs, other }: { source: TtsSource; builtin: TtsBuiltin | null; jobs: TtsJob[]; /** 正在做「文字跟着录音走」 */ other: boolean }) {
  // 自己的电脑：问得到声音就是开着；在线接口问不出来，不标
  const voices = useVoices(s.kind === "worker" ? s.id : null);
  const busy = jobs.some((j) => j.sourceId === s.id && j.status === "running");
  const badge: [Key, Tone] | null = builtin?.unsupported
    ? ["用不了", "off"]
    : busy
      ? ["正在转", "scan"]
      : other
        ? ["在忙别的", "scan"]
      : builtin
        ? builtin.state === "ready"
          ? ["随时可用", "ok"]
          : null
        : voices.error
          ? ["连不上", "bad"]
          : voices.data
            ? ["随时可用", "ok"]
            : null;
  return (
    <li className="flex flex-col gap-1 border-b border-line-soft px-5 py-3.5" data-testid="worker" data-source-id={s.id}>
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate font-medium">{s.name}</span>
        {badge && <Badge tone={badge[1]}>{t(badge[0])}</Badge>}
      </div>
      <p className="text-[13px] leading-relaxed text-muted">
        {builtin
          ? (builtin.unsupported ?? [t("不用开电脑，慢慢转"), builtin.state === "absent" && t("第一次要先下载约 {size}", { size: fmtSize(builtin.totalBytes) })].filter(Boolean).join(" · "))
          : s.kind === "worker"
            ? t("声音更自然，转的时候要开着")
            : t("在线接口，可能按对方的价格收费")}
      </p>
      {!builtin?.unsupported && (
        <p className="text-[13px] text-ink-2">{speedText(s.secondsPerAudioHour)}</p>
      )}
    </li>
  );
}
