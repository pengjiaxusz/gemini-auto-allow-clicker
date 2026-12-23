import { describe, expect, it } from 'vitest';
import { evaluateWeeklyPacingCore } from '../src/core/pacing';
import { mountWeeklyPacingBarElement } from '../src/ui/components/WeeklyPacingBar';

const BASE_CONFIG = {
  weeklyCycleMs: 7 * 24 * 60 * 60 * 1000,
  weeklyPaceSafeBandPct: 10.0,
  weeklyPaceUnderThresholdPct: 0.5,
  fiveHourCycleMs: 5 * 60 * 60 * 1000,
  fiveHourMaxWeeklySharePct: 10,
};

const NOW = Date.parse('2026-12-21T00:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe('周额度节奏与重置前必浪费（不可跑完）红区计算', () => {
  it('时间充裕且欠用时仅渲染欠用琥珀斜纹，不出现必浪费红区', () => {
    const res = evaluateWeeklyPacingCore(
      {
        weeklyUsedPct: 4.8,
        weeklyResetUtc: new Date(NOW + 6 * DAY_MS).toISOString(),
      },
      BASE_CONFIG,
      NOW,
    );

    expect(res.available).toBe(true);
    expect(res.zone).toBe('under');
    expect(res.unburnableWastePct).toBe(0);
    expect(res.underSurplusWidthPct).toBeGreaterThan(8);
  });

  it('临近周重置且按 5h 限额无法跑完剩余周额度时，在剩余条最右侧尾部计算必浪费红区', () => {
    // 距周重置仅剩 10 小时（idealRemPct = 10 / 168 * 100 ≈ 5.95%）
    // 当前 5h 已用 100% 且 5h 后重置，后续仅剩 1 个 5h 窗口 => 最多可跑 10%
    const res = evaluateWeeklyPacingCore(
      {
        weeklyUsedPct: 35, // 剩余 65%
        weeklyResetUtc: new Date(NOW + 10 * HOUR_MS).toISOString(),
        fiveHourUsedPct: 100, // 当前 5h 窗口已耗尽
        fiveHourResetUtc: new Date(NOW + 5 * HOUR_MS).toISOString(),
      },
      BASE_CONFIG,
      NOW,
    );

    expect(res.available).toBe(true);
    expect(res.zone).toBe('under');
    expect(res.maxBurnablePct).toBeCloseTo(10, 1);
    expect(res.unburnableWastePct).toBeCloseTo(55, 1);
    expect(res.statusText).toContain('必浪费');
    // 剩余条 65% = baseFill [0, 5.95%] + underSurplus [5.95%, 10%] + unburnableWaste [10%, 65%]
    expect(res.baseFillStartPct).toBe(0);
    expect(res.baseFillWidthPct).toBeCloseTo(res.idealRemPct, 2);
    expect(res.underSurplusStartPct).toBeCloseTo(res.idealRemPct, 2);
    expect(res.underSurplusWidthPct).toBeCloseTo(10 - res.idealRemPct, 2);
    expect(res.unburnableWasteStartPct).toBeCloseTo(10, 1);
    expect(res.unburnableWasteWidthPct).toBeCloseTo(55, 1);
    // 各段严格不重叠且无缝覆盖 [0, actualRemPct]
    expect(res.baseFillStartPct + res.baseFillWidthPct).toBeCloseTo(res.underSurplusStartPct, 5);
    expect(res.underSurplusStartPct + res.underSurplusWidthPct).toBeCloseTo(
      res.unburnableWasteStartPct,
      5,
    );
    expect(res.unburnableWasteStartPct + res.unburnableWasteWidthPct).toBeCloseTo(
      res.actualRemPct || 0,
      5,
    );
  });

  it('极大必浪费导致 burnableEnd 小于 idealRemPct 时，基础段截断、无黄条且红区占满尾部', () => {
    // 距周重置剩 4 小时（idealRemPct = 4 / 168 * 100 ≈ 2.38%）
    // 当前 5h 已用 100% 且 4h 后重置，剩余可跑上限为 0% => 全部 80% 剩余均必浪费
    const res = evaluateWeeklyPacingCore(
      {
        weeklyUsedPct: 20, // 剩余 80%
        weeklyResetUtc: new Date(NOW + 4 * HOUR_MS).toISOString(),
        fiveHourUsedPct: 100,
        fiveHourResetUtc: new Date(NOW + 4 * HOUR_MS).toISOString(),
      },
      BASE_CONFIG,
      NOW,
    );

    expect(res.zone).toBe('under');
    expect(res.maxBurnablePct).toBe(0);
    expect(res.unburnableWastePct).toBeCloseTo(80, 1);
    expect(res.baseFillStartPct).toBe(0);
    expect(res.baseFillWidthPct).toBe(0);
    expect(res.underSurplusWidthPct).toBe(0);
    expect(res.unburnableWasteStartPct).toBe(0);
    expect(res.unburnableWasteWidthPct).toBeCloseTo(80, 1);
  });

  it('可跑上限介于 0 与 idealRemPct 之间时，baseFill 截断至 burnableEnd 且不与红区重叠', () => {
    // 距周重置剩 5 小时（idealRemPct = 5 / 168 * 100 ≈ 2.98%），当前 5h 剩 20% => maxBurnablePct = 2%
    const res = evaluateWeeklyPacingCore(
      {
        weeklyUsedPct: 20, // 剩余 80%
        weeklyResetUtc: new Date(NOW + 5 * HOUR_MS).toISOString(),
        fiveHourUsedPct: 80,
        fiveHourResetUtc: new Date(NOW + 5 * HOUR_MS).toISOString(),
      },
      BASE_CONFIG,
      NOW,
    );

    expect(res.zone).toBe('under');
    expect(res.maxBurnablePct).toBeCloseTo(2, 1);
    expect(res.baseFillStartPct).toBe(0);
    expect(res.baseFillWidthPct).toBeCloseTo(2, 1);
    expect(res.underSurplusWidthPct).toBe(0);
    expect(res.unburnableWasteStartPct).toBeCloseTo(2, 1);
    expect(res.unburnableWasteWidthPct).toBeCloseTo(78, 1);
  });

  it('安全带内与超支区几何分段准确且无必浪费红区', () => {
    const safeRes = evaluateWeeklyPacingCore(
      {
        weeklyUsedPct: 18.5, // 剩余 81.5%，基准 85.7%
        weeklyResetUtc: new Date(NOW + 6 * DAY_MS).toISOString(),
      },
      BASE_CONFIG,
      NOW,
    );
    expect(safeRes.zone).toBe('safe');
    expect(safeRes.unburnableWastePct).toBe(0);
    expect(safeRes.unburnableWasteWidthPct).toBe(0);

    const overRes = evaluateWeeklyPacingCore(
      {
        weeklyUsedPct: 60, // 剩余 40%，基准 64.3%，安全下限 54.3%
        weeklyResetUtc: new Date(NOW + 4.5 * DAY_MS).toISOString(),
      },
      BASE_CONFIG,
      NOW,
    );
    expect(overRes.zone).toBe('over');
    expect(overRes.overDeficitWidthPct).toBeGreaterThan(13);
    expect(overRes.unburnableWasteWidthPct).toBe(0);
  });

  it('Preact WeeklyPacingBar 正确渲染尾部红色必浪费段、基础段、黄条与安全超跑标线', () => {
    const pacing = evaluateWeeklyPacingCore(
      {
        weeklyUsedPct: 35,
        weeklyResetUtc: new Date(NOW + 10 * HOUR_MS).toISOString(),
        fiveHourUsedPct: 100,
        fiveHourResetUtc: new Date(NOW + 5 * HOUR_MS).toISOString(),
      },
      BASE_CONFIG,
      NOW,
    );

    const el = mountWeeklyPacingBarElement(pacing, 5, 'data-gemini-auto-allow-ui');
    expect(el).not.toBeNull();

    const baseEl = el?.querySelector('[data-pace-part="base-fill"]') as HTMLElement | null;
    expect(baseEl).not.toBeNull();
    expect(baseEl?.style.left).toBe('0.00%');
    expect(Number.parseFloat(baseEl?.style.width || '0')).toBeCloseTo(pacing.idealRemPct, 1);

    const surplusEl = el?.querySelector('[data-pace-part="under-surplus"]') as HTMLElement | null;
    expect(surplusEl).not.toBeNull();
    expect(Number.parseFloat(surplusEl?.style.left || '0')).toBeCloseTo(pacing.idealRemPct, 1);
    expect(Number.parseFloat(surplusEl?.style.width || '0')).toBeCloseTo(
      10 - pacing.idealRemPct,
      1,
    );

    const wasteEl = el?.querySelector('[data-pace-part="unburnable-waste"]') as HTMLElement | null;
    expect(wasteEl).not.toBeNull();
    expect(Number.parseFloat(wasteEl?.style.left || '0')).toBeCloseTo(10, 0);
    expect(Number.parseFloat(wasteEl?.style.width || '0')).toBeCloseTo(55, 0);

    const safeMarker = el?.querySelector('[data-pace-part="safe-limit-marker"]') as HTMLElement | null;
    expect(safeMarker).not.toBeNull();
    expect(safeMarker?.style.background).toContain('186, 230, 253');
  });
});
