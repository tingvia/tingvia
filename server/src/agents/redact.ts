import type { AppContext } from "../context";

/** 报错文字里的绝对路径、内网地址换成占位：文件系统、合成来源的原始报错常带着它们 */
export function redact(ctx: Pick<AppContext, "config" | "libraries">, text: string): string {
  let out = text;
  for (const root of [ctx.config.dataDir, ...ctx.libraries.list().map((l) => l.path)]) out = out.replaceAll(root, "<path>");
  return out
    .replace(/https?:\/\/[^\s'"<>()]+/gi, "<address>")
    .replace(/(?<![\w<>/])(?:[A-Za-z]:\\|\\\\|\/)(?:[^\\/\s'":]+[\\/])+[^\\/\s'":]*/g, "<path>")
    .replace(/<path>[^\s'":]*/g, "<path>");
}
