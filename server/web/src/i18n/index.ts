// 网页收听的中英双语，用法见 admin/src/i18n/core.ts：中文原文当键，英文在 en.ts。默认跟随浏览器语言，页脚可以切换
import { createI18n } from "../../../admin/src/i18n/core";
import { en } from "./en";

export type { Lang, LangChoice } from "../../../admin/src/i18n/core";
export type Key = keyof typeof en;

export const { t, tr, getLang, getLangChoice, setLangChoice, langTag, useLang, fmtNum } = createI18n(en, {
  storageKey: "tingvia-web-lang",
  title: "Tingvia 网页收听",
});
