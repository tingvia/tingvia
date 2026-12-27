# Contributing

**English** · [简体中文](CONTRIBUTING.zh-CN.md)

Thanks for your interest in contributing! Issues and pull requests are welcome in English or Chinese.

- **Questions and setup help**: please use [Discussions](https://github.com/tingvia/tingvia/discussions); issues are for bugs and feature requests.
- **Security issues**: report them privately, see [SECURITY.md](SECURITY.md).
- Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you submit code

1. **Sign the CLA.** On your first PR, a bot will ask you to sign the [CLA](CLA.md) by replying with a one-line comment. You only need to sign once.
   The CLA lets the project adjust its license later (for example, to offer a commercial license); you keep the copyright to your code.
2. For larger changes, please open an issue to discuss first so nobody's work goes to waste.
3. Changes to the protocol (`spec/openapi.yaml`) must follow its "Compatibility and versioning" rules: minor versions only add, never change.

## Development

```bash
cd server
bun install
bun run dev          # http://localhost:8080/admin/ (also rebuilds the admin console automatically; refresh the browser after a change)
bun test             # unit, API and protocol conformance tests
bun run typecheck
```

- Changing import rules: update the test cases in `spec/import-rules/cases.json` first, then the implementation (the app uses the same cases).
- Changing how text is split into sentences: same, with `spec/sentences/cases.json`.
- Adding a database migration: add it to `server/src/embedded.js` (the single-file binary only bundles the files listed there; `test/embedded.test.ts` checks this).
- The admin console lives in `server/admin`: React + TypeScript + Tailwind CSS, bundled by `admin/build.ts` with Bun into `admin/dist` (not in git; built automatically before tests). Use only the semantic color tokens in `admin/src/app.css` so light and dark modes work automatically. API response types are hand-written in `admin/src/types.ts`; keep them in sync when you change the fields an admin endpoint returns.
- Database migrations only add tables and columns — never drop or change existing ones — so older databases can upgrade directly.
- Human-readable text returned by the server (error `message`s, library status descriptions) must exist in both Chinese and English: add a `"Chinese": "English"` line to `server/src/i18n.ts`, and keep writing the Chinese source text in code (`apiError(c, 404, "not_found", "作品不存在")`). The language is chosen by the `Accept-Language` request header; reuse the terms already in `server/admin/src/i18n/en.ts`.
- Changing a client API response: update `spec/openapi.yaml` as well; `test/protocol.test.ts` checks real responses against it.
- The web player lives in `server/web`: it's bundled together with the admin console by `admin/build.ts` and imports the theme, book covers, icons and i18n helpers (`admin/src/i18n/core.ts`) directly from `admin/src`; its own English strings are in `web/src/i18n/en.ts`. It only uses the client API (`/api/v1`), authenticated with an HttpOnly cookie.
- Browser tests for the admin console: `scripts/admin-ui.sh`; for the web player: `scripts/web-ui.sh` (both need Playwright's chromium).

## Code style

Follow the surrounding code: TypeScript strict mode, comments explain "why", and user-facing text is written in both Chinese and English — the server in `server/src/i18n.ts`, the admin console in `server/admin/src/i18n/` (the Chinese source text is the key, paired with its English translation). Code comments are currently mostly in Chinese; English comments are fine in new code.
