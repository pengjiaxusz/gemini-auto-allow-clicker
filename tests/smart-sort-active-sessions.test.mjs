// 账号智能排序引入进行中会话并发负载因子回归测试
// 验证排除已完成/已暂停/已休眠会话、短重置高余量容忍多并发、长重置多并发降档后排及空闲账号优先策略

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

function createSandbox(initialNow = Date.UTC(2026, 11, 18, 0, 0, 0)) {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(String(k)),
  };

  class MockDocument {
    get hidden() {
      return false;
    }
    get visibilityState() {
      return 'visible';
    }
  }

  const documentObj = Object.assign(new MockDocument(), {
    readyState: 'complete',
    title: 'Google Gemini',
    body: { appendChild() {}, contains: () => false },
    documentElement: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {}, remove() {} }),
  });

  const locationObj = {
    origin: 'https://gemini.google.com',
    hostname: 'gemini.google.com',
    pathname: '/u/0/app',
    search: '',
    href: 'https://gemini.google.com/u/0/app',
    replace() {},
    assign() {},
    reload() {},
  };

  const windowObj = {
    location: locationObj,
    document: documentObj,
    localStorage: storage,
    sessionStorage: storage,
    history: { pushState() {}, replaceState() {} },
    innerWidth: 1440,
    innerHeight: 900,
    name: '',
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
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
      super(...(args.length === 0 ? [initialNow] : args));
    }
    static now() {
      return initialNow;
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
    localStorage: storage,
    sessionStorage: storage,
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
    console: { log() {}, warn() {}, error() {} },
    GM_getValue: (_k, d) => d,
    GM_setValue() {},
    GM_registerMenuCommand() {},
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      capturedHook = api;
    },
  };
  context.globalThis = context;

  vm.runInNewContext(USERSCRIPT_SOURCE, context, { filename: USERSCRIPT_PATH });
  assert.ok(capturedHook, '测试钩子应成功注入');
  return { api: capturedHook, now: initialNow };
}

// 构造账号测试数据
function makeAccount({
  index,
  fiveHourUsedPct,
  weeklyUsedPct = 20,
  resetInMin = null,
  tabs = {},
  now,
}) {
  return {
    index,
    fiveHourUsedPct,
    weeklyUsedPct,
    fiveHourResetUtc: resetInMin === null ? null : new Date(now + resetInMin * 60000).toISOString(),
    tabs,
  };
}

// 构造活跃进行中对话 Tab
function makeRunningTab(tabId, now, overrides = {}) {
  return {
    tabId,
    lastHeartbeatAt: now,
    path: `/u/0/app/${tabId}`,
    isChat: true,
    isNewChat: false,
    enabled: true,
    autopilotStatus: 'idle',
    refreshMode: 'normal',
    generating: true,
    ...overrides,
  };
}

test('场景 1：仅统计进行中会话（running/stuck），严格排除已完成、已暂停、新对话、已休眠与已关留存', () => {
  const { api, now } = createSandbox();
  const acc = makeAccount({
    index: 1,
    fiveHourUsedPct: 20,
    resetInMin: 180,
    now,
    tabs: {
      t_run: makeRunningTab('t_run', now),
      t_stuck: makeRunningTab('t_stuck', now, { generating: false, refreshMode: 'stuck_watch' }),
      t_done: makeRunningTab('t_done', now, { autopilotStatus: 'done', generating: false }),
      t_paused: makeRunningTab('t_paused', now, { enabled: false, generating: false }),
      t_new: makeRunningTab('t_new', now, { path: '/u/0/app', isChat: false, isNewChat: true }),
      t_sleep: makeRunningTab('t_sleep', now, { sleeping: true, frozenAt: now - 10000 }),
      t_closed: makeRunningTab('t_closed', now, { retainedClosed: true, closedAt: now - 10000 }),
    },
  });

  assert.equal(api.countRunningSessionsForAccount(acc, now), 2, '仅 t_run 与 t_stuck 应计为进行中会话');
  const scoreInfo = api.computeSmartAccountScore(acc, now);
  assert.equal(scoreInfo.activeRunningCount, 2);
});

test('场景 2：5h 额度充足且距重置很短时，即使有多个进行中会话仍稳居 Tier 1 抢救前列', () => {
  const { api, now } = createSandbox();
  // 剩 90%（108m），距重置 35m，进行中 2 个 -> 并发续航 108 / 2.5 = 43.2m >= 35m，仍属必浪费抢救区
  const shortResetBusy = makeAccount({
    index: 1,
    fiveHourUsedPct: 10,
    resetInMin: 35,
    now,
    tabs: {
      a1: makeRunningTab('a1', now),
      a2: makeRunningTab('a2', now),
    },
  });
  // 剩 85%（102m），距重置 150m，空闲 0 进行中（Tier 2）
  const normalIdle = makeAccount({
    index: 2,
    fiveHourUsedPct: 15,
    resetInMin: 150,
    now,
    tabs: {},
  });

  const s1 = api.computeSmartAccountScore(shortResetBusy, now);
  const s2 = api.computeSmartAccountScore(normalIdle, now);
  assert.equal(s1.tier, 1, '短重置高余量账号即便有 2 个进行中会话仍应处于 Tier 1');
  assert.ok(s1.score > s2.score, '快过期必浪费账号应排在常规空闲账号之前');
});

test('场景 3：重置时间较长时，0 进行中会话靠前，会话越多越靠后，拥挤时自动排在满额备用号之后', () => {
  const { api, now } = createSandbox();

  // 号 1：剩 85%，距重置 240m，0 个进行中（有已完成/已暂停，但应全部排除）
  const accIdle = makeAccount({
    index: 1,
    fiveHourUsedPct: 15,
    resetInMin: 240,
    now,
    tabs: {
      done1: makeRunningTab('done1', now, { autopilotStatus: 'done', generating: false }),
      pause1: makeRunningTab('pause1', now, { enabled: false, generating: false }),
    },
  });
  // 号 2：剩 85%，距重置 240m，1 个进行中 -> 并发续航 102 / 1.75 = 58.3m >= 45m（Tier 2，扣负载分）
  const accOneRunning = makeAccount({
    index: 2,
    fiveHourUsedPct: 15,
    resetInMin: 240,
    now,
    tabs: {
      r1: makeRunningTab('r1', now),
    },
  });
  // 号 3：剩 100%，未开窗满额备用，0 个进行中（Tier 3）
  const accFullReserve = makeAccount({
    index: 3,
    fiveHourUsedPct: 0,
    resetInMin: null,
    now,
    tabs: {},
  });
  // 号 4：剩 85%，距重置 240m，3 个进行中 -> 并发续航 102 / 3.25 = 31.4m < 45m（降档 Tier 4 拥挤后排）
  const accCrowded = makeAccount({
    index: 4,
    fiveHourUsedPct: 15,
    resetInMin: 240,
    now,
    tabs: {
      c1: makeRunningTab('c1', now),
      c2: makeRunningTab('c2', now),
      c3: makeRunningTab('c3', now),
    },
  });

  const list = [accCrowded, accFullReserve, accOneRunning, accIdle];
  api.sortAccountsByMode(list, 'smart', now);
  assert.deepEqual(
    list.map((a) => a.index),
    [1, 2, 3, 4],
    '排序应严格为：空闲活跃(1) > 轻负载活跃(2) > 满额空闲备用(3) > 长重置多并发拥挤(4)'
  );
  assert.equal(api.computeSmartAccountScore(accCrowded, now).tag, '会话拥挤');
});

test('场景 4：同等进行中会话数下，重置时间越短的账号优先级越高', () => {
  const { api, now } = createSandbox();
  // 两者均为 85% 余量（102m）、1 个进行中会话（并发续航 58.3m），但重置时间分别为 90m 与 240m
  const soonerReset = makeAccount({
    index: 1,
    fiveHourUsedPct: 15,
    resetInMin: 90,
    now,
    tabs: { r1: makeRunningTab('r1', now) },
  });
  const laterReset = makeAccount({
    index: 2,
    fiveHourUsedPct: 15,
    resetInMin: 240,
    now,
    tabs: { r1: makeRunningTab('r1', now) },
  });

  const sSooner = api.computeSmartAccountScore(soonerReset, now);
  const sLater = api.computeSmartAccountScore(laterReset, now);
  assert.equal(sSooner.tier, 2);
  assert.equal(sLater.tier, 2);
  assert.ok(sSooner.score > sLater.score, '同等负载下，距离重置更近的账号应排在前面');
});

test('场景 5：周额度临期（1–1.5 天内）且有未用盈余的账号获防浪费提权，不再被沉在远期账号之下', () => {
  const { api, now } = createSandbox();
  const makeWithWeek = ({ index, fiveHourUsedPct, resetInMin, weeklyUsedPct, weekResetHours, running }) => {
    const tabs = {};
    for (let i = 0; i < running; i += 1) {
      tabs[`r${index}_${i}`] = makeRunningTab(`r${index}_${i}`, now);
    }
    return {
      index,
      fiveHourUsedPct,
      weeklyUsedPct,
      fiveHourResetUtc: resetInMin === null ? null : new Date(now + resetInMin * 60000).toISOString(),
      weeklyResetUtc: new Date(now + weekResetHours * 3600 * 1000).toISOString(),
      tabs,
    };
  };

  // #3: 5h 剩 100% 仅剩 25m -> Tier 1 必保持第 1
  const acc3 = makeWithWeek({ index: 3, fiveHourUsedPct: 0, resetInMin: 25, weeklyUsedPct: 36.6, weekResetHours: 83, running: 0 });
  // #4: 空闲但周重置还有 4d18h，5h 距重置 4h21m
  const acc4 = makeWithWeek({ index: 4, fiveHourUsedPct: 0, resetInMin: 261, weeklyUsedPct: 20.3, weekResetHours: 114, running: 0 });
  // #5: 2 进行中但周重置仅剩 1d1h 且还有 28.8% 未用，5h 剩 84% -> 防浪费提权应反超 #4 与 #0
  const acc5 = makeWithWeek({ index: 5, fiveHourUsedPct: 16, resetInMin: 188, weeklyUsedPct: 71.2, weekResetHours: 25, running: 2 });
  // #0: 1 进行中，周重置还有 2d11h，5h 剩 63%
  const acc0 = makeWithWeek({ index: 0, fiveHourUsedPct: 37, resetInMin: 116, weeklyUsedPct: 52.5, weekResetHours: 59, running: 1 });
  // #2: 2 进行中，周重置仅剩 1d5h 且还有 25.4% 未用，5h 剩 78% -> 应排在 #0（2d11h）之前
  const acc2 = makeWithWeek({ index: 2, fiveHourUsedPct: 22, resetInMin: 242, weeklyUsedPct: 74.6, weekResetHours: 29, running: 2 });

  const list = [acc0, acc2, acc4, acc5, acc3];
  api.sortAccountsByMode(list, 'smart', now);
  const order = list.map((a) => a.index);
  assert.equal(order[0], 3, '5h 仅剩 25m 满额的 #3 仍应稳居第一');
  assert.ok(order.indexOf(5) < order.indexOf(4), '1d1h 临期高盈余的 #5 应排在 4d18h 远期空闲号 #4 之前');
  assert.ok(order.indexOf(2) < order.indexOf(0), '1d5h 临期的 #2 应排在 2d11h 的 #0 之前');
});
