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

  it('临近周重置且按 5h 限额无法跑完剩余周额度时，在最前端计算必浪费红区', () => {
    // 距周重置仅剩 10 小时（最多 2 个 5h 窗口，按 10%/窗 + 当前窗口满额 => 实际剩余 10h 含当前窗共 20%）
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
    // 最前端 [0, 55%] 为必浪费红区，剩余可跑欠用区应紧接其后 [55%, 65%]
    expect(res.underSurplusStartPct).toBeCloseTo(55, 1);
    expect(res.underSurplusWidthPct).toBeCloseTo(10, 1);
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
  });

  it('Preact WeeklyPacingBar 正确渲染最前端红色必浪费段与更清晰的安全超跑标线', () => {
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
    const wasteEl = el?.querySelector('[data-pace-part="unburnable-waste"]') as HTMLElement | null;
    expect(wasteEl).not.toBeNull();
    expect(wasteEl?.style.left).toBe('0%');
    expect(Number.parseFloat(wasteEl?.style.width || '0')).toBeCloseTo(55, 0);

    const safeMarker = el?.querySelector('[data-pace-part="safe-limit-marker"]') as HTMLElement | null;
    expect(safeMarker).not.toBeNull();
    expect(safeMarker?.style.background).toContain('186, 230, 253');
  });
});
