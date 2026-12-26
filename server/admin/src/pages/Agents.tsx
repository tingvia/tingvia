// Agent：接入 Claude Code、Codex 这样的助手（选权限 → 选用的是哪种 → 生成命令），已接入的能断开
import { useState } from "react";
import { useLocation } from "wouter";
import { api } from "../api";
import { fmtAgo } from "../format";
import { t, type Key } from "../i18n";
import { keys, useAct, useAgents } from "../queries";
import type { Agent, AgentClient, AgentConnect, AgentPermission } from "../types";
import { useConfirm } from "../ui/feedback";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { Badge, Button, Card, Field, Input, PageHeader, Segmented } from "../ui/kit";
import { AddressField, SecretCode, useCopyCode } from "../ui/SecretCode";
import { useSubmit } from "../ui/submit";
import { agentName, CLIENT_LABEL } from "./agentShared";

/** 刚生成的：密钥只在这个组件的内存里，离开页面就没了 */
type Created = { agent: Agent; connect: AgentConnect[] };

export function AgentsPage() {
  const [, navigate] = useLocation();
  const [created, setCreated] = useState<Created | null>(null);
  const query = useAgents(created != null);
  if (!query.data) return <QueryError queries={[query]} />;
  const { connect } = query.data;
  const items = query.data.items.filter((a) => !a.revokedAt);
  return (
    <>
      <StaleNotice query={query} />
      <PageHeader
        title={t("Agent")}
        subtitle={t("让 Claude Code、Codex 这样的助手帮你整理书库、转有声书。")}
        actions={
          <Button onClick={() => navigate("/agents/changes")} data-testid="open-changes">
            {t("改动记录")}
          </Button>
        }
      />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <ConnectCard connect={connect} created={created} setCreated={setCreated} used={items.find((a) => a.id === created?.agent.id)?.lastUsedAt != null} />
        <div className="flex min-w-0 flex-col gap-5">
          <Connected items={items} onGone={(id) => id === created?.agent.id && setCreated(null)} />
          <Examples />
        </div>
      </div>
    </>
  );
}

// ───────────── 接入 ─────────────

function ConnectCard({ connect, created, setCreated, used }: { connect: AgentConnect[]; created: Created | null; setCreated: (c: Created | null) => void; used: boolean }) {
  const act = useAct();
  const [busy, submit] = useSubmit();
  const [organize, setOrganize] = useState(true);
  const [convert, setConvert] = useState(false);
  const [client, setClient] = useState<AgentClient>("claude-code");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const { ref: code, copy } = useCopyCode();
  const locked = created != null;

  const pick = (list: AgentConnect[]) => list.find((c) => c.url === url) ?? list[0];
  const snippet = pick(created?.connect ?? connect)?.snippets.find((s) => s.client === client);

  const generate = () =>
    submit(async () => {
      const permissions: AgentPermission[] = [...(organize ? ["organize" as const] : []), ...(convert ? ["convert" as const] : [])];
      const r = await act(() => api<Created>("/agents", { method: "POST", body: { client, name: name.trim() || null, permissions } }), { invalidate: [keys.agents] });
      if (!r) return;
      setCreated({ agent: r.agent, connect: r.connect });
      const text = pick(r.connect)?.snippets.find((s) => s.client === client)?.text;
      if (text) await copy(text);
    });

  const finish = () => {
    setCreated(null);
    setName("");
  };

  return (
    <Card className="flex min-w-0 flex-col gap-6 p-5 sm:p-7" data-testid="connect-agent">
      <h2 className="text-[19px] font-semibold">{t("接入一个新的")}</h2>

      <div className="flex min-w-0 flex-col">
        <h3 className="mb-2 text-sm font-semibold">{t("1. 允许它做什么")}</h3>
        <Permission name="view" checked disabled title={t("查看书库")} hint={t("总是允许。看得到书名、作者、目录，看不到谁在听什么。")} />
        <Permission name="organize" checked={organize} disabled={locked} onChange={setOrganize} title={t("整理")} hint={t("改书名、作者、系列、封面、标签，把电子书配给有声书，把讲义归到对应的一集。每次改动都能撤销，你的文件不会动。")} />
        <Permission name="convert" checked={convert} disabled={locked} onChange={setConvert} title={t("转有声书")} hint={t("可以让这台服务器或你添加的电脑转，也可以用它那台电脑转。一次最多排 5 本，不会用按量收费的语音接口。还可以做「文字跟着录音走」：让录音和电子书的文字对上，听的时候跟着高亮。")} />
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <h3 className="text-sm font-semibold">{t("2. 你用的是")}</h3>
        <div inert={locked} className={locked ? "opacity-60" : undefined}>
          <Segmented style="track" label={t("你用的是")} value={client} onChange={setClient} options={(Object.keys(CLIENT_LABEL) as AgentClient[]).map((value) => ({ value, label: t(CLIENT_LABEL[value]) }))} />
        </div>
        <div className="flex flex-wrap gap-3">
          <Field label={t("给它起个名字，方便以后认（可不填）")} className="flex-[1_1_220px]">
            <Input name="agent-name" value={name} maxLength={100} disabled={locked} onChange={(e) => setName(e.target.value)} placeholder={t("比如：我的 MacBook")} />
          </Field>
          <AddressField name="agent-url" addresses={connect} value={pick(connect)?.url} onChange={setUrl} />
        </div>
      </div>

      {snippet && (
        <div className="flex min-w-0 flex-col gap-3">
          <h3 className="text-sm font-semibold">
            {snippet.format === "shell" ? t("3. 生成命令，粘贴到终端里") : snippet.file ? t("3. 生成配置，加到 {file} 里", { file: snippet.file }) : t("3. 生成地址和密钥，填到它的 MCP 设置里")}
          </h3>
          <SecretCode text={snippet.text} codeRef={code} testId="snippet" />
          {snippet.file && (
            <p className="text-[13px] leading-relaxed text-muted">
              {client === "claude-desktop" && t("在 Claude 桌面版的「设置 → 开发者 → 编辑配置」里能找到这个文件；电脑上要装有 Node.js，改完重新打开 Claude。")}{" "}
              {t("文件里已经有别的内容时，合并进去，别整个覆盖。")}
            </p>
          )}
          {created ? (
            <>
              <p className="rounded-xl bg-amber-soft px-4 py-3 text-sm leading-relaxed text-amber-text" data-testid="token-warning">
                {t("里面有密钥，关掉就看不到了。请现在就粘贴好；丢了就断开重新接。")}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" onClick={() => void copy(snippet.text)} data-testid="copy-snippet">
                  {t("复制")}
                </Button>
                <Button onClick={finish} data-testid="finish-connect">
                  {t("粘贴好了，关掉")}
                </Button>
                <span role="status" className="text-[13px] text-muted" data-testid="connect-status">
                  {used ? <Badge tone="ok">{t("已经连上了")}</Badge> : t("还没连上，连上后这里会显示。")}
                </span>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" disabled={busy} onClick={() => void generate()} data-testid="generate-snippet">
                {t("生成并复制")}
              </Button>
              <span className="min-w-0 flex-[1_1_220px] text-[13px] text-muted">{t("里面有密钥，只给这一次。丢了就断开重新接。")}</span>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function Permission({ name, checked, disabled, onChange, title, hint }: { name: string; checked: boolean; disabled?: boolean; onChange?: (v: boolean) => void; title: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 border-t border-line-soft py-3.5 has-disabled:cursor-default">
      <input type="checkbox" name={`permission-${name}`} checked={checked} disabled={disabled} onChange={(e) => onChange?.(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[var(--c-amber-text)]" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">{title}</span>
        <span className="text-[13px] leading-relaxed text-muted">{hint}</span>
      </span>
    </label>
  );
}

// ───────────── 已接入 ─────────────

const permissionLabel = (p: AgentPermission[]) => (p.length === 2 ? t("整理 + 转书") : p[0] === "organize" ? t("整理") : p[0] === "convert" ? t("转书") : t("只能查看"));

function Connected({ items, onGone }: { items: Agent[]; onGone: (id: string) => void }) {
  const act = useAct();
  const confirm = useConfirm();
  const disconnect = async (a: Agent) => {
    const who = [agentName(a), a.client !== "other" && a.name].filter(Boolean).join(" · ");
    const ok = await confirm({
      title: t("断开「{name}」？", { name: who }),
      body: (
        <>
          <p>{t("它马上就不能再用这个书库，要用得重新接。它改过的内容不变，还能在改动记录里撤销。")}</p>
          {a.activeConversions > 0 && <p className="mt-2">{t("它排的 {n} 本有声书会继续转，不想要就去「有声版」里取消。", { n: a.activeConversions })}</p>}
        </>
      ),
      action: t("断开"),
      danger: true,
    });
    if (!ok) return;
    const done = await act(() => api(`/agents/${a.id}`, { method: "DELETE" }).then(() => true), { ok: t("已断开"), invalidate: [keys.agents, keys.batches] });
    if (done) onGone(a.id);
  };
  return (
    <Card data-testid="agents">
      <h2 className="border-b border-line-soft px-5 py-4 font-semibold">{t("已接入")}</h2>
      {items.length === 0 && <p className="px-5 py-5 text-sm text-muted">{t("还没有。")}</p>}
      <ul>
        {items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-soft px-5 py-3.5 last:border-b-0" data-testid="agent" data-agent-id={a.id}>
            <div className="flex min-w-0 flex-[1_1_150px] flex-col gap-0.5">
              <span className="font-semibold break-words">{agentName(a)}</span>
              <span className="text-[13px] break-words text-muted">{[a.client !== "other" && a.name, a.lastUsedAt ? t("{when}用过", { when: fmtAgo(a.lastUsedAt) }) : t("还没连上过")].filter(Boolean).join(" · ")}</span>
            </div>
            <Badge tone={a.permissions.includes("convert") ? "soon" : "off"}>{permissionLabel(a.permissions)}</Badge>
            <Button size="sm" onClick={() => void disconnect(a)} data-testid="disconnect-agent">
              {t("断开")}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const EXAMPLES: Key[] = ["「把书名里的“完结版”“高清”都去掉，补上作者和系列」", "「找出同一本书的有声书和电子书，配成一部」", "「把《西游记》转成有声书，用你这台电脑转」"];

function Examples() {
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="font-semibold">{t("接好以后，可以这样说")}</h2>
      <ul className="flex flex-col gap-2">
        {EXAMPLES.map((e) => (
          <li key={e} className="rounded-xl bg-sunken px-4 py-3 font-serif text-[15px] leading-relaxed">
            {t(e)}
          </li>
        ))}
      </ul>
    </Card>
  );
}
