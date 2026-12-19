import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const scriptPath = path.resolve('gemini-auto-allow-clicker.user.js');
const source = fs.readFileSync(scriptPath, 'utf8');

function extractBlock(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

function makeElement({
  text = '',
  tag = 'DIV',
  hidden = false,
  ariaHidden = null,
  connected = true,
  closestMatches = {},
  queryResults = {},
} = {}) {
  const el = {
    tagName: tag,
    innerText: text,
    textContent: text,
    hidden,
    isConnected: connected,
    getAttribute(name) {
      if (name === 'aria-hidden') return ariaHidden;
      return null;
    },
    closest(selector) {
      for (const [key, val] of Object.entries(closestMatches)) {
        if (selector.includes(key)) return val;
      }
      return null;
    },
    querySelectorAll(selector) {
      return queryResults[selector] || [];
    },
  };
  return el;
}

const nativeCode = extractBlock(
  'const NATIVE_SUBAGENT_RUNNING_PATTERNS = [',
  'function getUserTurnCount() {',
);
const helpersCode = extractBlock(
  'const THOUGHT_CONTAINER_SELECTOR =',
  'function collectLeafContentTexts(',
);

function loadDetector(activeRoots) {
  const sandbox = {
    UI_ATTR: 'data-gaac-ui',
    activeRoots,
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    },
  };
  vm.runInNewContext(
    `${helpersCode}
${nativeCode}
this.exports = {
  matchNativeSubagentRunningText,
  detectActiveSubagentIndicator,
};`,
    sandbox,
  );
  return sandbox.exports;
}

test('原生子智能体运行指示器文案匹配支持简中、繁中与英文', () => {
  const { matchNativeSubagentRunningText } = loadDetector([]);

  const zhExact = matchNativeSubagentRunningText('1 个子智能体正在运行');
  assert.deepEqual({ ...(zhExact) }, { text: '1 个子智能体正在运行', count: 1 });

  const zhPlural = matchNativeSubagentRunningText(' 3 个子代理正在运行 ');
  assert.deepEqual({ ...(zhPlural) }, { text: '3 个子代理正在运行', count: 3 });

  const zhNoCount = matchNativeSubagentRunningText('子智能体运行中');
  assert.deepEqual({ ...(zhNoCount) }, { text: '子智能体运行中', count: null });

  const zhTw = matchNativeSubagentRunningText('1 個子代理程式正在執行');
  assert.deepEqual({ ...(zhTw) }, { text: '1 個子代理程式正在執行', count: 1 });

  const enSingle = matchNativeSubagentRunningText('1 subagent is running');
  assert.deepEqual({ ...(enSingle) }, { text: '1 subagent is running', count: 1 });

  const enMulti = matchNativeSubagentRunningText('2 sub-agents running');
  assert.deepEqual({ ...(enMulti) }, { text: '2 sub-agents running', count: 2 });

  const enBare = matchNativeSubagentRunningText('Subagents are running');
  assert.deepEqual({ ...(enBare) }, { text: 'Subagents are running', count: null });
});

test('长段落、完成文案及无关文本不会误判为子智能体运行中', () => {
  const { matchNativeSubagentRunningText } = loadDetector([]);

  assert.equal(matchNativeSubagentRunningText(''), null);
  assert.equal(matchNativeSubagentRunningText('已派发子代理前往触发远程 CI 门禁，如果弹出权限申请直接同意即可。'), null);
  assert.equal(matchNativeSubagentRunningText('1 个子智能体已完成运行'), null);
  assert.equal(matchNativeSubagentRunningText('本轮已结束'), null);
  assert.equal(matchNativeSubagentRunningText('1 subagent finished running'), null);
});

test('最新 model-response 底部原生状态节点可自动识别为 waiting_subagent', () => {
  const indicatorEl = makeElement({ text: '1 个子智能体正在运行', tag: 'SPAN' });
  const proseEl = makeElement({
    text: '已派发子代理前往触发 PR #3057 的远程 CI 门禁',
    closestMatches: { '.markdown': {} },
  });
  const latestTurn = makeElement({
    queryResults: {
      'span, div, p, button, [role="status"], [aria-live]': [proseEl, indicatorEl],
    },
  });
  const root = makeElement({
    queryResults: {
      'model-response': [latestTurn],
    },
  });

  const { detectActiveSubagentIndicator } = loadDetector([root]);
  const res = detectActiveSubagentIndicator();
  assert.deepEqual({ ...(res) }, {
    type: 'waiting_subagent',
    source: 'native',
    count: 1,
    reason: '1 个子智能体正在运行',
  });
});

test('忽略 markdown 正文、用户消息、思考区、自身 UI 与历史轮次中的同文案节点', () => {
  const inMarkdown = makeElement({
    text: '1 个子智能体正在运行',
    closestMatches: { '.markdown': {} },
  });
  const inUser = makeElement({
    text: '1 个子智能体正在运行',
    closestMatches: { 'user-query': {} },
  });
  const inThought = makeElement({
    text: '1 个子智能体正在运行',
    closestMatches: { 'model-thoughts': {} },
  });
  const inOwnUi = makeElement({
    text: '1 个子智能体正在运行',
    closestMatches: { 'data-gaac-ui': {} },
  });
  const olderTurn = makeElement();
  const inOlderTurn = makeElement({
    text: '1 个子智能体正在运行',
    closestMatches: { 'model-response': olderTurn },
  });
  const latestTurn = makeElement({
    queryResults: {
      'span, div, p, button, [role="status"], [aria-live]': [
        inMarkdown,
        inUser,
        inThought,
        inOwnUi,
        inOlderTurn,
      ],
    },
  });
  const root = makeElement({
    queryResults: {
      'model-response': [olderTurn, latestTurn],
      '[class*="subagent" i], [data-test-id*="subagent" i], [role="status"], [aria-live]': [inOlderTurn],
    },
  });

  const { detectActiveSubagentIndicator } = loadDetector([root]);
  assert.equal(detectActiveSubagentIndicator(), null);
});

test('支持 model-response 外层的原生状态栏兜底检测', () => {
  const outsideIndicator = makeElement({ text: '2 subagents running', tag: 'DIV' });
  const latestTurn = makeElement({
    queryResults: {
      'span, div, p, button, [role="status"], [aria-live]': [],
    },
  });
  const root = makeElement({
    queryResults: {
      'model-response': [latestTurn],
      '[class*="subagent" i], [data-test-id*="subagent" i], [role="status"], [aria-live]': [outsideIndicator],
    },
  });

  const { detectActiveSubagentIndicator } = loadDetector([root]);
  assert.deepEqual({ ...(detectActiveSubagentIndicator()) }, {
    type: 'waiting_subagent',
    source: 'native',
    count: 2,
    reason: '2 subagents running',
  });
});

test('scanAutopilotSentinel 区分原生指示器与显式哨兵来源并仅在原生指示器消失后解除等待态', () => {
  assert.match(source, /const activeSubagent = detectActiveSubagentIndicator\(\);/);
  assert.match(source, /waitingSubagentSource = 'native';/);
  assert.match(source, /waitingSubagentSource = 'sentinel';/);
  assert.match(source, /autopilotStatus === 'waiting_subagent' && waitingSubagentSource === 'native'/);
});
