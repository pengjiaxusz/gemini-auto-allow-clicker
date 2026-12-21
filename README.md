# Gemini Auto Allow Clicker

基于 **pnpm Monorepo + TypeScript + Vite (`vite-plugin-monkey`) + Preact + Vitest** 构建的 `gemini.google.com` 油猴助手脚本，支持 CI 自动构建并发布到 GitHub Releases `latest` 更新通道。

## 油猴安装与自动更新链接

- **安装 / 下载直链（`@downloadURL`）**：
  `https://github.com/pengjiaxusz/gemini-auto-allow-clicker/releases/latest/download/gemini-auto-allow-clicker.user.js`
- **轻量元数据检查更新（`@updateURL`）**：
  `https://github.com/pengjiaxusz/gemini-auto-allow-clicker/releases/latest/download/gemini-auto-allow-clicker.meta.js`

每次合入 `main` 分支后，GitHub Actions（`release-userscript.yml`）会自动完成类型检查、单测、构建，并将最新的 `.user.js` 与 `.meta.js` 发布为 `latest` Release。

## 本地开发与验证

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
node scripts/check-js-lang.mjs
node --test tests/*.test.mjs
```

版本号统一在 `packages/gemini-auto-allow-clicker/package.json` 的 `version` 字段维护。
