// 帮忙转有声书的电脑：添加（起名 → 生成连接命令 → 等它连上来）、改名、断开
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { fmtAgo } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useComputers } from "../queries";
import type { ComputerConnect, TtsComputer, TtsJob } from "../types";
import { Modal, useConfirm } from "../ui/feedback";
import { QueryError } from "../ui/LoadError";
import { Badge, Button, Card, Field, Input, type Tone } from "../ui/kit";
import { AddressField, SecretCode, useCopyCode } from "../ui/SecretCode";
import { useSubmit } from "../ui/submit";
import { speedText } from "./ttsShared";

const REFRESH = [keys.ttsSources, keys.ttsComputers, keys.ttsJobs];

/** 刚添加的：令牌只在这个组件的内存里，关掉就没了 */
type Created = { computer: TtsComputer; connect: ComputerConnect[] };

export function AddComputer({ onClose }: { onClose: () => void }) {
  const act = useAct();
  const [busy, submit] = useSubmit();
  const [created, setCreated] = useState<Created | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const query = useComputers(created != null);
  const { ref, copy } = useCopyCode();
  const connected = query.data?.items.find((c) => c.id === created?.computer.id)?.lastSeenAt != null;
  // 一连上，旁边的列表和选书页马上跟着变
  const client = useQueryClient();
  useEffect(() => {
    if (connected) void client.invalidateQueries({ queryKey: keys.ttsSources });
  }, [connected, client]);
  // 按钮在页面下面（手机上隔着整个列表），表单在最上面：打开就带过去
  const form = useRef<HTMLFormElement>(null);
  const shown = query.data != null;
  useEffect(() => {
    if (!shown) return;
    form.current?.closest("section")?.scrollIntoView({ block: "start" });
    form.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [shown]);
  if (!query.data) return <QueryError queries={[query]} />;
  const pick = (list: ComputerConnect[]) => list.find((c) => c.url === url) ?? list[0];
  const connect = created?.connect ?? query.data.connect;
  const command = pick(connect)?.command;

  const generate = () =>
    submit(async () => {
      const r = await act(() => api<Created>("/tts/computers", { method: "POST", body: { name: name.trim() } }), { invalidate: REFRESH });
      if (!r) return;
      setCreated({ computer: r.computer, connect: r.connect });
      const text = pick(r.connect)?.command;
      if (text) await copy(text);
    });

  return (
    <Card className="flex min-w-0 scroll-mt-4 flex-col gap-5 p-5 sm:p-7" data-testid="add-computer">
      <div className="flex flex-col gap-1">
        <h2 className="text-[19px] font-semibold">{t("添加一台电脑")}</h2>
        <p className="text-sm leading-relaxed text-muted">{t("让它帮这台服务器转有声书。它自己连过来领活，不用在路由器上设置什么；书里的文字只发给它。")}</p>
        <p className="text-sm leading-relaxed text-muted" data-testid="computer-needs">
          {t("现在只支持 Apple 芯片的 Mac（M1 或更新，建议 16 GB 内存），要先装好 uv。第一次会下载语音模型，约 1.3 GB。")}{" "}
          <a href="https://docs.astral.sh/uv/" target="_blank" rel="noreferrer" className="font-medium text-amber-text hover:underline">
            {t("怎么装 uv")}
          </a>
        </p>
      </div>
      <form
        ref={form}
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!created) void generate();
        }}
      >
        <div className="flex flex-wrap gap-3">
          <Field label={t("给它起个名字")} className="flex-[1_1_220px]">
            <Input name="computer-name" value={name} maxLength={100} disabled={created != null} onChange={(e) => setName(e.target.value)} placeholder={t("比如：书房的 Mac")} />
          </Field>
          <AddressField name="computer-url" addresses={connect} value={pick(connect)?.url} onChange={setUrl} />
        </div>
        {command && (
          <div className="flex min-w-0 flex-col gap-3">
            <h3 className="text-sm font-semibold">{t("在那台电脑的终端里运行")}</h3>
            <SecretCode text={command} codeRef={ref} testId="computer-command" />
          </div>
        )}
        {created ? (
          <>
            <p className="rounded-xl bg-amber-soft px-4 py-3 text-sm leading-relaxed text-amber-text" data-testid="computer-token-warning">
              {t("里面有密钥，关掉就看不到了。请现在就粘贴好；丢了就断开，再添加一次。")}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" onClick={() => command && void copy(command)} data-testid="copy-command">
                {t("复制")}
              </Button>
              <Button onClick={onClose} data-testid="finish-computer">
                {t("粘贴好了，关掉")}
              </Button>
              <span role="status" className="text-[13px] text-muted" data-testid="computer-status">
                {connected ? <Badge tone="ok">{t("已经连上了")}</Badge> : t("还没连上，连上后这里会显示。")}{connected && <span className="ml-2">{t("那边的终端显示 Ready 就能开始转，窗口别关。")}</span>}
              </span>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy || !name.trim()} data-testid="generate-computer">
              {t("生成并复制")}
            </Button>
            <Button onClick={onClose}>{t("取消")}</Button>
            <span className="min-w-0 flex-[1_1_220px] text-[13px] text-muted">{t("里面有密钥，只给这一次。")}</span>
          </div>
        )}
      </form>
    </Card>
  );
}

const computerBadge = (c: TtsComputer): [Key, Tone] => (!c.lastSeenAt ? ["还没连过", "off"] : !c.online ? ["不在线", "bad"] : c.currentJobId ? ["正在转", "scan"] : ["随时可用", "ok"]);

export function ComputerRow({ computer: c, jobs }: { computer: TtsComputer; jobs: TtsJob[] }) {
  const act = useAct();
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState(false);
  const badge = computerBadge(c);
  const current = jobs.find((j) => j.id === c.currentJobId);
  const waiting = c.jobs - (c.currentJobId ? 1 : 0);
  const disconnect = async () => {
    const ok = await confirm({
      title: t("断开「{name}」？", { name: c.name }),
      body: (
        <>
          <p>{t("它马上就不能再帮忙转。已经转好的有声书不受影响。")}</p>
          {c.jobs > 0 && <p className="mt-2">{t("它手上没转完的 {n} 本会停在这里。换一台要从头转；把它重新添加回来，也接不上。", { n: c.jobs })}</p>}
        </>
      ),
      action: t("断开"),
      danger: true,
    });
    if (ok) await act(() => api(`/tts/computers/${c.id}`, { method: "DELETE" }), { ok: t("已断开"), invalidate: [...REFRESH, keys.workDetails, keys.works] });
  };
  return (
    <li className="flex flex-col gap-1 border-b border-line-soft px-5 py-3.5" data-testid="computer" data-source-id={c.id}>
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate font-medium">{c.name}</span>
        <Badge tone={badge[1]}>{t(badge[0])}</Badge>
      </div>
      <p className="text-[13px] leading-relaxed break-words text-muted">
        {!c.lastSeenAt
          ? t("在那台电脑上运行连接命令就能用。命令丢了就断开，再添加一次。")
          : [
              current && t("在转《{name}》", { name: current.workTitle ?? current.fileName ?? "—" }),
              waiting > 0 && t("还有 {n} 本没转完", { n: waiting }),
              !c.online && t("{when}来过", { when: fmtAgo(c.lastSeenAt) }),
              c.voices.length > 0 && t("{n} 个声音", { n: c.voices.length }),
            ]
              .filter(Boolean)
              .join(" · ")}
      </p>
      {c.lastSeenAt && <p className="text-[13px] text-ink-2">{speedText(c.secondsPerAudioHour)}</p>}
      <div className="mt-1.5 flex gap-2">
        <Button size="sm" onClick={() => setRenaming(true)} data-testid="rename-computer">
          {t("改名")}
        </Button>
        <Button size="sm" onClick={() => void disconnect()} data-testid="disconnect-computer">
          {t("断开")}
        </Button>
      </div>
      {renaming && <RenameDialog computer={c} onClose={() => setRenaming(false)} />}
    </li>
  );
}

function RenameDialog({ computer: c, onClose }: { computer: TtsComputer; onClose: () => void }) {
  const act = useAct();
  const [busy, submit] = useSubmit();
  const [name, setName] = useState(c.name);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={t("给「{name}」改名", { name: c.name })}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(async () => {
            if (await act(() => api(`/tts/computers/${c.id}`, { method: "PATCH", body: { name: name.trim() } }), { ok: t("已保存"), invalidate: REFRESH })) onClose();
          });
        }}
      >
        <Field label={t("名称")}>
          <Input name="new-computer-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <div className="flex justify-end gap-2.5">
          <Button size="sm" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button size="sm" type="submit" variant="primary" disabled={busy || !name.trim()} data-testid="save-computer-name">
            {t("保存")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
