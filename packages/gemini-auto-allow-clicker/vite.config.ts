import { defineConfig } from 'vite';
import monkey from 'vite-plugin-monkey';
import pkg from './package.json' with { type: 'json' };

const RELEASE_BASE_URL =
  'https://github.com/pengjiaxusz/gemini-auto-allow-clicker/releases/latest/download';

// 使用 vite-plugin-monkey 将 TS + Preact 打包为单文件油猴脚本与独立 meta 文件
export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  plugins: [
    monkey({
      entry: 'src/main.ts',
      userscript: {
        name: 'Gemini Auto Allow Clicker',
        namespace: 'https://gemini.google.com/',
        version: pkg.version,
        description:
          '自动点击 gemini.google.com 中出现且可点击的 "Allow" / "允许" 按钮（1~3 秒随机延迟），自动关闭「休息一下 / Take a break」遮挡弹窗，支持新对话页语言无关自动切换任务模式与 Neon 模型、Autopilot 自动续跑、原生子智能体运行检测、多账号多 Tab 实时状态汇总、Web Locks 存活检测与 Agent Bus 按额度智能派单',
        match: [
          'https://gemini.google.com/*',
          'https://www.google.com/sorry/*',
          'https://google.com/sorry/*',
        ],
        grant: [
          'GM_registerMenuCommand',
          'GM_getValue',
          'GM_setValue',
          'GM_addValueChangeListener',
          'GM_removeValueChangeListener',
          'GM_xmlhttpRequest',
          'window.focus',
        ],
        connect: ['api.github.com'],
        'run-at': 'document-start',
        homepageURL: 'https://github.com/pengjiaxusz/gemini-auto-allow-clicker',
        supportURL: 'https://github.com/pengjiaxusz/gemini-auto-allow-clicker/issues',
        updateURL: `${RELEASE_BASE_URL}/gemini-auto-allow-clicker.meta.js`,
        downloadURL: `${RELEASE_BASE_URL}/gemini-auto-allow-clicker.user.js`,
      },
      build: {
        fileName: 'gemini-auto-allow-clicker.user.js',
        metaFileName: true,
        autoGrant: false,
      },
    }),
  ],
});
