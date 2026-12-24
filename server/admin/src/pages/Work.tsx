import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, useLocation } from "wouter";
import { api, holdPage, upload, coverSrc } from "../api";
import { fmtDur, fmtSize, fmtTotal, KIND_LABEL, MEDIA_LABEL, ROLE_LABEL, swap } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useLibraries, useWork } from "../queries";
import type { Asset, AssetRole, Episode, MediaType, WorkDetail, WorkKind } from "../types";
import { DropZone, Menu, SortableList } from "../ui/controls";
import { Cover } from "../ui/Cover";
import { useConfirm, useToast } from "../ui/feedback";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { isComposing, useSubmit } from "../ui/submit";
import { IconBack, IconChevron, IconPlus, IconTrash } from "../ui/icons";
import { Badge, Button, Card, cx, Field, IconButton, Input, inputClass, Mono, Progress, Select, Textarea } from "../ui/kit";

const OVERRIDE_LABEL: Record<string, Key> = { title: "标题", author: "作者", kind: "类型", series: "系列", cover: "封面" };

export function WorkPage({ id }: { id: string }) {
  const query = useWork(id);
  const work = query.data;
  if (!work) return <QueryError queries={[query]} />;
  // 切回这个标签页时会后台刷新：失败了也不能把表单卸掉，没保存的修改会丢
  return (
    <>
      <StaleNotice query={query} />
      <MetaSection work={work} />
      <EpisodesSection work={work} />
      <DangerZone work={work} />
    </>
  );
}

/** 把服务端返回的作品放进缓存，作品列表也跟着刷新 */
function useSetWork() {
  const qc = useQueryClient();
  return (w: WorkDetail | null | undefined) => {
    if (!w) return;
    qc.setQueryData(keys.work(w.id), w);
    qc.invalidateQueries({ queryKey: keys.works });
  };
}

// ───────────── 元数据 ─────────────

type Draft = {
  title: string;
  subtitle: string;
  author: string;
  narrator: string;
  kind: WorkKind;
  tags: string[];
  seriesName: string;
  seriesIndex: string;
  description: string;
};

const draftOf = (w: WorkDetail): Draft => ({
  title: w.title,
  subtitle: w.subtitle ?? "",
  author: w.author ?? "",
  narrator: w.narrator ?? "",
  kind: w.kind,
  tags: w.tags,
  seriesName: w.seriesName ?? "",
  seriesIndex: w.seriesIndex == null ? "" : String(w.seriesIndex),
  description: w.description ?? "",
});

const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

function MetaSection({ work }: { work: WorkDetail }) {
  const act = useAct();
  const toast = useToast();
  const setWork = useSetWork();
  const lib = work.origin === "library";
  const libName = useLibraries().data?.find((l) => l.id === work.libraryId)?.name;
  const [base, setBase] = useState(() => draftOf(work));
  const [draft, setDraft] = useState(base);
  const dirty = !sameDraft(draft, base);
  // 别处改了作品（加集、恢复扫描结果）：没在编辑时跟上服务端
  useEffect(() => {
    const next = draftOf(work);
    if (!dirty) setDraft(next);
    setBase(next);
  }, [work.updatedAt]);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const coverInput = useRef<HTMLInputElement>(null);
  const [busy, submit] = useSubmit();

  const save = async () => {
    if (!draft.title.trim()) return toast.error(new Error(t("标题不能为空")));
    const index = draft.seriesIndex.trim() === "" ? null : Number(draft.seriesIndex);
    if (index !== null && !Number.isFinite(index)) return toast.error(new Error(t("卷号要是数字，比如 2 或 2.5")));
    const v = (s: string) => s.trim() || null;
    const saved = await act(
      () =>
        api<WorkDetail>(`/works/${work.id}`, {
          method: "PATCH",
          body: {
            title: draft.title,
            subtitle: v(draft.subtitle),
            author: v(draft.author),
            narrator: v(draft.narrator),
            description: v(draft.description),
            kind: draft.kind,
            tags: draft.tags,
            seriesName: v(draft.seriesName),
            seriesIndex: index,
          },
        }),
      { ok: t("已保存") },
    );
    if (saved) {
      setDraft(draftOf(saved));
      setBase(draftOf(saved));
      setWork(saved);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Link href="/works" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-amber-text">
          <IconBack size={16} />
          {t("全部作品")}
        </Link>
        <div className="flex items-center gap-3">
          {dirty && <span className="text-[13px] text-muted">{t("有未保存的修改")}</span>}
          <Button variant="primary" onClick={() => void submit(save)} disabled={busy || !dirty} data-testid="save-work">
            {t("保存")}
          </Button>
        </div>
      </div>

      {lib && (
        <Card className="flex flex-col gap-1.5 border-amber/60 px-6 py-4" data-testid="library-note">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <strong>{t("来自媒体库「{name}」", { name: libName ?? t("媒体库|单个") })}</strong>
            <Mono className="text-muted">{work.libraryPath}</Mono>
          </div>
          <p className="text-[13px] text-muted">
            {t("集和文件由文件夹决定，要增删请直接改媒体目录里的文件，Tingvia 会自动重新扫描。这里可以改标题、作者、简介等信息，改过的不会被扫描覆盖。")}
          </p>
          {work.overrides.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-3 text-sm">
              <span data-testid="overrides">{t("已手动修改：{fields}", { fields: work.overrides.map((k) => (OVERRIDE_LABEL[k] ? t(OVERRIDE_LABEL[k]) : k)).join(t("、")) })}</span>
              <Button
                size="sm"
                data-testid="reset-overrides"
                onClick={async () => setWork(await act(() => api<WorkDetail>(`/works/${work.id}/reset-overrides`, { method: "POST" }), { ok: t("已恢复成扫描结果") }))}
              >
                {t("恢复成扫描结果")}
              </Button>
            </div>
          )}
        </Card>
      )}

      <Card className="flex flex-wrap gap-8 p-5 sm:p-7">
        <div data-cover-hero className="flex w-[200px] shrink-0 flex-col gap-3">
          <Cover work={work} src={coverSrc(work)} size="lg" shape="book" className="w-[200px]" />
          <Button size="sm" onClick={() => coverInput.current?.click()}>
            {t("更换封面")}
          </Button>
          <input
            ref={coverInput}
            type="file"
            hidden
            accept="image/jpeg,image/png,image/webp"
            data-testid="cover-file"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) setWork(await act(() => upload<WorkDetail>(`/works/${work.id}/cover`, f), { ok: t("封面已更换") }));
            }}
          />
          {!work.coverUrl && <p className="text-xs leading-relaxed text-muted">{t("没有封面时，App 用书名和印章生成书封，和这里一样。")}</p>}
        </div>

        <form
          className="flex min-w-0 flex-[1_1_420px] flex-col gap-[18px]"
          data-testid="work-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(save);
          }}
        >
          <div className="flex flex-col gap-1">
            <input
              aria-label={t("标题")}
              name="title"
              value={draft.title}
              onChange={(e) => set("title", e.target.value)}
              className="ink-title w-full min-w-0 rounded-md bg-transparent font-serif text-[32px] leading-tight tracking-[0.04em] text-ink outline-none focus-visible:ring-2 focus-visible:ring-amber/40"
            />
            <input
              aria-label={t("副标题")}
              name="subtitle"
              value={draft.subtitle}
              onChange={(e) => set("subtitle", e.target.value)}
              placeholder={t("添加副标题")}
              className="w-full min-w-0 rounded-md bg-transparent text-muted outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-amber/40"
            />
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-x-4 gap-y-3.5">
            <Field label={t("作者")}>
              <Input name="author" value={draft.author} onChange={(e) => set("author", e.target.value)} />
            </Field>
            <Field label={t("演播 / 讲者")}>
              <Input name="narrator" value={draft.narrator} onChange={(e) => set("narrator", e.target.value)} placeholder={t("和作者相同")} />
            </Field>
            <Field label={t("类型")}>
              <Select name="kind" value={draft.kind} onChange={(e) => set("kind", e.target.value as WorkKind)}>
                {Object.entries(KIND_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {t(v)}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="flex min-w-0 flex-col gap-1.5 text-[13px] text-muted">
              <span>{t("系列 · 卷号")}</span>
              <div className="grid grid-cols-[1fr_4rem] gap-2">
                <Input aria-label={t("系列")} name="seriesName" value={draft.seriesName} onChange={(e) => set("seriesName", e.target.value)} />
                <Input
                  aria-label={t("卷号")}
                  name="seriesIndex"
                  inputMode="decimal"
                  value={draft.seriesIndex}
                  onChange={(e) => set("seriesIndex", e.target.value.replace(/[^\d.]/g, ""))}
                  className="text-center"
                />
              </div>
            </div>
          </div>
          <TagsInput tags={draft.tags} onChange={(t) => set("tags", t)} />
          <Field label={t("简介")}>
            <Textarea name="description" rows={3} value={draft.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          {/* 回车提交表单 */}
          <button type="submit" hidden />
        </form>
      </Card>
    </>
  );
}

function TagsInput({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const [text, setText] = useState("");
  const commit = () => {
    const added = text.split(/[,，、]/).map((t) => t.trim()).filter((t) => t && !tags.includes(t)); // i18n-ignore
    if (added.length) onChange([...tags, ...added]);
    setText("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(e)) return;
    if (e.key === "Enter" || e.key === "," || e.key === "，") { // i18n-ignore 中文逗号也能分隔标签
      e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && !text && tags.length) onChange(tags.slice(0, -1));
  };
  return (
    <div className="flex flex-col gap-1.5 text-[13px] text-muted">
      <span id="tags-label">{t("标签")}</span>
      <div className={cx(inputClass, "flex min-h-[42px] flex-wrap items-center gap-1.5 px-2 py-1.5 focus-within:border-amber focus-within:bg-surface")}>
        {tags.map((tag) => (
          <span key={tag} className="inline-flex items-center gap-0.5 rounded-full bg-chip py-0.5 pr-0.5 pl-2.5 text-[13px] text-ink" data-testid="tag">
            {tag}
            <button type="button" aria-label={t("移除标签 {tag}", { tag })} onClick={() => onChange(tags.filter((x) => x !== tag))} className="grid size-[22px] place-items-center rounded-full text-muted hover:bg-surface hover:text-ink">
              ×
            </button>
          </span>
        ))}
        <input
          aria-labelledby="tags-label"
          name="tags"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onBlur={commit}
          placeholder={tags.length ? "" : t("输入后回车，多个用逗号隔开")}
          className="min-w-20 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-faint"
        />
      </div>
    </div>
  );
}

// ───────────── 集 ─────────────

/** 没传上去的文件，留着让人重试。index：批量建集时它该排第几（重试后还在原来的位置）；ep：往已有的集里加的文件 */
type FailedUpload = { file: File; error: string } & ({ kind: "bulk"; index: number } | { kind: "episode"; ep: { id: string; title: string } });

type UploadState = { name: string; progress: number; index?: number; total?: number };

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

function MediaTag({ type }: { type: MediaType }) {
  return <span className={cx("inline-grid h-[22px] min-w-11 shrink-0 place-items-center rounded-md px-1.5 font-mono text-[11px] font-medium", MEDIA_TONE[type])}>{t(MEDIA_LABEL[type])}</span>;
}

function EpisodesSection({ work }: { work: WorkDetail }) {
  const qc = useQueryClient();
  const act = useAct();
  const toast = useToast();
  const setWork = useSetWork();
  const lib = work.origin === "library";
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(work.episodes.length <= 3 ? work.episodes.map((e) => e.id) : []));
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState<UploadState | null>(null);
  const [uploads, setUploads] = useState<Record<string, UploadState>>({});
  const [failed, setFailed] = useState<FailedUpload[]>([]);
  const [addingBusy, submitEpisode] = useSubmit();
  const total = work.episodes.reduce((s, e) => s + (e.duration ?? 0), 0);

  const toggle = (id: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const reorder = (eps: Episode[]) => {
    setWork({ ...work, episodes: eps });
    // 先按新顺序显示；失败了重新拉取，退回服务端的顺序
    return act(() => api<WorkDetail>(`/works/${work.id}/episodes/reorder`, { method: "POST", body: { ids: eps.map((e) => e.id) } })).then((w) =>
      w ? setWork(w) : qc.invalidateQueries({ queryKey: keys.work(work.id) }),
    );
  };

  const uploadTo = async (ep: { id: string; title: string }, files: File[]) => {
    setExpanded((s) => new Set(s).add(ep.id));
    let latest: WorkDetail | undefined;
    const release = holdPage();
    for (const f of files) {
      setUploads((u) => ({ ...u, [ep.id]: { name: f.name, progress: 0 } }));
      try {
        latest = await upload<WorkDetail>(`/episodes/${ep.id}/assets?fileName=${encodeURIComponent(f.name)}`, f, (p) => setUploads((u) => ({ ...u, [ep.id]: { name: f.name, progress: p } })));
      } catch (err) {
        setFailed((list) => [...list, { kind: "episode", ep, file: f, error: (err as Error).message }]);
      }
    }
    release();
    setUploads(({ [ep.id]: _, ...rest }) => rest);
    setWork(latest);
  };

  /** 批量建集：按文件名自然排序，每个文件一集，集名是去掉扩展名的文件名 */
  const bulkUpload = (files: File[]) => {
    const list = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    // 序号先排好：中间有文件失败时给它留着位置，重试成功后还插在原来的地方
    const first = Math.max(0, ...work.episodes.map((e) => e.index)) + 1;
    // 之前失败、还没重试的也占着序号
    const start = Math.max(first, ...failed.map((f) => (f.kind === "bulk" ? f.index + 1 : 0)));
    return uploadEpisodes(list.map((file, i) => ({ file, index: start + i })));
  };

  const uploadEpisodes = async (items: { file: File; index: number }[]) => {
    const release = holdPage();
    let latest: WorkDetail | undefined;
    for (const [i, { file: f, index }] of items.entries()) {
      const progress = (p: number) => setBulk({ name: f.name, progress: p, index: i + 1, total: items.length });
      progress(0);
      let epId: string | undefined;
      try {
        const created = await api<WorkDetail>(`/works/${work.id}/episodes`, { method: "POST", body: { title: f.name.replace(/\.[^.]+$/, ""), index } });
        const known = new Set((latest ?? work).episodes.map((e) => e.id));
        // 按序号排，新建的不一定在最后；同一个序号可能有别人刚加的，认准还没见过、没有文件的那个
        epId = created.episodes.find((e) => e.index === index && !known.has(e.id) && e.assets.length === 0)?.id;
        if (!epId) throw new Error(t("请求失败（{status}）", { status: 500 }));
        latest = await upload<WorkDetail>(`/episodes/${epId}/assets?fileName=${encodeURIComponent(f.name)}`, f, progress);
      } catch (err) {
        // 刚建的集里没有文件：删掉，不留一个放不了的空集给听众看到
        if (epId) latest = (await removeEmptyEpisode(epId)) ?? latest;
        setFailed((list) => [...list, { kind: "bulk", index, file: f, error: (err as Error).message }]);
      }
    }
    release();
    setBulk(null);
    setWork(await api<WorkDetail>(`/works/${work.id}`).catch(() => latest));
  };

  /** 删掉没传成文件的集。断网时删不掉：隔一会儿再试几次。返回删完之后的作品 */
  const removeEmptyEpisode = async (id: string): Promise<WorkDetail | undefined> => {
    for (const wait of [0, 1000, 3000]) {
      await new Promise((r) => setTimeout(r, wait));
      try {
        const now = await api<WorkDetail>(`/works/${work.id}`);
        const ep = now.episodes.find((e) => e.id === id);
        if (!ep) return now;
        await api(`/episodes/${id}`, { method: "DELETE" });
        return { ...now, episodes: now.episodes.filter((e) => e.id !== id) };
      } catch {}
    }
    return undefined;
  };

  const retryFailed = async () => {
    const list = failed;
    setFailed([]);
    const byEpisode = new Map<string, { ep: { id: string; title: string }; files: File[] }>();
    for (const f of list) {
      if (f.kind !== "episode") continue;
      const group = byEpisode.get(f.ep.id) ?? { ep: f.ep, files: [] };
      group.files.push(f.file);
      byEpisode.set(f.ep.id, group);
    }
    for (const { ep, files } of byEpisode.values()) await uploadTo(ep, files);
    const bulkItems = list.filter((f) => f.kind === "bulk");
    if (bulkItems.length) await uploadEpisodes(bulkItems);
  };

  const row = (ep: Episode, i: number, handle?: React.ReactNode) => (
    <EpisodeRow
      key={ep.id}
      work={work}
      ep={ep}
      index={i}
      handle={handle}
      expanded={expanded.has(ep.id)}
      onToggle={() => toggle(ep.id)}
      upload={uploads[ep.id]}
      onUpload={(files) => uploadTo(ep, files)}
      onMove={(d) => reorder(swap(work.episodes, i, i + d))}
    />
  );

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line-soft px-6 py-5">
        <div className="flex items-baseline gap-2.5">
          <h2 className="ink-title font-serif text-[22px] tracking-[0.04em]">{t("集|标题")}</h2>
          <span className="text-sm text-muted">
            {t("{n} 集", { n: work.episodes.length })}
            {total > 0 && " · " + t("共 {duration}", { duration: fmtTotal(total) })}
          </span>
        </div>
        {!lib && (
          <Button size="sm" icon={<IconPlus size={16} />} onClick={() => setAdding(true)}>
            {t("添加一集")}
          </Button>
        )}
      </div>

      {!lib && (
        <div className="flex flex-col gap-3 border-b border-line-soft px-6 py-4">
          {adding && (
            <form
              className="flex flex-wrap gap-2.5"
              data-testid="new-episode"
              onSubmit={async (e) => {
                e.preventDefault();
                const input = e.currentTarget.elements.namedItem("title") as HTMLInputElement;
                const w = await submitEpisode(() => act(() => api<WorkDetail>(`/works/${work.id}/episodes`, { method: "POST", body: { title: input.value } })));
                if (w) {
                  setWork(w);
                  setExpanded((s) => new Set(s).add(w.episodes.at(-1)!.id));
                  input.value = "";
                }
              }}
            >
              <Input name="title" placeholder={t("新一集的标题")} required autoFocus className="flex-[1_1_240px]" />
              <Button type="submit" variant="dark" disabled={addingBusy}>
                {t("添加")}
              </Button>
              <Button onClick={() => setAdding(false)}>{t("完成")}</Button>
            </form>
          )}
          {bulk ? (
            <div className="flex flex-col gap-2 text-sm text-muted" data-testid="bulk-progress">
              <span>
                {t("正在上传（{index}/{total}）{file}", { index: bulk.index ?? 1, total: bulk.total ?? 1, file: bulk.name })}
              </span>
              <Progress value={bulk.progress} label={t("上传进度")} />
            </div>
          ) : (
            <DropZone onFiles={bulkUpload} testId="bulk-file">
              {t("批量建集：拖入文件，或点击选择（每个文件一集，按文件名排序）")}
            </DropZone>
          )}
          {failed.length > 0 && (
            <div role="alert" className="flex flex-col gap-2.5 rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger-text" data-testid="upload-failed">
              <strong>{t("{n} 个文件没传上去", { n: failed.length })}</strong>
              <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                {failed.map((f, i) => (
                  <li key={i} className="break-all">
                    {t("{file}：{error}", { file: f.file.name, error: f.error })}
                  </li>
                ))}
              </ul>
              <div className="flex gap-2">
                <Button size="sm" variant="dark" onClick={() => void retryFailed()} disabled={bulk != null || Object.keys(uploads).length > 0} data-testid="retry-uploads">
                  {t("重试失败的文件")}
                </Button>
                <Button size="sm" onClick={() => setFailed([])}>
                  {t("不传了")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {work.episodes.length === 0 ? (
        <p className="px-6 py-8 text-center text-sm text-muted">{t("还没有集。")}</p>
      ) : lib ? (
        <ol>{work.episodes.map((ep, i) => <li key={ep.id}>{row(ep, i)}</li>)}</ol>
      ) : (
        <SortableList items={work.episodes} onReorder={reorder} renderItem={(ep, i, handle) => row(ep, i, handle)} />
      )}
    </Card>
  );
}

function EpisodeRow({
  work,
  ep,
  index,
  handle,
  expanded,
  onToggle,
  upload,
  onUpload,
  onMove,
}: {
  work: WorkDetail;
  ep: Episode;
  index: number;
  handle?: React.ReactNode;
  expanded: boolean;
  onToggle: () => void;
  upload?: UploadState;
  onUpload: (files: File[]) => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const act = useAct();
  const confirm = useConfirm();
  const setWork = useSetWork();
  const lib = work.origin === "library";
  const [renaming, setRenaming] = useState(false);
  const kinds = [...new Set(ep.assets.map((a) => a.mediaType))];

  // 回车、Esc 之后输入框被拿掉，浏览器还会再报一次失焦：一次改名只处理一回，Esc 也不能被失焦当成确认
  const renameDone = useRef(false);
  const startRename = () => {
    renameDone.current = false;
    setRenaming(true);
  };
  const rename = async (title: string | null) => {
    if (renameDone.current) return;
    renameDone.current = true;
    setRenaming(false);
    if (title === null) return;
    if (!title.trim() || title === ep.title) return;
    setWork(await act(() => api<WorkDetail>(`/episodes/${ep.id}`, { method: "PATCH", body: { title } })));
  };

  return (
    <div className="border-b border-line-soft last:border-b-0" data-testid="episode" data-episode-id={ep.id}>
      <div className={cx("flex items-center gap-3 py-2.5 pr-4", lib ? "pl-5" : "pl-2")}>
        {handle}
        <span className="w-7 shrink-0 font-mono text-[13px] text-faint">{String(index + 1).padStart(2, "0")}</span>
        {renaming ? (
          <input
            autoFocus
            aria-label={t("这一集的标题")}
            defaultValue={ep.title}
            data-testid="rename-input"
            onBlur={(e) => rename(e.target.value)}
            onKeyDown={(e) => {
              if (isComposing(e)) return;
              if (e.key === "Enter") void rename(e.currentTarget.value);
              if (e.key === "Escape") void rename(null);
            }}
            className={cx(inputClass, "h-10 flex-1")}
          />
        ) : (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            data-testid="ep-toggle"
            className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left"
          >
            <span className="font-semibold" data-testid="ep-title">
              {ep.title}
            </span>
            {ep.duration != null && <span className="text-[13px] text-muted">{fmtDur(ep.duration)}</span>}
            <span className="flex gap-1.5">
              {kinds.map((k) => (
                <MediaTag key={k} type={k} />
              ))}
            </span>
            {ep.assets.length === 0 && <span className="text-[13px] text-faint">{t("还没有文件")}</span>}
            <IconChevron size={14} className={cx("ml-auto shrink-0 text-faint transition", expanded && "rotate-90")} />
          </button>
        )}
        {upload && (
          <span className="flex items-center gap-2 text-[13px] whitespace-nowrap text-muted">
            <Progress value={upload.progress} className="w-24" label={t("上传 {file}", { file: upload.name })} />
            {Math.round(upload.progress * 100)}%
          </span>
        )}
        {!lib && (
          <Menu
            items={[
              { label: t("重命名"), onSelect: startRename },
              { label: t("上移"), onSelect: () => onMove(-1), disabled: index === 0 },
              { label: t("下移"), onSelect: () => onMove(1), disabled: index === work.episodes.length - 1 },
              {
                label: t("删除这一集"),
                danger: true,
                onSelect: async () => {
                  if (!(await confirm({ title: t("删除「{name}」？", { name: ep.title }), body: t("这一集和它的 {n} 个文件会一起删除，不能撤销。", { n: ep.assets.length }), action: t("删除"), danger: true }))) return;
                  await act(() => api(`/episodes/${ep.id}`, { method: "DELETE" }), { invalidate: [keys.work(work.id), keys.works] });
                },
              },
            ]}
          />
        )}
      </div>

      {expanded && (
        <div className={cx("flex flex-col gap-2 pr-6 pb-5", lib ? "pl-16" : "pl-6 sm:pl-[76px]")}>
          {ep.assets.map((a) => (lib ? <LibraryAssetRow key={a.id} asset={a} /> : <AssetRow key={a.id} work={work} asset={a} />))}
          {!lib && (
            <>
              <DropZone onFiles={onUpload} testId="episode-file">
                {t("拖入文件，或点击选择 — 视频、音频、PDF、EPUB、Word（.docx）、TXT 都可以")}
              </DropZone>
              <p className="text-xs leading-relaxed text-muted">{t("同一进度组的音视频共用播放进度（比如视频和它的音频版）；PDF、EPUB 这类附件不参与播放。")}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function assetInfo(a: Asset) {
  return [fmtSize(a.fileSize), a.duration ? fmtDur(a.duration) : null, a.chapters?.length ? t("{n} 章", { n: a.chapters.length }) : null].filter(Boolean).join(" · ");
}

function AssetRow({ work, asset: a }: { work: WorkDetail; asset: Asset }) {
  const act = useAct();
  const confirm = useConfirm();
  const setWork = useSetWork();
  const [group, setGroup] = useState(a.timelineGroup ?? "");
  useEffect(() => setGroup(a.timelineGroup ?? ""), [a.timelineGroup]);
  const patch = async (body: { role?: AssetRole; timelineGroup?: string | null }) => setWork(await act(() => api<WorkDetail>(`/assets/${a.id}`, { method: "PATCH", body })));

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line-soft bg-sunken px-3 py-2.5" data-testid="asset">
      <MediaTag type={a.mediaType} />
      <span className="flex min-w-0 flex-[1_1_220px] flex-col leading-snug">
        <span className="truncate text-sm font-medium">{a.title ?? a.fileName}</span>
        <span className="text-xs text-muted">{assetInfo(a)}</span>
      </span>
      <label className="flex items-center gap-1.5 text-xs text-muted">
        {t("用途")}
        <select
          name="role"
          value={a.role}
          onChange={(e) => patch({ role: e.target.value as AssetRole })}
          className="h-9 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink"
        >
          {Object.entries(ROLE_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {t(v)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-xs text-muted" title={t("同组的音视频共用播放进度")}>
        {t("进度组")}
        <input
          name="timelineGroup"
          value={group}
          placeholder="—"
          onChange={(e) => setGroup(e.target.value)}
          onBlur={() => group.trim() !== (a.timelineGroup ?? "") && patch({ timelineGroup: group.trim() || null })}
          onKeyDown={(e) => e.key === "Enter" && !isComposing(e) && e.currentTarget.blur()}
          className="h-9 w-16 rounded-lg border border-line bg-surface px-2 text-center font-mono text-[13px] text-ink"
        />
      </label>
      <IconButton
        label={t("删除这个文件")}
        tone="danger"
        data-testid="delete-asset"
        onClick={async () => {
          if (!(await confirm({ title: t("删除「{name}」？", { name: a.fileName }), body: t("文件会从服务器上删除，不能撤销。"), action: t("删除"), danger: true }))) return;
          await act(() => api(`/assets/${a.id}`, { method: "DELETE" }), { invalidate: [keys.work(work.id), keys.works] });
        }}
      >
        <IconTrash size={16} />
      </IconButton>
    </div>
  );
}

function LibraryAssetRow({ asset: a }: { asset: Asset }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line-soft bg-sunken px-3 py-2.5" data-testid="asset">
      <MediaTag type={a.mediaType} />
      <span className="flex min-w-0 flex-[1_1_220px] flex-col leading-snug">
        <span className="truncate text-sm font-medium">{a.fileName}</span>
        <span className="text-xs text-muted">{assetInfo(a)}</span>
      </span>
      <Badge>{t(ROLE_LABEL[a.role])}</Badge>
    </div>
  );
}

// ───────────── 删除 / 隐藏 ─────────────

function DangerZone({ work }: { work: WorkDetail }) {
  const act = useAct();
  const confirm = useConfirm();
  const [, navigate] = useLocation();
  const lib = work.origin === "library";
  const files = work.episodes.reduce((n, e) => n + e.assets.length, 0);
  return (
    <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-danger-line bg-danger-soft px-6 py-5">
      <div className="flex flex-col gap-0.5">
        <strong>{lib ? t("隐藏作品") : t("删除作品")}</strong>
        <span className="text-[13px] text-danger-text">
          {lib
            ? t("App 里将看不到它，媒体目录里的文件不会被删除。之后可以在「媒体库」页恢复。")
            : t("连同 {episodes} 集和全部 {files} 个文件一起删除，不能撤销。", { episodes: work.episodes.length, files })}
        </span>
      </div>
      <Button
        variant="danger"
        size="sm"
        data-testid="delete-work"
        onClick={async () => {
          const ok = await confirm(
            lib
              ? { title: t("隐藏「{name}」？", { name: work.title }), body: t("App 里将看不到它，媒体目录里的文件不会被删除。"), action: t("隐藏") }
              : { title: t("删除「{name}」？", { name: work.title }), body: t("作品和全部文件都会删除，不能撤销。"), action: t("删除"), danger: true },
          );
          if (!ok) return;
          const done = await act(() => api(`/works/${work.id}`, { method: "DELETE" }).then(() => true), {
            ok: lib ? t("已隐藏") : t("已删除"),
            invalidate: [keys.works],
          });
          if (done) navigate("/works");
        }}
      >
        {lib ? t("隐藏作品…") : t("删除作品…")}
      </Button>
    </section>
  );
}
