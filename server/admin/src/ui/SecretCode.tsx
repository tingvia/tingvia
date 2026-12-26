// 带密钥的命令：服务端给的原样显示，只在生成的那一刻有，不存下来
import { useRef } from "react";
import { t } from "../i18n";
import { useToast } from "./feedback";
import { Field, Select } from "./kit";

const TOKEN = "{token}";

/** 复制一段命令；局域网 http 页面没有剪贴板接口，就选中 ref 指的那块让人自己复制 */
export function useCopyCode() {
  const toast = useToast();
  const ref = useRef<HTMLPreElement>(null);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("已复制"));
    } catch {
      requestAnimationFrame(() => {
        if (ref.current) getSelection()?.selectAllChildren(ref.current);
      });
      toast(t("按 ⌘C / Ctrl+C 复制选中的内容"));
    }
  };
  return { ref, copy };
}

/** 还没生成时密钥处是一句说明 */
export function SecretCode({ text, codeRef, testId }: { text: string; codeRef: React.Ref<HTMLPreElement>; testId: string }) {
  return (
    <pre ref={codeRef} data-testid={testId} className="rounded-xl bg-[#1a1916] px-4 py-3.5 font-mono text-[13px] leading-relaxed break-all whitespace-pre-wrap text-[#f5f1e8]">
      {text.split(TOKEN).map((p, i) => (
        <span key={i}>
          {i > 0 && <span className="text-[#f0a742]">{t("［点按钮后生成］")}</span>}
          {p}
        </span>
      ))}
    </pre>
  );
}

type Address = { url: string; scope: "lan" | "internet" };
/** 服务器有好几个地址时选从哪个连；只有一个就不显示 */
export function AddressField({ name, addresses, value, onChange }: { name: string; addresses: Address[]; value?: string; onChange: (url: string) => void }) {
  if (addresses.length < 2) return null;
  return (
    <Field label={t("它从哪里连过来")} className="flex-[1_1_220px]">
      <Select name={name} value={value} onChange={(e) => onChange(e.target.value)}>
        {addresses.map((c) => (
          <option key={c.url} value={c.url}>
            {c.scope === "lan" ? t("家里的网络") : t("外网")} · {new URL(c.url).host}
          </option>
        ))}
      </Select>
    </Field>
  );
}
