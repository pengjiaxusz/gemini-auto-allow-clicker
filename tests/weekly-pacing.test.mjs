// 周额度连续时间基准与单色纹理节奏条单元测试
// 验证欠用浪费缺口、安全达标带、超支透支段与无数据降级逻辑

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..');
const USERSCRIPT_PATH = path.join(REPO_ROOT, 'gemini-auto-allow-clicker.user.js');
const USERSCRIPT_SOURCE = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

// 从主脚本中提取周节奏评估与进度条渲染函数并在隔离沙箱中加载
function loadPacingRuntime() {
  const startMarker = '  // 计算周额度连续时间基准与分段节奏进度';
  const endMarker = '  function clearChildren(el) {';
  const startIdx = USERSCRIPT_SOURCE.indexOf(startMarker);
  const endIdx = USERSCRIPT_SOURCE.indexOf(endMarker);
  assert.ok(startIdx > 0 && endIdx > startIdx, '未能在主脚本中定位周节奏相关函数');

  const snippet = USERSCRIPT_SOURCE.slice(startIdx, endIdx);

  const createMockNode = (tag) => {
    const attrs = new Map();
    const children = [];
    return {
      tagName: String(tag).toUpperCase(),
      style: {},
      children,
      childNodes: children,
      attrs,
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
    };
  };

  const sandbox = {
    CONFIG: {
      weeklyCycleMs: 7 * 24 * 60 * 60 * 1000,
      weeklyPaceSafeBandPct: 10.0,
      weeklyPaceUnderThresholdPct: 0.5,
      weeklyPaceBarHeightPx: 5,
    },
    UI_ATTR: 'data-gemini-auto-allow-ui',
    usageState: {},
    document: {
      createElement: createMockNode,
      createTextNode: (text) => ({ nodeType: 3, nodeValue: String(text) }),
    },
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
  };

  vm.createContext(sandbox);
  vm.runInContext(
    `${snippet}\nthis.__exports = { evaluateWeeklyPacing, buildWeeklyPacingBar };`,
    sandbox
  );
  return sandbox.__exports;
}

const { evaluateWeeklyPacing, buildWeeklyPacingBar } = loadPacingRuntime();
const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_NOW = Date.parse('2026-12-18T00:00:00Z');

test('场景 1：剩余 6 天时应消耗 1 天额度（14.29%），未用满判定为欠用浪费风险并渲染斜纹缺口', () => {
  const resetUtc = new Date(BASE_NOW + 6 * DAY_MS).toISOString();
  const pacing = evaluateWeeklyPacing(
    { weeklyUsedPct: 4.8, weeklyResetUtc: resetUtc },
    BASE_NOW
  );

  assert.equal(pacing.available, true);
  assert.equal(pacing.zone, 'under');
  assert.ok(Math.abs(pacing.expectedUsedPct - 100 / 7) < 0.01);
  assert.ok(pacing.deltaPct < -9.0);
  assert.ok(pacing.underGapWidthPct > 9.0);
  assert.equal(pacing.overWidthPct, 0);

  const barEl = buildWeeklyPacingBar(pacing);
  assert.ok(barEl);
  assert.equal(barEl.getAttribute('data-gemini-auto-allow-ui'), 'weekly-pace-bar');
  const trackEl = barEl.children[0];
  const cursorEl = barEl.children[1];
  // 轨道内包含：安全带凹槽 + 已消耗基段 + 欠用斜纹缺口
  assert.equal(trackEl.children.length, 3);
  assert.ok(String(trackEl.children[2].style.backgroundImage).includes('repeating-linear-gradient'));
  assert.ok(String(cursorEl.style.left).includes('14.29%'));
});

test('场景 2：已用完当日基线且未超出安全上限（+10%）判定为安全达标，不显示欠用与超支段', () => {
  const resetUtc = new Date(BASE_NOW + 6 * DAY_MS).toISOString();
  const pacing = evaluateWeeklyPacing(
    { weeklyUsedPct: 18.5, weeklyResetUtc: resetUtc },
    BASE_NOW
  );

  assert.equal(pacing.available, true);
  assert.equal(pacing.zone, 'safe');
  assert.ok(pacing.deltaPct > 4.0 && pacing.deltaPct < 4.5);
  assert.equal(pacing.underGapWidthPct, 0);
  assert.equal(pacing.overWidthPct, 0);

  const barEl = buildWeeklyPacingBar(pacing);
  const trackEl = barEl.children[0];
  // 安全态仅包含：安全带凹槽 + 提亮的已消耗基段
  assert.equal(trackEl.children.length, 2);
  assert.equal(trackEl.children[1].style.background, 'rgba(255, 255, 255, 0.52)');
});

test('场景 3：消耗超出基准 + 安全带上限判定为超支透支，渲染红色斜纹超出段', () => {
  const resetUtc = new Date(BASE_NOW + 4.5 * DAY_MS).toISOString();
  const pacing = evaluateWeeklyPacing(
    { weeklyUsedPct: 60.0, weeklyResetUtc: resetUtc },
    BASE_NOW
  );

  assert.equal(pacing.available, true);
  assert.equal(pacing.zone, 'over');
  assert.ok(pacing.deltaPct > 24.0);
  assert.equal(pacing.underGapWidthPct, 0);
  assert.ok(pacing.overWidthPct > 14.0);

  const barEl = buildWeeklyPacingBar(pacing);
  const trackEl = barEl.children[0];
  assert.equal(trackEl.children.length, 3);
  assert.ok(String(trackEl.children[2].style.backgroundImage).includes('248, 113, 113'));
});

test('场景 4：周余量几乎耗尽（<=1.5%）判定为 depleted，缺失数据时优雅降级不渲染进度条', () => {
  const resetUtc = new Date(BASE_NOW + 2 * DAY_MS).toISOString();
  const depleted = evaluateWeeklyPacing(
    { weeklyUsedPct: 99.2, weeklyResetUtc: resetUtc },
    BASE_NOW
  );
  assert.equal(depleted.available, true);
  assert.equal(depleted.zone, 'depleted');

  const missing = evaluateWeeklyPacing({ weeklyUsedPct: null, weeklyResetUtc: null }, BASE_NOW);
  assert.equal(missing.available, false);
  assert.equal(buildWeeklyPacingBar(missing), null);
});
