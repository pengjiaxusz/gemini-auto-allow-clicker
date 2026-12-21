// 周额度连续时间基准与单色纹理节奏条单元测试（剩余量坐标系）
// 验证左 0% 耗尽 -> 右 100% 满额下的欠用多余剩余、安全达标带、超支透支缺口与无数据降级逻辑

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

// 从主脚本中提取周节奏评估与进度条渲染函数并在隔离沙箱中加载
function loadPacingRuntime() {
  const startMarker = 'function evaluateWeeklyPacing(';
  const endMarker = 'function clearChildren(el) {';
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

test('场景 1：剩余 6 天时基准剩余为 85.71%，当前剩余 95.2% 判定为欠用浪费并在基准右侧渲染琥珀斜纹', () => {
  const resetUtc = new Date(BASE_NOW + 6 * DAY_MS).toISOString();
  const pacing = evaluateWeeklyPacing(
    { weeklyUsedPct: 4.8, weeklyResetUtc: resetUtc },
    BASE_NOW
  );

  assert.equal(pacing.available, true);
  assert.equal(pacing.zone, 'under');
  assert.ok(Math.abs(pacing.expectedRemPct - (6 / 7) * 100) < 0.01);
  assert.ok(Math.abs(pacing.actualRemPct - 95.2) < 0.01);
  // 基准段 + 欠用多余段 = 实际剩余量
  assert.ok(Math.abs(pacing.baseFillWidthPct + pacing.underSurplusWidthPct - 95.2) < 0.05);
  assert.equal(pacing.overDeficitWidthPct, 0);

  const barEl = buildWeeklyPacingBar(pacing);
  assert.ok(barEl);
  assert.equal(barEl.getAttribute('data-gemini-auto-allow-ui'), 'weekly-pace-bar');
  const trackEl = barEl.children[0];
  const cursorEl = barEl.children[1];
  // 轨道内包含：安全带凹槽 + 基准剩余基段 + 欠用多余斜纹段
  assert.equal(trackEl.children.length, 3);
  assert.ok(String(trackEl.children[2].style.left).startsWith('85.71%'));
  assert.ok(String(trackEl.children[2].style.backgroundImage).includes('repeating-linear-gradient'));
  assert.ok(String(cursorEl.style.left).includes('85.71%'));
});

test('场景 2：剩余 6 天且当前剩余 81.5% 落入安全余量带 [75.7%, 85.7%]，条长等于剩余量且略提亮', () => {
  const resetUtc = new Date(BASE_NOW + 6 * DAY_MS).toISOString();
  const pacing = evaluateWeeklyPacing(
    { weeklyUsedPct: 18.5, weeklyResetUtc: resetUtc },
    BASE_NOW
  );

  assert.equal(pacing.available, true);
  assert.equal(pacing.zone, 'safe');
  assert.ok(Math.abs(pacing.baseFillWidthPct - 81.5) < 0.01);
  assert.equal(pacing.underSurplusWidthPct, 0);
  assert.equal(pacing.overDeficitWidthPct, 0);

  const barEl = buildWeeklyPacingBar(pacing);
  const trackEl = barEl.children[0];
  assert.equal(trackEl.children.length, 2);
  assert.equal(trackEl.children[1].style.width, '81.50%');
  assert.equal(trackEl.children[1].style.background, 'rgba(255, 255, 255, 0.52)');
});

test('场景 3：剩余 4.5 天（基准 64.3%，安全下限 54.3%）但仅剩 40.0%，在 40%~54.3% 渲染红色斜纹透支缺口', () => {
  const resetUtc = new Date(BASE_NOW + 4.5 * DAY_MS).toISOString();
  const pacing = evaluateWeeklyPacing(
    { weeklyUsedPct: 60.0, weeklyResetUtc: resetUtc },
    BASE_NOW
  );

  assert.equal(pacing.available, true);
  assert.equal(pacing.zone, 'over');
  assert.ok(Math.abs(pacing.baseFillWidthPct - 40.0) < 0.01);
  assert.ok(Math.abs(pacing.overDeficitStartPct - 40.0) < 0.01);
  assert.ok(pacing.overDeficitWidthPct > 14.0);
  assert.equal(pacing.underSurplusWidthPct, 0);

  const barEl = buildWeeklyPacingBar(pacing);
  const trackEl = barEl.children[0];
  assert.equal(trackEl.children.length, 3);
  assert.equal(trackEl.children[2].style.left, '40.00%');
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
  assert.ok(depleted.overDeficitWidthPct > 15.0);

  const missing = evaluateWeeklyPacing({ weeklyUsedPct: null, weeklyResetUtc: null }, BASE_NOW);
  assert.equal(missing.available, false);
  assert.equal(buildWeeklyPacingBar(missing), null);
});
