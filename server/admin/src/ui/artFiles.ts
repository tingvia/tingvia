// 由 scripts/admin-assets.py 生成，别手改。素材在 server/admin/assets/，来源和许可见那里的 README.md
// 打包时 Bun 会把 import 的图片带上 hash 输出到 admin/dist；没出的图不在这里，用到它的地方退回纯 CSS
import coverIndigo from "../../assets/cover-indigo.webp";
import coverOchre from "../../assets/cover-ochre.webp";
import coverSage from "../../assets/cover-sage.webp";
import coverUmber from "../../assets/cover-umber.webp";
import emptyAccessDark from "../../assets/empty-access-dark.webp";
import emptyAccessLight from "../../assets/empty-access-light.webp";
import emptyHomeDark from "../../assets/empty-home-dark.webp";
import emptyHomeLight from "../../assets/empty-home-light.webp";
import emptyLibrariesDark from "../../assets/empty-libraries-dark.webp";
import emptyLibrariesLight from "../../assets/empty-libraries-light.webp";
import emptyWorksDark from "../../assets/empty-works-dark.webp";
import emptyWorksLight from "../../assets/empty-works-light.webp";
import exlibrisDark from "../../assets/exlibris-dark.webp";
import exlibrisLight from "../../assets/exlibris-light.webp";
import headAccessDark from "../../assets/head-access-dark.webp";
import headAccessLight from "../../assets/head-access-light.webp";
import headHomeDark from "../../assets/head-home-dark.webp";
import headHomeLight from "../../assets/head-home-light.webp";
import headLibrariesDark from "../../assets/head-libraries-dark.webp";
import headLibrariesLight from "../../assets/head-libraries-light.webp";
import headSettingsDark from "../../assets/head-settings-dark.webp";
import headSettingsLight from "../../assets/head-settings-light.webp";
import headWorksDark from "../../assets/head-works-dark.webp";
import headWorksLight from "../../assets/head-works-light.webp";
import inviteFrame from "../../assets/invite-frame.webp";
import invitePaper from "../../assets/invite-paper.webp";
import loginDark from "../../assets/login-dark.webp";
import loginLight from "../../assets/login-light.webp";
import ribbon from "../../assets/ribbon.webp";

export type ArtName =
  | "cover-indigo"
  | "cover-ochre"
  | "cover-sage"
  | "cover-umber"
  | "empty-access-dark"
  | "empty-access-light"
  | "empty-home-dark"
  | "empty-home-light"
  | "empty-libraries-dark"
  | "empty-libraries-light"
  | "empty-works-dark"
  | "empty-works-light"
  | "exlibris-dark"
  | "exlibris-light"
  | "head-access-dark"
  | "head-access-light"
  | "head-home-dark"
  | "head-home-light"
  | "head-libraries-dark"
  | "head-libraries-light"
  | "head-settings-dark"
  | "head-settings-light"
  | "head-works-dark"
  | "head-works-light"
  | "invite-frame"
  | "invite-paper"
  | "login-dark"
  | "login-light"
  | "ribbon";

export const ART: Partial<Record<ArtName, string>> = {
  "cover-indigo": coverIndigo,
  "cover-ochre": coverOchre,
  "cover-sage": coverSage,
  "cover-umber": coverUmber,
  "empty-access-dark": emptyAccessDark,
  "empty-access-light": emptyAccessLight,
  "empty-home-dark": emptyHomeDark,
  "empty-home-light": emptyHomeLight,
  "empty-libraries-dark": emptyLibrariesDark,
  "empty-libraries-light": emptyLibrariesLight,
  "empty-works-dark": emptyWorksDark,
  "empty-works-light": emptyWorksLight,
  "exlibris-dark": exlibrisDark,
  "exlibris-light": exlibrisLight,
  "head-access-dark": headAccessDark,
  "head-access-light": headAccessLight,
  "head-home-dark": headHomeDark,
  "head-home-light": headHomeLight,
  "head-libraries-dark": headLibrariesDark,
  "head-libraries-light": headLibrariesLight,
  "head-settings-dark": headSettingsDark,
  "head-settings-light": headSettingsLight,
  "head-works-dark": headWorksDark,
  "head-works-light": headWorksLight,
  "invite-frame": inviteFrame,
  "invite-paper": invitePaper,
  "login-dark": loginDark,
  "login-light": loginLight,
  "ribbon": ribbon,
};
