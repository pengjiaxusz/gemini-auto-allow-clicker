import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// 从主脚本提取哨兵、状态分类与圆点颜色函数进行纯函数回归测试
const scriptPath = path.resolve('gemini-auto-allow-clicker.user.js');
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

test('显式待人工哨兵支持中英文且不会误判为 autopilot 对话', () => {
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

  assert.equal(CONVERSATION_MARKERS.test('【待人工：方案待拍板】'), false);
  assert.equal(CONVERSATION_MARKERS.test('【needs-user: confirm】'), false);
});

test('非托管对话缺失显式哨兵时，启发式兜底能识别结尾问句或协作提示', () => {
  const qRes = parseLastLineSentinel('以上是两个备选方案。\n你更倾向于使用哪一个方案？', false);
  assert.equal(qRes?.type, 'needs_user');
  assert.equal(qRes?.heuristic, true);

  const promptRes = parseLastLineSentinel('已整理好迁移清单，请确认后再执行后续步骤。', false);
  assert.equal(promptRes?.type, 'needs_user');
  assert.equal(promptRes?.heuristic, true);

  const qListRes = parseLastLineSentinel('如果你想先继续刚才的设置，直接回复 Q1–Q5 就行。', false);
  assert.equal(qListRes?.type, 'needs_user');
  assert.equal(qListRes?.heuristic, true);

  // 活跃 autopilot 对话不应被普通问句启发式误判成 needs_user
  const autopilotRes = parseLastLineSentinel('已整理好迁移清单，你觉得这样可以吗？', true);
  assert.equal(autopilotRes, null);
});

test('classifyTabRecord 与圆点配色正确区分 needs_user 橙色状态', () => {
  const tab = {
    isChat: true,
    enabled: true,
    autopilotEnabled: true,
    autopilotStatus: 'needs_user',
    autopilotReason: 'wayfinder 路线待选择',
    path: '/app/abc123',
  };
  const cls = classifyTabRecord(tab);
  assert.equal(cls.group, 'needs_user');
  assert.equal(cls.shortLabel, '待你处理');
  assert.equal(getLastKnownConversationStatus(tab), '待你处理');
  assert.equal(getStatusDotColor('needs_user'), '#fb923c');
  assert.notEqual(getStatusDotColor('needs_user'), getStatusDotColor('running'));
  assert.notEqual(getStatusDotColor('needs_user'), getStatusDotColor('done'));
});

test('自动续跑稳定性与发送延迟已收紧', () => {
  const stableMatch = source.match(/autopilotSentinelStableMs:\s*(\d+)/);
  const minMatch = source.match(/autopilotSendDelayMinMs:\s*(\d+)/);
  const maxMatch = source.match(/autopilotSendDelayMaxMs:\s*(\d+)/);
  assert.ok(stableMatch && Number(stableMatch[1]) <= 1500);
  assert.ok(minMatch && Number(minMatch[1]) <= 4000);
  assert.ok(maxMatch && Number(maxMatch[1]) <= 8000);
});
