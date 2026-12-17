<!-- PENGJ_TEMPLATE_START -->

# gemini-auto-allow-clicker 编码规范
- **构建与测试**：统一走 `just check` / `just test`；定向测试一律用 `cargo nextest run`（禁用 `cargo test`，`--doc` 除外）。在**免编译环境**（非 CI 虚拟机且总内存 `<= 4 GiB` 或可用 `< 3 GiB`）下**严禁**本地运行 `cargo check`/`clippy`/`test`，仅本地跑秒级非编译门禁，若已提供高性能 PC Dagu 节点则默认全走 Dagu（Windows + 同机 WSL2 Linux）直替慢速云端 CI（仅硬分支保护要求 `ci/*` 时临合并前触发一次云端 CI），未提供 Dagu 时回落云端 CI（公开库走自身 CI，私有库走同组织 `ci-worker`，详见 `verify-routing` 与 `dagu` 技能）。
- **依赖迁移静默自动升级**：只要仓库存在 `.pengj-templates/migrations.toml` 且任一已登记上游满足 `current_ref != last_migrated_ref`，无需人工提醒或二次请示，静默运行 `dependency-migrate` 消化 `(old_ref, new_ref]` 区间内的全部 `docs/migrations/*.md` 账本条目、完成适配并推进 `.pengj-templates/migrations.toml` 水位线；同时，在普通无关功能或修 bug PR 中**严禁**擅自拉取远端新版本 bump 上游依赖。
- **代码注释**：注释强制中文，专有名词保留英文。
- **代码语言守卫**：代码与字符串一律英文（中文仅限注释）；例外标 `lang-ok` / `lang-allow`，自检跑 `pengj-templates-cli gate check`。
<!-- PENGJ_TEMPLATE_END -->


<!-- 项目专属规范写在下方（块外，模板更新时保留）。 -->

## 项目说明与开发约定

- **主脚本入口**：`gemini-auto-allow-clicker.user.js`（**禁止重命名或带版本号命名**，否则会破坏油猴 `@updateURL` / `@downloadURL` 的自动更新链路）。
- **版本递增规则**：每次修改脚本行为或修复问题并合入 `main` 前，必须递增脚本头部 `@version`（语义化版本），油猴插件依赖版本号递增触发自动更新或手动拉取更新。
- **语言门禁**：
  - 提交记录强制中文约定式提交（由 `.pengj-templates/gate.toml` 与 GitHub Actions `gate` 校验）。
  - JavaScript 代码与标识符强制英文；代码注释强制中文（由 `node scripts/check-js-lang.mjs` 与 `.github/workflows/userscript-check.yml` 校验；面向 Gemini 页面 UI 的中文提示字符串允许保留中文）。
- **本地与 CI 校验命令**：
  - `node --check gemini-auto-allow-clicker.user.js`
  - `node scripts/check-js-lang.mjs`
  - `pengj-templates-cli gate check`
