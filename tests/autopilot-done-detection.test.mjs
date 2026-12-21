// Autopilot 已完成状态识别、思考过程与隐藏节点隔离及切页恢复回归测试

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

// 内存版 Storage 模拟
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

// 轻量 DOM 节点模拟，支持 tag、class、属性、可见性与选择器查询
class MockElement {
  constructor(tagName, options = {}) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.classes = new Set(options.classes || []);
    this.attrs = { ...(options.attrs || {}) };
    this.hidden = Boolean(options.hidden);
    this.style = {
      display: options.display || '',
      visibility: options.visibility || '',
    };
    this.isConnected = options.isConnected !== false;
    this.parent = null;
    this.children = [];
    this._ownText = options.text ?? null;
    this._innerText = options.innerText;
  }

  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }

  matchesSingle(selector) {
    const sel = selector.trim();
    if (!sel) return false;

    // 复合后代选择器，如 "message-content .markdown"
    if (sel.includes(' ')) {
      const parts = sel.split(/\s+/).filter(Boolean);
      const last = parts[parts.length - 1];
      if (!this.matchesSingle(last)) return false;
      let cur = this.parent;
      for (let i = parts.length - 2; i >= 0; i--) {
        let found = false;
        while (cur) {
          if (cur.matchesSingle(parts[i])) {
            found = true;
            cur = cur.parent;
            break;
          }
          cur = cur.parent;
        }
        if (!found) return false;
      }
      return true;
    }

    if (sel.startsWith('.')) {
      return this.classes.has(sel.slice(1));
    }

    const attrContains = sel.match(/^\[([^=\]]+)\*="([^"]+)"(?:\s*i)?\]$/);
    if (attrContains) {
      const val = String(this.getAttribute(attrContains[1]) || '').toLowerCase();
      return val.includes(attrContains[2].toLowerCase());
    }

    const attrExact = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
    if (attrExact) {
      return this.getAttribute(attrExact[1]) === attrExact[2];
    }

    const attrPresence = sel.match(/^\[([^\]]+)\]$/);
    if (attrPresence) {
      return this.getAttribute(attrPresence[1]) !== null;
    }

    return this.tagName === sel.toUpperCase();
  }

  matches(selectorList) {
    return String(selectorList || '')
      .split(',')
      .some((part) => this.matchesSingle(part));
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parent;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selectorList)) {
          results.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  get textContent() {
    if (this._ownText !== null) return this._ownText;
    return this.children.map((c) => c.textContent).join('\n');
  }

  get innerText() {
    if (this._innerText !== undefined) return this._innerText;
    if (this.hidden || this.style.display === 'none' || this.style.visibility === 'hidden') {
      return '';
    }
    if (this._ownText !== null) return this._ownText;
    return this.children
      .map((c) => c.innerText)
      .filter(Boolean)
      .join('\n');
  }
}

// 构造支持可操控 DOM 与时钟的浏览器沙箱
function createSandbox(options = {}) {
  let currentNow = options.initialNow ?? Date.UTC(2026, 11, 18, 7, 44, 0);
  const sharedLocalStorage = options.localStorage ?? createMemoryStorage();
  const tabSessionStorage = options.sessionStorage ?? createMemoryStorage();
  const gmStore = options.gmStore ?? new Map();
  const rootBody = new MockElement('body');

  const locationObj = {
    origin: 'https://gemini.google.com',
    hostname: 'gemini.google.com',
    pathname: options.pathname ?? '/u/2/app/conv-preview-opt',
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
      return Boolean(this._hidden);
    }
    get visibilityState() {
      return this._hidden ? 'hidden' : 'visible';
    }
  }

  const documentObj = Object.assign(new MockDocument(), {
    _hidden: false,
    readyState: 'complete',
    title: options.title ?? '连续预览模式功能优化 - Google Gemini',
    body: rootBody,
    documentElement: rootBody,
    addEventListener() {},
    removeEventListener() {},
    getElementById() {
      return null;
    },
    querySelector(sel) {
      return rootBody.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      return rootBody.querySelectorAll(sel);
    },
    createElement(tag) {
      return new MockElement(tag);
    },
  });

  class MockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(currentNow);
      else super(...args);
    }
    static now() {
      return currentNow;
    }
  }

  class MockMutationObserver {
    observe() {}
    disconnect() {}
  }

  const windowObj = {
    top: null,
    location: locationObj,
    Document: MockDocument,
    document: documentObj,
    localStorage: sharedLocalStorage,
    sessionStorage: tabSessionStorage,
    navigator: {},
    history: {
      pushState(_state, _title, url) {
        if (typeof url === 'string') locationObj.pathname = url;
      },
      replaceState(_state, _title, url) {
        if (typeof url === 'string') locationObj.pathname = url;
      },
    },
    getComputedStyle(el) {
      return {
        display: el?.style?.display || 'block',
        visibility: el?.style?.visibility || 'visible',
      };
    },
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
    setInterval() {
      return 1;
    },
    clearInterval() {},
    requestAnimationFrame() {
      return 1;
    },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
    innerWidth: 1440,
    innerHeight: 900,
  };
  windowObj.top = windowObj;
  windowObj.self = windowObj;
  windowObj.window = windowObj;

  let exportedApi = null;
  const context = vm.createContext({
    __GEMINI_AUTO_ALLOW_TEST_HOOK__: (api) => {
      exportedApi = api;
    },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9, DOCUMENT_FRAGMENT_NODE: 11 },
    window: windowObj,
    self: windowObj,
    top: windowObj,
    Document: MockDocument,
    document: documentObj,
    location: locationObj,
    localStorage: sharedLocalStorage,
    sessionStorage: tabSessionStorage,
    navigator: windowObj.navigator,
    history: windowObj.history,
    Date: MockDate,
    MutationObserver: MockMutationObserver,
    GM_getValue: (k, def) => (gmStore.has(k) ? gmStore.get(k) : def),
    GM_setValue: (k, v) => gmStore.set(k, v),
    GM_registerMenuCommand: () => {},
    GM_info: { script: { version: '2.27.4' } },
    console: { log() {}, warn() {}, error() {}, debug() {} },
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
  });

  vm.runInContext(USERSCRIPT_SOURCE, context, { filename: 'gemini-auto-allow-clicker.user.js' });
  const api = exportedApi;
  assert.ok(api, '测试模式应导出 __GEMINI_AUTO_ALLOW_TEST_HOOK__ API');
  api.observeRoot(documentObj);

  return {
    api,
    rootBody,
    locationObj,
    advanceTime(ms) {
      currentNow += ms;
    },
    clearDom() {
      rootBody.children = [];
    },
  };
}

// 辅助：连续两次扫描以跨过 2.5s 文本稳定窗口
function scanUntilStable(sb) {
  sb.api.scanAutopilotSentinel();
  sb.advanceTime(3000);
  sb.api.scanAutopilotSentinel();
}

test('含思考过程、代码块与隐藏 markdown 干扰时仍能识别 【自动托管完成】 并变为 done 蓝点状态', () => {
  const sb = createSandbox();

  // 构造真实 Neon 任务模式回复结构：思考过程 + 主回复（含代码块与末行哨兵）+ 隐藏预渲染节点
  const responseTurn = new MockElement('model-response');
  const thoughts = new MockElement('model-thoughts');
  const thoughtMc = new MockElement('message-content');
  thoughtMc.appendChild(
    new MockElement('div', {
      classes: ['markdown'],
      text: '优化了胶片预览交互并提升了多视频播放性能。',
    }),
  );
  thoughts.appendChild(thoughtMc);
  responseTurn.appendChild(thoughts);

  const mainMc = new MockElement('message-content');
  mainMc.appendChild(
    new MockElement('div', {
      classes: ['markdown'],
      text: [
        '已修好胶片连续预览模式下按 F 键自适应不跟随鼠标位置的问题。',
        '主 PR 与主 Issue:',
        '已合并主 PR: #2872',
        '已关闭 Issue: #2860',
        'Plaintext',
        'https://github.com/DuntingProject/dunting/pull/2872',
        'https://github.com/DuntingProject/dunting/issues/2860',
        '【自动托管完成】',
      ].join('\n'),
    }),
  );
  responseTurn.appendChild(mainMc);

  // 在 DOM 末尾放置一个隐藏的空/草稿 markdown 节点，验证不会被 textContent 误抓污染
  const hiddenWrap = new MockElement('message-content', { display: 'none' });
  hiddenWrap.appendChild(
    new MockElement('div', {
      classes: ['markdown'],
      display: 'none',
      text: '隐藏的草稿占位文案',
      innerText: '',
    }),
  );
  responseTurn.appendChild(hiddenWrap);
  sb.rootBody.appendChild(responseTurn);

  scanUntilStable(sb);

  const state = sb.api.getRuntimeState();
  assert.equal(state.autopilotStatus, 'done', '应识别为 done 已完成状态');
  const snap = sb.api.buildCurrentTabSnapshot();
  assert.equal(sb.api.classifyTabRecord(snap).group, 'done', '左侧状态分类应为 done（蓝色圆点）');
});

test('切页再切回已完工对话时不会被历史 handledSentinelKeySet 拦截，仍能重新恢复为 done', () => {
  const sb = createSandbox();

  const turn = new MockElement('model-response');
  const mc = new MockElement('message-content');
  mc.appendChild(
    new MockElement('div', {
      classes: ['markdown'],
      text: '全部修复已合入主分支。\n【自动托管完成】',
    }),
  );
  turn.appendChild(mc);
  sb.rootBody.appendChild(turn);

  // 首次识别进入 done 并写入 handledSentinelKeySet
  scanUntilStable(sb);
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'done');

  // 模拟在同标签页切去另一个对话再切回来（resetPageRuntimeState 会将 autopilotStatus 归零为 idle）
  sb.api.resetPageRuntimeState('切到其他对话', '/u/2/app/conv-other');
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'idle');

  sb.locationObj.pathname = '/u/2/app/conv-preview-opt';
  sb.api.resetPageRuntimeState('切回原对话', '/u/2/app/conv-preview-opt');
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'idle');

  // 切回后再次扫描，虽然 sentinelKey 仍在 handledSentinelKeySet 中，done 必须重新生效
  scanUntilStable(sb);
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'done', '切回已完工对话后应重新恢复为 done');
});

test('单条 model-response 内拆分多个可见 message-content 分段时应完整聚合并识别末行完成哨兵', () => {
  const sb = createSandbox();

  const turn = new MockElement('model-response');
  const part1 = new MockElement('message-content');
  part1.appendChild(new MockElement('div', { classes: ['markdown'], text: '第一段正文总结' }));
  const part2 = new MockElement('message-content');
  part2.appendChild(new MockElement('div', { classes: ['markdown'], text: '【自动托管完成】' }));
  turn.appendChild(part1);
  turn.appendChild(part2);
  sb.rootBody.appendChild(turn);

  const latest = sb.api.findLatestModelResponse();
  assert.ok(latest);
  assert.match(latest.text, /第一段正文总结/);
  assert.match(latest.text, /【自动托管完成】$/);

  scanUntilStable(sb);
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'done');
});

test('用户手动重置已完工对话后当前回复暂不重入 done，出现新回复后恢复检测', () => {
  const sb = createSandbox();

  const turn = new MockElement('model-response');
  const mc = new MockElement('message-content');
  mc.appendChild(
    new MockElement('div', {
      classes: ['markdown'],
      text: '任务结束\n【自动托管完成】',
    }),
  );
  turn.appendChild(mc);
  sb.rootBody.appendChild(turn);

  scanUntilStable(sb);
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'done');

  // 手动重置后保持 idle，避免立刻跳回 done
  sb.api.resetAutopilotState('用户手动重置');
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'idle');
  scanUntilStable(sb);
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'idle');

  // 出现新一轮已完成回复后，应自动解除手动屏蔽并重新进入 done
  const turn2 = new MockElement('model-response');
  const mc2 = new MockElement('message-content');
  mc2.appendChild(
    new MockElement('div', {
      classes: ['markdown'],
      text: '补充修复也已完成\n【自动托管完成】',
    }),
  );
  turn2.appendChild(mc2);
  sb.rootBody.appendChild(turn2);

  scanUntilStable(sb);
  assert.equal(sb.api.getRuntimeState().autopilotStatus, 'done');
});

test('新版 section[data-test-id="model-response"] 无 message-content 结构下仍能识别 【自动托管完成】', () => {
  const sb = createSandbox();

  // 还原新版 Gemini 页面结构：section[data-test-id="model-response"] 内仅含原子类 div/p/span
  const sectionTurn = new MockElement('section', {
    attrs: { 'data-test-id': 'model-response' },
  });
  const bodyDiv = new MockElement('div', {
    classes: ['x9f619', 'xeuugli'],
    text: '已经为 Dunting 文件浏览器加上了「工作区背景模式」设置。\nPR: https://github.com/DuntingProject/dunting/pull/2952',
  });
  const doneWrap = new MockElement('div', { classes: ['x9f619'] });
  const doneP = new MockElement('p', { classes: ['x9f619'] });
  const doneSpan = new MockElement('span', { text: '【自动托管完成】' });
  doneP.appendChild(doneSpan);
  doneWrap.appendChild(doneP);
  sectionTurn.appendChild(bodyDiv);
  sectionTurn.appendChild(doneWrap);
  sb.rootBody.appendChild(sectionTurn);

  const latest = sb.api.findLatestModelResponse();
  assert.ok(latest, '应能通过 data-test-id="model-response" 定位到最新模型回复');
  assert.match(latest.text, /【自动托管完成】$/);

  scanUntilStable(sb);

  const state = sb.api.getRuntimeState();
  assert.equal(state.autopilotStatus, 'done', '应识别为 done 已完成状态');
  const snap = sb.api.buildCurrentTabSnapshot();
  assert.equal(sb.api.classifyTabRecord(snap).group, 'done', '左侧状态分类应为 done（蓝色圆点）');
});
