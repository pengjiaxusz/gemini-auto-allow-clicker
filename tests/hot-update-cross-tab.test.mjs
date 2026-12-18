// 内置跨 Tab 无刷新原地热更新与生命周期卸载回归测试
// 通过双沙箱模拟多标签页共享 GM 存储、localStorage storage 事件与 BroadcastChannel，验证单 Tab 拉取、全 Tab 零刷新热更与熔断保护

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..');
const USERSCRIPT_PATH = path.join(REPO_ROOT, 'gemini-auto-allow-clicker.user.js');
const USERSCRIPT_SOURCE = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

// 构造合法的远端模拟新版本脚本源码
function buildMockRemoteScript(version, markerCode = '') {
  const padding = '// '.padEnd(120, 'x') + '\n';
  return [
    '// ==UserScript==',
    '// @name         Gemini Auto Allow Clicker',
    `// @version      ${version}`,
    '// @updateURL    https://raw.githubusercontent.com/pengjiaxusz/gemini-auto-allow-clicker/main/gemini-auto-allow-clicker.user.js',
    '// @downloadURL  https://raw.githubusercontent.com/pengjiaxusz/gemini-auto-allow-clicker/main/gemini-auto-allow-clicker.user.js',
    '// ==/UserScript==',
    padding.repeat(4),
    '(() => {',
    `  globalThis.__HOT_UPDATED_TO__ = '${version}';`,
    '  globalThis.__HOT_UPDATE_BOOT_COUNT__ = (globalThis.__HOT_UPDATE_BOOT_COUNT__ || 0) + 1;',
    markerCode,
    '})();',
  ].join('\n');
}

// 跨 Tab 共享总线：模拟多 Tab 的 localStorage storage 事件与 BroadcastChannel
function createSharedBus() {
  const storageMap = new Map();
  const gmStore = new Map();
  const storageSubscribers = new Set();
  const bcChannels = new Map(); // channelName -> Set<instance>

  function createTabLocalStorage(tabId) {
    return {
      getItem(key) {
        const k = String(key);
        return storageMap.has(k) ? storageMap.get(k) : null;
      },
      setItem(key, value) {
        const k = String(key);
        const oldValue = storageMap.has(k) ? storageMap.get(k) : null;
        const newValue = String(value);
        storageMap.set(k, newValue);
        for (const sub of storageSubscribers) {
          if (sub.tabId !== tabId) {
            sub.onStorage({ key: k, oldValue, newValue });
          }
        }
      },
      removeItem(key) {
        const k = String(key);
        const oldValue = storageMap.has(k) ? storageMap.get(k) : null;
        storageMap.delete(k);
        for (const sub of storageSubscribers) {
          if (sub.tabId !== tabId) {
            sub.onStorage({ key: k, oldValue, newValue: null });
          }
        }
      },
    };
  }

  function createBroadcastChannelClass(tabId) {
    return class MockBroadcastChannel {
      constructor(name) {
        this.name = name;
        this.tabId = tabId;
        this.listeners = new Set();
        this.closed = false;
        if (!bcChannels.has(name)) bcChannels.set(name, new Set());
        bcChannels.get(name).add(this);
      }
      addEventListener(type, fn) {
        if (type === 'message') this.listeners.add(fn);
      }
      removeEventListener(type, fn) {
        if (type === 'message') this.listeners.delete(fn);
      }
      postMessage(data) {
        if (this.closed) return;
        const peers = bcChannels.get(this.name);
        if (!peers) return;
        for (const peer of peers) {
          if (peer !== this && !peer.closed && peer.tabId !== this.tabId) {
            for (const fn of peer.listeners) {
              fn({ data });
            }
          }
        }
      }
      close() {
        this.closed = true;
        bcChannels.get(this.name)?.delete(this);
      }
    };
  }

  return {
    gmStore,
    storageMap,
    createTabLocalStorage,
    createBroadcastChannelClass,
    subscribeStorage(tabId, onStorage) {
      const sub = { tabId, onStorage };
      storageSubscribers.add(sub);
      return () => storageSubscribers.delete(sub);
    },
  };
}

// 构造独立标签页沙箱
function createTabSandbox(bus, options = {}) {
  const tabId = options.tabId || `tab_${Math.random().toString(36).slice(2, 7)}`;
  let currentNow = options.initialNow ?? Date.UTC(2026, 11, 18, 0, 0, 0);
  let reloadCount = 0;
  let clearedIntervalCount = 0;
  let disconnectedObserverCount = 0;
  let nextTimerId = 1;
  const activeIntervals = new Set();
  const windowListeners = new Map();

  const tabLocalStorage = bus.createTabLocalStorage(tabId);
  const sessionMap = new Map();
  const tabSessionStorage = {
    getItem(k) {
      return sessionMap.has(String(k)) ? sessionMap.get(String(k)) : null;
    },
    setItem(k, v) {
      sessionMap.set(String(k), String(v));
    },
    removeItem(k) {
      sessionMap.delete(String(k));
    },
  };

  const locationObj = {
    origin: 'https://gemini.google.com',
    hostname: 'gemini.google.com',
    pathname: options.pathname ?? '/u/0/app',
    search: '',
    get href() {
      return `${this.origin}${this.pathname}${this.search}`;
    },
    replace() {},
    assign() {},
    reload() {
      reloadCount += 1;
    },
  };

  let hiddenFlag = Boolean(options.hidden);
  class MockDocument {
    get hidden() {
      return hiddenFlag;
    }
    get visibilityState() {
      return hiddenFlag ? 'hidden' : 'visible';
    }
  }

  const documentObj = Object.assign(new MockDocument(), {
    readyState: 'complete',
    title: 'Google Gemini',
    body: {
      appendChild() {},
      contains() {
        return false;
      },
      querySelectorAll() {
        return [];
      },
    },
    documentElement: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return {
        style: {},
        setAttribute() {},
        appendChild() {},
        addEventListener() {},
        remove() {},
      };
    },
  });

  const windowObj = {
    location: locationObj,
    document: documentObj,
    localStorage: tabLocalStorage,
    sessionStorage: tabSessionStorage,
    history: {
      pushState() {},
      replaceState() {},
    },
    innerWidth: 1440,
    innerHeight: 900,
    name: '',
    setTimeout() {
      return nextTimerId++;
    },
    clearTimeout() {},
    setInterval() {
      const id = nextTimerId++;
      activeIntervals.add(id);
      return id;
    },
    clearInterval(id) {
      if (activeIntervals.delete(id)) {
        clearedIntervalCount += 1;
      }
    },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    focus() {},
    open() {},
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.top = windowObj;

  bus.subscribeStorage(tabId, (evt) => {
    const handlers = windowListeners.get('storage');
    if (!handlers) return;
    for (const fn of Array.from(handlers)) {
      fn(evt);
    }
  });

  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) {
      super(...(args.length === 0 ? [currentNow] : args));
    }
    static now() {
      return currentNow;
    }
  }

  let capturedHook = null;
  const context = {
    window: windowObj,
    self: windowObj,
    top: windowObj,
    document: documentObj,
    Document: MockDocument,
    navigator: {},
    location: locationObj,
    localStorage: tabLocalStorage,
    sessionStorage: tabSessionStorage,
    BroadcastChannel: bus.createBroadcastChannelClass(tabId),
    MutationObserver: class {
      observe() {}
      disconnect() {
        disconnectedObserverCount += 1;
      }
    },
    Date: MockDate,
    URL,
    URLSearchParams,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    JSON,
    Math,
    RegExp,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Function,
    console: { log() {}, warn() {}, error() {} },
    GM_getValue: (key, fallbackVal) => (bus.gmStore.has(key) ? bus.gmStore.get(key) : fallbackVal),
    GM_setValue: (key, value) => {
      bus.gmStore.set(key, value);
    },
    GM_registerMenuCommand() {},
    GM_xmlhttpRequest: options.onXhr,
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      capturedHook = api;
    },
  };
  context.globalThis = context;

  vm.runInNewContext(USERSCRIPT_SOURCE, context, { filename: USERSCRIPT_PATH });
  assert.ok(capturedHook, '测试钩子应成功注入');
  capturedHook.setTabId(tabId);
  capturedHook.CONFIG.hotUpdateMinCodeLength = 100;

  return {
    tabId,
    api: capturedHook,
    context,
    getReloadCount: () => reloadCount,
    getActiveIntervalCount: () => activeIntervals.size,
    getClearedIntervalCount: () => clearedIntervalCount,
    getDisconnectedObserverCount: () => disconnectedObserverCount,
    setHidden(val) {
      hiddenFlag = Boolean(val);
    },
    advanceNow(ms) {
      currentNow += ms;
    },
  };
}

test('场景 1：Tab A 拉取新版后原地无刷新热更新，并广播通知 Tab B 零网络请求同步原地热更新', async () => {
  const bus = createSharedBus();
  let xhrCallCount = 0;
  const remoteCode = buildMockRemoteScript('2.27.0');

  const onXhr = (req) => {
    xhrCallCount += 1;
    req.onload({
      status: 200,
      responseText: remoteCode,
      responseHeaders: 'etag: "etag-2270"\r\n',
    });
  };

  const tabA = createTabSandbox(bus, { tabId: 'tab_a', onXhr });
  const tabB = createTabSandbox(bus, { tabId: 'tab_b', onXhr });

  // 挂载两页的观察者与热更新通道
  tabA.api.observeRoot(tabA.context.document);
  tabB.api.observeRoot(tabB.context.document);
  tabA.api.startHotUpdateLoop();
  tabB.api.startHotUpdateLoop();

  const res = await tabA.api.checkForHotUpdate({ manual: true });
  assert.equal(res.updated, true, 'Tab A 应成功完成原地热更新');
  assert.equal(res.version, '2.27.0');
  assert.equal(xhrCallCount, 1, '全浏览器仅应发起 1 次网络请求，其余 Tab 直接复用本地缓存');

  // 验证 Tab A 与 Tab B 均完成旧实例卸载、原地运行新版且从未刷新浏览器标签页
  assert.equal(tabA.api.isRuntimeDisposed(), true, 'Tab A 旧实例应已完整卸载');
  assert.equal(tabB.api.isRuntimeDisposed(), true, 'Tab B 旧实例应通过跨 Tab 广播自动卸载');
  assert.equal(tabA.context.__HOT_UPDATED_TO__, '2.27.0', 'Tab A 应原地运行 2.27.0');
  assert.equal(tabB.context.__HOT_UPDATED_TO__, '2.27.0', 'Tab B 应原地运行 2.27.0');
  assert.equal(tabA.getReloadCount(), 0, 'Tab A 绝不能调用 location.reload()');
  assert.equal(tabB.getReloadCount(), 0, 'Tab B 绝不能调用 location.reload()');
  assert.equal(tabA.getActiveIntervalCount(), 0, 'Tab A 卸载后不应残留旧定时器');
  assert.equal(tabB.getActiveIntervalCount(), 0, 'Tab B 卸载后不应残留旧定时器');
  assert.ok(tabA.getDisconnectedObserverCount() >= 1, 'Tab A 卸载时应断开 MutationObserver');
  assert.ok(tabB.getDisconnectedObserverCount() >= 1, 'Tab B 卸载时应断开 MutationObserver');
});

test('场景 2：后台 Tab 不主动发起网络检查，冷却期内前台 Tab 不重复拉取', async () => {
  const bus = createSharedBus();
  let xhrCallCount = 0;

  const onXhr = (req) => {
    xhrCallCount += 1;
    req.onload({
      status: 304,
      responseText: '',
      responseHeaders: 'etag: "etag-same"\r\n',
    });
  };

  const bgTab = createTabSandbox(bus, { tabId: 'tab_bg', hidden: true, onXhr });
  const fgTab1 = createTabSandbox(bus, { tabId: 'tab_fg1', hidden: false, onXhr });
  const fgTab2 = createTabSandbox(bus, { tabId: 'tab_fg2', hidden: false, onXhr });

  const bgRes = await bgTab.api.checkForHotUpdate({ manual: false });
  assert.equal(bgRes.reason, 'background_tab', '后台 Tab 不应发起自动网络拉取');
  assert.equal(xhrCallCount, 0);

  const fg1Res = await fgTab1.api.checkForHotUpdate({ manual: false });
  assert.equal(fg1Res.reason, 'not_modified', '首个前台 Tab 到达检查窗口应正常请求一次');
  assert.equal(xhrCallCount, 1);

  const fg2Res = await fgTab2.api.checkForHotUpdate({ manual: false });
  assert.equal(fg2Res.reason, 'cooldown', '冷却期内其他前台 Tab 不应重复发起网络请求');
  assert.equal(xhrCallCount, 1);
});

test('场景 3：新开标签页命中本地缓存直接原地引导新版；油猴本体已升级则清理过时缓存', () => {
  const bus = createSharedBus();
  const cachedNewer = buildMockRemoteScript('2.28.0');

  const tab1 = createTabSandbox(bus, { tabId: 'tab_new_1' });
  tab1.api.writeCachedHotUpdateBundle({
    version: '2.28.0',
    code: cachedNewer,
    updatedAt: Date.now(),
    sourceTabId: 'tab_other',
  });

  const booted = tab1.api.tryApplyCachedHotUpdate('启动引导测试');
  assert.equal(booted, true, '命中更高版本缓存时应零网络原地引导升级');
  assert.equal(tab1.context.__HOT_UPDATED_TO__, '2.28.0');
  assert.equal(tab1.getReloadCount(), 0);

  // 写入一个不高于当前版本的陈旧缓存，验证自动清理
  const tab2 = createTabSandbox(bus, { tabId: 'tab_old_cache' });
  tab2.api.writeCachedHotUpdateBundle({
    version: tab2.api.SCRIPT_VERSION,
    code: buildMockRemoteScript(tab2.api.SCRIPT_VERSION),
    updatedAt: Date.now(),
    sourceTabId: 'tab_other',
  });
  const skipped = tab2.api.tryApplyCachedHotUpdate('陈旧缓存检查');
  assert.equal(skipped, false);
  assert.equal(tab2.api.readCachedHotUpdateBundle(), null, '油猴已不低于缓存版本时应清理旧缓存');
});

test('场景 4：远端脚本存在语法错误时预编译拦截并熔断，旧实例保持正常运行不受影响', async () => {
  const bus = createSharedBus();
  const brokenCode = [
    '// ==UserScript==',
    '// @name         Gemini Auto Allow Clicker',
    '// @version      2.29.0',
    '// ==/UserScript==',
    '// '.padEnd(150, 'x'),
    'function broken( { return ;;;',
  ].join('\n');

  const tab = createTabSandbox(bus, {
    tabId: 'tab_broken',
    onXhr: (req) => {
      req.onload({ status: 200, responseText: brokenCode, responseHeaders: '' });
    },
  });

  const res = await tab.api.checkForHotUpdate({ manual: true });
  assert.equal(res.updated, false, '损坏源码不得执行热更新');
  assert.equal(res.reason, 'compile_error');
  assert.equal(tab.api.isRuntimeDisposed(), false, '校验失败时旧版运行时必须保持完整存活');

  // 直接尝试应用损坏包时应记录 failedVersion 熔断
  const applied = tab.api.applyHotUpdateBundle({ version: '2.29.0', code: brokenCode }, '熔断验证');
  assert.equal(applied, false);
  assert.equal(tab.api.readHotUpdateMeta().failedVersion, '2.29.0', '损坏版本应写入熔断记录');
});

test('场景 5：关闭内置自动热更新开关持久生效且跨 Tab 同步阻止自动检查', async () => {
  const bus = createSharedBus();
  let xhrCallCount = 0;
  const onXhr = (req) => {
    xhrCallCount += 1;
    req.onload({ status: 200, responseText: buildMockRemoteScript('2.30.0'), responseHeaders: '' });
  };

  const tabA = createTabSandbox(bus, { tabId: 'tab_toggle_a', onXhr });
  const tabB = createTabSandbox(bus, { tabId: 'tab_toggle_b', onXhr });

  tabA.api.setHotUpdateEnabled(false);
  assert.equal(tabB.api.getRuntimeState().hotUpdateEnabled, false, 'Tab B 应通过 storage 事件同步关闭状态');

  const autoRes = await tabB.api.checkForHotUpdate({ manual: false });
  assert.equal(autoRes.reason, 'disabled');
  assert.equal(xhrCallCount, 0);
});
