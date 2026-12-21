import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// 从主脚本提取哨兵、状态分类与圆点颜色函数进行纯函数回归测试
const scriptPath = path.resolve('packages/gemini-auto-allow-clicker/dist/gemini-auto-allow-clicker.user.js');
const source = fs.readFileSync(scriptPath, 'utf8');

function extractBlock(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

const patternsCode = extractBlock('const SENTINEL_PATTERNS = {', 'const AUTOPILOT_OWN_TEXTS =');
const parserCode = extractBlock('function cleanSentinelCandidateLine(line) {', 'function findGeminiComposerInput() {');
const statusCode = extractBlock('function getLastKnownConversationStatus(tab) {', 'function getActiveTabsForAccount(');
const dotColorCode = extractBlock('function getStatusDotColor(group) {', 'function createQuietSwitch(');
const markersMatch = source.match(/const markers = (\/[^;]+\/[a-z]*);/);
assert.ok(markersMatch, 'Missing isAutopilotConversation markers regex');

const sandbox = {
  isNewChatPage: (p) => p === '/app',
};
vm.runInNewContext(
  `${patternsCode}
${parserCode}
${statusCode}
${dotColorCode}
const CONVERSATION_MARKERS = ${markersMatch[1]};
this.exports = {
  parseLastLineSentinel,
  classifyTabRecord,
  getLastKnownConversationStatus,
  getStatusDotColor,
  CONVERSATION_MARKERS,
};`,
  sandbox,
);

const {
  parseLastLineSentinel,
  classifyTabRecord,
  getLastKnownConversationStatus,
  getStatusDotColor,
  CONVERSATION_MARKERS,
} = sandbox.exports;

test('显式待人工、已完成与等待子任务哨兵支持中英文且不会误判为 autopilot 对话', () => {
  const zhBare = parseLastLineSentinel('已完成方案梳理\n【待人工】');
  assert.equal(zhBare?.type, 'needs_user');
  assert.equal(zhBare?.heuristic, false);

  const zhReason = parseLastLineSentinel('请拍板采用方案 A 或 B\n【待人工：grill-with-docs 方案待拍板】');
  assert.equal(zhReason?.type, 'needs_user');
  assert.equal(zhReason?.reason, 'grill-with-docs 方案待拍板');
  assert.equal(zhReason?.heuristic, false);

  const enReason = parseLastLineSentinel('Please pick a path.\n【needs-user: wayfinder route choice】');
  assert.equal(enReason?.type, 'needs_user');
  assert.equal(enReason?.reason, 'wayfinder route choice');
  assert.equal(enReason?.heuristic, false);

  const turnDoneBare = parseLastLineSentinel('已交付交接摘要\n【已完成】');
  assert.equal(turnDoneBare?.type, 'turn_done');
  assert.equal(turnDoneBare?.heuristic, false);

  const turnDoneReason = parseLastLineSentinel('修复已合入 main\n【已完成：全局状态协议已上线】');
  assert.equal(turnDoneReason?.type, 'turn_done');
  assert.equal(turnDoneReason?.reason, '全局状态协议已上线');
  assert.equal(turnDoneReason?.heuristic, false);

  const turnDoneEn = parseLastLineSentinel('All set.\n【turn-done: summary ready】');
  assert.equal(turnDoneEn?.type, 'turn_done');
  assert.equal(turnDoneEn?.reason, 'summary ready');

  const subagentZh = parseLastLineSentinel('已派发后台任务\n【等待子任务：devbox 回归测试运行中】');
  assert.equal(subagentZh?.type, 'waiting_subagent');
  assert.equal(subagentZh?.reason, 'devbox 回归测试运行中');
  assert.equal(subagentZh?.heuristic, false);

  const subagentEn = parseLastLineSentinel('Waiting for workers.\n【waiting-subagent: running CI】');
  assert.equal(subagentEn?.type, 'waiting_subagent');
  assert.equal(subagentEn?.reason, 'running CI');

  assert.equal(CONVERSATION_MARKERS.test('【待人工：方案待拍板】'), false);
  assert.equal(CONVERSATION_MARKERS.test('【needs-user: confirm】'), false);
  assert.equal(CONVERSATION_MARKERS.test('【已完成：已收尾】'), false);
  assert.equal(CONVERSATION_MARKERS.test('【turn-done: ok】'), false);
  assert.equal(CONVERSATION_MARKERS.test('【等待子任务：构建中】'), false);
  assert.equal(CONVERSATION_MARKERS.test('【waiting-subagent: build】'), false);
});

test('非托管对话不再依赖关键词或结尾问句正则猜测待人工状态', () => {
  assert.equal(parseLastLineSentinel('以上是两个备选方案。\n你更倾向于使用哪一个方案？', false), null);
  assert.equal(parseLastLineSentinel('已整理好迁移清单，请确认后再执行后续步骤。', false), null);
  assert.equal(parseLastLineSentinel('如果你想先继续刚才的设置，直接回复 Q1–Q5 就行。', false), null);
  assert.equal(parseLastLineSentinel('已整理好迁移清单，你觉得这样可以吗？', true), null);
  assert.equal(source.includes('NEEDS_USER_HEURISTIC_PATTERNS'), false);
});

test('classifyTabRecord 与圆点配色正确区分 needs_user、turn_done、waiting_subagent 与 turn_stopped', () => {
  const needsUserTab = {
    isChat: true,
    enabled: true,
    autopilotEnabled: true,
    autopilotStatus: 'needs_user',
    autopilotReason: 'wayfinder 路线待选择',
    path: '/app/abc123',
  };
  const needsUserCls = classifyTabRecord(needsUserTab);
  assert.equal(needsUserCls.group, 'needs_user');
  assert.equal(needsUserCls.shortLabel, '待你处理');
  assert.equal(getLastKnownConversationStatus(needsUserTab), '待你处理');
  assert.equal(getStatusDotColor('needs_user'), '#fb923c');

  const turnDoneTab = {
    isChat: true,
    enabled: true,
    autopilotEnabled: false,
    autopilotStatus: 'turn_done',
    autopilotReason: '已收尾',
    path: '/app/done123',
  };
  const turnDoneCls = classifyTabRecord(turnDoneTab);
  assert.equal(turnDoneCls.group, 'done');
  assert.equal(turnDoneCls.shortLabel, '已完成');
  assert.equal(getLastKnownConversationStatus(turnDoneTab), '已完成');
  assert.equal(getStatusDotColor('done'), '#60a5fa');

  const waitingTab = {
    isChat: true,
    enabled: true,
    autopilotEnabled: false,
    autopilotStatus: 'waiting_subagent',
    autopilotReason: '子进程运行中',
    path: '/app/sub123',
  };
  const waitingCls = classifyTabRecord(waitingTab);
  assert.equal(waitingCls.group, 'waiting_subagent');
  assert.equal(waitingCls.shortLabel, '等子任务');
  assert.equal(getLastKnownConversationStatus(waitingTab), '等子任务');
  assert.equal(getStatusDotColor('waiting_subagent'), '#facc15');

  const stoppedTab = {
    isChat: true,
    enabled: true,
    autopilotEnabled: false,
    autopilotStatus: 'turn_stopped',
    path: '/app/stop123',
  };
  const stoppedCls = classifyTabRecord(stoppedTab);
  assert.equal(stoppedCls.group, 'turn_stopped');
  assert.equal(stoppedCls.shortLabel, '本轮结束');
  assert.equal(getLastKnownConversationStatus(stoppedTab), '本轮结束');
  assert.equal(getStatusDotColor('turn_stopped'), '#f472b6');

  assert.notEqual(getStatusDotColor('needs_user'), getStatusDotColor('running'));
  assert.notEqual(getStatusDotColor('needs_user'), getStatusDotColor('done'));
  assert.notEqual(getStatusDotColor('waiting_subagent'), getStatusDotColor('done'));
  assert.notEqual(getStatusDotColor('turn_stopped'), getStatusDotColor('done'));
  assert.notEqual(getStatusDotColor('turn_stopped'), getStatusDotColor('running'));
  assert.notEqual(getStatusDotColor('turn_stopped'), getStatusDotColor('paused'));
  assert.notEqual(getStatusDotColor('turn_stopped'), getStatusDotColor('retained_closed'));
  assert.notEqual(getStatusDotColor('waiting_subagent'), getStatusDotColor('turn_stopped'));
  assert.notEqual(getStatusDotColor('waiting_subagent'), getStatusDotColor('running'));
});

test('自动续跑稳定性与发送延迟已收紧', () => {
  const stableMatch = source.match(/autopilotSentinelStableMs:\s*(\d+)/);
  const minMatch = source.match(/autopilotSendDelayMinMs:\s*(\d+)/);
  const maxMatch = source.match(/autopilotSendDelayMaxMs:\s*(\d+)/);
  assert.ok(stableMatch && Number(stableMatch[1]) <= 1500);
  assert.ok(minMatch && Number(minMatch[1]) <= 4000);
  assert.ok(maxMatch && Number(maxMatch[1]) <= 8000);
});
