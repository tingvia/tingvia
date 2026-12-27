# 参与贡献

[English](CONTRIBUTING.md) · **简体中文**

谢谢你愿意帮忙！issue 和 PR 用中文或英文写都可以。

- **使用问题、部署求助**：请到 [Discussions](https://github.com/tingvia/tingvia/discussions) 提问；issue 用来报 bug 和提功能建议。
- **安全问题**：请私下报告，见 [SECURITY.zh-CN.md](SECURITY.zh-CN.md)。
- 参与的每个人都请遵守[行为准则](CODE_OF_CONDUCT.md)。

## 提交代码之前

1. **签署 CLA。** 第一次提交 PR 时，机器人会在 PR 里请你回复一句话签署 [CLA](CLA.md)（以英文版为准，[中文参考译文](CLA.zh-CN.md)），签一次以后都有效。
   签 CLA 是为了让项目以后可以调整许可（例如提供商业授权），你仍然保留自己代码的版权。
2. 较大的改动请先开 issue 讨论，避免白做。
3. 协议（`spec/openapi.yaml`）的改动必须遵守文档里的「兼容与版本」：次版本只加不改。

## 开发

```bash
cd server
bun install
bun run dev          # http://localhost:8080/admin/（同时自动重新打包管理后台，改完刷新浏览器）
bun test             # 单元、接口、协议一致性测试
bun run typecheck
```

- 改了导入规则：先改 `spec/import-rules/cases.json` 的用例，再改实现（App 端也用同一份用例）。
- 改了分句规则：同样先改 `spec/sentences/cases.json`。
- 新增数据库迁移：加进 `server/src/embedded.js`（单文件二进制只带这里列出的文件，`test/embedded.test.ts` 会检查）。
- 管理后台在 `server/admin`：React + TypeScript + Tailwind CSS，`admin/build.ts` 用 Bun 打包到 `admin/dist`（不进 git，测试前会自动打包）。颜色只用 `admin/src/app.css` 里的语义 token，深浅色自动适配；接口返回的类型手写在 `admin/src/types.ts`，改了后台接口的返回字段要同步。
- 数据库迁移只新增表和列，不删、不改已有列：老版本的库要能直接升级。
- 服务端返回给人看的文字（报错的 `message`、媒体库状态说明）中英都要有：在 `server/src/i18n.ts` 里加一行「中文: 英文」，代码里照旧写中文原文（`apiError(c, 404, "not_found", "作品不存在")`）；语言按请求头 `Accept-Language` 选，术语沿用 `server/admin/src/i18n/en.ts` 里已有的译法。
- 改了客户端接口的响应：同步更新 `spec/openapi.yaml`，`test/protocol.test.ts` 会把真实响应和文档对一遍。
- 网页收听在 `server/web`：和后台一起由 `admin/build.ts` 打包，直接 import `admin/src` 里的主题、书封、图标和 i18n 工具（`admin/src/i18n/core.ts`），自己的英文词条在 `web/src/i18n/en.ts`。只用客户端接口（`/api/v1`），鉴权是 HttpOnly Cookie。
- 管理后台浏览器测试：`scripts/admin-ui.sh`；网页收听：`scripts/web-ui.sh`（都需要 Playwright 的 chromium）。

## 代码风格

跟着周围的代码走：TypeScript 严格模式，注释说「为什么」，用户可见的文字中英文都要写：服务端在 `server/src/i18n.ts`、后台在 `server/admin/src/i18n/`（中文原文当键，配上英文）。
