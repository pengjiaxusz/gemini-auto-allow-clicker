// 多账号标签页留存、浏览器节能区分与手动清理边界回归测试
// 独立于实现源码，通过 node:vm 沙箱注入浏览器环境并调用公开测试契约验证用户可观测行为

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

// 内存版 Storage 模拟，支持多标签页共享 localStorage 或独立 sessionStorage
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

// 构造可控虚拟时钟、共享存储与 Web Locks 环境的浏览器沙箱实例
function createBrowserSandbox(options = {}) {
  let currentNow = options.initialNow ?? Date.UTC(2026, 11, 16, 12, 0, 0);
  const sharedLocalStorage = options.localStorage ?? createMemoryStorage();
  const tabSessionStorage = options.sessionStorage ?? createMemoryStorage();
  const heldLockNames = options.heldLockNames ?? new Set();
  const broadcastMessages = options.broadcastMessages ?? [];

  const pathname = options.pathname ?? '/u/0/app/conv-main';
  const search = options.search ?? '';
  const origin = options.origin ?? 'https://gemini.google.com';
  const hostname = options.hostname ?? 'gemini.google.com';

  const locationObj = {
    origin,
    hostname,
    pathname,
    search,
    href: `${origin}${pathname}${search}`,
    replace() {},
    assign() {},
    reload() {},
  };

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
    }

    postMessage(payload) {
      broadcastMessages.push({ channel: this.name, payload });
    }

    addEventListener() {}

    removeEventListener() {}

    close() {}
  }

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
    title: options.title ?? '主对话 - Google Gemini',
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
    Document: MockDocument,
    HTMLElement: class MockHTMLElement {},
    Element: class MockElement {},
    Node: class MockNode {},
    MutationObserver: class MockMutationObserver {
      observe() {}
      disconnect() {}
    },
    document: documentObj,
    localStorage: sharedLocalStorage,
    sessionStorage: tabSessionStorage,
    navigator: navigatorObj,
    BroadcastChannel: MockBroadcastChannel,
    URL,
    URLSearchParams,
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    GM_registerMenuCommand() {},
    __getFakeNow__: () => currentNow,
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      capturedHook = api;
    },
  };

  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.top = windowObj;
  windowObj.globalThis = windowObj;

  const context = vm.createContext(windowObj);

  // 在沙箱内接管 Date.now，确保所有超时与宽限判断严格受测试时钟控制
  vm.runInContext('Date.now = () => __getFakeNow__();', context);
  vm.runInContext(USERSCRIPT_SOURCE, context, { filename: 'gemini-auto-allow-clicker.user.js' });

  assert.ok(capturedHook, '沙箱加载脚本后必须通过 __GEMINI_AUTO_ALLOW_TEST_HOOK__ 暴露公开契约');

  if (options.tabId) {
    capturedHook.setTabId(options.tabId);
  }

  return {
    api: capturedHook,
    localStorage: sharedLocalStorage,
    sessionStorage: tabSessionStorage,
    heldLockNames,
    broadcastMessages,
    getNow: () => currentNow,
    setNow: (ts) => {
      currentNow = ts;
    },
    advanceMs: (deltaMs) => {
      currentNow += deltaMs;
      return currentNow;
    },
    setLocation: (nextPath, nextTitle) => {
      locationObj.pathname = nextPath;
      locationObj.href = `${origin}${nextPath}${search}`;
      if (typeof nextTitle === 'string') {
        documentObj.title = nextTitle;
      }
    },
    holdTabLock: (tabId) => {
      heldLockNames.add(`${capturedHook.CONFIG.tabAliveLockPrefix}${tabId}`);
    },
    releaseTabLock: (tabId) => {
      heldLockNames.delete(`${capturedHook.CONFIG.tabAliveLockPrefix}${tabId}`);
    },
  };
}

// 构造包含完整额度字段的标准账号记录，便于断言留存期间额度不丢失
function buildAccountRecord(index, now, tabs = {}, overrides = {}) {
  return {
    index,
    prefix: `/u/${index}`,
    tier: 'Ultra',
    fiveHourUsedPct: 20 + index * 5,
    fiveHourRemaining: 80 - index * 5,
    fiveHourResetUtc: '2026-12-16T17:00:00Z',
    fiveHourRaw: `${20 + index * 5}%`,
    weeklyUsedPct: 10 + index * 3,
    weeklyRemaining: 90 - index * 3,
    weeklyResetUtc: '2026-12-23T00:00:00Z',
    weeklyRaw: `${10 + index * 3}%`,
    updatedAt: now,
    error: null,
    source: 'api',
    lastSeenAt: now,
    tabs,
    ...overrides,
  };
}

// 构造标准标签页快照记录
function buildTabRecord(tabId, now, overrides = {}) {
  return {
    tabId,
    createdAt: now - 60_000,
    lastHeartbeatAt: now,
    title: `对话 ${tabId}`,
    path: `/u/0/app/${tabId}`,
    url: `https://gemini.google.com/u/0/app/${tabId}`,
    isChat: true,
    enabled: true,
    autopilotEnabled: false,
    autopilotStatus: 'idle',
    autopilotCount: 0,
    refreshMode: 'normal',
    generating: false,
    pendingAllow: false,
    quotaResetLabel: '',
    hasWebLock: true,
    ...overrides,
  };
}

test('场景 1A：10 个账号中 6 个全关超过宽限期后，必须完整保留账号额度与最后关闭标签页快照', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/active-0', tabId: 'tab-acc0-main' });
  const { api } = env;
  const t0 = env.getNow();
  const graceMs = api.CONFIG.closedTabGraceMs;

  // 预置 10 个账号：账号 0~3 保持存活，账号 4~9 各自持有 1 个标签页
  const accounts = {};
  for (let i = 0; i < 10; i += 1) {
    const tid = i === 0 ? 'tab-acc0-main' : `tab-acc${i}-main`;
    accounts[String(i)] = buildAccountRecord(i, t0, {
      [tid]: buildTabRecord(tid, t0, {
        title: `账号${i}最后对话`,
        path: `/u/${i}/app/chat-${i}`,
        url: `https://gemini.google.com/u/${i}/app/chat-${i}`,
      }),
    });
    env.holdTabLock(tid);
  }
  api.writeAccountRegistry({ accounts });

  // 账号 4~6 触发 beforeunload，账号 7~9 触发 pagehide(persisted=false)，并释放各自 Web Lock
  for (let i = 4; i <= 9; i += 1) {
    const tid = `tab-acc${i}-main`;
    const tabEnv = createBrowserSandbox({
      initialNow: t0,
      localStorage: env.localStorage,
      heldLockNames: env.heldLockNames,
      broadcastMessages: env.broadcastMessages,
      pathname: `/u/${i}/app/chat-${i}`,
      title: `账号${i}最后对话`,
      tabId: tid,
    });
    const closeEvent = i <= 6 ? { type: 'beforeunload' } : { type: 'pagehide', persisted: false };
    tabEnv.api.handlePageClosing(closeEvent);
    env.releaseTabLock(tid);
  }

  // 边界检查：未超过 closedTabGraceMs 时，6 个关闭中的标签页尚未转为 retainedClosed
  env.advanceMs(graceMs - 1);
  const beforeGraceAccounts = api.getSortedRegisteredAccounts();
  assert.equal(beforeGraceAccounts.length, 10);
  for (let i = 4; i <= 9; i += 1) {
    const acc = beforeGraceAccounts.find((a) => a.index === i);
    const tabs = api.getActiveTabsForAccount(acc, env.getNow());
    assert.equal(tabs.length, 1);
    assert.notEqual(tabs[0].status.group, 'retained_closed');
  }

  // 超过 closedTabGraceMs 后，经 Web Locks 对账与排序读取，6 个全关账号必须全部留存
  env.advanceMs(2);
  await api.reconcileLiveTabsWithLocks(true);
  const afterGraceAccounts = api.getSortedRegisteredAccounts();
  assert.equal(afterGraceAccounts.length, 10, '10 个账号均应保留在注册表与排序结果中');

  for (let i = 0; i <= 3; i += 1) {
    const acc = afterGraceAccounts.find((a) => a.index === i);
    const tabs = api.getActiveTabsForAccount(acc, env.getNow());
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].status.group, 'running', `活跃账号 #${i} 应保持运行态`);
  }

  for (let i = 4; i <= 9; i += 1) {
    const acc = afterGraceAccounts.find((a) => a.index === i);
    assert.ok(acc, `全关账号 #${i} 不得被删除`);
    assert.equal(acc.fiveHourRemaining, 80 - i * 5, `全关账号 #${i} 的 5h 余量必须保留`);
    assert.equal(acc.weeklyRemaining, 90 - i * 3, `全关账号 #${i} 的周余量必须保留`);
    assert.equal(acc.fiveHourResetUtc, '2026-12-16T17:00:00Z', `全关账号 #${i} 的 5h 重置时间必须保留`);
    assert.equal(acc.weeklyResetUtc, '2026-12-23T00:00:00Z', `全关账号 #${i} 的周重置时间必须保留`);

    const tabs = api.getActiveTabsForAccount(acc, env.getNow());
    assert.equal(tabs.length, 1, `全关账号 #${i} 必须保留最后关闭的标签页快照`);
    assert.equal(tabs[0].retainedClosed, true);
    assert.equal(tabs[0].status.group, 'retained_closed');
    assert.equal(tabs[0].status.shortLabel, '已关留存');
    assert.equal(tabs[0].title, `账号${i}最后对话`);
  }
});

test('场景 1B：单账号有 2 个标签页时仅关闭 1 个必须彻底清除，关闭最后一个后才留存', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();
  const graceMs = api.CONFIG.closedTabGraceMs;

  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      2: buildAccountRecord(2, t0, {
        'tab-a2-1': buildTabRecord('tab-a2-1', t0, { title: '账号2对话一' }),
        'tab-a2-2': buildTabRecord('tab-a2-2', t0, { title: '账号2对话二' }),
      }),
    },
  });
  env.holdTabLock('tab-host');
  env.holdTabLock('tab-a2-1');
  env.holdTabLock('tab-a2-2');

  // 仅主动关闭 tab-a2-1，tab-a2-2 仍然存活
  const tab1Env = createBrowserSandbox({
    initialNow: t0,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    pathname: '/u/2/app/chat-1',
    tabId: 'tab-a2-1',
  });
  tab1Env.api.handlePageClosing({ type: 'beforeunload' });
  env.releaseTabLock('tab-a2-1');

  // 超过关页宽限期后，被关闭的 tab-a2-1 必须被彻底清除，不得留存或展示
  env.advanceMs(graceMs + 100);
  await api.reconcileLiveTabsWithLocks(true);

  const regAfterFirstClose = api.readAccountRegistry();
  assert.equal(regAfterFirstClose.accounts['2'].tabs['tab-a2-1'], undefined, '仍有存活页时被关闭的 Tab 必须清除');
  assert.ok(regAfterFirstClose.accounts['2'].tabs['tab-a2-2'], '未关闭的存活 Tab 必须保留');

  const acc2AfterFirst = api.getSortedRegisteredAccounts().find((a) => a.index === 2);
  const tabsAfterFirst = api.getActiveTabsForAccount(acc2AfterFirst, env.getNow());
  assert.deepEqual(
    Array.from(tabsAfterFirst, (t) => t.tabId),
    ['tab-a2-2']
  );

  // 再主动关闭最后一个存活标签页 tab-a2-2
  const t1 = env.getNow();
  const tab2Env = createBrowserSandbox({
    initialNow: t1,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    pathname: '/u/2/app/chat-2',
    tabId: 'tab-a2-2',
  });
  tab2Env.api.handlePageClosing({ type: 'pagehide', persisted: false });
  env.releaseTabLock('tab-a2-2');

  // 超过宽限期后，账号 2 及最后关闭的 tab-a2-2 必须转为 retainedClosed 留存
  env.advanceMs(graceMs + 100);
  await api.reconcileLiveTabsWithLocks(true);

  const acc2AfterAllClosed = api.getSortedRegisteredAccounts().find((a) => a.index === 2);
  assert.ok(acc2AfterAllClosed, '最后一个标签页关闭后账号必须留存');
  assert.equal(acc2AfterAllClosed.fiveHourRemaining, 70);
  const tabsAfterAllClosed = api.getActiveTabsForAccount(acc2AfterAllClosed, env.getNow());
  assert.equal(tabsAfterAllClosed.length, 1);
  assert.equal(tabsAfterAllClosed[0].tabId, 'tab-a2-2');
  assert.equal(tabsAfterAllClosed[0].retainedClosed, true);
  assert.equal(tabsAfterAllClosed[0].status.group, 'retained_closed');
});

test('场景 1C：全关留存账号重新打开存活标签页（心跳与锁对账双路径）时，自动清除旧留存占位标签页', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();

  // 准备两个全关留存账号：账号 3 走心跳恢复路径，账号 4 走 Web Locks 对账恢复路径
  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      3: buildAccountRecord(3, t0, {
        'tab-a3-old': buildTabRecord('tab-a3-old', t0 - 10_000, {
          closedAt: t0 - 10_000,
          retainedClosed: true,
          retainedClosedAt: t0 - 5_000,
        }),
      }),
      4: buildAccountRecord(4, t0, {
        'tab-a4-old': buildTabRecord('tab-a4-old', t0 - 10_000, {
          closedAt: t0 - 10_000,
          retainedClosed: true,
          retainedClosedAt: t0 - 5_000,
        }),
        'tab-a4-new': buildTabRecord('tab-a4-new', t0, {
          title: '账号4重新打开对话',
          hasWebLock: true,
        }),
      }),
    },
  });
  env.holdTabLock('tab-host');
  env.holdTabLock('tab-a4-new');

  // 路径 A：账号 3 新标签页上报心跳 upsertCurrentTabHeartbeat(false)
  const acc3NewTab = createBrowserSandbox({
    initialNow: t0 + 1000,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    pathname: '/u/3/app/reopened',
    title: '账号3新对话',
    tabId: 'tab-a3-new',
  });
  acc3NewTab.api.upsertCurrentTabHeartbeat(false);

  const acc3 = api.getSortedRegisteredAccounts().find((a) => a.index === 3);
  const acc3Tabs = api.getActiveTabsForAccount(acc3, env.getNow());
  assert.deepEqual(
    Array.from(acc3Tabs, (t) => t.tabId),
    ['tab-a3-new'],
    '新心跳写入后必须自动清除旧 retainedClosed 占位 Tab'
  );
  assert.equal(acc3Tabs[0].status.group, 'running');
  assert.equal(acc3Tabs[0].retainedClosed, undefined);

  // 路径 B：reconcileLiveTabsWithLocks 检测到账号 4 存在新存活锁
  await api.reconcileLiveTabsWithLocks(true);
  const acc4 = api.getSortedRegisteredAccounts().find((a) => a.index === 4);
  const acc4Tabs = api.getActiveTabsForAccount(acc4, env.getNow());
  assert.deepEqual(
    Array.from(acc4Tabs, (t) => t.tabId),
    ['tab-a4-new'],
    'Web Locks 对账检测到新存活 Tab 后必须自动清除旧 retainedClosed 占位 Tab'
  );
  assert.equal(acc4Tabs[0].status.group, 'running');
});

test('场景 2A：未触发关闭事件的锁丢失、心跳超时、freeze 与 pagehide(persisted=true) 均归类为 sleeping（已节能）且不被删除', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();
  const graceMs = api.CONFIG.closedTabGraceMs;
  const heartbeatStaleMs = api.CONFIG.tabHeartbeatStaleMs;

  // 账号 1 同时存在存活 Tab 与多种节能触发场景的 Tab，验证即使有其他存活 Tab 也不会误删节能 Tab
  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      1: buildAccountRecord(1, t0, {
        'tab-a1-live': buildTabRecord('tab-a1-live', t0, { hasWebLock: true }),
        'tab-a1-lock-lost': buildTabRecord('tab-a1-lock-lost', t0, { hasWebLock: true }),
        'tab-a1-hb-stale': buildTabRecord('tab-a1-hb-stale', t0, { hasWebLock: false }),
        'tab-a1-freeze': buildTabRecord('tab-a1-freeze', t0, { hasWebLock: true }),
        'tab-a1-bfcache': buildTabRecord('tab-a1-bfcache', t0, { hasWebLock: true }),
      }),
    },
  });
  env.holdTabLock('tab-host');
  env.holdTabLock('tab-a1-live');
  // 故意不持有 tab-a1-lock-lost 的锁，模拟浏览器节能丢弃释放锁但未触发关闭事件

  // 1) 触发 freeze 事件（upsertCurrentTabFrozen）
  const freezeEnv = createBrowserSandbox({
    initialNow: t0,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    broadcastMessages: env.broadcastMessages,
    pathname: '/u/1/app/freeze',
    tabId: 'tab-a1-freeze',
  });
  freezeEnv.api.upsertCurrentTabFrozen();

  // 2) 触发 pagehide(persisted=true)（bfcache 挂起）
  const bfcacheEnv = createBrowserSandbox({
    initialNow: t0,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    broadcastMessages: env.broadcastMessages,
    pathname: '/u/1/app/bfcache',
    tabId: 'tab-a1-bfcache',
  });
  const tabClosedCountBefore = env.broadcastMessages.filter((m) => m && m.type === 'TAB_CLOSED').length;
  bfcacheEnv.api.handlePageClosing({ type: 'pagehide', persisted: true });
  const tabClosedCountAfter = env.broadcastMessages.filter((m) => m && m.type === 'TAB_CLOSED').length;
  assert.equal(
    tabClosedCountAfter,
    tabClosedCountBefore,
    'pagehide(persisted=true) 属于 bfcache 挂起，不得广播 TAB_CLOSED'
  );

  // 3) 首次锁对账记录锁丢失起始时间（未超过 closedTabGraceMs 不立即标 sleeping）
  await api.reconcileLiveTabsWithLocks(true);
  let acc1Tabs = api.getActiveTabsForAccount(
    api.getSortedRegisteredAccounts().find((a) => a.index === 1),
    env.getNow()
  );
  assert.equal(
    acc1Tabs.find((t) => t.tabId === 'tab-a1-lock-lost')?.status.group,
    'running',
    '首次发现锁丢失未满宽限期时不应过早判定为已节能'
  );

  // 推进超过 closedTabGraceMs 后再次对账：tab-a1-lock-lost 转为 sleeping
  env.advanceMs(graceMs + 50);
  await api.reconcileLiveTabsWithLocks(true);

  // 4) 推进超过 tabHeartbeatStaleMs（同时刷新存活 Tab 心跳），让无 Web Lock 的 tab-a1-hb-stale 心跳超时
  env.advanceMs(heartbeatStaleMs + 1000);
  const regMid = api.readAccountRegistry();
  regMid.accounts['1'].tabs['tab-a1-live'].lastHeartbeatAt = env.getNow();
  regMid.accounts['0'].tabs['tab-host'].lastHeartbeatAt = env.getNow();
  api.writeAccountRegistry(regMid);

  const acc1 = api.getSortedRegisteredAccounts().find((a) => a.index === 1);
  acc1Tabs = api.getActiveTabsForAccount(acc1, env.getNow());
  assert.equal(acc1Tabs.length, 5, '1 个存活 Tab 与 4 个节能 Tab 必须全部保留');

  const byId = Object.fromEntries(acc1Tabs.map((t) => [t.tabId, t]));
  assert.equal(byId['tab-a1-live'].status.group, 'running');
  for (const tid of ['tab-a1-lock-lost', 'tab-a1-hb-stale', 'tab-a1-freeze', 'tab-a1-bfcache']) {
    assert.equal(byId[tid].sleeping, true, `${tid} 应标记为 sleeping`);
    assert.equal(byId[tid].status.group, 'sleeping', `${tid} 应归类为 sleeping`);
    assert.equal(byId[tid].status.shortLabel, '已节能', `${tid} 的短标签应为“已节能”`);
  }
  assert.equal(typeof byId['tab-a1-freeze'].frozenAt, 'number');
  assert.equal(typeof byId['tab-a1-bfcache'].frozenAt, 'number');
});

test('场景 2B：节能标签页重新持有 Web Lock 或重新上报心跳后，自动清除 sleeping/frozenAt 恢复活跃状态', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();

  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      5: buildAccountRecord(5, t0, {
        'tab-a5-wake-lock': buildTabRecord('tab-a5-wake-lock', t0 - 60_000, {
          sleeping: true,
          sleepingAt: t0 - 30_000,
          frozenAt: t0 - 30_000,
          hasWebLock: true,
        }),
        'tab-a5-wake-hb': buildTabRecord('tab-a5-wake-hb', t0 - 60_000, {
          sleeping: true,
          sleepingAt: t0 - 30_000,
          frozenAt: t0 - 30_000,
          hasWebLock: false,
        }),
      }),
    },
  });
  env.holdTabLock('tab-host');

  // 路径 A：tab-a5-wake-lock 重新持有 Web Lock 并执行锁对账
  env.holdTabLock('tab-a5-wake-lock');
  await api.reconcileLiveTabsWithLocks(true);

  // 路径 B：tab-a5-wake-hb 唤醒后发送正常心跳
  const wakeHbEnv = createBrowserSandbox({
    initialNow: t0 + 2000,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    pathname: '/u/5/app/wake-hb',
    tabId: 'tab-a5-wake-hb',
  });
  wakeHbEnv.api.upsertCurrentTabHeartbeat(false);

  const acc5 = api.getSortedRegisteredAccounts().find((a) => a.index === 5);
  const tabs = api.getActiveTabsForAccount(acc5, t0 + 2000);
  const byId = Object.fromEntries(tabs.map((t) => [t.tabId, t]));

  for (const tid of ['tab-a5-wake-lock', 'tab-a5-wake-hb']) {
    assert.equal(byId[tid].sleeping, undefined, `${tid} 唤醒后必须清除 sleeping 标记`);
    assert.equal(byId[tid].frozenAt, undefined, `${tid} 唤醒后必须清除 frozenAt 标记`);
    assert.equal(byId[tid].status.group, 'running', `${tid} 唤醒后必须恢复为活跃运行态`);
  }
});

test('场景 2C：1 个存活 Tab + 1 个节能 Tab 时，主动关闭存活 Tab 应清除该 Tab 且保留节能 Tab', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();
  const graceMs = api.CONFIG.closedTabGraceMs;

  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      6: buildAccountRecord(6, t0, {
        'tab-a6-live': buildTabRecord('tab-a6-live', t0, { hasWebLock: true }),
        'tab-a6-sleep': buildTabRecord('tab-a6-sleep', t0 - 120_000, {
          sleeping: true,
          sleepingAt: t0 - 60_000,
          hasWebLock: true,
        }),
      }),
    },
  });
  env.holdTabLock('tab-host');
  env.holdTabLock('tab-a6-live');

  // 主动关闭存活标签页 tab-a6-live
  const liveEnv = createBrowserSandbox({
    initialNow: t0,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    pathname: '/u/6/app/live',
    tabId: 'tab-a6-live',
  });
  liveEnv.api.handlePageClosing({ type: 'beforeunload' });
  env.releaseTabLock('tab-a6-live');

  env.advanceMs(graceMs + 100);
  await api.reconcileLiveTabsWithLocks(true);

  const acc6 = api.getSortedRegisteredAccounts().find((a) => a.index === 6);
  const tabs = api.getActiveTabsForAccount(acc6, env.getNow());
  assert.deepEqual(
    Array.from(tabs, (t) => t.tabId),
    ['tab-a6-sleep'],
    '主动关闭的存活 Tab 必须被清除，节能 Tab 必须保留'
  );
  assert.equal(tabs[0].status.group, 'sleeping');
  assert.equal(tabs[0].status.shortLabel, '已节能');
});

test('场景 3A：dismissAccountTab 可手动清除单个 sleeping 或 retainedClosed 标签页并保留账号额度信息', () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();

  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      7: buildAccountRecord(7, t0, {
        'tab-a7-sleep': buildTabRecord('tab-a7-sleep', t0 - 10_000, {
          sleeping: true,
          sleepingAt: t0 - 5_000,
        }),
        'tab-a7-live': buildTabRecord('tab-a7-live', t0),
      }),
      8: buildAccountRecord(8, t0, {
        'tab-a8-retained': buildTabRecord('tab-a8-retained', t0 - 10_000, {
          closedAt: t0 - 10_000,
          retainedClosed: true,
          retainedClosedAt: t0 - 5_000,
        }),
      }),
    },
  });

  // 清除账号 7 的节能标签页与账号 8 的全关留存标签页
  api.dismissAccountTab(7, 'tab-a7-sleep');
  api.dismissAccountTab(8, 'tab-a8-retained');

  const accounts = api.getSortedRegisteredAccounts();
  const acc7 = accounts.find((a) => a.index === 7);
  const acc8 = accounts.find((a) => a.index === 8);

  assert.ok(acc7, '清除节能 Tab 后账号 7 必须保留');
  assert.equal(acc7.fiveHourRemaining, 80 - 7 * 5);
  assert.deepEqual(
    Array.from(api.getActiveTabsForAccount(acc7, t0), (t) => t.tabId),
    ['tab-a7-live']
  );

  assert.ok(acc8, '清除全关留存 Tab 后账号 8 及其额度信息必须保留');
  assert.equal(acc8.fiveHourRemaining, 80 - 8 * 5);
  assert.equal(acc8.weeklyRemaining, 90 - 8 * 3);
  assert.equal(acc8.fiveHourResetUtc, '2026-12-16T17:00:00Z');
  assert.deepEqual(Array.from(api.getActiveTabsForAccount(acc8, t0)), []);
});

test('场景 3B：summarizeAllTabs 不将 retained_closed 计入活跃总数 total，并准确统计各分组计数', () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();

  const accounts = [
    buildAccountRecord(0, t0, {
      't-run': buildTabRecord('t-run', t0),
      't-done': buildTabRecord('t-done', t0, { autopilotStatus: 'done' }),
      't-sleep-1': buildTabRecord('t-sleep-1', t0, { sleeping: true, sleepingAt: t0 }),
    }),
    buildAccountRecord(1, t0, {
      't-sleep-2': buildTabRecord('t-sleep-2', t0, { frozenAt: t0 }),
      't-quota': buildTabRecord('t-quota', t0, { refreshMode: 'quota_wait' }),
    }),
    buildAccountRecord(2, t0, {
      't-ret-1': buildTabRecord('t-ret-1', t0, { closedAt: t0 - 10_000, retainedClosed: true }),
    }),
    buildAccountRecord(3, t0, {
      't-ret-2': buildTabRecord('t-ret-2', t0, { closedAt: t0 - 10_000, retainedClosed: true }),
    }),
  ];

  const summary = api.summarizeAllTabs(accounts);
  assert.equal(summary.total, 5, 'retained_closed 不应计入活跃对话总数 total');
  assert.equal(summary.running, 1);
  assert.equal(summary.done, 1);
  assert.equal(summary.quota, 1);
  assert.equal(summary.sleeping, 2, 'sleeping 分组计数必须包含普通节能与 bfcache/freeze 挂起');
  assert.equal(summary.retained_closed, 2, 'retained_closed 分组计数必须准确统计');
});

test('场景 3C：手动删除其他账号与超过 7 天（accountStaleTtlMs）自动过期清理边界', () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();
  const ttlMs = api.CONFIG.accountStaleTtlMs;

  assert.equal(ttlMs, 7 * 24 * 60 * 60 * 1000, 'accountStaleTtlMs 应为 7 天');

  // 准备多个边界账号：
  // 0: 当前账号（即使超期也不得清理）
  // 1: 全关留存，恰好等于 7 天（边界内，保留）
  // 2: 全关留存，超过 7 天 1ms（超期且无存活/节能页，自动清理）
  // 3: 超过 7 天，但仍有节能标签页（必须保留，不得清理）
  // 4: 正常其他账号（用于验证手动删除）
  // 5: 全关留存其他账号（用于验证 clearOtherAccountsFromRegistry）
  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0 - ttlMs - 10_000, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      1: buildAccountRecord(1, t0 - ttlMs, {
        'tab-a1-ret': buildTabRecord('tab-a1-ret', t0 - ttlMs, {
          closedAt: t0 - ttlMs,
          retainedClosed: true,
        }),
      }),
      2: buildAccountRecord(2, t0 - ttlMs - 1, {
        'tab-a2-ret': buildTabRecord('tab-a2-ret', t0 - ttlMs - 1, {
          closedAt: t0 - ttlMs - 1,
          retainedClosed: true,
        }),
      }),
      3: buildAccountRecord(3, t0 - ttlMs - 60_000, {
        'tab-a3-sleep': buildTabRecord('tab-a3-sleep', t0 - ttlMs - 60_000, {
          sleeping: true,
          sleepingAt: t0 - 1000,
        }),
      }),
      4: buildAccountRecord(4, t0, {
        'tab-a4-ret': buildTabRecord('tab-a4-ret', t0 - 10_000, {
          closedAt: t0 - 10_000,
          retainedClosed: true,
        }),
      }),
      5: buildAccountRecord(5, t0, {
        'tab-a5-ret': buildTabRecord('tab-a5-ret', t0 - 10_000, {
          closedAt: t0 - 10_000,
          retainedClosed: true,
        }),
      }),
    },
  });

  // 触发清理与排序查询
  const afterPruneIds = Array.from(api.getSortedRegisteredAccounts(), (a) => a.index).sort((a, b) => a - b);
  assert.deepEqual(
    afterPruneIds,
    [0, 1, 3, 4, 5],
    '仅超 7 天且无存活/节能标签页的旧账号 #2 应被自动清理，边界账号 #1 与含节能页账号 #3 必须保留'
  );

  // removeAccountFromRegistry：不可删除当前账号 #0，可删除其他账号 #4
  api.removeAccountFromRegistry(0);
  api.removeAccountFromRegistry(4);
  const afterRemoveIds = Array.from(api.getSortedRegisteredAccounts(), (a) => a.index).sort((a, b) => a - b);
  assert.deepEqual(afterRemoveIds, [0, 1, 3, 5], 'removeAccountFromRegistry 应仅删除指定其他账号');

  // clearOtherAccountsFromRegistry：清空所有其他账号，仅保留当前账号 #0
  api.clearOtherAccountsFromRegistry();
  const afterClearIds = Array.from(api.getSortedRegisteredAccounts(), (a) => a.index);
  assert.deepEqual(afterClearIds, [0], 'clearOtherAccountsFromRegistry 应清空全部其他账号并保留当前账号');
});

test('场景 4A：同账号 2 个 Tab 在宽限期内相继主动关闭并均超宽限期后，仅保留 closedAt 最晚的 1 个为 retainedClosed', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();
  const graceMs = api.CONFIG.closedTabGraceMs;

  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      3: buildAccountRecord(3, t0, {
        'tab-a3-early': buildTabRecord('tab-a3-early', t0, { title: '较早关闭对话' }),
        'tab-a3-late': buildTabRecord('tab-a3-late', t0, { title: '最晚关闭对话' }),
      }),
    },
  });
  env.holdTabLock('tab-host');
  env.holdTabLock('tab-a3-early');
  env.holdTabLock('tab-a3-late');

  // 第 1 个 Tab 在 t0 主动关闭
  const earlyEnv = createBrowserSandbox({
    initialNow: t0,
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    pathname: '/u/3/app/early',
    tabId: 'tab-a3-early',
  });
  earlyEnv.api.handlePageClosing({ type: 'beforeunload' });
  env.releaseTabLock('tab-a3-early');

  // 第 2 个 Tab 在宽限期内（500ms 后）相继主动关闭
  env.advanceMs(500);
  const lateEnv = createBrowserSandbox({
    initialNow: env.getNow(),
    localStorage: env.localStorage,
    heldLockNames: env.heldLockNames,
    pathname: '/u/3/app/late',
    tabId: 'tab-a3-late',
  });
  lateEnv.api.handlePageClosing({ type: 'pagehide', persisted: false });
  env.releaseTabLock('tab-a3-late');

  // 推进时间使两个 Tab 均超过 closedTabGraceMs，并执行锁对账与排序读取
  env.advanceMs(graceMs + 100);
  await api.reconcileLiveTabsWithLocks(true);

  const acc3 = api.getSortedRegisteredAccounts().find((a) => a.index === 3);
  assert.ok(acc3, '账号 3 必须保留');
  const tabs = api.getActiveTabsForAccount(acc3, env.getNow());
  assert.deepEqual(
    Array.from(tabs, (t) => t.tabId),
    ['tab-a3-late'],
    '仅应保留 closedAt 最晚的标签页，较早关闭的标签页必须被清除'
  );
  assert.equal(tabs[0].retainedClosed, true);
  assert.equal(tabs[0].status.group, 'retained_closed');
});

test('场景 4B：sanitizeGeminiUrl 拒绝恶意与跨域 URL 并回退到 fallbackUrl，仅放行 https://gemini.google.com', () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { sanitizeGeminiUrl } = env.api;
  const fallback = 'https://gemini.google.com/u/0/app';

  assert.equal(sanitizeGeminiUrl('javascript:alert(1)', fallback), fallback);
  assert.equal(sanitizeGeminiUrl('http://gemini.google.com/u/0/app/abc', fallback), fallback);
  assert.equal(sanitizeGeminiUrl('https://evil.com/u/0/app/abc', fallback), fallback);
  assert.equal(sanitizeGeminiUrl('data:text/html,<script>alert(1)</script>', fallback), fallback);
  assert.equal(sanitizeGeminiUrl('not a valid url', fallback), fallback);

  assert.equal(
    sanitizeGeminiUrl('https://gemini.google.com/u/2/app/conv-123?hl=zh', fallback),
    'https://gemini.google.com/u/2/app/conv-123?hl=zh'
  );
});

test('场景 4C：bfcache 挂起标记 sleeping 后，handlePageShow(persisted=true) 必须立即清除 sleeping/frozenAt 并恢复活跃态', () => {
  const env = createBrowserSandbox({ pathname: '/u/4/app/bfcache-tab', tabId: 'tab-a4-bfc' });
  const { api } = env;

  // 先上报正常心跳建立记录，再触发 pagehide(persisted=true) 进入 bfcache 挂起态
  api.upsertCurrentTabHeartbeat(false);
  api.handlePageClosing({ type: 'pagehide', persisted: true });

  let acc4 = api.getSortedRegisteredAccounts().find((a) => a.index === 4);
  let tabs = api.getActiveTabsForAccount(acc4, env.getNow());
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].sleeping, true);
  assert.equal(typeof tabs[0].frozenAt, 'number');
  assert.equal(tabs[0].status.group, 'sleeping');

  // 模拟从 bfcache 恢复触发 pageshow(persisted=true)
  env.advanceMs(2000);
  api.handlePageShow({ persisted: true });

  acc4 = api.getSortedRegisteredAccounts().find((a) => a.index === 4);
  tabs = api.getActiveTabsForAccount(acc4, env.getNow());
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].sleeping, undefined, 'bfcache 恢复后必须立即清除 sleeping 标记');
  assert.equal(tabs[0].frozenAt, undefined, 'bfcache 恢复后必须立即清除 frozenAt 标记');
  assert.equal(tabs[0].status.group, 'running', 'bfcache 恢复后必须恢复为活跃运行态');
});

test('场景 4D：仅剩 1 个 sleeping Tab 且同时超过 sleepingTabStaleMs 与 accountStaleTtlMs 后必须被正常清理', () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();
  const sleepTtl = api.CONFIG.sleepingTabStaleMs;
  const accTtl = api.CONFIG.accountStaleTtlMs;
  const overTtl = Math.max(sleepTtl, accTtl) + 1;

  api.writeAccountRegistry({
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      9: buildAccountRecord(9, t0 - overTtl, {
        'tab-a9-only-sleep': buildTabRecord('tab-a9-only-sleep', t0 - overTtl, {
          sleeping: true,
          sleepingAt: t0 - sleepTtl - 1,
          frozenAt: t0 - sleepTtl - 1,
        }),
      }),
    },
  });

  const remainingIds = Array.from(api.getSortedRegisteredAccounts(), (a) => a.index);
  assert.deepEqual(remainingIds, [0], '仅剩 1 个超 7 天节能 Tab 且账号超期时，必须随过期清理移除而非永久滞留');
  assert.equal(api.readAccountRegistry().accounts['9'], undefined);
});

test('场景 5A：新对话与非对话页存活、锁波动与冻结挂起时均保留显示，仅在明确关闭或心跳超时失联时清理', async () => {
  const env = createBrowserSandbox({ pathname: '/u/0/app/host', tabId: 'tab-host' });
  const { api } = env;
  const t0 = env.getNow();
  const staleMs = api.CONFIG.tabHeartbeatStaleMs;
  const graceMs = api.CONFIG.closedTabGraceMs;

  // 1) 存活的新对话页与非对话页必须正常显示，心跳超时的失联新对话页才直接清理
  const reg = {
    accounts: {
      0: buildAccountRecord(0, t0, {
        'tab-host': buildTabRecord('tab-host', t0),
      }),
      1: buildAccountRecord(1, t0, {
        'tab-new-live': buildTabRecord('tab-new-live', t0, {
          title: '新对话',
          path: '/u/1/app',
          url: 'https://gemini.google.com/u/1/app',
          isChat: false,
          isNewChat: true,
          hasWebLock: true,
        }),
        'tab-usage-live': buildTabRecord('tab-usage-live', t0, {
          title: '用量页',
          path: '/u/1/usage',
          url: 'https://gemini.google.com/u/1/usage',
          isChat: false,
          isNewChat: false,
          hasWebLock: true,
        }),
        'tab-new-stale': buildTabRecord('tab-new-stale', t0 - staleMs - 100, {
          title: '新对话',
          path: '/u/1/app',
          url: 'https://gemini.google.com/u/1/app',
          isChat: false,
          isNewChat: true,
          hasWebLock: false,
        }),
        'tab-conv-stale': buildTabRecord('tab-conv-stale', t0 - staleMs - 100, {
          title: '进行中对话',
          path: '/u/1/app/conv-1',
          url: 'https://gemini.google.com/u/1/app/conv-1',
          isChat: true,
          isNewChat: false,
          hasWebLock: false,
        }),
      }),
    },
  };
  api.writeAccountRegistry(reg);

  const afterPrune = api.readAccountRegistry();
  assert.equal(api.pruneAccountRegistry(afterPrune, t0), true);
  api.writeAccountRegistry(afterPrune);

  const acc1Tabs = api.getActiveTabsForAccount(afterPrune.accounts['1'], t0);
  const acc1Map = Object.fromEntries(acc1Tabs.map((t) => [t.tabId, t]));
  assert.equal(acc1Map['tab-new-live']?.status.shortLabel, '新对话', '存活的新对话页必须显示');
  assert.equal(acc1Map['tab-usage-live']?.status.shortLabel, '非对话', '存活的非对话页必须显示');
  assert.equal(acc1Map['tab-new-stale'], undefined, '心跳超时的新对话页应视作关闭直接清理');
  assert.equal(acc1Map['tab-conv-stale']?.status.group, 'sleeping', '心跳超时的进行中对话应保留为已节能');

  // 2) Web Locks 对账：非对话页即使锁暂时不可见，只要心跳仍新鲜就不得被误删
  env.holdTabLock('tab-new-live');
  await api.reconcileLiveTabsWithLocks(true);
  env.advanceMs(graceMs + 10);
  await api.reconcileLiveTabsWithLocks(true);

  const afterFreshLockMiss = api.readAccountRegistry();
  assert.ok(afterFreshLockMiss.accounts['1'].tabs['tab-new-live'], '仍持有 Web Lock 的新对话页必须保留');
  assert.ok(
    afterFreshLockMiss.accounts['1'].tabs['tab-usage-live'],
    '心跳仍新鲜的非对话页即使锁暂时不可见也不得误判关闭'
  );

  // 推进到心跳超时后再次丢锁对账：此时确认失联才清理
  env.advanceMs(staleMs + 100);
  await api.reconcileLiveTabsWithLocks(true);
  env.advanceMs(graceMs + 10);
  await api.reconcileLiveTabsWithLocks(true);

  const afterStaleLockMiss = api.readAccountRegistry();
  assert.equal(
    afterStaleLockMiss.accounts['1'].tabs['tab-usage-live'],
    undefined,
    '心跳超时且锁丢失的非对话页确认失联后必须清理'
  );

  // 3) 新对话页触发 freeze/bfcache 挂起时仍留在标签栏，保留显示；仅在真正关闭时立即清理
  const newChatEnv = createBrowserSandbox({ pathname: '/u/3/app', tabId: 'tab-u3-new' });
  newChatEnv.api.upsertCurrentTabHeartbeat(false);
  assert.ok(newChatEnv.api.readAccountRegistry().accounts['3'].tabs['tab-u3-new'], '打开新对话页应写入存活快照');
  newChatEnv.api.upsertCurrentTabFrozen();
  const frozenTab = newChatEnv.api.readAccountRegistry().accounts['3'].tabs['tab-u3-new'];
  assert.ok(frozenTab, '新对话页进入冻结/bfcache 挂起时仍打开在标签栏，不得误删');
  assert.equal(newChatEnv.api.classifyTabRecord(frozenTab).group, 'sleeping', '冻结挂起的新对话页应展示为已节能');

  newChatEnv.api.upsertCurrentTabHeartbeat(false);
  assert.equal(
    newChatEnv.api.classifyTabRecord(
      newChatEnv.api.readAccountRegistry().accounts['3'].tabs['tab-u3-new']
    ).shortLabel,
    '新对话',
    '恢复活跃后应回到新对话状态'
  );
  newChatEnv.api.upsertCurrentTabHeartbeat(true);
  assert.equal(
    newChatEnv.api.readAccountRegistry().accounts['3'].tabs['tab-u3-new'],
    undefined,
    '新对话页真正关闭时应立即清理，不进入已关留存'
  );
});

test('场景 5B：旧版标签页周期清空主注册表中的非对话页时，独立快照仍能稳定恢复显示，且转正或关闭时立即清理', () => {
  const env = createBrowserSandbox({ pathname: '/u/8/app', tabId: 'tab-u8-new' });
  const { api, localStorage } = env;
  const now = env.getNow();

  // 1) 新对话页上线写入主注册表与独立快照
  api.upsertCurrentTabHeartbeat(false);
  let tabs = api.getActiveTabsForAccount(api.readAccountRegistry().accounts['8'], now);
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].status.shortLabel, '新对话');

  // 2) 模拟未刷新的旧版 2.29.0 标签页直接从主注册表抹除所有非对话页
  const rawMain = JSON.parse(localStorage.getItem(api.CONFIG.multiAccountStorageKey));
  delete rawMain.accounts['8'].tabs['tab-u8-new'];
  localStorage.setItem(api.CONFIG.multiAccountStorageKey, JSON.stringify(rawMain));

  // 读取时应自动从独立快照恢复，新对话页绝不闪现后消失
  const recoveredTabs = api.getActiveTabsForAccount(api.readAccountRegistry().accounts['8'], now);
  assert.equal(recoveredTabs.length, 1, '主注册表被旧版清空后仍应恢复显示新对话页');
  assert.equal(recoveredTabs[0].tabId, 'tab-u8-new');
  assert.equal(recoveredTabs[0].status.shortLabel, '新对话');

  // 3) 新对话发送消息转为正式对话后，独立快照应自动移除且不重复展示
  env.setLocation('/u/8/app/conv-888', '新任务');
  api.upsertCurrentTabHeartbeat(false);
  const overlayAfterPromote = JSON.parse(localStorage.getItem(api.CONFIG.nonChatTabsStorageKey));
  assert.equal(overlayAfterPromote.accounts['8'], undefined, '转为正式对话后应清理独立快照');
  const promotedTabs = api.getActiveTabsForAccount(api.readAccountRegistry().accounts['8'], now);
  assert.equal(promotedTabs.length, 1);
  assert.equal(promotedTabs[0].path, '/u/8/app/conv-888');

  // 4) 另一个新对话页真正主动关闭时，主注册表与独立快照都应立即移除
  env.setLocation('/u/8/app', '新对话');
  api.upsertCurrentTabHeartbeat(false);
  assert.ok(JSON.parse(localStorage.getItem(api.CONFIG.nonChatTabsStorageKey)).accounts['8']['tab-u8-new']);
  api.upsertCurrentTabHeartbeat(true);
  const overlayAfterClose = JSON.parse(localStorage.getItem(api.CONFIG.nonChatTabsStorageKey));
  assert.equal(overlayAfterClose.accounts['8'], undefined, '主动关闭后独立快照应立即清理');
  const rawAfterClose = JSON.parse(localStorage.getItem(api.CONFIG.multiAccountStorageKey));
  assert.equal(rawAfterClose.accounts['8'].tabs['tab-u8-new'], undefined, '主动关闭后主注册表应立即清理');
});
