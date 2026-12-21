// 会话钉住（Pinned Sessions）持久化、跨账号去重与实时匹配回归测试

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..');
const USERSCRIPT_PATH = path.join(REPO_ROOT, 'packages/gemini-auto-allow-clicker/dist/gemini-auto-allow-clicker.user.js');
const USERSCRIPT_SOURCE = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

function createMemoryStorage(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key) {
      const k = String(key);
      return store.has(k) ? store.get(k) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

function createSandbox(options = {}) {
  const ls = options.localStorage ?? createMemoryStorage();
  const gmStore = options.gmStore ?? new Map();
  const ss = createMemoryStorage();
  const pathname = options.pathname ?? '/u/0/app/conv-main';
  const origin = 'https://gemini.google.com';
  const locationObj = {
    origin,
    hostname: 'gemini.google.com',
    pathname,
    search: '',
    href: `${origin}${pathname}`,
    replace() {},
    assign() {},
    reload() {},
  };

  let capturedHook = null;
  const noop = () => {};

  const documentObj = {
    hidden: false,
    visibilityState: 'visible',
    readyState: 'complete',
    title: '主对话 - Google Gemini',
    body: { appendChild: noop, contains: () => false },
    documentElement: { appendChild: noop },
    addEventListener: noop,
    removeEventListener: noop,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      style: {},
      children: [],
      setAttribute: noop,
      appendChild: noop,
      addEventListener: noop,
      remove: noop,
    }),
    createTextNode: (txt) => ({ textContent: String(txt) }),
  };

  const sandbox = {
    Document: class {},
    console: { log: noop, warn: noop, error: noop },
    document: documentObj,
    window: null,
    location: locationObj,
    navigator: { userAgent: 'Mozilla/5.0' },
    localStorage: ls,
    sessionStorage: ss,
    history: { pushState: noop, replaceState: noop },
    URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    GM_registerMenuCommand: noop,
    GM_getValue: (k, d) => (gmStore.has(k) ? gmStore.get(k) : d),
    GM_setValue: (k, v) => gmStore.set(k, v),
    GM_info: { script: { version: '2.29.0' } },
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      capturedHook = api;
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.top = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(USERSCRIPT_SOURCE, sandbox, { filename: USERSCRIPT_PATH });
  assert.ok(capturedHook, '测试钩子应已挂载');
  return { api: capturedHook, ls, gmStore };
}

test('场景 1：钉住与取消钉住会话同时持久化到 localStorage 和 GM 存储，并按规范化 URL 去重', () => {
  const { api, ls, gmStore } = createSandbox();

  const added = api.togglePinSession({
    url: 'https://gemini.google.com/u/0/app/conv-alpha/?hl=zh#section',
    title: '重要对话 A',
    accountIndex: 0,
    prefix: '/u/0',
  });
  assert.equal(added, true);
  assert.equal(api.isSessionPinned('https://gemini.google.com/u/0/app/conv-alpha'), true);
  assert.equal(api.loadPinnedSessions().length, 1);

  assert.ok(ls.getItem(api.CONFIG.pinnedSessionsStorageKey));
  assert.ok(gmStore.get(api.CONFIG.pinnedSessionsStorageKey));

  const toggledOff = api.togglePinSession({
    url: 'https://gemini.google.com/u/0/app/conv-alpha?foo=bar',
    title: '重要对话 A',
    accountIndex: 0,
    prefix: '/u/0',
  });
  assert.equal(toggledOff, false);
  assert.equal(api.loadPinnedSessions().length, 0);
});

test('场景 2：拒绝非 gemini.google.com 恶意 URL 并安全忽略', () => {
  const { api } = createSandbox();
  assert.equal(api.normalizePinnedSessionUrl('https://evil.example.com/u/0/app/x'), '');
  assert.equal(api.normalizePinnedSessionUrl('javascript:alert(1)'), '');
  assert.equal(
    api.togglePinSession({
      url: 'https://evil.example.com/u/0/app/x',
      title: '恶意链接',
      accountIndex: 0,
    }),
    false
  );
  assert.equal(api.loadPinnedSessions().length, 0);
});

test('场景 3：buildPinnedEntries 可关联实时活跃 Tab 状态，且在 Tab 关闭后仍保留钉住记录', () => {
  const { api } = createSandbox();
  const now = Date.now();
  api.togglePinSession({
    url: 'https://gemini.google.com/u/1/app/conv-live',
    title: '旧标题',
    accountIndex: 1,
    prefix: '/u/1',
  });
  api.togglePinSession({
    url: 'https://gemini.google.com/u/2/app/conv-closed',
    title: '已关会话',
    accountIndex: 2,
    prefix: '/u/2',
  });

  const accounts = [
    {
      index: 1,
      prefix: '/u/1',
      tabs: {
        'tab-live-1': {
          tabId: 'tab-live-1',
          createdAt: now - 10000,
          lastHeartbeatAt: now,
          title: '实时新标题',
          path: '/u/1/app/conv-live',
          url: 'https://gemini.google.com/u/1/app/conv-live',
          isChat: true,
          isNewChat: false,
          enabled: true,
          autopilotStatus: 'idle',
          autopilotCount: 2,
          refreshMode: 'normal',
        },
      },
    },
  ];

  const entries = api.buildPinnedEntries(api.loadPinnedSessions(), accounts, now);
  assert.equal(entries.length, 2);

  const liveEntry = entries.find((e) => e.url.endsWith('/conv-live'));
  assert.ok(liveEntry);
  assert.equal(liveEntry.isLiveOpen, true);
  assert.equal(liveEntry.title, '实时新标题');
  assert.equal(liveEntry.liveTab.tabId, 'tab-live-1');

  const closedEntry = entries.find((e) => e.url.endsWith('/conv-closed'));
  assert.ok(closedEntry);
  assert.equal(closedEntry.isLiveOpen, false);
  assert.equal(closedEntry.title, '已关会话');
  assert.equal(closedEntry.status, null);

  assert.equal(api.unpinSession('https://gemini.google.com/u/2/app/conv-closed'), true);
  assert.equal(api.loadPinnedSessions().length, 1);
});

test('场景 4：置顶按钮移至顶栏控制当前会话，保留顶部已钉住取消按钮，移除会话行尾部钉子', () => {
  assert.equal(
    USERSCRIPT_SOURCE.includes('📌'),
    false,
    '脚本中不应再使用 📌 emoji 作为钉住图标'
  );
  assert.ok(
    USERSCRIPT_SOURCE.includes('function createPinIcon('),
    '应提供 SVG 钉住图标辅助函数 createPinIcon'
  );
  assert.ok(
    /pinCurrentBtn\.setAttribute\(UI_ATTR,\s*['"]pin-current-btn['"]\)/.test(USERSCRIPT_SOURCE),
    '顶栏应提供当前会话置顶按钮'
  );
  assert.ok(
    USERSCRIPT_SOURCE.includes('createPinIcon(isCurrentPinned)'),
    '顶栏置顶按钮应根据当前会话是否已置顶渲染 SVG 钉子图标'
  );
  assert.ok(
    USERSCRIPT_SOURCE.includes('createPinIcon(true)'),
    '顶部已钉住卡片取消按钮应保留实心 SVG 钉子图标'
  );
  assert.equal(
    USERSCRIPT_SOURCE.includes('createPinIcon(isPinnedTab)'),
    false,
    '账号列表每条会话后面不应再渲染钉子按钮'
  );
  assert.ok(
    /['"]data-pin-action['"]:\s*['"]unpin['"]/.test(USERSCRIPT_SOURCE),
    '顶部取消钉住按钮应标记 data-pin-action="unpin"'
  );
  assert.ok(
    /unpinBtn\.addEventListener\(['"]pointerdown['"]/.test(USERSCRIPT_SOURCE),
    '顶部取消钉住按钮应拦截 pointerdown 冒泡避免被行点击抢占'
  );
  const arrowLines = USERSCRIPT_SOURCE.split('\n').filter((line) => line.includes('↗'));
  assert.deepEqual(
    arrowLines.map((l) => l.trim()),
    ["mkActionBtn(\"Usage ↗\", {"],
    '仅应保留外部 Usage 链接按钮的 ↗，会话与钉住行应移除小箭头'
  );
});
