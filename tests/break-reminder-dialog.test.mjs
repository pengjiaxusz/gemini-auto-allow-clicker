// Gemini「休息一下 / Take a break」遮挡弹窗自动关闭与防误点回归测试
// 通过 node:vm 沙箱注入最小 DOM 与定时器模拟，验证用户可观测的自动点击与释放行为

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

// 构造轻量级模拟 DOM 节点，支持树遍历、closest 匹配与点击回调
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
        .some((sel) => matchSimpleSelector(this, sel));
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
    el.childNodes.push({
      nodeType: 3,
      nodeValue: text,
      parentElement: el,
    });
  }

  return el;
}

// 解析常见标签、类名与属性选择器
function matchSimpleSelector(el, selector) {
  let rest = selector.trim();
  if (!rest) return false;

  const attrMatches = [];
  rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_, name, val) => {
    attrMatches.push({ name: name.trim(), val });
    return '';
  });

  const classMatches = [];
  rest = rest.replace(/\.([A-Za-z0-9_-]+)/g, (_, cls) => {
    classMatches.push(cls);
    return '';
  });

  const tag = rest.trim().toUpperCase();
  if (tag && el.tagName !== tag) return false;
  for (const cls of classMatches) {
    if (!el.classList.contains(cls)) return false;
  }
  for (const { name, val } of attrMatches) {
    if (!el.hasAttribute(name)) return false;
    if (val !== undefined && el.getAttribute(name) !== val) return false;
  }
  return true;
}

// 递归将整棵子树标记为已从 DOM 断开
function disconnectTree(node) {
  node.isConnected = false;
  for (const child of node.children || []) {
    disconnectTree(child);
  }
}

// 构造支持虚拟时钟与完整 DOM 扫描的测试沙箱
function createDialogTestSandbox(options = {}) {
  let currentNow = options.initialNow ?? Date.UTC(2026, 11, 17, 21, 30, 0);
  let nextTimerId = 1;
  const timers = new Map();

  const body = createMockElement({ tagName: 'body' });
  const documentElement = createMockElement({ tagName: 'html' });
  documentElement.appendChild(body);

  const storageMap = new Map();
  const memoryStorage = {
    getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
    setItem: (k, v) => storageMap.set(String(k), String(v)),
    removeItem: (k) => storageMap.delete(String(k)),
    clear: () => storageMap.clear(),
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
    title: 'Google Gemini',
    body,
    documentElement,
    addEventListener() {},
    removeEventListener() {},
    getElementById() {
      return null;
    },
    querySelector(sel) {
      return documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return documentElement.querySelectorAll(sel);
    },
    createElement(tag) {
      return createMockElement({ tagName: tag });
    },
    createTreeWalker(root, whatToShow) {
      const nodes = [];
      const visit = (node) => {
        for (const child of node.childNodes || []) {
          if (child.nodeType === 1 && !child.isConnected) continue;
          if (whatToShow === 4 && child.nodeType === 3) {
            nodes.push(child);
          } else if (whatToShow === 1 && child.nodeType === 1) {
            nodes.push(child);
          }
          if (child.nodeType === 1) visit(child);
        }
      };
      visit(root === documentObj ? documentElement : root);
      let idx = -1;
      return {
        nextNode() {
          idx += 1;
          return idx < nodes.length ? nodes[idx] : null;
        },
      };
    },
  });

  class FakeDate extends Date {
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

  const locationObj = {
    origin: 'https://gemini.google.com',
    hostname: 'gemini.google.com',
    pathname: options.pathname ?? '/u/0/app/conv-break-dialog',
    search: '',
    get href() {
      return `${this.origin}${this.pathname}${this.search}`;
    },
    replace() {},
    assign() {},
    reload() {},
  };

  let hooks = null;
  const windowObj = {
    location: locationObj,
    document: documentObj,
    localStorage: memoryStorage,
    sessionStorage: memoryStorage,
    navigator: { locks: null },
    history: {
      pushState() {},
      replaceState() {},
    },
    name: '',
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return {
        display: 'block',
        visibility: 'visible',
        pointerEvents: 'auto',
        opacity: '1',
      };
    },
    setTimeout(fn, delay = 0) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, runAt: currentNow + Math.max(0, Number(delay) || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval() {
      return nextTimerId++;
    },
    clearInterval() {},
    requestAnimationFrame() {
      return nextTimerId++;
    },
    cancelAnimationFrame() {},
    focus() {},
    __GEMINI_AUTO_ALLOW_TEST_HOOK__(exported) {
      hooks = exported;
    },
  };
  windowObj.self = windowObj;
  windowObj.top = windowObj;
  windowObj.window = windowObj;

  const sandbox = {
    window: windowObj,
    self: windowObj,
    top: windowObj,
    document: documentObj,
    Document: MockDocument,
    location: locationObj,
    localStorage: memoryStorage,
    sessionStorage: memoryStorage,
    navigator: windowObj.navigator,
    history: windowObj.history,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    MouseEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    },
    PointerEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    },
    Date: FakeDate,
    console: { log() {}, warn() {}, error() {} },
    setTimeout: windowObj.setTimeout.bind(windowObj),
    clearTimeout: windowObj.clearTimeout.bind(windowObj),
    setInterval: windowObj.setInterval.bind(windowObj),
    clearInterval: windowObj.clearInterval.bind(windowObj),
    GM_registerMenuCommand() {},
    GM_getValue(_key, def) {
      return def;
    },
    GM_setValue() {},
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: windowObj.__GEMINI_AUTO_ALLOW_TEST_HOOK__,
    URL,
    URLSearchParams,
  };

  vm.createContext(sandbox);
  vm.runInContext(USERSCRIPT_SOURCE, sandbox, { filename: USERSCRIPT_PATH });
  assert.ok(hooks, '测试钩子应成功注入');

  // 将模拟文档注册进脚本扫描根集合
  hooks.observeRoot?.(documentObj);

  return {
    hooks,
    body,
    documentObj,
    locationObj,
    advanceTime(ms) {
      const targetNow = currentNow + ms;
      while (true) {
        let earliest = null;
        for (const item of timers.values()) {
          if (item.runAt <= targetNow && (!earliest || item.runAt < earliest.runAt)) {
            earliest = item;
          }
        }
        if (!earliest) break;
        timers.delete(earliest.id);
        currentNow = earliest.runAt;
        earliest.fn();
      }
      currentNow = targetNow;
    },
    getPendingTimerCount() {
      return timers.size;
    },
  };
}

// 构造被遮挡的底层确认卡片 + 上层「休息一下」弹窗的 DOM 场景
function mountBreakDialogOverAllowCard(body, { dialogText, dismissLabel, hideBackground = true }) {
  const appRoot = createMockElement({
    tagName: 'app-root',
    attrs: hideBackground ? { 'aria-hidden': 'true' } : {},
  });
  const card = createMockElement({ tagName: 'section' });
  card.appendChild(createMockElement({ tagName: 'p', text: '您确定要继续执行此操作吗？' }));
  const denyBtn = createMockElement({ tagName: 'button', text: '不允许' });
  const allowBtn = createMockElement({ tagName: 'button', text: '允许' });
  card.appendChild(denyBtn);
  card.appendChild(allowBtn);
  appRoot.appendChild(card);
  body.appendChild(appRoot);

  const overlayPane = createMockElement({
    tagName: 'div',
    classes: ['cdk-overlay-pane'],
  });
  const dialog = createMockElement({
    tagName: 'mat-dialog-container',
    attrs: { role: 'dialog', 'aria-modal': 'true' },
  });
  dialog.appendChild(createMockElement({ tagName: 'div', text: dialogText }));
  const dismissBtn = createMockElement({
    tagName: 'button',
    text: dismissLabel,
    onClick() {
      // 点击关闭弹窗后移除弹窗并解除底层 aria-hidden 遮罩
      disconnectTree(overlayPane);
      body.children = body.children.filter((c) => c !== overlayPane);
      body.childNodes = body.childNodes.filter((c) => c !== overlayPane);
      appRoot.removeAttribute('aria-hidden');
    },
  });
  dialog.appendChild(dismissBtn);
  overlayPane.appendChild(dialog);
  body.appendChild(overlayPane);

  return { appRoot, dialog, dismissBtn, allowBtn, denyBtn };
}

test('场景 1：中文「休息一下」弹窗优先自动点击关闭，且关闭后立即复扫点击背后的「允许」按钮', () => {
  const env = createDialogTestSandbox();
  const { dismissBtn, allowBtn, denyBtn } = mountBreakDialogOverAllowCard(env.body, {
    dialogText:
      '休息一下 你已经与 Gemini 聊了好一会儿。与你对话的是 AI 助理，而不是真人。如果有点累了，不如稍微休息一下吧。',
    dismissLabel: '知道了',
    hideBackground: true,
  });

  // 初始扫描应只调度关闭遮挡弹窗，不触发卡住态也不误点不允许
  env.hooks.scanAndClick();
  const stateBefore = env.hooks.getRuntimeState();
  assert.equal(stateBefore.pendingDialogClicksCount, 1);
  assert.equal(stateBefore.pendingClicksCount, 0);
  assert.equal(stateBefore.refreshMode, 'normal');

  // 推进 2 秒：应自动点击「知道了」并触发复扫，从而调度底层「允许」按钮
  env.advanceTime(2500);
  assert.equal(dismissBtn.clickedTimes, 1);
  assert.equal(denyBtn.clickedTimes, 0);
  assert.equal(env.hooks.getRuntimeState().dismissedDialogCount, 1);
  assert.equal(env.hooks.getRuntimeState().pendingClicksCount, 1);

  // 继续推进 5.5 秒：底层「允许」按钮被自动点击
  env.advanceTime(5500);
  assert.equal(allowBtn.clickedTimes, 1);
  assert.equal(env.hooks.getRuntimeState().clickCount, 1);
});

test('场景 2：英文 Take a break 与繁体中文「休息一下」弹窗均可识别并自动关闭', () => {
  const cases = [
    {
      dialogText:
        "Take a break You've been chatting with Gemini for a while. Remember, you're chatting with an AI assistant, not a real person. If you're feeling tired, consider taking a short break.",
      dismissLabel: 'Got it',
    },
    {
      dialogText:
        '休息一下 你已經與 Gemini 聊了一會兒。與你對話的是 AI 助理，而不是真人。如果覺得累了，不妨稍作休息。',
      dismissLabel: '我知道了',
    },
  ];

  for (const item of cases) {
    const env = createDialogTestSandbox();
    const { dismissBtn, allowBtn } = mountBreakDialogOverAllowCard(env.body, {
      dialogText: item.dialogText,
      dismissLabel: item.dismissLabel,
      hideBackground: false,
    });

    env.hooks.scanAndClick();
    assert.equal(env.hooks.getRuntimeState().pendingDialogClicksCount, 1);
    assert.equal(env.hooks.getRuntimeState().pendingClicksCount, 0);

    env.advanceTime(2500);
    assert.equal(dismissBtn.clickedTimes, 1);
    assert.equal(env.hooks.getRuntimeState().dismissedDialogCount, 1);

    env.advanceTime(5500);
    assert.equal(allowBtn.clickedTimes, 1);
  }
});

test('场景 3：无关弹窗与对话消息体内的「知道了」按钮绝不误点', () => {
  const env = createDialogTestSandbox();

  // 无关弹窗（缺少休息提醒语义特征）
  const unrelatedDialog = createMockElement({
    tagName: 'mat-dialog-container',
    attrs: { role: 'dialog', 'aria-modal': 'true' },
  });
  unrelatedDialog.appendChild(
    createMockElement({ tagName: 'p', text: '删除此对话后将无法恢复，请确认。' })
  );
  const unrelatedBtn = createMockElement({ tagName: 'button', text: '知道了' });
  unrelatedDialog.appendChild(unrelatedBtn);
  env.body.appendChild(unrelatedDialog);

  // 对话回复体内即便引用了相同文案与按钮，也绝不能触发关闭点击
  const modelTurn = createMockElement({ tagName: 'model-response' });
  const fakeDialog = createMockElement({
    tagName: 'div',
    attrs: { role: 'dialog' },
  });
  fakeDialog.appendChild(
    createMockElement({
      tagName: 'p',
      text: '休息一下 你已经与 Gemini 聊了好一会儿。与你对话的是 AI 助理，而不是真人。',
    })
  );
  const turnBtn = createMockElement({ tagName: 'button', text: '知道了' });
  fakeDialog.appendChild(turnBtn);
  modelTurn.appendChild(fakeDialog);
  env.body.appendChild(modelTurn);

  env.hooks.scanAndClick();
  env.advanceTime(5000);

  assert.equal(unrelatedBtn.clickedTimes, 0);
  assert.equal(turnBtn.clickedTimes, 0);
  assert.equal(env.hooks.getRuntimeState().dismissedDialogCount, 0);
});

test('场景 4：非对话页或暂停状态下不自动关闭弹窗', () => {
  const env = createDialogTestSandbox({ pathname: '/u/0/app' });
  const { dismissBtn } = mountBreakDialogOverAllowCard(env.body, {
    dialogText:
      '休息一下 你已经与 Gemini 聊了好一会儿。与你对话的是 AI 助理，而不是真人。',
    dismissLabel: '知道了',
  });

  env.hooks.scanAndClick();
  env.advanceTime(5000);
  assert.equal(dismissBtn.clickedTimes, 0);
  assert.equal(env.hooks.getRuntimeState().pendingDialogClicksCount, 0);
});
