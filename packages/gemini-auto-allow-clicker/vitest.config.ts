import { defineConfig } from 'vitest/config';

// Vitest 单元测试配置（使用 happy-dom 模拟浏览器 DOM 环境）
export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
  },
});
