// 网页收听词条检查，规则见 admin/i18n-check.ts
import { join } from "node:path";
import { checkDictionary } from "../admin/i18n-check";
import { en } from "./src/i18n/en";

checkDictionary("网页收听词条", join(import.meta.dir, "src"), en);
