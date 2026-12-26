// 作品页电子书那块的「文字跟着录音走」：开始、进度、每个录音对上多少、删除结果
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { fmtAbout, fmtTotal } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useFollow } from "../queries";
import type { Follow, FollowFile, FollowStatus, WorkDetail } from "../types";
import { useConfirm } from "../ui/feedback";
import { IconChevron } from "../ui/icons";
import { QueryError } from "../ui/LoadError";
import { Badge, Button, cx, Progress, type Tone } from "../ui/kit";
import { useSubmit } from "../ui/submit";

export const FOLLOW_STATUS: Record<Exclude<FollowStatus, "none">, [Key, Tone]> = {
  queued: ["排队中", "off"],
  downloading: ["正在下载", "scan"],
  running: ["正在做", "scan"],
  paused: ["已暂停", "off"],
  error: ["停下了", "bad"],
  done: ["做好了", "ok"],
};
const FILE_STATE: Record<FollowFile["state"], [Key, Tone]> = {
  waiting: ["还没做", "off"],
  running: ["正在做", "scan"],
  done: ["做好了", "ok"],
  mismatch: ["没有启用", "bad"],
  error: ["出错了", "bad"],
};

/** 往下取整：没全对上就不写 100% */
const percent = (n: number) => Math.floor(Math.round(n * 1000) / 10);

/** 已处理 3 小时 / 共 10 小时 · 大约还要 40 分钟 */
export const followProgress = (f: Pick<Follow, "done" | "total" | "etaSeconds">) =>
  [t("已处理 {done} / 共 {total}", { done: f.done > 0 ? fmtTotal(f.done) : t("0 分钟"), total: fmtTotal(f.total) }), f.etaSeconds != null && t("还要{duration}", { duration: fmtAbout(f.etaSeconds) })].filter(Boolean).join(" · ");

export function FollowAlong({ work }: { work: WorkDetail }) {
  const query = useFollow(work.id);
  const client = useQueryClient();
  const act = useAct();
  const confirm = useConfirm();
  const [busy, submit] = useSubmit();
  const f = query.data;

  const send = (method: "POST" | "DELETE", path = "", ok?: string) =>
    submit(async () => {
      const next = await act(() => api<Follow>(`/works/${work.id}/follow${path}`, { method }), { ok, invalidate: [keys.ttsJobs] });
      if (next) client.setQueryData(keys.follow(work.id), next);
    });
  const start = () => send("POST");
  const remove = async (cancel: boolean) => {
    const ok = await confirm({
      title: cancel ? t("不做了？") : t("删除「文字跟着录音走」的结果？"),
      body: cancel ? t("已经处理的部分会删掉，以后再做要从头开始。录音和电子书都不动。") : t("App 里听《{name}》时，文字不再跟着高亮。录音和电子书都不动。以后可以再做，要重新听一遍。", { name: work.title }),
      action: cancel ? t("不做了") : t("删除结果"),
      danger: true,
    });
    if (ok) await send("DELETE", "", cancel ? t("已取消") : t("已删除"));
  };

  if (!f) return query.error ? <QueryError queries={[query]} /> : null;
  const live = f.status === "queued" || f.status === "downloading" || f.status === "running";
  const bad = f.files.filter((x) => x.state === "mismatch").length;
  const failed = f.files.filter((x) => x.state === "error").length;
  const good = f.files.filter((x) => x.state === "done").length;

  return (
    <section className="mt-2 flex flex-col gap-2.5 border-t border-line-soft pt-4 text-[13px] leading-relaxed text-muted" data-testid="follow" data-follow-status={f.available ? f.status : "unavailable"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[15px] font-semibold text-ink">{t("文字跟着录音走")}</h3>
        {f.available && f.status !== "none" && f.status !== "done" && <Badge tone={FOLLOW_STATUS[f.status][1]}>{t(FOLLOW_STATUS[f.status][0])}</Badge>}
      </div>

      {!f.available ? (
        <p data-testid="follow-reason">
          {f.message}
          {f.reason === "not_epub" && t("。换一份 EPUB 就能做。")}
        </p>
      ) : f.status === "none" ? (
        <>
          <p className="text-ink-2">{t("听的时候，书里的文字跟着高亮。")}</p>
          <p data-testid="follow-note">{t("这台服务器要先把录音听一遍，录音不会传出去。第一次要下载语音模型（中文书约 370 MB，英文书约 130 MB）。在 NAS 上，10 小时的录音可能要一个多小时，中途可以暂停。")}</p>
        </>
      ) : f.status === "done" ? (
        <p className={cx("text-[15px] font-semibold", good > 0 ? "text-ink" : "text-danger-text")} data-testid="follow-result">
          {good === 0 ? t("录音都没有用上") : t("对上了 {n}%", { n: percent(f.matched ?? 0) })}
        </p>
      ) : (
        <>
          <Progress value={f.total > 0 ? f.done / f.total : 0} label={followProgress(f)} />
          <p className="text-ink-2" data-testid="follow-progress">
            {followProgress(f)}
          </p>
          {f.status === "queued" && <p>{t("这台服务器一次只做一件事，前面的做完就开始。")}</p>}
          {f.status === "downloading" && <p>{t("第一次用，正在下载语音模型（中文书约 370 MB，英文书约 130 MB）。下好就开始。")}</p>}
          {f.status === "error" && (
            <p role="status" className="rounded-xl bg-danger-soft px-3.5 py-2.5 break-words text-danger-text" data-testid="follow-error">
              {f.message}
            </p>
          )}
        </>
      )}

      {/* 整体做完了也要说清楚哪些没用上 */}
      {f.available && bad + failed > 0 && (
        <p role="status" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-danger-text" data-testid="follow-problems">
          {[bad > 0 && t("{n} 个录音没有启用", { n: bad }), failed > 0 && t("{n} 个录音出了错", { n: failed })].filter(Boolean).join(t("，"))}
          {t("。原因在下面。")}
        </p>
      )}

      {f.available && f.status !== "none" && f.files.length > 0 && <Files files={f.files} open={f.status === "done" && bad + failed > 0} />}

      {f.available && (
        <div className="flex flex-wrap gap-2 pt-1">
          {f.status === "none" && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void start()} data-testid="follow-start">
              {t("开始")}
            </Button>
          )}
          {live && (
            <Button size="sm" disabled={busy} onClick={() => void send("POST", "/pause", t("已暂停"))} data-testid="follow-pause">
              {t("暂停")}
            </Button>
          )}
          {f.status === "paused" && (
            <Button size="sm" variant="dark" disabled={busy} onClick={() => void start()} data-testid="follow-resume">
              {t("继续")}
            </Button>
          )}
          {(f.status === "error" || (f.status === "done" && failed > 0)) && (
            <Button size="sm" variant="dark" disabled={busy} onClick={() => void start()} data-testid="follow-retry">
              {t("再试一次")}
            </Button>
          )}
          {f.status !== "none" && (
            <Button size="sm" disabled={busy} onClick={() => void remove(f.status !== "done")} data-testid="follow-remove">
              {f.status === "done" ? t("删除结果") : t("取消")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** 每个录音一行，点开看；有问题的一做完就展开着，排在前面 */
function Files({ files, open: initial }: { files: FollowFile[]; open: boolean }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? initial;
  const trouble = (f: FollowFile) => f.state === "mismatch" || f.state === "error";
  const sorted = [...files.filter(trouble), ...files.filter((f) => !trouble(f))];
  return (
    <div className="flex flex-col gap-2">
      <button type="button" aria-expanded={open} onClick={() => setChosen(!open)} className="flex min-h-9 items-center gap-1.5 self-start hover:text-ink" data-testid="follow-toggle">
        <IconChevron size={13} className={cx("transition", open && "rotate-90")} />
        {open ? t("收起|录音") : t("看每个录音（{n}）", { n: files.length })}
      </button>
      {open && (
        <ul className="max-h-72 overflow-y-auto rounded-xl border border-line-soft bg-sunken" data-testid="follow-files">
          {sorted.map((f) => (
            <li key={f.assetId} className="flex flex-col gap-0.5 border-b border-line-soft px-3.5 py-2.5 last:border-b-0" data-testid="follow-file" data-state={f.state}>
              <span className="flex items-center justify-between gap-3">
                <span className="min-w-0 flex-1 truncate text-ink" title={f.title}>
                  {f.title}
                </span>
                {f.state === "done" && f.matched != null ? <span className="shrink-0">{t("对上了 {n}%", { n: percent(f.matched) })}</span> : <Badge tone={FILE_STATE[f.state][1]}>{t(FILE_STATE[f.state][0])}</Badge>}
              </span>
              {f.message && <span className="break-words text-danger-text">{f.message}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
