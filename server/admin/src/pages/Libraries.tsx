import { useState } from "react";
import { api } from "../api";
import { fmtAgo } from "../format";
import { langTag, t, type Key } from "../i18n";
import { keys, useAct, useHiddenWorks, useLibraries } from "../queries";
import type { DirEntry, DirListing, FsPlaces, Library } from "../types";
import { Switch } from "../ui/controls";
import { Modal, useConfirm, useToast } from "../ui/feedback";
import { IconAlert, IconFolder, IconLock, IconPlus, IconRefresh } from "../ui/icons";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { useSubmit } from "../ui/submit";
import { useFnosHost } from "../fnos";
import { Badge, Button, Card, cx, Empty, Field, Input, Mono, PageHeader, Progress, Select, type Tone } from "../ui/kit";

// example 也是词条：英文界面显示 Title/、Author/Title/
const DEPTHS: { value: number; label: Key; example: Key }[] = [
  { value: 1, label: "每个文件夹是一部作品", example: "书名/" },
  { value: 2, label: "先按作者分", example: "作者/书名/" },
  { value: 3, label: "分类、作者再书名", example: "分类/作者/书名/" },
];
const STATUS: Record<Library["status"], [Key, Tone]> = {
  idle: ["正常", "ok"],
  scanning: ["扫描中", "scan"],
  offline: ["离线", "bad"],
  held: ["等你确认", "bad"],
  error: ["出错", "bad"],
};

export function LibrariesPage() {
  const query = useLibraries();
  const libraries = query.data;
  const hidden = useHiddenWorks().data;
  const act = useAct();
  const [adding, setAdding] = useState(false);
  if (!libraries) return <QueryError queries={[query]} />;
  return (
    <>
      <StaleNotice query={query} />
      <PageHeader
        ornament="libraries"
        title={t("媒体库")}
        subtitle={t("把 NAS 上已有的文件夹直接变成作品：文件按自然排序成集，同名的视频和音频合并为一集，同名 PDF / EPUB 是附件，cover.jpg 是封面。只读，不会往媒体目录里写任何东西；文件改名、移动后进度不丢。")}
        actions={
          <Button variant="primary" icon={<IconPlus size={16} strokeWidth={2.2} />} onClick={() => setAdding(true)} data-testid="new-library">
            {t("添加目录")}
          </Button>
        }
      />
      {libraries.length === 0 && <Empty art="empty-libraries">{t("还没有媒体库。点「添加目录」选一个 NAS 上的文件夹。")}</Empty>}
      {libraries.map((l) => (
        <LibraryCard key={l.id} lib={l} />
      ))}

      {hidden && hidden.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="ink-title font-serif text-[21px] tracking-[0.04em]">
            {t("隐藏的作品")} <span className="text-sm font-normal text-muted">· {hidden.length}</span>
          </h2>
          <div className="relative overflow-x-auto rounded-2xl border border-line bg-surface">
            <table className="w-full min-w-[480px] border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th scope="col" className="border-b border-line-soft px-5 py-3 font-medium">{t("作品|单个")}</th>
                  <th scope="col" className="border-b border-line-soft px-5 py-3 font-medium">{t("位置")}</th>
                  <th scope="col" className="border-b border-line-soft px-5 py-3"><span className="sr-only">{t("操作")}</span></th>
                </tr>
              </thead>
              <tbody>
                {hidden.map((w) => (
                  <tr key={w.id} className="[&:not(:last-child)>td]:border-b [&>td]:border-line-soft">
                    <td className="px-5 py-3 font-medium">{w.title}</td>
                    <td className="px-5 py-3"><Mono className="text-xs text-muted">{w.libraryPath ?? ""}</Mono></td>
                    <td className="px-5 py-2 text-right">
                      <Button size="sm" data-testid="unhide" onClick={() => act(() => api(`/works/${w.id}/unhide`, { method: "POST" }), { ok: t("已恢复"), invalidate: [keys.works, keys.libraries] })}>
                        {t("恢复")}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <AddLibraryDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}

function LibraryCard({ lib: l }: { lib: Library }) {
  const act = useAct();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const scanning = l.status === "scanning";
  const scan = (body: object = {}, ok?: string) => act(() => api(`/libraries/${l.id}/scan`, { method: "POST", body }), { ok, invalidate: [keys.libraries] });
  const p = l.progress;
  const s = l.lastScan;

  return (
    <Card as="article" className={cx("flex flex-col gap-4 p-6", l.status !== "idle" && !scanning && "border-danger-line")} data-testid="library" data-library-status={l.status}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <span aria-hidden className="hidden size-12 shrink-0 place-items-center rounded-xl border border-line bg-sunken text-ink-2 sm:grid">
          <IconFolder size={24} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="ink-title font-serif text-[24px] leading-tight tracking-[0.04em]" data-testid="library-name">{l.name}</h2>
            <Badge tone={STATUS[l.status][1]} dot data-testid="library-status">{t(STATUS[l.status][0])}</Badge>
            {!l.enabled && <Badge>{t("已停用")}</Badge>}
          </div>
          <Mono className="block truncate text-muted">{l.path}</Mono>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="primary" className="px-4" disabled={scanning || !l.enabled} onClick={() => scan()} data-testid="scan">
            {t("立即扫描")}
          </Button>
          <Button size="sm" className="px-4" aria-expanded={editing} onClick={() => setEditing(!editing)} data-testid="edit-library">
            {t("设置")}
          </Button>
        </div>
      </div>

      {scanning && (
        <div className="flex flex-col gap-2">
          <div className="flex justify-between text-[13px] text-ink-2">
            <span>{p?.phase === "metadata" ? t("读取元数据（时长、章节、封面）") : t("遍历目录")}</span>
            {p?.phase === "metadata" && p.total > 0 && <span className="font-mono">{p.done.toLocaleString(langTag())} / {p.total.toLocaleString(langTag())}</span>}
          </div>
          <Progress value={p?.phase === "metadata" && p.total ? p.done / p.total : 0.04} className="h-2" label={t("扫描进度")} />
        </div>
      )}

      {(l.status === "held" || l.status === "offline" || l.status === "error") && (
        <div className="flex flex-wrap items-start gap-3.5 rounded-xl bg-danger-soft p-4">
          <IconAlert size={20} className="mt-0.5 shrink-0 text-danger" />
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1">
            <strong>{l.status === "held" ? t("这次扫描发现很多文件不见了，先没动") : l.status === "offline" ? t("目录现在读不到") : t("扫描出错了")}</strong>
            {l.statusMessage && <span className="text-sm text-danger-text">{l.statusMessage}</span>}
            {l.status === "held" && <span className="text-sm text-danger-text">{t("多半是硬盘没挂上。挂好后点「再扫一次」；确实删掉了的话，确认后对应的集和作品会从 App 里消失。")}</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="dark" onClick={() => scan()}>
              {t("再扫一次")}
            </Button>
            {l.status === "held" && (
              <Button
                size="sm"
                variant="danger"
                data-testid="confirm-deletions"
                onClick={async () => {
                  if (await confirm({ title: t("确认移除这些文件对应的作品和集？"), body: t("文件本来就已经不在了，App 里对应的集和作品会消失。"), action: t("确认移除"), danger: true }))
                    await scan({ confirmDeletions: true });
                }}
              >
                {t("确认移除…")}
              </Button>
            )}
          </div>
        </div>
      )}
      {l.status === "idle" && l.statusMessage && <p className="text-sm text-muted">{l.statusMessage}</p>}

      <div className="grid grid-cols-2 gap-y-3 rounded-xl border border-line-soft bg-sunken/70 py-3 sm:grid-cols-4 sm:divide-x sm:divide-line" data-testid="library-stats">
        <Stat label={t("作品")} value={l.works} big />
        <Stat label={t("文件")} value={l.files} big />
        <Stat label={t("文件夹怎么分")} value={DEPTHS[l.depth - 1] ? t(DEPTHS[l.depth - 1]!.example) : t("{n} 层", { n: l.depth })} />
        <Stat
          label={t("文件变化")}
          value={l.watch ? (l.watch.ok ? t("实时监听中") : t("监听失败")) : t("只靠定时扫描")}
          tone={l.watch?.ok ? "ok" : l.watch ? "bad" : undefined}
          title={l.watch?.error ?? undefined}
        />
      </div>
      {(l.lastScanAt || l.fromEnv) && (
        <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
          {l.lastScanAt && (
            <span>
              {s
                ? t("上次扫描 {ago}，用了 {seconds} 秒", { ago: fmtAgo(l.lastScanAt), seconds: (s.ms / 1000).toLocaleString(langTag(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
                : t("上次扫描 {ago}", { ago: fmtAgo(l.lastScanAt) })}
            </span>
          )}
          {s && (
            <>
              <Chip on={s.added > 0}>{t("新增 {n}", { n: s.added })}</Chip>
              <Chip>{t("移动 {n}", { n: s.moved })}</Chip>
              <Chip>{t("修改 {n}", { n: s.modified })}</Chip>
              <Chip>{t("删除 {n}", { n: s.removed })}</Chip>
            </>
          )}
          {/* 少了作品时能看出原因：这些没有扫进来 */}
          {(s?.skippedLinks ?? 0) > 0 && <span data-testid="skipped-links">{t("跳过了 {n} 个符号链接", { n: s!.skippedLinks! })}</span>}
          {(s?.skippedFiles ?? 0) > 0 && <span data-testid="skipped-files">{t("跳过了 {n} 个认不出的文件", { n: s!.skippedFiles! })}</span>}
          {l.fromEnv && <span>· {t("来自环境变量 {env}", { env: "TINGVIA_LIBRARIES" })}</span>}
        </p>
      )}
      {l.watch && !l.watch.ok && l.watch.error && <p className="text-[13px] text-danger-text">{l.watch.error}</p>}

      {editing && <LibrarySettings lib={l} onDone={() => setEditing(false)} rescan={() => scan({ reprobe: true }, t("开始重新读取元数据"))} />}
    </Card>
  );
}

function Stat({ label, value, big, tone, title }: { label: string; value: string | number; big?: boolean; tone?: "ok" | "bad"; title?: string }) {
  return (
    <div className="flex flex-col justify-center px-5" title={title}>
      <span className="text-xs text-muted">{label}</span>
      <span className={cx("font-semibold", big ? "text-[22px] leading-tight tabular-nums" : "mt-1 text-[15px]", tone === "ok" && "text-ok", tone === "bad" && "text-danger")}>
        {typeof value === "number" ? value.toLocaleString(langTag()) : value}
      </span>
    </div>
  );
}

const Chip = ({ on, children }: { on?: boolean; children: React.ReactNode }) => (
  <span className={cx("rounded-full px-2 py-px", on ? "bg-ok-soft text-ok" : "bg-chip")}>{children}</span>
);

function LibrarySettings({ lib: l, onDone, rescan }: { lib: Library; onDone: () => void; rescan: () => void }) {
  const act = useAct();
  const confirm = useConfirm();
  const [path, setPath] = useState(l.path);
  const [name, setName] = useState(l.name);
  const [depth, setDepth] = useState(l.depth);
  const [enabled, setEnabled] = useState(l.enabled);
  const [busy, submit] = useSubmit();
  return (
    <form
      className="flex flex-col gap-4 border-t border-line-soft pt-4"
      data-testid="library-settings"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await submit(() =>
          act(() => api(`/libraries/${l.id}`, { method: "PATCH", body: { ...(!l.fromEnv && { path }), name, depth, enabled } }), { ok: t("已保存"), invalidate: [keys.libraries, keys.works] }),
        );
        if (ok) onDone();
      }}
    >
      {!l.fromEnv && <LibraryPathPicker path={path} onChange={setPath} />}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("名称")}>
          <Input name="name" value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label={t("文件夹怎么分")} hint={depth !== l.depth ? t("改了之后会重新扫描，作品会按新的层级重新分组") : undefined}>
          <Select name="depth" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
            {DEPTHS.map((d) => (
              <option key={d.value} value={d.value}>
                {t("{label}（{example}）", { label: t(d.label), example: t(d.example) })}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="flex items-center gap-4 rounded-xl border border-line px-4 py-3">
        <span className="flex flex-1 flex-col">
          <span className="font-medium">{t("启用")}</span>
          <span className="text-[13px] text-muted">{t("停用后不再扫描和监听，已有作品保留。")}</span>
        </span>
        <Switch checked={enabled} onChange={setEnabled} label={t("启用这个媒体库")} />
      </div>
      <div className="flex flex-wrap justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" variant="primary" disabled={busy}>
            {t("保存")}
          </Button>
          <Button size="sm" onClick={rescan}>
            {t("重新读取元数据")}
          </Button>
        </div>
        {!l.fromEnv && (
          <Button
            size="sm"
            variant="danger"
            onClick={async () => {
              if (
                await confirm({
                  title: t("删除媒体库「{name}」？", { name: l.name }),
                  body: t("它的作品会从 App 里消失（媒体目录里的文件不受影响）。以后再添加回来会是新作品，App 里的进度接不上。"),
                  action: t("删除媒体库"),
                  danger: true,
                })
              )
                await act(() => api(`/libraries/${l.id}`, { method: "DELETE" }), { ok: t("已删除"), invalidate: [keys.libraries, keys.works] });
            }}
          >
            {t("删除媒体库…")}
          </Button>
        )}
      </div>
    </form>
  );
}

function AddLibraryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const act = useAct();
  const toast = useToast();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [depth, setDepth] = useState(1);
  const [busy, submit] = useSubmit();
  const reset = () => {
    setPath("");
    setName("");
    setDepth(1);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) reset();
      }}
      title={t("添加目录")}
      description={t("选一个 NAS 上的文件夹。Docker 里填容器内的路径，如 /media。")}
      wide
    >
      <form
        className="flex flex-col gap-4"
        data-testid="add-library"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await submit(() =>
            act(() => api("/libraries", { method: "POST", body: { path, name: name.trim() || undefined, depth } }), { ok: t("已添加，正在扫描"), invalidate: [keys.libraries] }),
          );
          if (ok) {
            onOpenChange(false);
            reset();
          }
        }}
      >
        <LibraryPathPicker
          path={path}
          onChange={setPath}
          onAuthorized={async (paths) => {
            // 飞牛的选择框里授权的目录直接加成媒体库（和在「应用设置」里授权一样），层级先按默认，之后可在设置里改
            // 全部失败时是 400，act 显示服务端给的原因；部分失败时在这里单独提示失败的那几个
            const r = await act(
              () => api<{ added: Library[]; errors: { path: string; message: string }[]; existing: string[] }>("/libraries/import", { method: "POST", body: { paths } }),
              { invalidate: [keys.libraries] },
            );
            if (!r) return;
            if (r.errors.length) toast.error(new Error(r.errors.map((e) => e.message).join("\n")));
            if (r.added.length) {
              toast(t("已添加，正在扫描"));
              onOpenChange(false);
              reset();
            } else if (!r.errors.length && r.existing.length) {
              toast(t("选的文件夹已经是媒体库了"));
              onOpenChange(false);
              reset();
            }
          }}
        />
        <Field label={t("名称（留空用文件夹名）")}>
          <Input name="name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-[13px] text-muted">{t("文件夹怎么分")}</legend>
          {DEPTHS.map((d) => (
            <label
              key={d.value}
              className={cx(
                "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[10px] border px-3 text-sm",
                depth === d.value ? "border-[1.5px] border-amber bg-amber-wash" : "border-line",
              )}
            >
              <input type="radio" name="depth" value={d.value} checked={depth === d.value} onChange={() => setDepth(d.value)} className="accent-amber" />
              <span className="min-w-0 py-2">{t(d.label)}</span>
              <code className="ml-auto shrink-0 font-mono text-xs text-muted">{t(d.example)}</code>
            </label>
          ))}
        </fieldset>
        <div className="flex justify-end gap-2.5">
          <Button onClick={() => onOpenChange(false)}>{t("取消")}</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {t("添加并扫描")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * onAuthorized：飞牛桌面里用系统选择框授权了目录之后调用（添加对话框直接加成媒体库）；
 * 不传时（修改已有媒体库的目录）把选中的第一个目录填进路径
 */
function LibraryPathPicker({ path, onChange, onAuthorized }: { path: string; onChange: (path: string) => void; onAuthorized?: (paths: string[]) => void }) {
  const toast = useToast();
  const [listing, setListing] = useState<DirListing | null>(null);
  // NAS 套件里先列共享文件夹；places 为 null 时（Docker、普通电脑）从根目录浏览
  const [places, setPlaces] = useState<FsPlaces | null>(null);
  const [locked, setLocked] = useState<DirEntry | null>(null);
  const browse = async (p: string, select = true) => {
    try {
      const r = await api<DirListing>(`/fs?path=${encodeURIComponent(p || "/")}`);
      setListing(r);
      setLocked(null);
      if (select) onChange(r.path);
    } catch (err) {
      toast.error(err);
    }
  };
  const showPlaces = async (keepLocked = false) => {
    try {
      const r = await api<FsPlaces>("/fs/places");
      setPlaces(r);
      // 不在 NAS 套件里：已经填了路径就从那里开始，否则从根目录
      if (!r.places) return browse(path.trim() || "/", false);
      setListing(null);
      // 授权后点「刷新」：已经能读的就收起说明
      setLocked((cur) => (keepLocked && cur && r.places!.some((d) => d.path === cur.path && !d.readable) ? cur : null));
    } catch (err) {
      toast.error(err);
    }
  };
  const open = (d: DirEntry) => (d.readable ? browse(d.path) : setLocked(d));
  const nas = places?.nas ?? null;
  const fnos = useFnosHost(nas);
  const pickFromFnos = async () => {
    try {
      const r = await fnos!.pickSharedFile({ title: t("选择给 Tingvia 读取的文件夹"), okText: t("授权"), sidebarGroup: ["myFiles", "otherShare", "team", "external", "favorites"] });
      // code -1：取消；1：不是管理员（「仅管理员可进行此操作」）
      if (!r || r.code === -1) return;
      if (r.code !== 0) throw new Error(r.msg || t("飞牛没有完成授权"));
      if (!r.data?.length) return;
      void showPlaces();
      if (onAuthorized) onAuthorized(r.data);
      else onChange(r.data[0]!);
    } catch (err) {
      toast.error(err);
    }
  };
  const atPlaces = places?.places && !listing;
  const rows: DirEntry[] = atPlaces ? places!.places! : (listing?.dirs ?? []);
  const shown = atPlaces || listing;
  return (
    <>
      <Field label={t("目录")}>
        <div className="flex gap-2">
          <Input name="path" value={path} onChange={(e) => onChange(e.target.value)} required placeholder={t("/volume1/有声书")} className="flex-1 font-mono text-sm" />
          <Button onClick={() => showPlaces()} data-testid="browse">
            {t("浏览…")}
          </Button>
        </div>
      </Field>
      {shown && (
        <div className="flex flex-col overflow-hidden rounded-xl border border-line bg-sunken" data-testid="picker">
          <div className="flex items-center gap-2 border-b border-line px-3.5 py-2.5 text-[13px] text-ink-2">
            <IconFolder size={14} />
            {atPlaces ? (
              <span className="font-medium">{nas === "fnos" ? t("已授权的文件夹") : t("共享文件夹")}</span>
            ) : (
              /* Windows 的最上一层是盘符列表，没有路径 */
              <span className="min-w-0 truncate font-mono">{listing!.path || t("此电脑")}</span>
            )}
            {atPlaces && (
              <div className="ml-auto flex gap-2">
                {fnos && (
                  <Button size="sm" variant="primary" icon={<IconPlus size={14} />} onClick={pickFromFnos} data-testid="fnos-pick">
                    {t("选择文件夹授权…")}
                  </Button>
                )}
                <Button size="sm" icon={<IconRefresh size={14} />} onClick={() => showPlaces(true)} data-testid="refresh-places">
                  {t("刷新")}
                </Button>
              </div>
            )}
          </div>
          <ul className="flex max-h-64 flex-col overflow-y-auto p-1.5 text-sm">
            {!atPlaces && places?.places && (
              <li>
                <button type="button" onClick={() => showPlaces()} className="flex min-h-10 w-full items-center rounded-lg px-2.5 text-muted hover:bg-surface">
                  ↑ {nas === "fnos" ? t("全部已授权的文件夹") : t("全部共享文件夹")}
                </button>
              </li>
            )}
            {!atPlaces && !places?.places && listing!.parent && (
              <li>
                <button type="button" onClick={() => browse(listing!.parent!)} className="flex min-h-10 w-full items-center rounded-lg px-2.5 text-muted hover:bg-surface">
                  ↑ {t("上一级")}
                </button>
              </li>
            )}
            {rows.map((d) => (
              <li key={d.path}>
                <button
                  type="button"
                  data-dir={d.path}
                  data-readable={d.readable ? "1" : "0"}
                  onClick={() => open(d)}
                  className={cx("flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-left hover:bg-surface", !d.readable && "text-muted", locked?.path === d.path && "bg-surface")}
                >
                  {d.readable ? <IconFolder size={14} className="shrink-0 text-faint" /> : <IconLock size={14} className="shrink-0 text-faint" />}
                  <span className={cx("truncate", atPlaces ? "max-w-[45%] shrink-0" : "min-w-0")}>{d.name}</span>
                  {/* 路径太长时从左边截，留下最后几级 */}
                  {atPlaces && (
                    <span className="min-w-0 flex-1 truncate text-left font-mono text-xs text-faint [direction:rtl]">
                      <bdi>{d.path}</bdi>
                    </span>
                  )}
                  {!d.readable && (
                    <Badge tone="soon" className="ml-auto shrink-0">
                      {t("未授权")}
                    </Badge>
                  )}
                </button>
              </li>
            ))}
            {rows.length === 0 && <li className="px-2.5 py-2 text-muted">{atPlaces ? (nas === "fnos" ? t("还没有给 Tingvia 授权文件夹") : t("没有找到共享文件夹")) : t("没有子目录")}</li>}
          </ul>
          {locked ? (
            <GrantSteps nas={nas} dir={locked} onPick={fnos ? pickFromFnos : undefined} onRefresh={() => (atPlaces ? showPlaces(true) : listing && browse(listing.path, false))} />
          ) : (
            atPlaces && <GrantSteps nas={nas} dir={null} onPick={fnos ? pickFromFnos : undefined} onRefresh={() => showPlaces()} />
          )}
        </div>
      )}
    </>
  );
}

/**
 * 没授权的文件夹怎么授权。服务以套件自己的系统用户运行，没法替用户授权。
 * dir 为 null：列表底部的「找不到想要的文件夹？」，飞牛不列没授权的文件夹，只能在这里说明
 */
function GrantSteps({ nas, dir, onRefresh, onPick }: { nas: FsPlaces["nas"]; dir: DirEntry | null; onRefresh: () => void; onPick?: () => void }) {
  const [open, setOpen] = useState(false);
  const steps: string[] =
    nas === "synology"
      ? [
          dir
            ? t("打开 DSM「控制面板 → 共享文件夹」，选中「{name}」，点「编辑」", { name: shareName(dir.path) })
            : t("打开 DSM「控制面板 → 共享文件夹」，选中放媒体的共享文件夹，点「编辑」"),
          t("切到「权限」，左上角下拉选「系统内部用户」"),
          t("找到 tingvia，勾选「只读」，保存"),
        ]
      : nas === "fnos"
        ? [t("打开飞牛「应用中心」，在已安装的应用里找到 Tingvia，进入「应用设置」"), t("在「授权目录」里添加放媒体的文件夹，权限选「只读」，保存")]
        : [t("Tingvia 服务没有权限读取这个文件夹，请在系统里给运行服务的用户加上读取权限")];
  if (!dir && !open) {
    return (
      <div className="border-t border-line px-3.5 py-2.5 text-[13px]">
        <button type="button" onClick={() => setOpen(true)} className="text-muted underline-offset-2 hover:text-ink hover:underline" data-testid="grant-help">
          {t("找不到想要的文件夹？")}
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 border-t border-line px-3.5 py-3 text-[13px]" data-testid="grant-steps">
      <p className="flex items-center gap-1.5 font-medium text-ink">
        <IconLock size={14} />
        {dir ? t("Tingvia 还不能读「{name}」", { name: dir.name }) : t("先给 Tingvia 授权要读的文件夹")}
      </p>
      <ol className="list-decimal pl-5 text-ink-2">
        {steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <p className="text-muted">
        {nas === "fnos" ? t("Tingvia 只读扫描，不会修改你的文件。授权后会自动加成媒体库，也可以点「刷新」后在这里选。") : t("Tingvia 只读扫描，不会修改你的文件。授权后点「刷新」。")}
      </p>
      {nas === "fnos" && !onPick && <p className="text-muted">{t("在飞牛桌面里打开 Tingvia（不是单独的浏览器标签页），可以直接弹出飞牛的文件夹选择框授权（需要 fnOS 1.2.0401 以上）。")}</p>}
      <div className="flex gap-2">
        {onPick && (
          <Button size="sm" variant="primary" icon={<IconPlus size={14} />} onClick={onPick}>
            {t("选择文件夹授权…")}
          </Button>
        )}
        <Button size="sm" icon={<IconRefresh size={14} />} onClick={onRefresh}>
          {t("刷新")}
        </Button>
      </div>
    </div>
  );
}

/** /volume1/有声书/子目录 → 有声书（群晖在共享文件夹这一层授权） */
const shareName = (path: string) => path.split("/").filter(Boolean)[1] ?? path;
