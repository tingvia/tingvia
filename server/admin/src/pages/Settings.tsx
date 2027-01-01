import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import { getLangChoice, setLangChoice, t, tr, type Key, type LangChoice } from "../i18n";
import { keys, useAct, useServerInfo, useSettings } from "../queries";
import { applyTheme, loadTheme, type ThemeChoice } from "../theme";
import type { AccessMode, Settings } from "../types";
import { Switch } from "../ui/controls";
import { AwayHelp, OPEN_AWAY } from "../ui/AwayHelp";
import { useConfirm, useToast } from "../ui/feedback";
import { IconLock } from "../ui/icons";
import { QueryError, StaleNotice } from "../ui/LoadError";
import { isComposing, useSubmit } from "../ui/submit";
import { Button, Card, cx, Field, Input, Mono, PageHeader, Segmented, Textarea } from "../ui/kit";
import { TtsSection } from "./TtsSettings";

const MODES: { value: AccessMode; title: Key; desc: Key }[] = [
  { value: "invite", title: "邀请|访问模式", desc: "推荐。邀请码可以用几次、可以设有效期，适合家人朋友一起用。" },
  { value: "private", title: "私密", desc: "每个邀请码只能用一次，默认 24 小时内有效。适合只给自己用。" },
  { value: "public", title: "公开", desc: "不需要邀请，知道地址的人都能浏览和播放（只读）。" },
];

type Draft = { name: string; publicUrl: string; lanUrls: string; accessMode: AccessMode; devicePairing: boolean };
// 对外地址填保存过的值：没设置过时 publicUrl 是请求的地址，填进表单再保存就会被固化成设置
const draftOf = (s: Settings): Draft => ({ name: s.name, publicUrl: s.publicUrlSaved, lanUrls: s.lanUrls.join("\n"), accessMode: s.accessMode, devicePairing: s.devicePairing });
const lines = (v: string) => v.split("\n").map((l) => l.trim()).filter(Boolean);

export function SettingsPage() {
  const query = useSettings();
  if (!query.data) return <QueryError queries={[query]} />;
  return (
    <>
      <StaleNotice query={query} />
      <SettingsForm settings={query.data} />
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-[13px] font-semibold tracking-wider text-muted">{title}</h2>
      {children}
    </section>
  );
}

function SettingsForm({ settings: s }: { settings: Settings }) {
  const qc = useQueryClient();
  const act = useAct();
  const confirm = useConfirm();
  const version = useServerInfo().data?.version;
  const [draft, setDraft] = useState(() => draftOf(s));
  const base = draftOf(s);
  const changed = (Object.keys(base) as (keyof Draft)[]).filter((k) => draft[k] !== base[k]).length;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  // 从邀请卡片的提示点过来时，直接展开说明
  useEffect(() => {
    if (!sessionStorage.getItem(OPEN_AWAY)) return;
    sessionStorage.removeItem(OPEN_AWAY);
    const el = document.getElementById("away") as HTMLDetailsElement | null;
    if (!el) return;
    el.open = true;
    el.scrollIntoView({ block: "center" });
  }, []);
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  useEffect(() => applyTheme(theme), [theme]);
  const [langChoice, setLang] = useState<LangChoice>(getLangChoice);

  const [busy, submit] = useSubmit();

  const save = async () => {
    if (draft.accessMode === "public" && s.accessMode !== "public") {
      const ok = await confirm({
        title: t("切换到公开模式？"),
        body: t("任何能访问这个地址的人都可以播放和下载全部内容，可能消耗你的带宽，也可能涉及版权问题。"),
        action: t("切换"),
        danger: true,
      });
      if (!ok) return;
    }
    const body: Record<string, unknown> = { name: draft.name, accessMode: draft.accessMode };
    // 没动过就不发：没设置过时服务端按访问模式取默认（私密模式默认不允许配对）
    if (draft.devicePairing !== s.devicePairing) body.devicePairing = draft.devicePairing;
    if (!s.publicUrlLocked && draft.publicUrl !== s.publicUrlSaved) body.publicUrl = draft.publicUrl;
    if (!s.lanUrlsLocked) body.lanUrls = lines(draft.lanUrls);
    const next = await act(() => api<Settings>("/settings", { method: "PATCH", body }), { ok: t("已保存"), invalidate: [keys.invites] });
    if (next) {
      qc.setQueryData(keys.settings, next);
      setDraft(draftOf(next));
    }
  };

  return (
    <form
      className="mx-auto flex w-full max-w-[820px] flex-col gap-7"
      data-testid="settings-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(save);
      }}
    >
      <PageHeader title={t("设置")} ornament="settings" />

      <Section title={t("服务器")}>
        <Card className="flex flex-col gap-[18px] p-6">
          <Field label={t("名称（显示在 App 里）")}>
            <Input name="name" value={draft.name} onChange={(e) => set("name", e.target.value)} required />
          </Field>
          {s.publicUrlLocked ? (
            <div className="flex flex-col gap-1.5 text-[13px] text-muted">
              <span id="public-url-label">{t("对外地址（离家时 App 用它，也用来生成二维码）")}</span>
              <div className="flex h-[42px] items-center gap-2.5 rounded-[10px] border border-dashed border-line-strong px-3">
                <IconLock size={14} className="text-faint" />
                <span aria-labelledby="public-url-label" className="truncate font-mono text-sm">{s.publicUrl}</span>
              </div>
              <span className="text-xs">
                {tr("由环境变量 {env} 指定，要改请改部署配置。", { env: <Mono className="text-xs">TINGVIA_PUBLIC_URL</Mono> })}
              </span>
            </div>
          ) : (
            <Field label={t("对外地址（离家时 App 用它，也用来生成二维码）")}>
              <Input name="publicUrl" value={draft.publicUrl} onChange={(e) => set("publicUrl", e.target.value)} placeholder={s.publicUrlDefault || "https://audio.example.com"} className="font-mono text-sm" />
            </Field>
          )}
          {s.addresses.some((a) => a.scope === "internet" && a.url.startsWith("http://")) && (
            <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger-text" data-testid="http-warn">
              {t("iPhone 上的 App 连不上 http 开头的外网地址，要换成 https 的。做法见下面的「出门在外也想听？」。")}
            </p>
          )}
          <AwayHelp />
          {s.lanUrlsLocked ? (
            <div className="flex flex-col gap-1.5 text-[13px] text-muted">
              <span>{t("局域网地址")}</span>
              <Mono className="text-ink-2">{s.lanUrls.join(t("、"))}</Mono>
              <span className="text-xs">
                {tr("由环境变量 {env} 指定。", { env: <Mono className="text-xs">TINGVIA_LAN_URL</Mono> })}
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <Field label={t("局域网地址（在家时 App 优先用它，离家后自动换成对外地址；每行一个）")}>
                <Textarea name="lanUrls" rows={2} value={draft.lanUrls} onChange={(e) => set("lanUrls", e.target.value)} placeholder="http://192.168.1.10:8080" className="font-mono text-sm" />
              </Field>
              {s.lanSuggestions.filter((u) => !lines(draft.lanUrls).includes(u)).length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  {t("检测到：")}
                  {s.lanSuggestions
                    .filter((u) => !lines(draft.lanUrls).includes(u))
                    .map((u) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => set("lanUrls", [...lines(draft.lanUrls), u].join("\n"))}
                        className="h-[30px] rounded-full border border-line-strong px-2.5 font-mono text-xs text-ink hover:bg-sunken"
                      >
                        + {u}
                      </button>
                    ))}
                </div>
              )}
              {s.lanSuggestions.length === 0 && <span className="text-xs text-muted">{t("用 http://局域网 IP 打开这个后台，这里会自动给出地址，点一下就填好。")}</span>}
            </div>
          )}
          <p className="text-xs text-muted" data-testid="addresses">
            {t("二维码里的地址：{list}", {
              list: s.addresses.length
                ? s.addresses.map((a) => t("{url}（{scope}）", { url: a.url, scope: a.scope === "lan" ? t("局域网") : t("外网") })).join(t("、"))
                : t("还没有"),
            })}
          </p>
        </Card>
      </Section>

      <Section title={t("谁能连进来")}>
        <div role="radiogroup" aria-label={t("访问模式")} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {MODES.map((m) => {
            const on = draft.accessMode === m.value;
            return (
              <label
                key={m.value}
                className={cx(
                  "flex cursor-pointer flex-col gap-1.5 rounded-2xl border p-[18px] transition",
                  on ? "border-[1.5px] border-amber bg-amber-wash" : "border-line bg-surface hover:border-line-strong",
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <strong className="text-base">{t(m.title)}</strong>
                  <input type="radio" name="accessMode" value={m.value} checked={on} onChange={() => set("accessMode", m.value)} className="size-[18px] accent-amber" />
                </span>
                <span className="text-[13px] leading-relaxed text-muted">{t(m.desc)}</span>
              </label>
            );
          })}
        </div>
        {draft.accessMode === "public" ? (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger-text" data-testid="public-warn">
            {t("公开模式下，任何能访问这个地址的人都可以播放和下载全部内容，可能消耗你的带宽，也可能涉及版权问题。")}
          </p>
        ) : (
          <div className="flex items-center gap-4 rounded-2xl border border-line bg-surface px-5 py-[18px]">
            <span className="flex flex-1 flex-col gap-0.5">
              <span className="font-semibold">{t("允许已加入的设备给新设备配对")}</span>
              <span className="text-[13px] text-muted">{t("比如在 iPhone 上给客厅的 Apple TV 生成 10 分钟有效的加入码，或扫网页收听登录页上的二维码让浏览器加入，不用回后台发邀请。新设备会单独出现在设备列表里。")}</span>
            </span>
            <Switch checked={draft.devicePairing} onChange={(v) => set("devicePairing", v)} label={t("允许设备配对")} />
          </div>
        )}
      </Section>

      <Section title={t("有声版")}>
        <TtsSection />
      </Section>

      <Section title={t("后台外观")}>
        <Segmented
          label={t("后台外观")}
          style="track"
          value={theme}
          onChange={setTheme}
          options={[
            { value: "system", label: t("跟随系统") },
            { value: "light", label: t("纸面") },
            { value: "dark", label: t("墨色") },
          ]}
        />
      </Section>

      {/* 只存在这台浏览器里，切换立即生效；语言名用各自的写法，看不懂当前语言也能找到 */}
      <Section title={t("语言")}>
        <Segmented
          label={t("语言")}
          style="track"
          value={langChoice}
          onChange={(v) => {
            setLang(v);
            setLangChoice(v);
          }}
          options={[
            { value: "browser", label: t("跟随浏览器") },
            { value: "zh", label: <span lang="zh-CN">中文</span> }, // i18n-ignore 语言自称
            { value: "en", label: <span lang="en">English</span> },
          ]}
        />
      </Section>

      <Section title={t("管理员密码")}>
        <PasswordForm />
      </Section>

      <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-3 text-xs text-muted">
        <span>
          {t("服务器 ID")} <Mono className="text-xs text-ink-2">{s.serverId}</Mono>
        </span>
        <span>
          {version && `Tingvia ${version} · `}
          <a href="https://github.com/tingvia/tingvia" target="_blank" rel="noreferrer" className="text-amber-text">
            {t("开源地址")}
          </a>
        </span>
      </footer>

      {changed > 0 && (
        <div className="sticky bottom-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-invert py-3 pr-3 pl-5 text-on-invert shadow-pop" data-testid="save-bar">
          <span className="text-sm">{t("有 {n} 项修改还没保存", { n: changed })}</span>
          <div className="flex gap-2">
            <Button size="sm" className="border-on-invert/25 text-on-invert hover:bg-on-invert/10" onClick={() => setDraft(base)}>
              {t("还原")}
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={busy} data-testid="save-settings">
              {t("保存")}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}

/** 单独提交，不进上面的保存条（嵌在外层 form 里，所以不用 <form>；两个输入框里按回车都拦下来改密码，不然会提交外层的设置） */
function PasswordForm() {
  const act = useAct();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, run] = useSubmit();
  const change = async () => {
    if (next.length < 8) return toast.error(new Error(t("新密码至少 8 位")));
    const ok = await act(() => api("/password", { method: "POST", body: { current, next } }), { ok: t("密码已修改，其他浏览器里的登录已退出") });
    if (ok) {
      setCurrent("");
      setNext("");
    }
  };
  return (
    <Card
      className="flex flex-wrap items-end gap-3.5 p-6"
      data-testid="password-form"
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement && !isComposing(e)) {
          e.preventDefault();
          if (current && next) void run(change);
        }
      }}
    >
      <Field label={t("当前密码")} className="flex-[1_1_200px]">
        <Input type="password" name="current" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </Field>
      <Field label={t("新密码（至少 8 位）")} className="flex-[1_1_200px]">
        <Input
          type="password"
          name="next"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </Field>
      <Button variant="dark" disabled={busy || !current || !next} onClick={() => void run(change)} data-testid="change-password">
        {t("修改密码")}
      </Button>
      <p className="basis-full text-xs text-muted">{t("改完后，其他浏览器里的登录会被退出。")}</p>
    </Card>
  );
}
