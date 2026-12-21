// 按状态分类视图标签页、状态筛选与排序下拉菜单回归测试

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

// 轻量可交互 DOM 节点模拟（支持属性、子元素、事件派发、contains 与查询）
function createFakeElement(tagName) {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: String(tagName).toUpperCase(),
    style: {},
    children: [],
    parentNode: null,
    disabled: false,
    draggable: false,
    title: '',
    offsetWidth: 210,
    offsetHeight: 160,
    _text: '',
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this.children.map((c) => c.textContent || '').join('');
    },
    set textContent(val) {
      this.children = [];
      this._text = String(val ?? '');
    },
    get firstChild() {
      return this.children[0] || null;
    },
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    },
    setAttribute(name, value) {
      attrs.set(String(name), String(value));
    },
    getAttribute(name) {
      return attrs.has(String(name)) ? attrs.get(String(name)) : null;
    },
    contains(target) {
      if (!target) return false;
      if (target === this) return true;
      return this.children.some((c) => typeof c.contains === 'function' && c.contains(target));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      const ev = {
        type: event.type,
        key: event.key || '',
        target: event.target || this,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      const list = listeners.get(ev.type) || [];
      for (const fn of [...list]) {
        fn(ev);
      }
    },
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    },
    getBoundingClientRect() {
      return { left: 100, top: 100, right: 300, bottom: 124, width: 200, height: 24 };
    },
    closest() {
      return null;
    },
  };
  return el;
}

function findAll(root, predicate, out = []) {
  if (!root || !Array.isArray(root.children)) return out;
  for (const child of root.children) {
    if (predicate(child)) out.push(child);
    findAll(child, predicate, out);
  }
  return out;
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
  const body = createFakeElement('body');
  const docListeners = new Map();

  const documentObj = {
    hidden: false,
    visibilityState: 'visible',
    readyState: 'complete',
    title: '主对话 - Google Gemini',
    body,
    documentElement: createFakeElement('html'),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      const list = docListeners.get(event.type) || [];
      for (const fn of [...list]) {
        fn(event);
      }
    },
    getElementById: () => null,
    querySelector(selector) {
      const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
      if (!m) return null;
      return findAll(body, (n) => n.getAttribute?.(m[1]) === m[2])[0] || null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => createFakeElement(tag),
    createTextNode: (txt) => ({ textContent: String(txt), children: [], contains: () => false }),
  };

  const sandbox = {
    Document: class {},
    console: { log() {}, warn() {}, error() {} },
    document: documentObj,
    window: null,
    location: locationObj,
    navigator: { userAgent: 'Mozilla/5.0' },
    localStorage: ls,
    sessionStorage: ss,
    history: { pushState() {}, replaceState() {} },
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
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    GM_registerMenuCommand() {},
    GM_getValue: (k, d) => (gmStore.has(k) ? gmStore.get(k) : d),
    GM_setValue: (k, v) => gmStore.set(k, v),
    GM_info: { script: { version: '2.31.0' } },
    addEventListener() {},
    removeEventListener() {},
    open() {},
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      capturedHook = api;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(USERSCRIPT_SOURCE, sandbox, { filename: 'gemini-auto-allow-clicker.user.js' });
  assert.ok(capturedHook, '应成功捕获测试钩子 API');

  return {
    api: capturedHook,
    ls,
    gmStore,
    document: documentObj,
    body,
  };
}

test('getStatusViewCategoryKey 正确区分未开始、进行中、已完成、待你处理、异常阻塞等全部状态', () => {
  const { api } = createSandbox();

  assert.equal(
    api.getStatusViewCategoryKey({ isNewChat: true, path: '/u/0/app', enabled: true }),
    'not_started',
    '新对话页应归类为未开始（not_started）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isNewChat: false, isChat: true, path: '/u/0/app/abc', enabled: false }),
    'paused',
    '手动暂停的对话应归类为已暂停（paused）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, generating: true }),
    'running',
    '模型生成中应归类为进行中（running）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, autopilotStatus: 'done' }),
    'done',
    '已完成对话应归类为已完成（done）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, autopilotStatus: 'turn_done' }),
    'done',
    '本轮已完成应归类为已完成（done）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, autopilotStatus: 'needs_user' }),
    'needs_user',
    '等待人工介入应归类为待你处理（needs_user）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, autopilotStatus: 'waiting_subagent' }),
    'waiting_subagent',
    '等待子任务应归类为等子任务（waiting_subagent）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, autopilotStatus: 'turn_stopped' }),
    'turn_stopped',
    '未附哨兵停下应归类为本轮结束（turn_stopped）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, refreshMode: 'stuck_watch' }),
    'alert',
    '卡住应归类为异常阻塞（alert）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, refreshMode: 'quota_wait' }),
    'alert',
    '限额等待应归类为异常阻塞（alert）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, autopilotStatus: 'limit_reached' }),
    'alert',
    '续跑达上限应归类为异常阻塞（alert）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, sleeping: true }),
    'sleeping',
    '节能休眠应归类为已节能（sleeping）'
  );
  assert.equal(
    api.getStatusViewCategoryKey({ isChat: true, path: '/u/0/app/abc', enabled: true, retainedClosed: true }),
    'retained_closed',
    '账号全关留存应归类为已关留存（retained_closed）'
  );
});

test('groupTabsByStatusCategory 与 summarizeAllTabs 按优先级准确分桶与统计', () => {
  const { api } = createSandbox();
  const now = Date.now();
  const accounts = [
    {
      index: 0,
      prefix: '/u/0',
      tabs: {
        t_new: { tabId: 't_new', title: '新任务', path: '/u/0/app', isNewChat: true, isChat: true, enabled: true, lastSeen: now },
        t_done: { tabId: 't_done', title: '已完成任务', path: '/u/0/app/c1', isChat: true, enabled: true, autopilotStatus: 'done', lastSeen: now },
        t_wait: { tabId: 't_wait', title: '子任务进行中', path: '/u/0/app/c2', isChat: true, enabled: true, autopilotStatus: 'waiting_subagent', lastSeen: now },
      },
    },
    {
      index: 1,
      prefix: '/u/1',
      tabs: {
        t_run: { tabId: 't_run', title: '正在生成', path: '/u/1/app/c3', isChat: true, enabled: true, generating: true, lastSeen: now },
        t_need: { tabId: 't_need', title: '需要确认', path: '/u/1/app/c4', isChat: true, enabled: true, autopilotStatus: 'needs_user', lastSeen: now },
        t_stop: { tabId: 't_stop', title: '停下未附哨兵', path: '/u/1/app/c5', isChat: true, enabled: true, autopilotStatus: 'turn_stopped', lastSeen: now },
      },
    },
  ];

  const grouped = api.groupTabsByStatusCategory(accounts, now);
  assert.equal(grouped.totalCount, 6);
  assert.equal(grouped.byKey.get('needs_user').items.length, 1);
  assert.equal(grouped.byKey.get('done').items.length, 1);
  assert.equal(grouped.byKey.get('running').items.length, 1);
  assert.equal(grouped.byKey.get('waiting_subagent').items.length, 1);
  assert.equal(grouped.byKey.get('turn_stopped').items.length, 1);
  assert.equal(grouped.byKey.get('not_started').items.length, 1);

  const summary = api.summarizeAllTabs(accounts);
  assert.equal(summary.total, 6);
  assert.equal(summary.waiting_subagent, 1);
  assert.equal(summary.turn_stopped, 1);
});

test('面板视图 Tab 切换、状态胶囊筛选与持久化双写正常工作', () => {
  const sb = createSandbox();
  const { api, ls, gmStore, body } = sb;
  const now = Date.now();

  api.writeAccountRegistry({
    accounts: {
      '0': {
        index: 0,
        prefix: '/u/0',
        updatedAt: now,
        tabs: {
          t1: { tabId: 't1', title: '已完成会话', path: '/u/0/app/c1', isChat: true, enabled: true, autopilotStatus: 'done', lastSeen: now },
          t2: { tabId: 't2', title: '未开始新对话', path: '/u/0/app', isNewChat: true, isChat: true, enabled: true, lastSeen: now },
          t3: { tabId: 't3', title: '进行中会话', path: '/u/0/app/c3', isChat: true, enabled: true, generating: true, lastSeen: now },
        },
      },
    },
  });

  api.mountToggleUI();

  // 默认处于按账号视图
  assert.equal(api.getPanelViewState().panelViewMode, 'account');
  const statusTabBtn = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'view-tab-status')[0];
  assert.ok(statusTabBtn, '应渲染「按状态」标签页按钮');

  // 点击切换到「按状态」视图
  statusTabBtn.click();
  assert.equal(api.getPanelViewState().panelViewMode, 'status');
  assert.equal(ls.getItem(api.CONFIG.panelViewModeStorageKey), 'status');
  assert.equal(gmStore.get(api.CONFIG.panelViewModeStorageKey), 'status');

  // 全部模式下应渲染 3 个非空状态分块卡片（done、running、not_started）
  const doneCard = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'status-group-done')[0];
  const runningCard = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'status-group-running')[0];
  const notStartedCard = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'status-group-not_started')[0];
  assert.ok(doneCard, '全部模式下应渲染「已完成」分组卡片');
  assert.ok(runningCard, '全部模式下应渲染「进行中」分组卡片');
  assert.ok(notStartedCard, '全部模式下应渲染「未开始」分组卡片');

  // 点击顶部「已完成」筛选胶囊，应只保留已完成分组卡片
  const doneFilterPill = findAll(body, (n) => n.getAttribute?.('data-status-filter') === 'done')[0];
  assert.ok(doneFilterPill, '应渲染「已完成」筛选胶囊');
  doneFilterPill.click();
  assert.equal(api.getPanelViewState().activeStatusFilter, 'done');
  assert.equal(ls.getItem(api.CONFIG.statusFilterStorageKey), 'done');

  const doneCardAfter = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'status-group-done')[0];
  const runningCardAfter = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'status-group-running')[0];
  assert.ok(doneCardAfter, '筛选已完成时应显示「已完成」卡片');
  assert.equal(runningCardAfter, undefined, '筛选已完成时不应显示「进行中」卡片');

  // 再次点击同一筛选胶囊应切回「全部」
  const doneFilterPillAgain = findAll(body, (n) => n.getAttribute?.('data-status-filter') === 'done')[0];
  doneFilterPillAgain.click();
  assert.equal(api.getPanelViewState().activeStatusFilter, 'all');
  assert.ok(
    findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'status-group-not_started')[0],
    '取消单状态筛选后应恢复显示「未开始」卡片'
  );
});

test('排序按钮点击展开下拉菜单，选择模式后立即生效并关闭，按 ESC 或点外部自动收起', () => {
  const sb = createSandbox();
  const { api, body, document } = sb;

  api.mountToggleUI();

  const container = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'container')[0];
  const sortBtn = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'sort-cycle-btn')[0];
  const sortMenu = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'sort-menu')[0];
  assert.ok(container, '应挂载悬浮面板容器');
  assert.ok(sortBtn, '应渲染排序按钮');
  assert.ok(sortMenu, '应挂载排序下拉菜单');
  assert.ok(
    Number(sortMenu.style.zIndex) > Number(container.style.zIndex),
    '排序下拉菜单的 z-index 必须严格高于悬浮面板容器，防止被面板遮挡'
  );
  assert.ok(
    body.children.indexOf(sortMenu) > body.children.indexOf(container),
    '排序下拉菜单在 document.body 中的挂载顺序必须位于悬浮面板容器之后'
  );
  assert.equal(sortMenu.style.display, 'none', '初始状态下拉菜单应关闭');

  // 点击排序按钮展开下拉菜单
  sortBtn.click();
  assert.equal(api.getPanelViewState().sortMenuOpen, true);
  assert.equal(sortMenu.style.display, 'flex');
  assert.equal(sortBtn.getAttribute('aria-expanded'), 'true');

  const menuItems = findAll(sortMenu, (n) => Boolean(n.getAttribute?.('data-sort-mode')));
  assert.equal(menuItems.length, api.SORT_MODES.length, '下拉菜单应包含全部排序模式');

  // 直接选择「周额」排序
  const weeklyItem = menuItems.find((n) => n.getAttribute('data-sort-mode') === 'weekly');
  assert.ok(weeklyItem, '下拉菜单中应包含周额排序项');
  weeklyItem.click();
  assert.equal(api.getPanelViewState().accountSortMode, 'weekly', '点击菜单项后应立即切换为周额排序');
  assert.equal(api.getPanelViewState().sortMenuOpen, false, '选择排序项后应自动关闭下拉菜单');
  assert.equal(sortMenu.style.display, 'none');

  // 再次打开后按 Escape 应关闭
  sortBtn.click();
  assert.equal(api.getPanelViewState().sortMenuOpen, true);
  document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(api.getPanelViewState().sortMenuOpen, false, '按 Escape 应关闭下拉菜单');

  // 再次打开后点击菜单外部应关闭
  sortBtn.click();
  assert.equal(api.getPanelViewState().sortMenuOpen, true);
  document.dispatchEvent({ type: 'pointerdown', target: body });
  assert.equal(api.getPanelViewState().sortMenuOpen, false, '点击外部区域应关闭下拉菜单');
});

test('排序方向切换按钮支持全部模式升序/倒序实时重排，切换模式自动对齐默认方向且无数据置底', () => {
  const { api, body, now } = createSandbox();
  api.mountToggleUI();

  const orderBtn = findAll(body, (n) => n.getAttribute?.('data-gemini-auto-allow-ui') === 'sort-order-btn')[0];
  assert.ok(orderBtn, '应渲染排序方向切换按钮');
  assert.equal(api.getPanelViewState().accountSortMode, 'smart');
  assert.equal(api.getPanelViewState().accountSortOrder, 'desc', '智能排序默认应为降序');
  assert.equal(orderBtn.textContent, '↓');

  // 点击切换为升序
  orderBtn.click();
  assert.equal(api.getPanelViewState().accountSortOrder, 'asc');
  assert.equal(orderBtn.textContent, '↑');

  // 切换至账号模式自动对齐为升序，再点击翻转为倒序
  api.setAccountSortMode('index');
  assert.equal(api.getPanelViewState().accountSortOrder, 'asc', '账号编号排序默认应为升序');
  const idxList = [{ index: 2 }, { index: 0 }, { index: 5 }];
  api.sortAccountsByMode(idxList, 'index', now);
  assert.deepEqual(idxList.map((a) => a.index), [0, 2, 5]);

  orderBtn.click();
  assert.equal(api.getPanelViewState().accountSortOrder, 'desc');
  api.sortAccountsByMode(idxList, 'index', now);
  assert.deepEqual(idxList.map((a) => a.index), [5, 2, 0]);

  // 5h 剩余升序时低余量在前，但无数据账号仍置底
  const fiveHourList = [
    { index: 1, fiveHourUsedPct: 20 }, // 剩 80%
    { index: 2, fiveHourUsedPct: 70 }, // 剩 30%
    { index: 3, fiveHourUsedPct: null }, // 无数据
  ];
  api.sortAccountsByMode(fiveHourList, 'five_hour', now, 'asc');
  assert.deepEqual(fiveHourList.map((a) => a.index), [2, 1, 3], '5h 升序应低余量在前且无数据置底');
  api.sortAccountsByMode(fiveHourList, 'five_hour', now, 'desc');
  assert.deepEqual(fiveHourList.map((a) => a.index), [1, 2, 3], '5h 降序应高余量在前且无数据置底');

  // 周额剩余升序/倒序同样保持无数据置底
  const weeklyList = [
    { index: 1, weeklyUsedPct: 10 }, // 剩 90%
    { index: 2, weeklyUsedPct: 60 }, // 剩 40%
    { index: 3, weeklyUsedPct: null }, // 无数据
  ];
  api.sortAccountsByMode(weeklyList, 'weekly', now, 'asc');
  assert.deepEqual(weeklyList.map((a) => a.index), [2, 1, 3], '周额升序应低余量在前且无数据置底');
  api.sortAccountsByMode(weeklyList, 'weekly', now, 'desc');
  assert.deepEqual(weeklyList.map((a) => a.index), [1, 2, 3], '周额降序应高余量在前且无数据置底');
});
