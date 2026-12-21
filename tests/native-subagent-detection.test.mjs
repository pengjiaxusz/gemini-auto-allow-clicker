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

test('原生子智能体运行指示器支持带总数后缀的简繁中文与英文文案', () => {
  const { matchNativeSubagentRunningText } = loadDetector([]);

  assert.deepEqual({ ...matchNativeSubagentRunningText('1 个子智能体正在运行（共 2 个）') }, {
    text: '1 个子智能体正在运行（共 2 个）',
    count: 1,
  });
  assert.deepEqual({ ...matchNativeSubagentRunningText('1 个子智能体正在运行（共2个）') }, {
    text: '1 个子智能体正在运行（共2个）',
    count: 1,
  });
  assert.deepEqual({ ...matchNativeSubagentRunningText('2 個子代理程式正在執行 (共 3 個)') }, {
    text: '2 個子代理程式正在執行 (共 3 個)',
    count: 2,
  });
  assert.deepEqual({ ...matchNativeSubagentRunningText('1 sub-agent running (2 total)') }, {
    text: '1 sub-agent running (2 total)',
    count: 1,
  });
  assert.deepEqual({ ...matchNativeSubagentRunningText('1 of 2 sub-agents running') }, {
    text: '1 of 2 sub-agents running',
    count: 1,
  });
  assert.deepEqual({ ...matchNativeSubagentRunningText('1/2 subagents running') }, {
    text: '1/2 subagents running',
    count: 1,
  });
});

test('下方追加子任务回传空 user-query 与新 model-response 时仍能识别前段回复上的原生状态行', () => {
  const realUserQuery = makeElement({ tag: 'USER-QUERY', text: '请并行启动两个子代理处理任务' });
  const firstModelTurn = makeElement({ tag: 'MODEL-RESPONSE' });
  const emptySubagentUserQuery = makeElement({ tag: 'USER-QUERY', text: '' });
  const secondModelTurn = makeElement({
    tag: 'MODEL-RESPONSE',
    queryResults: {
      'span, div, p, button, [role="status"], [aria-live]': [],
    },
  });
  const nativeStatusRow = makeElement({
    tag: 'DIV',
    text: '1 个子智能体正在运行（共 2 个）',
    closestMatches: { 'model-response': firstModelTurn },
  });
  const root = makeElement({
    queryResults: {
      'remy-subagents-status-row, .subagents-status-row': [nativeStatusRow],
      'user-query, [data-message-author-role="user"], model-response, [data-test-id="model-response"], [data-message-author-role="model"]': [
        realUserQuery,
        firstModelTurn,
        emptySubagentUserQuery,
        secondModelTurn,
      ],
      'model-response': [firstModelTurn, secondModelTurn],
    },
  });

  const { detectActiveSubagentIndicator } = loadDetector([root]);
  assert.deepEqual({ ...detectActiveSubagentIndicator() }, {
    type: 'waiting_subagent',
    source: 'native',
    count: 1,
    reason: '1 个子智能体正在运行（共 2 个）',
  });
});

test('同一非空用户轮次内存在空 user-query 分隔的多段回复时扫描全轮次，但忽略更早历史轮次', () => {
  const prevUserQuery = makeElement({ tag: 'USER-QUERY', text: '上一轮问题' });
  const prevModelTurn = makeElement({ tag: 'MODEL-RESPONSE' });
  const staleStatusInPrevTurn = makeElement({
    tag: 'SPAN',
    text: '1 个子智能体正在运行',
    closestMatches: { 'model-response': prevModelTurn },
  });
  prevModelTurn.querySelectorAll = (sel) =>
    sel === 'span, div, p, button, [role="status"], [aria-live]' ? [staleStatusInPrevTurn] : [];

  const curUserQuery = makeElement({ tag: 'USER-QUERY', text: '本轮新问题' });
  const curModelTurn1 = makeElement({ tag: 'MODEL-RESPONSE' });
  const curRunningIndicator = makeElement({
    tag: 'SPAN',
    text: '1 个子智能体正在运行（共 2 个）',
    closestMatches: { 'model-response': curModelTurn1 },
  });
  curModelTurn1.querySelectorAll = (sel) =>
    sel === 'span, div, p, button, [role="status"], [aria-live]' ? [curRunningIndicator] : [];

  const emptyUserQuery = makeElement({ tag: 'USER-QUERY', text: '' });
  const curModelTurn2 = makeElement({
    tag: 'MODEL-RESPONSE',
    queryResults: {
      'span, div, p, button, [role="status"], [aria-live]': [],
    },
  });

  const timelineSel =
    'user-query, [data-message-author-role="user"], model-response, [data-test-id="model-response"], [data-message-author-role="model"]';

  const rootWithCurrentRunning = makeElement({
    queryResults: {
      [timelineSel]: [prevUserQuery, prevModelTurn, curUserQuery, curModelTurn1, emptyUserQuery, curModelTurn2],
      'model-response': [prevModelTurn, curModelTurn1, curModelTurn2],
    },
  });

  const det1 = loadDetector([rootWithCurrentRunning]);
  assert.deepEqual({ ...det1.detectActiveSubagentIndicator() }, {
    type: 'waiting_subagent',
    source: 'native',
    count: 1,
    reason: '1 个子智能体正在运行（共 2 个）',
  });

  // 若当前轮次已无运行中指示器，不应被更早历史轮次的残留普通节点误触发
  curModelTurn1.querySelectorAll = () => [];
  const det2 = loadDetector([rootWithCurrentRunning]);
  assert.equal(det2.detectActiveSubagentIndicator(), null);
});

test('spark-thinking-steps 思考步骤容器内的子代理文案不误判为运行指示器', () => {
  const inSparkThinking = makeElement({
    tag: 'DIV',
    text: '1 个子智能体正在运行（共 2 个）',
    closestMatches: { 'spark-thinking-steps': {} },
  });
  const latestTurn = makeElement({
    tag: 'MODEL-RESPONSE',
    queryResults: {
      'span, div, p, button, [role="status"], [aria-live]': [inSparkThinking],
    },
  });
  const root = makeElement({
    queryResults: {
      'model-response': [latestTurn],
    },
  });

  const { detectActiveSubagentIndicator } = loadDetector([root]);
  assert.equal(detectActiveSubagentIndicator(), null);
});
