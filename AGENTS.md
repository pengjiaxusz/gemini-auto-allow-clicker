<!-- PENGJ_TEMPLATE_START -->

# gemini-auto-allow-clicker 编码规范
- **底层根因与防呆设计优先（Pit of Success）**：修复任意缺陷、重构 UI 或排查静默失效（如无声音、点击无响应、框架默认行为泄漏）时，一律优先排查并根治底层框架、引擎或公共模块；即便直接诱因属于“上层调用方用错了”，也将其视为底层设计缺陷——同步加固底层类型/API 契约、防呆不变量或显式报错，使错误用法难以再写出且同类问题不再复发，严禁只在业务调用层打补丁了事。
- **显式优于隐式（拒绝隐式默认值）**：配置、API 契约、状态流转与函数参数一律优先显式声明与必填传参，拒绝模糊的隐式默认值、隐式约定与静默 fallback；缺失必需信息或输入非法时，直接通过类型约束或 Fail-Fast 显式报错，绝不靠猜测或隐式默认值悄悄兜底。
- **项目技能索引**：本仓专属工程与工作流技能位于 `.agents/skills/`，命中对应任务时先阅读对应 `SKILL.md`。
- **仓库主语言**：文档文案、提交主题与 GitHub Actions 工作流统一保持中文。
- **UI 文案防泄露红线**：禁止面向用户的 UI 文案泄露开发态内部信息（ADR/Issue/PR 编号、内部文件路径、数据库/引擎名与架构工程黑话），调试细节仅限日志或开发者工具。
- **禁止代码注释**：禁止在源码中编写任何解释性注释（含 `//`、`/* */` 实现注释及 `///`、`//!` 文档注释），优先通过清晰命名、类型约束与函数拆分让代码自解释；仅允许保留 `// SAFETY:`（含紧随其后同缩进的连续 `//` 续行）、`// ui-copy-ok:`、`// PENGJ_TEMPLATE_START` / `// PENGJ_TEMPLATE_END` 与 `// SPDX-License-Identifier:`。
<!-- PENGJ_TEMPLATE_END -->


<!-- 项目专属规范写在下方（块外，模板更新时保留）。 -->

## 项目说明与开发约定

- **仓库架构**：pnpm Monorepo + TypeScript + Vite（`vite-plugin-monkey`）+ Preact + Vitest。主脚本源码位于 `packages/gemini-auto-allow-clicker/src/`，构建产物由 CI 自动生成并发布至 GitHub Releases `latest` 通道，仓库不再手工提交 `.user.js` 产物。
- **油猴安装与更新通道**：
  - 安装 / `@downloadURL`：`https://github.com/pengjiaxusz/gemini-auto-allow-clicker/releases/latest/download/gemini-auto-allow-clicker.user.js`
  - 检查更新 / `@updateURL`：`https://github.com/pengjiaxusz/gemini-auto-allow-clicker/releases/latest/download/gemini-auto-allow-clicker.meta.js`
- **版本递增规则**：每次修改脚本行为或修复问题并合入 `main` 前，必须递增 `packages/gemini-auto-allow-clicker/package.json` 中的 `version`（语义化版本）；`vite.config.ts` 与运行时均自动读取该版本号，CI 合并到 `main` 后会自动创建/更新对应 Release 并标记为 `latest`。
- **语言门禁**：
  - 提交记录强制中文约定式提交（由 `.pengj-templates/gate.toml` 与 GitHub Actions `gate` 校验）。
  - TypeScript / JavaScript 代码与标识符强制英文；代码注释强制中文（由 `node scripts/check-js-lang.mjs` 与 `.github/workflows/userscript-check.yml` 校验；面向 Gemini 页面 UI 的中文提示字符串允许保留中文）。
- **本地与 CI 校验命令**：
  - `pnpm typecheck`
  - `pnpm test`
  - `pnpm build`
  - `node scripts/check-js-lang.mjs`
  - `node --test tests/*.test.mjs`
  - `pengj-templates-cli gate check`
