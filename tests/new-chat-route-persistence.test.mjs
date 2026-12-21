// 新对话页待机、切页状态自动重置与浏览器持久化（GM_getValue/GM_setValue）回归测试
// 独立于实现源码，通过 node:vm 沙箱注入浏览器环境验证用户可观测行为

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

// 内存版 Storage 模拟，支持 localStorage 与 sessionStorage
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

// 构造支持可切换路径与 GM 持久化存储的浏览器沙箱
function createSandbox(options = {}) {
  let currentNow = options.initialNow ?? Date.UTC(2026, 11, 16, 12, 0, 0);
  const sharedLocalStorage = options.localStorage ?? createMemoryStorage();
  const tabSessionStorage = options.sessionStorage ?? createMemoryStorage();
  const gmStore = options.gmStore ?? new Map();
  const heldLockNames = options.heldLockNames ?? new Set();

  const locationObj = {
    origin: 'https://gemini.google.com',
    hostname: 'gemini.google.com',
    pathname: options.pathname ?? '/u/7/app/conv-1',
    search: options.search ?? '',
    get href() {
      return `${this.origin}${this.pathname}${this.search}`;
    },
    replace() {},
    assign() {},
    reload() {},
  };

  class MockDocument {
    get hidden() {
      return Boolean(this._hidden);
    }
    get visibilityState() {
      return this._hidden ? 'hidden' : 'visible';
    }
  }

  const documentObj = Object.assign(new MockDocument(), {
    _hidden: false,
    readyState: 'complete',
    title: options.title ?? 'Google Gemini',
    body: {
      appendChild() {},
      contains() {
        return false;
      },
    },
    documentElement: {
      appendChild() {},
    },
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

  const navigatorObj = {
    locks: {
      async query() {
        return {
          held: Array.from(heldLockNames).map((name) => ({ name, mode: 'exclusive' })),
          pending: [],
        };
      },
      async request(name, optsOrCallback, maybeCallback) {
        const cb = typeof optsOrCallback === 'function' ? optsOrCallback : maybeCallback;
        const opts = typeof optsOrCallback === 'object' && optsOrCallback ? optsOrCallback : {};
        if (opts.ifAvailable && heldLockNames.has(name)) {
          return cb ? cb(null) : null;
        }
        heldLockNames.add(name);
        return cb ? cb({ name }) : { name };
      },
    },
  };

  let capturedHook = null;

  const windowObj = {
    location: locationObj,
    document: documentObj,
    navigator: navigatorObj,
    localStorage: sharedLocalStorage,
    sessionStorage: tabSessionStorage,
    history: {
      pushState(_state, _title, url) {
        if (typeof url === 'string' && url.startsWith('/')) {
          locationObj.pathname = url;
        }
      },
      replaceState(_state, _title, url) {
        if (typeof url === 'string' && url.startsWith('/')) {
          locationObj.pathname = url;
        }
      },
    },
    innerWidth: 1440,
    innerHeight: 900,
    name: options.windowName ?? '',
    setTimeout(fn) {
      return 1;
    },
    clearTimeout() {},
    setInterval() {
      return 1;
    },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    open() {},
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.top = windowObj;

  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super(currentNow);
      } else {
        super(...args);
      }
    }
    static now() {
      return currentNow;
    }
  }

  const context = {
    window: windowObj,
    self: windowObj,
    top: windowObj,
    document: documentObj,
    Document: MockDocument,
    navigator: navigatorObj,
    location: locationObj,
    localStorage: sharedLocalStorage,
    sessionStorage: tabSessionStorage,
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
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    console: { log() {}, warn() {}, error() {} },
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
    GM_getValue(key, defaultVal = null) {
      return gmStore.has(key) ? gmStore.get(key) : defaultVal;
    },
    GM_setValue(key, val) {
      gmStore.set(key, val);
    },
    __GEMINI_AUTO_ALLOW_TEST_HOOK__(api) {
      capturedHook = api;
    },
  };
  context.globalThis = context;

  vm.runInNewContext(USERSCRIPT_SOURCE, context, {
    filename: 'gemini-auto-allow-clicker.user.js',
  });

  assert.ok(capturedHook, '必须成功捕获油猴脚本测试契约钩子');

  return {
    api: capturedHook,
    locationObj,
    windowObj,
    localStorage: sharedLocalStorage,
    gmStore,
    advanceTime(ms) {
      currentNow += ms;
      return currentNow;
    },
    now() {
      return currentNow;
    },
  };
}

test('场景 1：/app 结尾路径视为新对话页面，不启用自动允许/刷新/续跑，带会话 ID 后才启用', () => {
  const env = createSandbox({ pathname: '/u/7/app' });
  const { api } = env;

  assert.equal(api.isNewChatPage('/app'), true);
  assert.equal(api.isNewChatPage('/app/'), true);
  assert.equal(api.isNewChatPage('/u/7/app'), true);
  assert.equal(api.isNewChatPage('/u/7/app/'), true);
  assert.equal(api.isChatPage('/app'), false);
  assert.equal(api.isChatPage('/u/7/app'), false);
  assert.equal(api.isChatPage('/u/7/app/'), false);

  assert.equal(api.isNewChatPage('/u/7/app/abc123def'), false);
  assert.equal(api.isChatPage('/u/7/app/abc123def'), true);
  assert.equal(api.isChatPage('/app/abc123def'), true);
  assert.equal(api.isChatPage('/u/7/gem/my-gem/xyz'), true);

  assert.equal(api.isNewChatPage('/u/7/usage'), false);
  assert.equal(api.isChatPage('/u/7/usage'), false);

  assert.equal(api.getCleanTabTitle(), '新对话');

  const snap = api.buildCurrentTabSnapshot(env.now());
  assert.equal(snap.isNewChat, true);
  assert.equal(snap.isChat, false);

  const status = api.classifyTabRecord({
    ...snap,
    autopilotStatus: 'done',
  });
  assert.equal(status.group, 'paused');
  assert.equal(status.shortLabel, '新对话');

  // 新对话页执行 scanAndClick 不应产生待点允许任务
  api.scanAndClick();
  assert.equal(api.getRuntimeState().pendingClicksCount, 0);
});

test('场景 2：从已完成对话切换到新对话页、不相干页面或其他对话时，立即重置显示与运行状态', () => {
  const env = createSandbox({ pathname: '/u/7/app/conv-1' });
  const { api, locationObj } = env;

  api.setRuntimeStateForTest({
    enabled: true,
    autopilotEnabled: true,
    autopilotStatus: 'done',
    autopilotReason: '任务全部完成（已自动停止刷新）',
    autopilotCount: 6,
    refreshMode: 'stuck_watch',
  });
  assert.equal(api.getRuntimeState().autopilotStatus, 'done');

  // 1) 切换到 /u/7/app 新对话页
  locationObj.pathname = '/u/7/app';
  const changed1 = api.handleRouteChange('pushState');
  assert.equal(changed1, true);
  const stateAfterNewChat = api.getRuntimeState();
  assert.equal(stateAfterNewChat.autopilotStatus, 'idle');
  assert.equal(stateAfterNewChat.autopilotCount, 0);
  assert.equal(stateAfterNewChat.refreshMode, 'normal');
  assert.equal(stateAfterNewChat.enabled, true, '不应重置用户的总开关偏好');
  assert.equal(stateAfterNewChat.autopilotEnabled, true, '不应重置用户的自动续跑偏好');

  const reg1 = api.readAccountRegistry();
  const curTab1 = reg1.accounts['7']?.tabs?.[api.getTabId()];
  assert.ok(curTab1, '存活的新对话页应保留当前 Tab 快照并在面板显示');
  assert.equal(curTab1.autopilotStatus, 'idle');
  assert.equal(api.classifyTabRecord(curTab1).shortLabel, '新对话');

  // 2) 发送消息进入新会话 /u/7/app/conv-2 并再次进入 done 后，切换到不相干页面 /u/7/usage
  locationObj.pathname = '/u/7/app/conv-2';
  api.handleRouteChange('pushState');
  api.setRuntimeStateForTest({
    autopilotStatus: 'done',
    autopilotCount: 3,
  });
  assert.equal(api.getRuntimeState().autopilotStatus, 'done');

  locationObj.pathname = '/u/7/usage';
  const changed2 = api.handleRouteChange('pushState');
  assert.equal(changed2, true);
  assert.equal(api.getRuntimeState().autopilotStatus, 'idle');
  assert.equal(api.getRuntimeState().autopilotCount, 0);

  const reg2 = api.readAccountRegistry();
  const curTab2 = reg2.accounts['7']?.tabs?.[api.getTabId()];
  assert.ok(curTab2, '存活的非对话页应保留当前 Tab 快照并在面板显示');
  assert.equal(api.classifyTabRecord(curTab2).shortLabel, '非对话');

  // 3) 从会话 conv-3（已完成）直接切到会话 conv-4，也必须重置已完成状态
  locationObj.pathname = '/u/7/app/conv-3';
  api.handleRouteChange('pushState');
  api.setRuntimeStateForTest({ autopilotStatus: 'done', autopilotCount: 4 });
  locationObj.pathname = '/u/7/app/conv-4';
  api.handleRouteChange('pushState');
  assert.equal(api.getRuntimeState().autopilotStatus, 'idle');
  assert.equal(api.getRuntimeState().autopilotCount, 0);
});

test('场景 3：带 window.name 历史 done 状态整页跳转到 /u/7/app 时，初始化即重置为 idle', () => {
  const payload = encodeURIComponent(
    JSON.stringify({
      enabled: true,
      handledFingerprints: [],
      autopilotEnabled: true,
      autopilotCount: 9,
      autopilotLastFp: 'step-9',
      autopilotSameFpCount: 0,
      autopilotStatus: 'done',
      autopilotReason: '任务全部完成',
      handledSentinelKeys: [],
      lastPath: '/u/7/app/conv-old',
    })
  );

  const env = createSandbox({
    pathname: '/u/7/app',
    windowName: `__GEMINI_AUTO_ALLOW_TAB__:${payload}`,
  });

  const state = env.api.getRuntimeState();
  assert.equal(state.autopilotStatus, 'idle');
  assert.equal(state.autopilotCount, 0);
  assert.equal(state.enabled, true);
});

test('场景 4：浏览器重启后通过 GM 持久化存储恢复多账号余额与对话状态，并支持 0ms 回填当前账号额度', () => {
  const sharedGmStore = new Map();
  const t0 = Date.UTC(2026, 11, 16, 12, 0, 0);

  // 会话 1：写入账号 #0 和 #7 的余额与对话状态
  const session1 = createSandbox({
    pathname: '/u/0/app/conv-alpha',
    gmStore: sharedGmStore,
    initialNow: t0,
  });

  session1.api.writeAccountRegistry({
    accounts: {
      '0': {
        index: 0,
        prefix: '/u/0',
        tier: 'Ultra',
        fiveHourUsedPct: 32.5,
        fiveHourRemaining: 67.5,
        fiveHourResetUtc: new Date(t0 + 2 * 3600 * 1000).toISOString(),
        weeklyUsedPct: 18.0,
        weeklyRemaining: 82.0,
        weeklyResetUtc: new Date(t0 + 4 * 24 * 3600 * 1000).toISOString(),
        updatedAt: t0,
        lastSeenAt: t0,
        tabs: {
          tab_alpha: {
            tabId: 'tab_alpha',
            createdAt: t0 - 60_000,
            lastHeartbeatAt: t0,
            title: 'Alpha 任务',
            path: '/u/0/app/conv-alpha',
            url: 'https://gemini.google.com/u/0/app/conv-alpha',
            isChat: true,
            enabled: true,
            autopilotEnabled: true,
            autopilotStatus: 'done',
            autopilotCount: 3,
            refreshMode: 'normal',
            retainedClosed: true,
            retainedClosedAt: t0,
          },
        },
      },
      '7': {
        index: 7,
        prefix: '/u/7',
        tier: 'Pro',
        fiveHourUsedPct: 80.0,
        fiveHourRemaining: 20.0,
        fiveHourResetUtc: new Date(t0 + 3600 * 1000).toISOString(),
        weeklyUsedPct: 45.0,
        weeklyRemaining: 55.0,
        weeklyResetUtc: new Date(t0 + 3 * 24 * 3600 * 1000).toISOString(),
        updatedAt: t0,
        lastSeenAt: t0,
        tabs: {
          tab_beta: {
            tabId: 'tab_beta',
            createdAt: t0 - 30_000,
            lastHeartbeatAt: t0,
            title: 'Beta 任务',
            path: '/u/7/app/conv-beta',
            url: 'https://gemini.google.com/u/7/app/conv-beta',
            isChat: true,
            enabled: true,
            autopilotEnabled: true,
            autopilotStatus: 'idle',
            autopilotCount: 1,
            refreshMode: 'quota_wait',
            quotaResetLabel: '14:30',
            sleeping: true,
            sleepingAt: t0,
          },
        },
      },
    },
  });

  // 模拟浏览器重开：全新空 localStorage，但油猴持久化存储 GM_getValue 保留
  const freshLocalStorage = createMemoryStorage();
  const session2 = createSandbox({
    pathname: '/u/0/app',
    localStorage: freshLocalStorage,
    gmStore: sharedGmStore,
    initialNow: t0 + 10 * 60 * 1000,
  });

  const restoredReg = session2.api.readAccountRegistry();
  assert.ok(restoredReg.accounts['0'], '必须从持久化存储恢复账号 #0');
  assert.ok(restoredReg.accounts['7'], '必须从持久化存储恢复账号 #7');
  assert.equal(restoredReg.accounts['7'].fiveHourUsedPct, 80.0);
  assert.equal(restoredReg.accounts['7'].weeklyUsedPct, 45.0);

  // localStorage 已被自动回填
  assert.ok(
    freshLocalStorage.getItem(session2.api.CONFIG.multiAccountStorageKey),
    '恢复后应自动回填 localStorage'
  );

  // 当前账号 #0 额度应立即回填到 usageState（无需等待网络请求）
  const hydrated = session2.api.hydrateUsageStateFromRegistry();
  assert.equal(hydrated, true);
  const usage = session2.api.getUsageState();
  assert.equal(usage.fiveHourUsedPct, 32.5);
  assert.equal(usage.weeklyUsedPct, 18.0);
  assert.equal(usage.tier, 'Ultra');

  // 留存/节能标签页应保留上次对话状态供重开浏览器后参考
  const statusAlpha = session2.api.classifyTabRecord(restoredReg.accounts['0'].tabs.tab_alpha);
  assert.equal(statusAlpha.group, 'retained_closed');
  assert.equal(statusAlpha.shortLabel, '已关留存');
  assert.equal(statusAlpha.lastKnownLabel, '已完成');

  const statusBeta = session2.api.classifyTabRecord(restoredReg.accounts['7'].tabs.tab_beta);
  assert.equal(statusBeta.group, 'sleeping');
  assert.equal(statusBeta.shortLabel, '已节能');
  assert.equal(statusBeta.lastKnownLabel, '限额(14:30)');

  // 主动删除其他账号后，持久化存储也同步删除，不会复活
  session2.api.removeAccountFromRegistry(7);
  const afterDelete = session2.api.readAccountRegistry();
  assert.equal(afterDelete.accounts['7'], undefined);
});
