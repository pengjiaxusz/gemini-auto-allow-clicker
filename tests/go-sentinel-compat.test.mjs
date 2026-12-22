import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// 从主脚本提取哨兵正则与解析函数进行纯函数回归测试
const scriptPath = path.resolve('packages/gemini-auto-allow-clicker/dist/gemini-auto-allow-clicker.user.js');
const source = fs.readFileSync(scriptPath, 'utf8');

function extractBlock(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

const patternsCode = extractBlock('const SENTINEL_PATTERNS = {', 'const GO_OWN_TEXTS =');
const parserCode = extractBlock('function cleanSentinelCandidateLine(line) {', 'function findGeminiComposerInput() {');
const markersMatch = source.match(/const markers = (\/[^;]+\/[a-z]*);/);
assert.ok(markersMatch, 'Missing isGoConversation markers regex');

const sandbox = {};
vm.runInNewContext(
  `${patternsCode}
${parserCode}
const CONVERSATION_MARKERS = ${markersMatch[1]};
this.exports = { SENTINEL_PATTERNS, parseLastLineSentinel, CONVERSATION_MARKERS };`,
  sandbox,
);
const { parseLastLineSentinel, CONVERSATION_MARKERS } = sandbox.exports;

test('新版中文方头括号续跑与完工哨兵解析正确', () => {
  const contZh = parseLastLineSentinel('已完成第一波合并\n【自动续跑：spec=305,wave=2,next=wave3】');
  assert.deepEqual({ ...contZh }, {
    type: 'continue',
    fingerprint: 'spec=305,wave=2,next=wave3',
    reason: '',
    rawLine: '【自动续跑：spec=305,wave=2,next=wave3】',
  });

  const contAsciiColon = parseLastLineSentinel('【自动续跑: wave=1】');
  assert.equal(contAsciiColon?.type, 'continue');
  assert.equal(contAsciiColon?.fingerprint, 'wave=1');

  const doneZh = parseLastLineSentinel('本次功能已全部上线\n【自动托管完成】');
  assert.equal(doneZh?.type, 'done');
  assert.ok(CONVERSATION_MARKERS.test('【自动续跑：wave=1】'));
  assert.ok(CONVERSATION_MARKERS.test('【自动托管完成】'));
});

test('英文仓方头括号哨兵解析正确', () => {
  const contEn = parseLastLineSentinel('Wave 1 merged\n【auto-resume: spec=12,wave=2】');
  assert.equal(contEn?.type, 'continue');
  assert.equal(contEn?.fingerprint, 'spec=12,wave=2');

  const doneEn = parseLastLineSentinel('All done\n【auto-finished】');
  assert.equal(doneEn?.type, 'done');
  assert.ok(CONVERSATION_MARKERS.test('【auto-resume: w1】'));
  assert.ok(CONVERSATION_MARKERS.test('【auto-finished】'));
});

test('/go 命令标记可识别，旧版大写英文哨兵不再触发', () => {
  assert.ok(CONVERSATION_MARKERS.test('/go'));
  assert.ok(CONVERSATION_MARKERS.test('/go 请帮我推进'));
  assert.equal(CONVERSATION_MARKERS.test('【自动续跑：wave=1】'), true);
  assert.equal(parseLastLineSentinel('Legacy finish\n【auto-finished】')?.type, 'done');
});

test('完工哨兵容忍空格、冒号说明与半角方括号变体', () => {
  assert.equal(parseLastLineSentinel('【 自动托管完成 】')?.type, 'done');
  assert.equal(parseLastLineSentinel('【自动托管完成：全部已合入】')?.type, 'done');
  assert.equal(parseLastLineSentinel('[自动托管完成]')?.type, 'done');
  assert.equal(parseLastLineSentinel('【auto-finished: all merged】')?.type, 'done');
});
