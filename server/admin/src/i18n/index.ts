// 后台的中英双语：
//   t("保存")                       中文原文当键，英文在 en.ts
//   t("共 {n} 集", { n: 3 })        插值用 {name}；英文按 n 分单复数（en.ts 里写 { one, other }）
//   t("作品|表头")                   同一个中文在不同地方英文不同时，用「|说明」区分，中文显示时去掉
// 键的类型是 en.ts 的键：写了 t("新词") 却没在 en.ts 里补英文，tsc 直接报错；占位符少传也报错。
// 语言：默认跟随浏览器（navigator.languages 里第一个 zh 开头的→中文，否则英文），设置页可以固定，存在 localStorage。
import { Fragment, createElement, useSyncExternalStore, type ReactNode } from "react";
import { en, type Entry } from "./en";

export type Lang = "zh" | "en";
/** 设置里的选项：browser = 跟随浏览器 */
export type LangChoice = "browser" | Lang;
export type Key = keyof typeof en;

/** 从「…{a}…{b}…」里取出占位符名 */
type Vars<S extends string> = S extends `${string}{${infer V}}${infer R}` ? V | Vars<R> : never;
// 对每个键分别算（K 是联合类型时，比如从 Record<…, Key> 表里取出来的，按其中每一个键都允许）
type Args<K extends Key> = K extends Key ? ([Vars<K>] extends [never] ? [] : [params: Record<Vars<K>, string | number>]) : never;

const KEY = "tingvia-admin-lang";

export function browserLang(): Lang {
  const list = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return list.some((l) => /^zh\b/i.test(l ?? "")) ? "zh" : "en";
}

export function loadLangChoice(): LangChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "zh" || v === "en" ? v : "browser";
  } catch {
    return "browser";
  }
}

let choice: LangChoice = loadLangChoice();
let lang: Lang = choice === "browser" ? browserLang() : choice;
const listeners = new Set<() => void>();

export const getLang = () => lang;
export const getLangChoice = () => choice;
/** 请求头 Accept-Language 和 <html lang> 用的 BCP 47 代码 */
export const langTag = () => (lang === "zh" ? "zh-CN" : "en");

function applyHtml() {
  document.documentElement.lang = langTag();
  document.title = t("Tingvia 管理后台");
}

export function setLangChoice(next: LangChoice) {
  choice = next;
  try {
    if (next === "browser") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {}
  lang = next === "browser" ? browserLang() : next;
  applyHtml();
  for (const fn of listeners) fn();
}


/** 订阅语言变化：根组件调用一次，切换后整棵树重新渲染 */
export const useLang = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => lang,
  );

const plural = new Intl.PluralRules("en");
/** 填占位符；数字按当前语言加千分位 */
const fill = (s: string, params?: Record<string, string | number>) =>
  params ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? show(params[k]!) : m)) : s;
const show = (v: string | number) => (typeof v === "number" ? v.toLocaleString(langTag()) : v);

/** 当前语言的原始句子（还没填占位符） */
function template(key: Key, p: Record<string, unknown> | undefined): string {
  if (lang === "zh") {
    const bar = key.indexOf("|");
    return bar < 0 ? key : key.slice(0, bar);
  }
  const entry: Entry = en[key];
  if (typeof entry === "string") return entry;
  return plural.select(Number(p?.n ?? 0)) === "one" ? entry.one : entry.other;
}

export function t<K extends Key>(key: K, ...[params]: Args<K>): string {
  const p = params as Record<string, string | number> | undefined;
  return fill(template(key, p), p);
}

/** 占位符要放元素时（比如 <code>）：tr("由环境变量 {env} 指定。", { env: <Mono>…</Mono> }) */
export function tr<K extends Key>(key: K, params: Record<Vars<K>, ReactNode>): ReactNode {
  const p = params as Record<string, ReactNode>;
  return template(key, p)
    .split(/\{(\w+)\}/)
    .map((part, i) => createElement(Fragment, { key: i }, i % 2 ? (p[part] ?? `{${part}}`) : part));
}

/** 数字按当前语言加千分位 */
export const fmtNum = (n: number) => n.toLocaleString(langTag());

// 放在最后：applyHtml 用到 t()，上面的 const 要先初始化
if (typeof document !== "undefined") applyHtml();
// 跟随浏览器时，浏览器语言改了也跟上
if (typeof window !== "undefined")
  window.addEventListener("languagechange", () => {
    if (choice === "browser") setLangChoice("browser");
  });
