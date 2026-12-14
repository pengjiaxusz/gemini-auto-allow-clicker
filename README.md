# Gemini Auto Allow Clicker

自用迭代的 Gemini 油猴脚本仓库，支持油猴（Tampermonkey / Violentmonkey）直接关联本仓库自动或手动拉取更新，无需手动复制粘贴。

## 一键安装

确保浏览器已安装油猴扩展（Tampermonkey 或 Violentmonkey），直接点击下方 Raw 链接即可唤起安装界面：

- **安装 / 更新直链**：[gemini-auto-allow-clicker.user.js](https://raw.githubusercontent.com/pengjiaxusz/gemini-auto-allow-clicker/main/gemini-auto-allow-clicker.user.js)

## 自动更新说明

- 脚本头部已配置 `@updateURL` 与 `@downloadURL` 指向本仓库 `main` 分支的 Raw 文件。
- 每次迭代只需要在 `gemini-auto-allow-clicker.user.js` 中**递增 `@version`** 并推送到 `main`：
  - 油猴会按设定的检查周期自动拉取更新；
  - 也可以在油猴管理面板点击 **「检查用户脚本更新」** 立即拉取（GitHub Raw 约有数分钟缓存）。

## 仓库规范与门禁

本仓库基于 [`pengj-templates`](https://github.com/pengjiaxusz/pengj-templates) 生成，内置以下自动校验：

- **提交记录中文**：通过 `pengj-templates` 的 `gate` 钩子与 GitHub Actions 强制校验中文约定式提交（`type(scope): 中文摘要`）。
- **编程英文、注释中文**：通过 `scripts/check-js-lang.mjs` 与 GitHub Actions 校验 JS 标识符使用英文、注释使用中文，以及 `.user.js` 头部更新元数据完整。

```bash
# 本地校验脚本语法与语言门禁
node --check gemini-auto-allow-clicker.user.js
node scripts/check-js-lang.mjs
```
