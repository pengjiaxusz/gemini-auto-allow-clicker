// 新对话页语言无关自动切换任务模式与 Neon 模型回归测试
// 通过 node:vm 沙箱注入最小 DOM 与定时器模拟，验证多语言 UI、路由重入、防抢操作与优雅降级行为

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

const NEON_JSLOG =
  '206752;track:generic_click,impression;BardVeMetadataKey:W251bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsWyJlNmZhNjA5YzNmYTI1NWMwIl1d;mutable:true';
const OTHER_MODEL_JSLOG =
  '206752;track:generic_click,impression;BardVeMetadataKey:W251bGwsWyIxMTExMTExMTExMTExMTExIl1d;mutable:true';

// 简易单选择器匹配器，支持标签、类、属性（含精确匹配、前缀匹配与存在性）与后代组合
function matchSingleCompoundSelector(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  let rest = compound.trim();
  if (!rest) return false;

  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  const attrRe = /\[([a-zA-Z0-9_-]+)(?:(\^?=)"([^"]*)")?\]/g;
  let attrMatch;
  while ((attrMatch = attrRe.exec(rest)) !== null) {
    const [, attrName, op, expectedVal] = attrMatch;
    const actualVal = el.getAttribute(attrName);
    if (!op) {
      if (actualVal === null) return false;
    } else if (op === '=') {
      if (actualVal !== expectedVal) return false;
    } else if (op === '^=') {
      if (actualVal === null || !actualVal.startsWith(expectedVal)) return false;
    }
  }
  rest = rest.replace(attrRe, '');

  const classRe = /\.([a-zA-Z0-9_-]+)/g;
  let clsMatch;
  while ((clsMatch = classRe.exec(rest)) !== null) {
    if (!el.classList.contains(clsMatch[1])) return false;
  }

  return true;
}

function matchDescendantSelector(el, selector) {
  const parts = selector.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchSingleCompoundSelector(el, parts[parts.length - 1])) return false;
  let cursor = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let matched = false;
    while (cursor && cursor.nodeType === 1) {
      if (matchSingleCompoundSelector(cursor, parts[i])) {
        matched = true;
        cursor = cursor.parentElement;
        break;
      }
      cursor = cursor.parentElement;
    }
    if (!matched) return false;
  }
  return true;
}

// 构造轻量级模拟 DOM 节点
function createMockElement({
  tagName = 'div',
  text = '',
  attrs = {},
  classes = [],
  parent = null,
  onClick = null,
} = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const classSet = new Set(classes);
  const children = [];

  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    parentElement: parent,
    isConnected: true,
    disabled: false,
    style: {},
    children,
    childNodes: [],
    clickedTimes: 0,
    classList: {
      add(name) {
        classSet.add(name);
      },
      remove(name) {
        classSet.delete(name);
      },
      contains(name) {
        return classSet.has(name);
      },
    },
    get textContent() {
      if (this.childNodes.length === 0) return text;
      return this.childNodes
        .map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent))
        .join('');
    },
    set textContent(val) {
      text = String(val);
      this.childNodes.length = 0;
      this.children.length = 0;
    },
    setAttribute(name, value) {
      attrMap.set(name, String(value));
    },
    getAttribute(name) {
      return attrMap.has(name) ? attrMap.get(name) : null;
    },
    hasAttribute(name) {
      return attrMap.has(name);
    },
    removeAttribute(name) {
      attrMap.delete(name);
    },
    appendChild(child) {
      child.parentElement = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) {
        this.children.push(child);
      }
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      const cIdx = this.childNodes.indexOf(child);
      if (cIdx >= 0) this.childNodes.splice(cIdx, 1);
      child.parentElement = null;
      child.isConnected = false;
      return child;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    matches(selectorList) {
      return selectorList
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .some((sel) => matchDescendantSelector(this, sel));
    },
    closest(selectorList) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selectorList)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(selectorList) {
      return this.querySelectorAll(selectorList)[0] || null;
    },
    querySelectorAll(selectorList) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (child.matches(selectorList)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    },
    getBoundingClientRect() {
      return { left: 10, top: 10, width: 80, height: 32, right: 90, bottom: 42 };
    },
    focus() {},
    dispatchEvent() {
      return true;
    },
    click() {
      this.clickedTimes += 1;
      if (typeof onClick === 'function') {
        onClick(this);
      }
    },
  };

  if (text) {
    el.childNodes.push({ nodeType: 3, nodeValue: text });
  }
  return el;
}

// 内存版 Storage 模拟
function createMemoryStorage(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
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
  };
}

// 构造支持虚拟时钟与完整 DOM 树的沙箱
function createSandbox(options = {}) {
  let currentNow = options.initialNow ?? Date.UTC(2026, 11, 18, 0, 0, 0);
  let nextTimerId = 1;
  const scheduledTimers = new Map();
  const sharedLocalStorage = options.localStorage ?? createMemoryStorage();
  const tabSessionStorage = options.sessionStorage ?? createMemoryStorage();
  const gmStore = options.gmStore ?? new Map();

  const body = createMockElement({ tagName: 'body' });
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
    reload() {},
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
    body,
    documentElement: body,
    addEventListener() {},
    removeEventListener() {},
    getElementById(id) {
      const all = body.querySelectorAll('[id]');
      return all.find((node) => node.getAttribute('id') === id) || null;
    },
    querySelector(sel) {
      return body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return body.querySelectorAll(sel);
    },
    createElement(tag) {
      return createMockElement({ tagName: tag });
    },
    createTreeWalker(rootNode) {
      const textNodes = [];
      const walk = (node) => {
        for (const child of node.childNodes || []) {
          if (child.nodeType === 3) {
            textNodes.push(child);
          } else if (child.nodeType === 1) {
            walk(child);
          }
        }
      };
      if (rootNode) walk(rootNode);
      let idx = -1;
      return {
        nextNode() {
          idx += 1;
          return idx < textNodes.length ? textNodes[idx] : null;
        },
      };
    },
  });

  let capturedHook = null;

  const windowObj = {
    location: locationObj,
    document: documentObj,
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
    name: '',
    setTimeout(fn, delay = 0) {
      const id = nextTimerId++;
      scheduledTimers.set(id, { id, fn, dueAt: currentNow + Math.max(0, Number(delay) || 0) });
      return id;
    },
    clearTimeout(id) {
      scheduledTimers.delete(id);
    },
    setInterval() {
      return nextTimerId++;
    },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return { display: 'flex', visibility: 'visible', opacity: '1', pointerEvents: 'auto' };
    },
    focus() {},
    open() {},
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.top = windowObj;

  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) {
      super(...(args.length === 0 ? [currentNow] : args));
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
    navigator: {},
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
    RegExp,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    PointerEvent: class {
      constructor(type, opts = {}) {
        this.type = type;
        Object.assign(this, opts);
      }
    },
    MouseEvent: class {
      constructor(type, opts = {}) {
        this.type = type;
        Object.assign(this, opts);
      }
    },
    Buffer,
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    console: { log() {}, warn() {}, error() {} },
    GM_getValue: (key, fallbackVal) => (gmStore.has(key) ? gmStore.get(key) : fallbackVal),
    GM_setValue: (key, value) => {
      gmStore.set(key, value);
    },
    GM_registerMenuCommand() {},
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      capturedHook = api;
    },
  };
  context.globalThis = context;

  vm.runInNewContext(USERSCRIPT_SOURCE, context, { filename: USERSCRIPT_PATH });
  assert.ok(capturedHook, '测试钩子应成功注入');
  capturedHook.observeRoot(documentObj);

  return {
    api: capturedHook,
    body,
    locationObj,
    gmStore,
    localStorage: sharedLocalStorage,
    advanceTime(ms) {
      const target = currentNow + ms;
      while (true) {
        let earliest = null;
        for (const item of scheduledTimers.values()) {
          if (item.dueAt <= target && (!earliest || item.dueAt < earliest.dueAt)) {
            earliest = item;
          }
        }
        if (!earliest) break;
        scheduledTimers.delete(earliest.id);
        currentNow = earliest.dueAt;
        earliest.fn();
      }
      currentNow = target;
    },
  };
}

// 构造对话/任务分段切换器（支持任意界面语言文字）
function mountSegmentedModeRow(
  body,
  { chatLabel = 'チャット', taskLabel = 'タスク', initialTaskSelected = false, omitDataValue = false } = {}
) {
  const row = createMockElement({
    tagName: 'gem-segmented-button-row',
    attrs: { role: 'group' },
    classes: ['gem-segmented-button-row'],
  });
  const channel = createMockElement({
    tagName: 'div',
    classes: ['gem-segmented-button-row-channel'],
  });

  const chatSeg = createMockElement({
    tagName: 'gem-segmented-button',
    attrs: omitDataValue ? {} : { 'data-value': '0' },
    classes: initialTaskSelected
      ? ['gem-segmented-button']
      : ['gem-segmented-button', 'gem-segmented-button-selected'],
  });
  const taskSeg = createMockElement({
    tagName: 'gem-segmented-button',
    attrs: omitDataValue ? {} : { 'data-value': '40' },
    classes: initialTaskSelected
      ? ['gem-segmented-button', 'gem-segmented-button-selected']
      : ['gem-segmented-button'],
  });

  const selectTask = (selected) => {
    if (selected) {
      chatSeg.classList.remove('gem-segmented-button-selected');
      taskSeg.classList.add('gem-segmented-button-selected');
      chatBtn.setAttribute('aria-pressed', 'false');
      taskBtn.setAttribute('aria-pressed', 'true');
    } else {
      taskSeg.classList.remove('gem-segmented-button-selected');
      chatSeg.classList.add('gem-segmented-button-selected');
      taskBtn.setAttribute('aria-pressed', 'false');
      chatBtn.setAttribute('aria-pressed', 'true');
    }
  };

  const chatBtn = createMockElement({
    tagName: 'button',
    text: chatLabel,
    attrs: {
      'aria-pressed': initialTaskSelected ? 'false' : 'true',
      jslog: '370079;track:generic_click,impression',
    },
    onClick: () => selectTask(false),
  });
  const taskBtn = createMockElement({
    tagName: 'button',
    text: taskLabel,
    attrs: {
      'aria-pressed': initialTaskSelected ? 'true' : 'false',
      jslog: '370080;track:generic_click,impression',
    },
    onClick: () => selectTask(true),
  });

  chatSeg.appendChild(chatBtn);
  taskSeg.appendChild(taskBtn);
  channel.appendChild(chatSeg);
  channel.appendChild(taskSeg);
  row.appendChild(channel);
  body.appendChild(row);

  return { row, chatSeg, taskSeg, chatBtn, taskBtn, selectTask };
}

// 构造模型选择器与弹出菜单
function mountModelSwitcher(
  body,
  {
    initialModelText = 'Fast',
    initialJslog = OTHER_MODEL_JSLOG,
    menuItems = [
      { text: 'Fast', testId: 'bard-mode-option-fast', jslog: OTHER_MODEL_JSLOG },
      { text: 'Neon', testId: 'bard-mode-option-neon', jslog: NEON_JSLOG },
    ],
  } = {}
) {
  const switcher = createMockElement({ tagName: 'bard-mode-switcher' });
  const labelContainer = createMockElement({
    tagName: 'div',
    attrs: { 'data-test-id': 'logo-pill-label-container' },
  });
  const primaryText = createMockElement({
    tagName: 'span',
    text: initialModelText,
    classes: ['picker-primary-text'],
  });
  labelContainer.appendChild(primaryText);

  let overlayContainer = null;
  let menuPanel = null;
  const optionButtons = [];

  const closeMenu = () => {
    pickerBtn.setAttribute('aria-expanded', 'false');
    if (overlayContainer && overlayContainer.parentElement) {
      overlayContainer.parentElement.removeChild(overlayContainer);
    }
    overlayContainer = null;
    menuPanel = null;
  };

  const openMenu = () => {
    pickerBtn.setAttribute('aria-expanded', 'true');
    if (overlayContainer) return;
    overlayContainer = createMockElement({
      tagName: 'div',
      classes: ['cdk-overlay-container'],
    });
    menuPanel = createMockElement({
      tagName: 'div',
      attrs: { id: 'ng-menu-test-1', role: 'menu' },
      classes: ['mat-mdc-menu-panel'],
    });

    optionButtons.length = 0;
    for (const item of menuItems) {
      const optBtn = createMockElement({
        tagName: 'button',
        text: item.text,
        attrs: {
          role: 'menuitemradio',
          'data-test-id': item.testId || '',
          jslog: item.jslog || '',
          'aria-disabled': item.disabled ? 'true' : 'false',
        },
        onClick: () => {
          if (item.disabled) return;
          primaryText.textContent = item.selectedLabel || item.text;
          if (item.jslog) pickerBtn.setAttribute('jslog', item.jslog);
          closeMenu();
        },
      });
      optBtn.disabled = Boolean(item.disabled);
      optionButtons.push(optBtn);
      menuPanel.appendChild(optBtn);
    }

    overlayContainer.appendChild(menuPanel);
    body.appendChild(overlayContainer);
  };

  const pickerBtn = createMockElement({
    tagName: 'button',
    attrs: {
      'data-test-id': 'bard-mode-menu-button',
      'aria-haspopup': 'true',
      'aria-expanded': 'false',
      'aria-controls': 'ng-menu-test-1',
      jslog: initialJslog,
    },
    onClick: () => {
      if (pickerBtn.getAttribute('aria-expanded') === 'true') {
        closeMenu();
      } else {
        openMenu();
      }
    },
  });
  pickerBtn.appendChild(labelContainer);
  switcher.appendChild(pickerBtn);
  body.appendChild(switcher);

  return { switcher, pickerBtn, primaryText, optionButtons, closeMenu };
}

test('场景 1：任意语言界面下，新对话页自动先切任务模式（data-value=40）再切模型至 Neon', () => {
  const sb = createSandbox({ pathname: '/u/0/app' });
  const modeUi = mountSegmentedModeRow(sb.body, {
    chatLabel: 'Discussion',
    taskLabel: 'Tâches',
    initialTaskSelected: false,
  });
  const modelUi = mountModelSwitcher(sb.body, {
    initialModelText: 'Flash',
    menuItems: [
      { text: 'Flash', testId: 'bard-mode-option-flash', jslog: OTHER_MODEL_JSLOG },
      { text: 'Mode Spécial', testId: 'bard-mode-option-custom', jslog: NEON_JSLOG, selectedLabel: 'Neon' },
    ],
  });

  // 第一次扫描：优先点击任务模式
  sb.api.scanAndClick();
  assert.equal(modeUi.taskBtn.clickedTimes, 1, '应点击 data-value=40 的任务按钮');
  assert.equal(modeUi.taskBtn.getAttribute('aria-pressed'), 'true', '任务模式应变为选中态');
  assert.equal(modelUi.pickerBtn.clickedTimes, 0, '切任务模式当次不应同时点击模型菜单');

  // 冷却过后再次扫描：任务已就绪，触发打开模型菜单并选择 Neon（凭 jslog 模型 ID 语言无关匹配）
  sb.advanceTime(700);
  sb.api.scanAndClick();
  assert.equal(modelUi.pickerBtn.clickedTimes, 1, '应点击模型选择器展开下拉菜单');

  sb.advanceTime(150);
  assert.equal(modelUi.primaryText.textContent, 'Neon', '应自动切换至 Neon 模型');
  assert.equal(modelUi.pickerBtn.getAttribute('aria-expanded'), 'false', '选择后菜单应关闭');

  const state = sb.api.getRuntimeState();
  assert.equal(state.autoPresetTaskDone, true);
  assert.equal(state.autoPresetModelDone, true);
});

test('场景 2：当前已是任务模式且已是 Neon 模型时，零多余点击且不展开下拉菜单', () => {
  const sb = createSandbox({ pathname: '/app' });
  const modeUi = mountSegmentedModeRow(sb.body, {
    chatLabel: '对话',
    taskLabel: '任务',
    initialTaskSelected: true,
  });
  const modelUi = mountModelSwitcher(sb.body, {
    initialModelText: 'Neon',
    initialJslog: NEON_JSLOG,
  });

  sb.api.scanAndClick();
  sb.advanceTime(1000);
  sb.api.scanAndClick();

  assert.equal(modeUi.taskBtn.clickedTimes, 0, '已选中任务模式时不应重复点击');
  assert.equal(modelUi.pickerBtn.clickedTimes, 0, '已是 Neon 模型时不应展开下拉菜单');
  assert.equal(sb.api.getRuntimeState().autoPresetTaskDone, true);
  assert.equal(sb.api.getRuntimeState().autoPresetModelDone, true);
});

test('场景 3：自动切换完成后若用户手动切回对话模式或其他模型，同路由不抢回，切页重入 /app 后恢复生效', () => {
  const sb = createSandbox({ pathname: '/u/2/app' });
  const modeUi = mountSegmentedModeRow(sb.body, { initialTaskSelected: false });
  const modelUi = mountModelSwitcher(sb.body, { initialModelText: 'Pro' });

  sb.api.scanAndClick();
  sb.advanceTime(700);
  sb.api.scanAndClick();
  sb.advanceTime(200);
  assert.equal(modeUi.taskBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(modelUi.primaryText.textContent, 'Neon');

  // 模拟用户手动切回对话模式与其他模型
  modeUi.selectTask(false);
  modelUi.primaryText.textContent = 'Pro';
  modelUi.pickerBtn.setAttribute('jslog', OTHER_MODEL_JSLOG);

  sb.advanceTime(2000);
  sb.api.scanAndClick();
  assert.equal(modeUi.taskBtn.clickedTimes, 1, '同路由下用户手动切回后不得再次强行点击任务模式');
  assert.equal(modelUi.pickerBtn.clickedTimes, 1, '同路由下用户手动切换模型后不得再次强行打开菜单');

  // 切换到已有会话后再回到 /u/2/app 新对话页，应重置并重新自动切换
  sb.locationObj.pathname = '/u/2/app/conv-123';
  sb.api.handleRouteChange('pushState');
  sb.locationObj.pathname = '/u/2/app';
  sb.api.handleRouteChange('pushState');

  sb.advanceTime(700);
  sb.api.scanAndClick();
  assert.equal(modeUi.taskBtn.clickedTimes, 2, '重新进入新对话页后应再次自动切换到任务模式');
  sb.advanceTime(700);
  sb.api.scanAndClick();
  sb.advanceTime(200);
  assert.equal(modelUi.primaryText.textContent, 'Neon', '重新进入新对话页后应再次自动切换到 Neon');
});

test('场景 4：菜单中无 Neon 选项或 Neon 被禁用时自动关闭菜单并停止重试，且支持 jslog 兜底匹配任务按钮', () => {
  const sb = createSandbox({ pathname: '/u/0/app' });
  // 移除 data-value，验证仅凭 jslog="370080;..." 兜底定位
  const modeUi = mountSegmentedModeRow(sb.body, {
    chatLabel: 'Chat',
    taskLabel: 'Task',
    initialTaskSelected: false,
    omitDataValue: true,
  });
  const modelUi = mountModelSwitcher(sb.body, {
    initialModelText: 'Fast',
    menuItems: [
      { text: 'Fast', testId: 'bard-mode-option-fast', jslog: OTHER_MODEL_JSLOG },
      { text: 'Pro', testId: 'bard-mode-option-pro', jslog: OTHER_MODEL_JSLOG },
    ],
  });

  sb.api.scanAndClick();
  assert.equal(modeUi.taskBtn.clickedTimes, 1, '无 data-value 时应通过 jslog 前缀 370080; 定位任务按钮');

  sb.advanceTime(700);
  sb.api.scanAndClick();
  assert.equal(modelUi.pickerBtn.getAttribute('aria-expanded'), 'true', '应展开菜单查找 Neon');

  // 等待超过最大轮询次数后应自动关闭菜单并标记完成，不再反复弹出
  sb.advanceTime(2500);
  assert.equal(modelUi.pickerBtn.getAttribute('aria-expanded'), 'false', '未找到 Neon 时应自动关闭菜单');
  assert.equal(sb.api.getRuntimeState().autoPresetModelDone, true);

  const clicksBefore = modelUi.pickerBtn.clickedTimes;
  sb.advanceTime(2000);
  sb.api.scanAndClick();
  assert.equal(modelUi.pickerBtn.clickedTimes, clicksBefore, '标记完成后不应再次反复打开菜单');
});

test('场景 5：关闭开关持久化生效且非新对话页不触发自动预设切换', () => {
  const sharedGmStore = new Map();
  const sharedLocalStorage = createMemoryStorage();

  // 先在会话页验证不触发
  const sbChat = createSandbox({
    pathname: '/u/0/app/existing-conv',
    gmStore: sharedGmStore,
    localStorage: sharedLocalStorage,
  });
  const chatModeUi = mountSegmentedModeRow(sbChat.body, { initialTaskSelected: false });
  const chatModelUi = mountModelSwitcher(sbChat.body, { initialModelText: 'Fast' });
  sbChat.api.scanAndClick();
  assert.equal(chatModeUi.taskBtn.clickedTimes, 0, '已有对话页不应触发任务模式切换');
  assert.equal(chatModelUi.pickerBtn.clickedTimes, 0, '已有对话页不应触发模型切换');

  // 关闭自动预设开关并验证持久化到新沙箱
  sbChat.api.setAutoPresetEnabled(false);
  assert.equal(sharedGmStore.get(sbChat.api.CONFIG.autoPresetStorageKey), '0');

  const sbNewTab = createSandbox({
    pathname: '/u/0/app',
    gmStore: sharedGmStore,
    localStorage: sharedLocalStorage,
  });
  assert.equal(sbNewTab.api.getRuntimeState().autoPresetEnabled, false, '新标签页应恢复关闭状态');
  const newModeUi = mountSegmentedModeRow(sbNewTab.body, { initialTaskSelected: false });
  const newModelUi = mountModelSwitcher(sbNewTab.body, { initialModelText: 'Fast' });
  sbNewTab.api.scanAndClick();
  assert.equal(newModeUi.taskBtn.clickedTimes, 0, '开关关闭时不应点击任务按钮');
  assert.equal(newModelUi.pickerBtn.clickedTimes, 0, '开关关闭时不应展开模型菜单');
});
