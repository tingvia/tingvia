// 设置 → 朗读：合成来源（地址、Key、模型、默认声音），测试连接、列出声音
import { useState } from "react";
import { api } from "../api";
import { fmtSize } from "../format";
import { t } from "../i18n";
import { keys, useAct, useTtsSources } from "../queries";
import type { TtsSource, TtsSourceKind, Voice } from "../types";
import { Modal, useConfirm } from "../ui/feedback";
import { IconPlus } from "../ui/icons";
import { Button, Card, Field, Input, Mono, Segmented, Select } from "../ui/kit";
import { FfmpegMissing, voiceLabel } from "./ttsShared";

export function TtsSection() {
  const data = useTtsSources().data;
  const act = useAct();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<TtsSource | "new" | null>(null);
  if (!data) return null;
  return (
    <div className="flex flex-col gap-3" data-testid="tts-settings">
      <p className="text-[13px] leading-relaxed text-muted">
        {t("把电子书转成有声书时用。这台服务器自己就能合成，只是比较慢；有 Apple 芯片的 Mac 时，在上面运行 Tingvia 语音服务，声音更自然也更快。文字都不出你的网络。也可以用 OpenAI 兼容的接口。")}
      </p>
      {!data.ffmpeg && <FfmpegMissing />}
      {data.items.map((s) => (
        <Card key={s.id} className="flex flex-wrap items-center gap-4 px-5 py-4" data-testid="tts-source">
          <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-0.5">
            <strong data-testid="tts-source-name">{s.name}</strong>
            <Mono className="text-xs text-muted">{s.baseUrl}</Mono>
            <span className="text-xs text-muted">
              {[s.model && t("模型 {model}", { model: s.model }), s.voice && t("默认声音 {voice}", { voice: s.voice }), s.hasKey ? t("Key …{hint}", { hint: s.keyHint ?? "" }) : t("没有 Key")]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setEditing(s)} data-testid="edit-tts-source">
              {t("编辑")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={async () => {
                if (!(await confirm({ title: t("删除「{name}」？", { name: s.name }), body: t("用它转到一半的书会停下来，得换别的从头转。已经转好的有声书不受影响。"), action: t("删除"), danger: true }))) return;
                await act(() => api(`/tts/sources/${s.id}`, { method: "DELETE" }), { ok: t("已删除"), invalidate: [keys.ttsSources] });
              }}
            >
              {t("删除")}
            </Button>
          </div>
        </Card>
      ))}
      <Card className="flex flex-wrap items-center gap-4 px-5 py-4" data-testid="tts-builtin">
        <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-0.5">
          <strong>{data.builtin.name}</strong>
          <span className="text-xs text-muted">
            {data.builtin.unsupported ??
              [t("模型 {model}", { model: data.builtin.model ?? "" }), data.builtin.state === "ready" ? t("已下载") : t("第一次生成时下载约 {size}", { size: fmtSize(data.builtin.totalBytes) })].join(" · ")}
          </span>
        </div>
      </Card>
      <Button className="self-start" icon={<IconPlus size={16} />} onClick={() => setEditing("new")} data-testid="add-tts-source">
        {t("添加合成来源")}
      </Button>
      {editing && <SourceDialog source={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

type Draft = { kind: TtsSourceKind; name: string; baseUrl: string; apiKey: string; model: string; voice: string };

function SourceDialog({ source, onClose }: { source: TtsSource | null; onClose: () => void }) {
  const act = useAct();
  const [d, setD] = useState<Draft>({
    kind: source?.kind ?? "worker",
    name: source?.name ?? t("自然语音"),
    baseUrl: source?.baseUrl ?? "",
    apiKey: "",
    model: source?.model ?? "tts-1",
    voice: source?.voice ?? "",
  });
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const worker = d.kind === "worker";
  // 换类型：名称和地址换成这种类型的默认值，之前测出来的声音作废
  const setKind = (kind: TtsSourceKind) => {
    setD((x) => ({ ...x, kind, name: kind === "worker" ? t("自然语音") : "OpenAI", baseUrl: kind === "worker" ? "" : "https://api.openai.com/v1", voice: "" }));
    setVoices(null);
    setResult(null);
  };
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  // Key 没填：新建时就是没有 Key，编辑时沿用已保存的
  const body = () => ({ kind: d.kind, name: d.name, baseUrl: d.baseUrl, model: d.model, voice: d.voice, ...(d.apiKey ? { apiKey: d.apiKey } : source ? {} : { apiKey: null }) });

  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const r = await api<{ voice: string; voices: Voice[] }>("/tts/sources/test", { method: "POST", body: { ...body(), id: source?.id } });
      setVoices(r.voices);
      if (!d.voice) set("voice", r.voice);
      setResult({ ok: true, text: t("连接正常，有 {n} 个声音", { n: r.voices.length }) });
    } catch (err) {
      setResult({ ok: false, text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    const saved = await act(() => (source ? api(`/tts/sources/${source.id}`, { method: "PATCH", body: body() }) : api("/tts/sources", { method: "POST", body: body() })), {
      ok: t("已保存"),
      invalidate: [keys.ttsSources],
    });
    if (saved) onClose();
  };

  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={source ? t("编辑合成来源") : t("添加合成来源")} description={source ? (worker ? t("自己的 Mac") : t("OpenAI 兼容 API")) : undefined}>
      <form
        className="flex flex-col gap-3.5"
        data-testid="tts-source-form"
        onSubmit={(e) => {
          // 弹窗在设置页的大表单里（React 的事件会沿组件树冒泡），别让外面的表单也提交
          e.preventDefault();
          e.stopPropagation();
          save();
        }}
      >
        {!source && (
          <Segmented<TtsSourceKind>
            label={t("类型")}
            value={d.kind}
            onChange={setKind}
            options={[
              { value: "worker", label: t("自己的 Mac") },
              { value: "openai", label: t("OpenAI 兼容 API") },
            ]}
          />
        )}
        {worker && (
          <p className="text-[13px] leading-relaxed text-muted" data-testid="worker-help">
            {t("在 Apple 芯片的 Mac 上运行服务端源码里 tts-worker 目录的 tingvia_tts.py，启动后会显示地址和 Key，填到这里。生成时那台 Mac 要开着。")}
          </p>
        )}
        <Field label={t("名称")}>
          <Input name="name" value={d.name} onChange={(e) => set("name", e.target.value)} required />
        </Field>
        <Field label={t("地址")} hint={worker ? undefined : t("填到 /v1 为止，比如 https://api.openai.com/v1 或 http://192.168.1.20:8880/v1")}>
          <Input name="baseUrl" value={d.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} placeholder={worker ? "http://192.168.1.20:8790" : undefined} className="font-mono text-sm" required />
        </Field>
        <Field label={t("API Key")} hint={source?.hasKey ? t("已保存（…{hint}），不改就留空", { hint: source.keyHint ?? "" }) : worker ? undefined : t("本地服务不需要可以留空")}>
          <Input name="apiKey" type="password" autoComplete="off" value={d.apiKey} onChange={(e) => set("apiKey", e.target.value)} className="font-mono text-sm" />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!worker && (
            <Field label={t("模型")}>
              <Input name="model" value={d.model} onChange={(e) => set("model", e.target.value)} placeholder="tts-1" className="font-mono text-sm" />
            </Field>
          )}
          <Field label={t("默认声音")}>
            {voices?.length ? (
              <Select name="voice" value={d.voice} onChange={(e) => set("voice", e.target.value)}>
                {!voices.some((v) => v.id === d.voice) && <option value={d.voice}>{d.voice || "—"}</option>}
                {voices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {voiceLabel(v)}
                  </option>
                ))}
              </Select>
            ) : (
              <Input name="voice" value={d.voice} onChange={(e) => set("voice", e.target.value)} placeholder={worker ? "clara" : "alloy"} className="font-mono text-sm" />
            )}
          </Field>
        </div>
        {result && (
          <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-sm text-ok" : "rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-text"} data-testid="tts-test-result">
            {result.text}
          </p>
        )}
        <div className="flex flex-wrap justify-between gap-2.5">
          <Button size="sm" onClick={test} disabled={testing || !d.baseUrl} data-testid="test-tts-source">
            {testing ? t("正在测试…") : t("测试连接")}
          </Button>
          <div className="flex gap-2.5">
            <Button size="sm" onClick={onClose}>
              {t("取消")}
            </Button>
            <Button size="sm" type="submit" variant="primary" data-testid="save-tts-source">
              {t("保存")}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
