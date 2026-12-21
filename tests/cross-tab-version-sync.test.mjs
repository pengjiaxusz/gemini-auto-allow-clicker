import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, '..', 'packages/gemini-auto-allow-clicker/dist/gemini-auto-allow-clicker.user.js');
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function createStorageMock() {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
    _map: store,
  };
}

function loadScriptInSandbox({ gmVersion = '2.27.3', composerText = '' } = {}) {
  const localStorage = createStorageMock();
  const sessionStorage = createStorageMock();
  const gmStore = new Map();
  const broadcastMessages = [];
  let reloadCount = 0;
  let nextTimerId = 1;
  const timers = new Map();
  let capturedHook = null;

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.listeners = new Map();
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter((item) => item !== fn));
    }
    postMessage(msg) {
      broadcastMessages.push(msg);
    }
    close() {}
  }

  const fakeComposer = {
    isConnected: true,
    innerText: composerText,
    textContent: composerText,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 200, height: 40 }),
  };

  const docObj = {
    readyState: 'complete',
    hidden: false,
    visibilityState: 'visible',
    body: {
      querySelector: () => null,
      querySelectorAll: () => [],
      appendChild: () => {},
      contains: () => true,
    },
    documentElement: {
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    querySelector: (sel) => {
      if (composerText && String(sel).includes('contenteditable')) return fakeComposer;
      return null;
    },
    querySelectorAll: (sel) => {
      if (composerText && String(sel).includes('contenteditable')) return [fakeComposer];
      return [];
    },
    createElement: () => ({
      style: {},
      setAttribute: () => {},
      appendChild: () => {},
      addEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const windowObj = {
    location: {
      hostname: 'gemini.google.com',
      pathname: '/app/abc123',
      href: 'https://gemini.google.com/app/abc123',
      origin: 'https://gemini.google.com',
      reload() {
        reloadCount += 1;
      },
    },
    history: {
      pushState: () => {},
      replaceState: () => {},
    },
    document: docObj,
    localStorage,
    sessionStorage,
    BroadcastChannel: MockBroadcastChannel,
    Document: class Document {},
    Element: class Element {},
    HTMLElement: class HTMLElement {},
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class MutationObserver {
      observe() {}
      disconnect() {}
    },
    navigator: {
      locks: {
        request: async (_name, cb) => cb(),
      },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: () => nextTimerId++,
    clearInterval: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      capturedHook = api;
    },
  };
  windowObj.self = windowObj;
  windowObj.top = windowObj;
  windowObj.window = windowObj;

  const sandbox = {
    window: windowObj,
    self: windowObj,
    top: windowObj,
    document: docObj,
    localStorage,
    sessionStorage,
    BroadcastChannel: MockBroadcastChannel,
    Document: class Document {},
    Element: class Element {},
    HTMLElement: class HTMLElement {},
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class MutationObserver {
      observe() {}
      disconnect() {}
    },
    navigator: windowObj.navigator,
    location: windowObj.location,
    history: windowObj.history,
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
    getComputedStyle: windowObj.getComputedStyle,
    GM_info: { script: { version: gmVersion } },
    GM_getValue: (k, def) => (gmStore.has(k) ? gmStore.get(k) : def),
    GM_setValue: (k, v) => {
      gmStore.set(k, v);
    },
    GM_registerMenuCommand: () => {},
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: windowObj.__GEMINI_AUTO_ALLOW_TEST_HOOK__,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(SCRIPT_SOURCE, sandbox);
  assert.ok(capturedHook, '沙箱必须成功导出测试钩子');

  return {
    api: capturedHook,
    localStorage,
    sessionStorage,
    gmStore,
    broadcastMessages,
    getReloadCount: () => reloadCount,
    timers,
  };
}

test('场景 1：版本号比较 compareSemver 正确处理多位数与前缀', () => {
  const { api } = loadScriptInSandbox();
  assert.equal(api.compareSemver('2.27.3', '2.27.2'), 1);
  assert.equal(api.compareSemver('2.30.0', '2.9.9'), 1);
  assert.equal(api.compareSemver('v2.27.3', '2.27.3'), 0);
  assert.equal(api.compareSemver('2.27.1', '2.27.3'), -1);
  assert.equal(api.compareSemver('invalid', '2.27.3'), 0);
});

test('场景 2：新版标签页启动后自动向 localStorage、GM 与 BroadcastChannel 广播版本号', () => {
  const { api, localStorage, gmStore, broadcastMessages } = loadScriptInSandbox({
    gmVersion: '2.28.0',
  });
  api.announceCurrentVersion();

  const stored = JSON.parse(localStorage.getItem('__GEMINI_AUTO_ALLOW_LATEST_VERSION_V1__'));
  assert.equal(stored.version, '2.28.0');
  assert.equal(stored.type, 'SCRIPT_VERSION_ANNOUNCE');
  assert.ok(gmStore.has('__GEMINI_AUTO_ALLOW_LATEST_VERSION_V1__'));
  assert.ok(
    broadcastMessages.some((m) => m.type === 'SCRIPT_VERSION_ANNOUNCE' && m.version === '2.28.0')
  );
});

test('场景 3：旧版空闲标签页收到新版广播后自动刷新并写入防死循环标记', async () => {
  const env = loadScriptInSandbox({ gmVersion: '2.27.3' });
  const accepted = env.api.handleIncomingVersionAnnouncement({
    type: 'SCRIPT_VERSION_ANNOUNCE',
    version: '2.28.0',
    tabId: 'tab_new',
    ts: Date.now(),
  });
  assert.equal(accepted, true);
  assert.equal(env.api.getVersionSyncState().pendingVersionSyncTarget, '2.28.0');

  const reloaded = await env.api.attemptVersionSyncReload();
  assert.equal(reloaded, true);
  assert.equal(env.getReloadCount(), 1);
  assert.equal(
    env.sessionStorage.getItem('__GEMINI_AUTO_ALLOW_VERSION_SYNC_RELOADED__'),
    '2.28.0'
  );

  // 同一会话内再次收到同版本广播，防死循环守卫必须拦截
  const secondAccepted = env.api.handleIncomingVersionAnnouncement({
    type: 'SCRIPT_VERSION_ANNOUNCE',
    version: '2.28.0',
    tabId: 'tab_new',
    ts: Date.now(),
  });
  assert.equal(secondAccepted, false);
  assert.equal(env.getReloadCount(), 1);
});

test('场景 4：页面存在未发送草稿或 Autopilot 正在续跑时，暂缓刷新避免打断', async () => {
  const envDraft = loadScriptInSandbox({
    gmVersion: '2.27.3',
    composerText: '还没发出去的一段提示词',
  });
  envDraft.api.handleIncomingVersionAnnouncement({
    type: 'SCRIPT_VERSION_ANNOUNCE',
    version: '2.28.0',
  });
  assert.equal(envDraft.api.isTabSafeForVersionReload().safe, false);
  const reloadedDraft = await envDraft.api.attemptVersionSyncReload();
  assert.equal(reloadedDraft, false);
  assert.equal(envDraft.getReloadCount(), 0);
  assert.equal(envDraft.api.getVersionSyncState().hasTimer, true);

  const envPending = loadScriptInSandbox({ gmVersion: '2.27.3' });
  envPending.api.setRuntimeStateForTest({ autopilotStatus: 'pending' });
  envPending.api.handleIncomingVersionAnnouncement({
    type: 'SCRIPT_VERSION_ANNOUNCE',
    version: '2.28.0',
  });
  assert.equal(envPending.api.isTabSafeForVersionReload().safe, false);
  const reloadedPending = await envPending.api.attemptVersionSyncReload();
  assert.equal(reloadedPending, false);
  assert.equal(envPending.getReloadCount(), 0);
});

test('场景 5：其他标签页刚执行过升级刷新时，本页进入错峰排队不并发猛刷', async () => {
  const env = loadScriptInSandbox({ gmVersion: '2.27.3' });
  // 模拟 500ms 前另一个标签页刚刚执行过版本同步刷新
  env.localStorage.setItem('__GEMINI_AUTO_ALLOW_VERSION_SYNC_RELOAD_TS_V1__', String(Date.now() - 500));

  env.api.handleIncomingVersionAnnouncement({
    type: 'SCRIPT_VERSION_ANNOUNCE',
    version: '2.28.0',
  });
  const reloaded = await env.api.attemptVersionSyncReload();
  assert.equal(reloaded, false);
  assert.equal(env.getReloadCount(), 0);
  assert.equal(env.api.getVersionSyncState().hasTimer, true);
});
