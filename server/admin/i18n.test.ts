// 管理后台词条检查，规则见 i18n-check.ts
import { join } from "node:path";
import { checkDictionary } from "./i18n-check";
import { en } from "./src/i18n/en";

checkDictionary("管理后台词条", join(import.meta.dir, "src"), en);
