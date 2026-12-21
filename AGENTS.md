<!-- PENGJ_TEMPLATE_START -->

# gemini-auto-allow-clicker 编码规范

- **云端沙盒前置门禁**：在云端沙盒（非 CI 虚拟机且未检测到 `PENGJ_CLOUD_SANDBOX=1` 或 `~/.config/pengj-cloud-env.sh`）中，**严禁**直接改码、跑构建/检查或提 PR——必须先回到技能远端入口完成 `bootstrap.sh` 初始化。进仓首步运行 `repo-skills .` 扫描 `.agents/skills/`；凡用户消息含 `/<name>` 指令或命中 `[AUTO]` 技能，必须先实读对应 `SKILL.md` 再动工。
- **构建与测试**：统一走 `just check` / `just test`；定向测试一律用 `cargo nextest run`（禁用 `cargo test`，`--doc` 除外）。在云端沙盒或免编译环境下，所有构建、检查与测试一律按 `verify-routing` 技能路由至远程执行，不在本地运行。
- **零“人肉定时器”红线（异步等待自主闭环）**：严禁让用户“等 CI / 远端任务 / 预热测试跑完再告诉我或提醒我”。凡由 Agent 触发或依赖的异步任务，必须自行等待（优先带 ETag 的 `ci-ctl.py` 轮询）并自动衔接下一步；若受单回合时长限制，使用 `【等待子任务：...】` / `【自动续跑：...】` 或脚本/CI 链式续接，**严禁**把异步等待标为 `【待人工】`。
- **默认 `go` 与免点名仓库定位**：用户发送开发、修复、重构或流程优化需求且未显式调用任何 `/<skill>` 时，默认读取并执行 `.agents/skills/go/SKILL.md`（用户显式指定 `/<other>` 时优先服从，纯只读查询保持轻量直答）。用户未点名仓库时，先结合界面截图、需求语义与仓库配置元数据自主推断目标仓库并直接推进，仅在证据确实无法消歧时才询问。
- **依赖迁移静默自动升级**：只要仓库存在 `.pengj-templates/migrations.toml` 且任一已登记上游满足 `current_ref != last_migrated_ref`，无需人工提醒或二次请示，静默运行 `dependency-migrate` 消化 `(old_ref, new_ref]` 区间内的全部 `docs/migrations/*.md` 账本条目、完成适配并推进 `.pengj-templates/migrations.toml` 水位线；同时，在普通无关功能或修 bug PR 中**严禁**擅自拉取远端新版本 bump 上游依赖。
- **仓库主语言与 CI 语言门禁**：由 `.pengj-templates/manifest.json` 与 `.pengj-templates/gate.toml` 的 `repo_lang`（`zh` | `en`）统一驱动文档文案、提交主题与 GitHub Actions 工作流语言（`pengj-templates-cli gate check-ci-lang`）。
- **UI 文案防泄露红线**：禁止面向用户的 UI 文案泄露开发态内部信息（ADR/Issue/PR 编号、内部文件路径、数据库/引擎名与架构工程黑话），调试细节仅限日志或开发者工具（`pengj-templates-cli gate check-ui-copy`）。
- **代码注释**：注释强制中文，专有名词保留英文。
- **代码语言守卫**：代码与字符串一律英文（中文仅限注释）；例外标 `lang-ok` / `lang-allow`，自检跑 `pengj-templates-cli gate check`。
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
