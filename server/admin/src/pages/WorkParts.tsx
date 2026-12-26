// 作品页的三块：声音、电子书、附件；以及「管理电子书和附件」弹窗（设为电子书、归到整部、归到某一集、恢复自动判断）
import { Fragment, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { api } from "../api";
import { fmtSize, fmtTotal, MEDIA_LABEL } from "../format";
import { t } from "../i18n";
import { keys, useAct, useLibraries, usePairCandidates } from "../queries";
import type { MediaType, Pairing, WorkDetail, WorkDocument } from "../types";
import { Modal, useConfirm } from "../ui/feedback";
import { IconBookOpen, IconClip, IconHeadphones, IconTrash } from "../ui/icons";
import { QueryError } from "../ui/LoadError";
import { WorkPicker } from "../ui/WorkPicker";
import { Badge, Button, Card, cx, Field, IconButton, Select } from "../ui/kit";
import { useSubmit } from "../ui/submit";
import { FollowAlong } from "./FollowAlong";
import { jobStatus } from "./TtsJobs";
import { useSetWork } from "./workCache";

const MEDIA_TONE: Record<MediaType, string> = {
  video: "bg-[#1f2a3a] text-[#e9e1cf]",
  audio: "bg-amber-soft text-amber-text",
  pdf: "bg-danger-soft text-danger-text",
  epub: "bg-ok-soft text-ok",
  markdown: "bg-ok-soft text-ok",
  docx: "bg-ok-soft text-ok",
  text: "bg-ok-soft text-ok",
  subtitle: "bg-chip text-muted",
  image: "bg-chip text-muted",
  other: "bg-chip text-muted",
};

export function MediaTag({ type }: { type: MediaType }) {
  return <span className={cx("inline-grid h-[22px] min-w-11 shrink-0 place-items-center rounded-md px-1.5 font-mono text-[11px] font-medium", MEDIA_TONE[type])}>{t(MEDIA_LABEL[type])}</span>;
}

export const isPlayable = (type: MediaType) => type === "audio" || type === "video";

function Part({ icon, label, title, children, badge, actions, extra, testId }: { icon: ReactNode; label: string; title: string; children?: ReactNode; badge?: ReactNode; actions?: ReactNode; extra?: ReactNode; testId: string }) {
  return (
    <Card className="flex min-w-0 flex-col gap-2 p-5" data-testid={testId}>
      <h2 className="flex items-center gap-2 text-[13px] font-semibold text-amber-text">
        {icon}
        {label}
      </h2>
      <p className="text-[17px] leading-snug font-semibold break-words">{title}</p>
      {children && <div className="text-[13px] leading-relaxed break-words text-muted">{children}</div>}
      {badge && <div className="flex flex-wrap gap-2">{badge}</div>}
      {actions && <div className="mt-auto flex flex-wrap gap-2 pt-2">{actions}</div>}
      {extra}
    </Card>
  );
}

export function WorkParts({ work }: { work: WorkDetail }) {
  const act = useAct();
  const confirm = useConfirm();
  const [, navigate] = useLocation();
  const [managing, setManaging] = useState(false);
  const [pairing, setPairing] = useState(false);
  const library = useLibraries().data?.find((l) => l.id === work.libraryId);
  const { sound, ebook, attachments, conversion } = work;
  const place = work.origin === "library" && work.libraryPath != null ? t("媒体库「{name}」/{path}", { name: library?.name ?? t("媒体库|单个"), path: work.libraryPath }) : null;
  const status = conversion && jobStatus(conversion.status, conversion.sourceKind);
  const documents = (ebook ? 1 : 0) + attachments.work.length + attachments.episode.length;
  const hasVideo = work.episodes.some((e) => e.assets.some((a) => a.mediaType === "video"));

  const removeAudio = async () => {
    const id = work.episodes.flatMap((e) => e.assets).find((a) => a.origin === "generated")?.id;
    if (!id) return;
    const ok = await confirm({
      title: t("删除《{name}》的有声书？", { name: work.title }),
      body: t("转好的 {n} 章都会删掉，App 里也听不到了，不能撤销。电子书还在，以后可以再转，要从头开始。", { n: sound.files }),
      action: t("删除有声书"),
      danger: true,
    });
    if (ok) await act(() => api(`/assets/${id}`, { method: "DELETE" }), { ok: t("已删除"), invalidate: [keys.work(work.id), keys.works, keys.ttsJobs] });
  };

  const { pairedEbook, pairedInto } = work;
  /** 取消配对：接口认有声书那一边的 id */
  const unpair = async (audio: { id: string; title: string }, book: string) => {
    const ok = await confirm({
      title: t("取消配对？"),
      body: t("《{book}》会重新单独列出来，《{audio}》里就没有这份电子书了。文件都不动。", { book, audio: audio.title }),
      action: t("取消配对"),
    });
    if (ok) await act(() => api(`/works/${audio.id}/paired-ebook`, { method: "DELETE" }), { ok: t("已取消配对"), invalidate: [keys.workDetails, keys.works, keys.batches] });
  };
  const canPair = sound.kind === "own" && !ebook && !pairedEbook;
  const unpairMine = pairedEbook && (
    <Button size="sm" onClick={() => void unpair({ id: work.id, title: work.title }, pairedEbook.title ?? "")} data-testid="unpair-ebook">
      {t("取消配对")}
    </Button>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      {pairedInto && (
        <Card as="div" className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm lg:col-span-3" data-testid="paired-into">
          <p className="min-w-0 flex-[1_1_240px] break-words">
            {pairedInto.active
              ? t("这份电子书已经配给《{name}》，App 里打开那部就能读，不再单独列出这部。", { name: pairedInto.title ?? "" })
              : t("和《{name}》的配对没有生效：有一边已经不在，或者这部自己有了声音。App 里照样单独列出。", { name: pairedInto.title ?? "" })}
          </p>
          <div className="flex flex-wrap gap-2">
            {pairedInto.exists && (
              <Button size="sm" onClick={() => navigate(`/works/${pairedInto.workId}`)}>
                {t("去看那一部")}
              </Button>
            )}
            <Button size="sm" onClick={() => void unpair({ id: pairedInto.workId, title: pairedInto.title ?? "" }, work.title)} data-testid="unpair-ebook">
              {t("取消配对")}
            </Button>
          </div>
        </Card>
      )}
      <Part
        testId="part-sound"
        icon={<IconHeadphones size={16} />}
        label={t("声音")}
        title={
          sound.kind === "own"
            ? hasVideo
              ? t("你的音视频 · {n} 个文件", { n: sound.files })
              : t("你的录音 · {n} 个文件", { n: sound.files })
            : sound.kind === "generated"
              ? t("AI 合成 · {n} 章", { n: sound.files })
              : conversion
                ? t("还没转好第一章")
                : t("还没有声音")
        }
        badge={
          conversion && status ? (
            <Badge tone={status[1]} data-testid="conversion">
              {t(status[0])} · {t("{done} / {total} 章", { done: conversion.done, total: conversion.total })}
            </Badge>
          ) : sound.kind === "own" && ebook?.mediaType === "epub" ? (
            <Badge tone="ok">{t("有自己的录音，不用转")}</Badge>
          ) : null
        }
        actions={
          conversion ? (
            <>
              <Button size="sm" onClick={() => navigate("/tts")} data-testid="see-progress">
                {t("看进度")}
              </Button>
              {conversion.sourceKind === null && conversion.status !== "running" && (
                <Button size="sm" onClick={() => navigate(`/tts/new/${work.id}`)} data-testid="replace-conversion">
                  {t("换一台从头转")}
                </Button>
              )}
            </>
          ) : (
            (sound.convertible || sound.kind === "generated") && (
              <>
                {sound.convertible && (
                  <Button size="sm" variant={sound.kind === "none" ? "primary" : "outline"} onClick={() => navigate(`/tts/new/${work.id}`)} data-testid="convert-work">
                    {sound.kind === "generated" ? t("换个声音重新转") : t("转成有声书")}
                  </Button>
                )}
                {sound.kind === "generated" && (
                  <Button size="sm" variant="danger" onClick={removeAudio} data-testid="delete-audiobook">
                    {t("删除有声书")}
                  </Button>
                )}
              </>
            )
          )
        }
      >
        {sound.kind === "own" ? (
          <>
            {place && <div>{place}</div>}
            {[sound.seconds > 0 && fmtTotal(sound.seconds), fmtSize(sound.bytes)].filter(Boolean).join(" · ")}
          </>
        ) : sound.kind === "generated" ? (
          [sound.generated && `${sound.generated.worker} · ${sound.generated.voice}`, fmtTotal(sound.seconds), fmtSize(sound.bytes)].filter(Boolean).join(" · ")
        ) : conversion ? (
          `${conversion.worker} · ${conversion.voice}`
        ) : pairedInto?.active ? (
          t("用《{name}》的声音，不用转。", { name: pairedInto.title ?? "" })
        ) : sound.convertible ? (
          t("可以把电子书转成有声书，转好一章听一章。")
        ) : (
          (sound.reason?.message ?? t("还没有音频，也没有能转成声音的电子书。"))
        )}
      </Part>

      <Part
        testId="part-ebook"
        icon={<IconBookOpen size={16} />}
        label={t("电子书")}
        title={ebook ? (ebook.title ?? ebook.fileName) : (pairedEbook?.title ?? t("没有电子书"))}
        badge={pairedEbook && <Badge tone={pairedEbook.active ? "ok" : "bad"}>{pairedEbook.active ? t("配对来的") : t("配对没有生效")}</Badge>}
        extra={sound.kind === "own" && (ebook || pairedEbook?.active) && <FollowAlong work={work} />}
        actions={
          (canPair || unpairMine || documents > 0) && (
            <>
              {unpairMine}
              {canPair && (
                <Button size="sm" onClick={() => setPairing(true)} data-testid="pair-ebook">
                  {t("配一本电子书")}
                </Button>
              )}
              {(ebook || (!pairedEbook && documents > 0)) && (
                <Button size="sm" onClick={() => setManaging(true)} data-testid="choose-ebook">
                  {!ebook ? t("从附件里选") : documents > 1 ? t("换一份") : t("管理")}
                </Button>
              )}
            </>
          )
        }
      >
        {ebook ? (
          <>
            {place && sound.kind !== "own" && <div>{place}</div>}
            {[t(MEDIA_LABEL[ebook.mediaType]), work.contents && t("{n} 章", { n: work.contents.length }), fmtSize(ebook.fileSize)].filter(Boolean).join(" · ")}
            {pairedEbook && (
              <div>
                <PairedFrom pairing={pairedEbook} />
              </div>
            )}
          </>
        ) : pairedEbook ? (
          <PairedFrom pairing={pairedEbook} />
        ) : (
          <>
            {t("整部作品的文字放在这里，打开作品就能读。")}
            {canPair && <div data-testid="follow-hint">{t("配上 EPUB 电子书，还能让文字跟着录音走。")}</div>}
          </>
        )}
      </Part>

      <Part
        testId="part-attachments"
        icon={<IconClip size={16} />}
        label={t("附件|标题")}
        title={attachments.work.length ? t("{n} 份，整部作品的", { n: attachments.work.length }) : attachments.episode.length ? t("{n} 份，跟着某一集", { n: attachments.episode.length }) : t("没有附件")}
        badge={attachments.work.length > 0 && attachments.episode.length > 0 && <Badge>{t("另有 {n} 份跟着某一集", { n: attachments.episode.length })}</Badge>}
        actions={
          documents > (ebook ? 1 : 0) && (
            <Button size="sm" onClick={() => setManaging(true)} data-testid="manage-documents">
              {t("管理附件")}
            </Button>
          )
        }
      >
        {attachments.work.length > 0 ? (
          <span className="line-clamp-2">{attachments.work.map((d) => d.title ?? d.fileName).join(t("、"))}</span>
        ) : attachments.episode.length > 0 ? (
          t("在下面的目录里能看到是哪一集。")
        ) : (
          t("讲义、图表这类文档放在这里，可以属于整部作品，也可以跟着某一集。")
        )}
      </Part>

      {pairing && <PairDialog work={work} onClose={() => setPairing(false)} />}
      {managing && <DocumentsDialog work={work} onClose={() => setManaging(false)} />}
    </div>
  );
}

/** 给有声书配一本单独的电子书 */
function PairDialog({ work, onClose }: { work: WorkDetail; onClose: () => void }) {
  const act = useAct();
  const [busy, submit] = useSubmit();
  const query = usePairCandidates(work.id);
  const [picked, setPicked] = useState<string | null>(null);
  const [file, setFile] = useState("");
  const book = query.data?.find((w) => w.id === picked);
  const documentId = book?.documentId ?? (file || null);
  const save = () =>
    submit(async () => {
      if (!book) return;
      const ok = await act(() => api(`/works/${work.id}/paired-ebook`, { method: "PUT", body: { ebookWorkId: book.id, documentId } }).then(() => true), {
        ok: t("已配好"),
        invalidate: [keys.workDetails, keys.works, keys.batches],
      });
      if (ok) onClose();
    });
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={t("配一本电子书")} description={t("给《{name}》选一本电子书，在 App 里打开这一部就能听也能读。", { name: work.title })}>
      {!query.data ? (
        <QueryError queries={[query]} />
      ) : query.data.length === 0 ? (
        <p className="text-sm leading-relaxed text-muted" data-testid="no-candidates">
          {t("没有能配的电子书。配过别的、转过有声书的都不能配。先把电子书放进媒体库，或者新建一部作品上传。")}
        </p>
      ) : (
        <div className="flex flex-col gap-4" data-testid="pair-form">
          <WorkPicker
            label={t("电子书，书名相近的排在前面")}
            works={query.data}
            value={picked}
            onChange={(id) => {
              setPicked(id);
              setFile("");
            }}
          />
          {book && !book.documentId && (
            <Field label={t("里面有好几份文档，哪一份是电子书")}>
              <Select name="pair-document" value={file} onChange={(e) => setFile(e.target.value)}>
                <option value="">{t("请选择")}</option>
                {book.documents.map((d) => (
                  <option key={d.assetId} value={d.assetId}>
                    {d.fileName}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <p className="rounded-xl bg-sunken px-4 py-3 text-[13px] leading-relaxed text-muted" data-testid="pair-note">
            {t("配好以后，这本电子书会并到这里，App 里不再单独出现。文件都不动，随时能取消配对。")}
          </p>
          <div className="flex justify-end gap-2.5">
            <Button size="sm" onClick={onClose}>
              {t("取消")}
            </Button>
            <Button size="sm" variant="primary" disabled={busy || !documentId} onClick={() => void save()} data-testid="save-pair">
              {t("配成一部")}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function PairedFrom({ pairing: p }: { pairing: Pairing }) {
  const from = t("从《{name}》配过来的", { name: p.title ?? "" });
  return (
    <>
      {p.exists ? (
        <Link href={`/works/${p.workId}`} className="font-medium text-amber-text hover:underline">
          {from}
        </Link>
      ) : (
        <span>{from}</span>
      )}
      {!p.active && <div>{t("那份电子书已经不在，或者那部作品自己有了声音。")}</div>}
    </>
  );
}

// ───────────── 管理电子书和附件 ─────────────

type Place = "book" | "work" | "episode" | "alone";

function DocumentsDialog({ work, onClose }: { work: WorkDetail; onClose: () => void }) {
  const act = useAct();
  const setWork = useSetWork();
  const [busy, submit] = useSubmit();
  const [editing, setEditing] = useState<string | null>(null);
  const rows: { doc: WorkDocument; place: Place }[] = [
    ...(work.ebook ? [{ doc: work.ebook, place: "book" as const }] : []),
    ...work.attachments.work.map((doc) => ({ doc, place: "work" as const })),
    ...work.attachments.episode.map((doc) => ({ doc, place: (hostHasMedia(work, doc) ? "episode" : "alone") as Place })),
  ];
  return (
    <Modal wide open onOpenChange={(o) => !o && onClose()} title={t("电子书和附件")} description={t("看它讲的是整部作品，还是其中一集。只改在 App 里的位置，不动你的文件。")}>
      <ul className="flex flex-col gap-2.5" data-testid="documents">
        {rows.map((r) => (
          <DocumentRow key={r.doc.assetId} work={work} {...r} editing={editing === r.doc.assetId} onEdit={(on) => setEditing(on ? r.doc.assetId : null)} />
        ))}
        {rows.length === 0 && <li className="py-4 text-center text-sm text-muted">{t("没有附件")}</li>}
      </ul>
      {work.documentsPinned && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-4 text-[13px] text-muted">
          <span className="flex-[1_1_240px]">{t("位置是你手动定的，不会再自动改。")}</span>
          <Button
            size="sm"
            disabled={busy}
            data-testid="reset-documents"
            onClick={() => void submit(async () => setWork(await act(() => api<WorkDetail>(`/works/${work.id}/documents`, { method: "DELETE" }), { ok: t("已恢复自动判断") })))}
          >
            {t("恢复自动判断")}
          </Button>
        </div>
      )}
    </Modal>
  );
}

const hostHasMedia = (work: WorkDetail, doc: WorkDocument) => !!work.episodes.find((e) => e.id === doc.episodeId)?.assets.some((a) => isPlayable(a.mediaType));

function DocumentRow({ work, doc, place, editing, onEdit }: { work: WorkDetail; doc: WorkDocument; place: Place; editing: boolean; onEdit: (on: boolean) => void }) {
  const act = useAct();
  const confirm = useConfirm();
  const setWork = useSetWork();
  const [busy, submit] = useSubmit();
  const targets = work.episodes.filter((e) => e.origin === "library" && e.assets.some((a) => isPlayable(a.mediaType)));
  const [next, setNext] = useState<Place>(place);
  const [target, setTarget] = useState(place === "episode" ? doc.episodeId : (targets[0]?.id ?? ""));
  // 转成有声书的那份一直是电子书，不然转好的章对不上文字
  const converted = work.sound.generated != null || work.sound.jobId != null;
  const locked = converted && place === "book";
  const where = place === "book" ? t("电子书") : place === "work" ? t("整部作品的附件") : place === "episode" ? t("跟着「{name}」", { name: doc.episodeTitle }) : t("单独列在目录里");

  const options: { value: Place; label: string; hint: string }[] = [
    ...(converted ? [] : [{ value: "book" as const, label: t("电子书"), hint: t("整部作品的文字，只有一份") }]),
    { value: "work", label: t("整部作品的附件"), hint: t("比如人物关系图、教材") },
    ...(targets.length ? [{ value: "episode" as const, label: t("跟着某一集"), hint: t("比如这一讲的讲义") }] : []),
    ...(!hostHasMedia(work, doc) ? [{ value: "alone" as const, label: t("单独列在目录里"), hint: t("自己算一集") }] : []),
  ];
  const changed = next !== place || (next === "episode" && target !== doc.episodeId);

  const save = async () => {
    const change = next === "episode" ? { assetId: doc.assetId, place: "episode", episodeId: target } : { assetId: doc.assetId, place: next === "alone" ? "episode" : next };
    const w = await act(() => api<WorkDetail>(`/works/${work.id}/documents`, { method: "PUT", body: { changes: [change] } }), { ok: t("已保存") });
    if (!w) return;
    setWork(w);
    onEdit(false);
  };

  const remove = async () => {
    const body = locked ? t("文件会从服务器上删除，用它转好的有声书也会一起删除，不能撤销。") : t("文件会从服务器上删除，不能撤销。");
    if (!(await confirm({ title: t("删除「{name}」？", { name: doc.fileName }), body, action: t("删除"), danger: true }))) return;
    // 只装着这一份文档的那一集跟着删掉，不留一个空的
    const host = work.episodes.find((e) => e.id === doc.episodeId);
    const alone = host?.assets.length === 1 && place !== "episode";
    await act(() => api(alone ? `/episodes/${doc.episodeId}` : `/assets/${doc.assetId}`, { method: "DELETE" }), { ok: t("已删除"), invalidate: [keys.work(work.id), keys.works, keys.ttsJobs] });
  };

  return (
    <li className={cx("rounded-xl border bg-sunken", editing ? "border-amber" : "border-line-soft")} data-testid="document" data-place={place}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5">
        <MediaTag type={doc.mediaType} />
        <span className="flex min-w-0 flex-[1_1_180px] flex-col leading-snug">
          <span className="text-sm font-medium break-all">{doc.title ?? doc.fileName}</span>
          <span className="text-xs text-muted">
            <span data-testid="document-place">{where}</span> · {fmtSize(doc.fileSize)}
          </span>
        </span>
        {!locked && (
          <Button size="sm" aria-expanded={editing} onClick={() => {
              setNext(place);
              setTarget(place === "episode" ? doc.episodeId : (targets[0]?.id ?? ""));
              onEdit(!editing);
            }} data-testid="move-document">
            {editing ? t("取消") : t("改位置")}
          </Button>
        )}
        {work.origin === "upload" && (
          <IconButton label={t("删除这个文件")} tone="danger" onClick={remove} data-testid="delete-document">
            <IconTrash size={16} />
          </IconButton>
        )}
      </div>
      {locked && <p className="border-t border-line-soft px-3.5 py-2.5 text-[13px] text-muted">{t("它已经转成有声书，要换先删除有声书或取消正在转的。")}</p>}
      {editing && !locked && (
        <div className="flex flex-col gap-1 border-t border-line-soft px-3.5 py-3">
          <div role="radiogroup" aria-label={t("放在哪里")} className="flex flex-col">
            {options.map((o) => (
              <Fragment key={o.value}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                <input type="radio" name={`place-${doc.assetId}`} value={o.value} checked={next === o.value} onChange={() => setNext(o.value)} className="size-[18px] shrink-0 accent-[var(--c-amber-text)]" />
                <span>
                  {o.label} <span className="text-[13px] text-muted">{o.hint}</span>
                </span>
              </label>
              {o.value === "episode" && next === "episode" && (
                <Select aria-label={t("哪一集")} name="episode" value={target} onChange={(e) => setTarget(e.target.value)} className="mb-1.5 bg-surface">
                  {targets.map((e, i) => (
                    <option key={e.id} value={e.id}>
                      {i + 1}. {e.title}
                    </option>
                  ))}
                </Select>
              )}
              </Fragment>
            ))}
          </div>
          {next === "book" && work.ebook && place !== "book" && <p className="text-[13px] text-muted">{t("现在的电子书「{name}」会变成附件。", { name: work.ebook.fileName })}</p>}
          <Button size="sm" variant="primary" className="mt-2 self-end" disabled={busy || !changed} onClick={() => void submit(save)} data-testid="save-place">
            {t("保存")}
          </Button>
        </div>
      )}
    </li>
  );
}
