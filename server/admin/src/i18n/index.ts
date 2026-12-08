// 后台的中英双语，用法见 core.ts：中文原文当键，英文在 en.ts
import { createI18n } from "./core";
import { en } from "./en";

export type { Lang, LangChoice } from "./core";
export { browserLang } from "./core";
export type Key = keyof typeof en;

export const { t, tr, getLang, getLangChoice, setLangChoice, langTag, useLang, fmtNum, loadLangChoice } = createI18n(en, {
  storageKey: "tingvia-admin-lang",
  title: "Tingvia 管理后台",
});
