import { describe, expect, it } from 'vitest';
import {
  computeWeeklyUrgencyBoost,
  getDefaultSortOrderForMode,
  normalizeSortOrder,
  toggleSortOrder,
} from '../src/core/smartSort';

const BASE_NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const PACING_CONFIG = {
  weeklyCycleMs: 7 * 24 * 60 * 60 * 1000,
  weeklyPaceSafeBandPct: 10.0,
  weeklyPaceUnderThresholdPct: 3.0,
  fiveHourCycleMs: 5 * 60 * 60 * 1000,
  fiveHourMaxWeeklySharePct: 10,
};

function makeResetUtc(hoursFromNow: number): string {
  return new Date(BASE_NOW + hoursFromNow * 3600 * 1000).toISOString();
}

describe('智能排序周额度临期重置与防浪费提权（smartSort）', () => {
  it('临期 1d1h 且周余量盈余的账号获得高提权并允许从拥挤/备用档抬升至 Tier 2', () => {
    const expiring1d = computeWeeklyUrgencyBoost(
      {
        weeklyUsedPct: 71.2, // 剩 28.8%
        weeklyResetUtc: makeResetUtc(25), // 1d1h
        fiveHourUsedPct: 16, // 剩 84%
        fiveHourResetUtc: makeResetUtc(3.13),
      },
      {
        now: BASE_NOW,
        runMin: 100.8,
        projectedRunMin: 40.3,
        healthyRunMin: 45,
        pacingConfig: PACING_CONFIG,
      },
    );

    const farAway5d = computeWeeklyUrgencyBoost(
      {
        weeklyUsedPct: 10.5, // 剩 89.5%
        weeklyResetUtc: makeResetUtc(5 * 24 + 5), // 5d5h
        fiveHourUsedPct: 0,
        fiveHourResetUtc: makeResetUtc(2.9),
      },
      {
        now: BASE_NOW,
        runMin: 120,
        projectedRunMin: 120,
        healthyRunMin: 45,
        pacingConfig: PACING_CONFIG,
      },
    );

    expect(expiring1d.scoreBonus).toBeGreaterThanOrEqual(200);
    expect(expiring1d.liftToTier2).toBe(true);
    expect(expiring1d.promoteToTier1).toBe(false);
    expect(expiring1d.tagSuffix).toBe('周额临期防浪费');

    expect(farAway5d.scoreBonus).toBe(0);
    expect(farAway5d.liftToTier2).toBe(false);
  });

  it('临期 1d5h 账号的周额加分显著高于 2d11h 账号', () => {
    const exp1d5h = computeWeeklyUrgencyBoost(
      {
        weeklyUsedPct: 74.6, // 剩 25.4%
        weeklyResetUtc: makeResetUtc(29),
        fiveHourUsedPct: 22,
        fiveHourResetUtc: makeResetUtc(4),
      },
      {
        now: BASE_NOW,
        runMin: 93.6,
        projectedRunMin: 37.4,
        healthyRunMin: 45,
        pacingConfig: PACING_CONFIG,
      },
    );

    const exp2d11h = computeWeeklyUrgencyBoost(
      {
        weeklyUsedPct: 52.5, // 剩 47.5%
        weeklyResetUtc: makeResetUtc(59),
        fiveHourUsedPct: 37,
        fiveHourResetUtc: makeResetUtc(1.93),
      },
      {
        now: BASE_NOW,
        runMin: 75.6,
        projectedRunMin: 43.2,
        healthyRunMin: 45,
        pacingConfig: PACING_CONFIG,
      },
    );

    expect(exp1d5h.scoreBonus).toBeGreaterThan(exp2d11h.scoreBonus + 80);
    expect(exp1d5h.liftToTier2).toBe(true);
    expect(exp2d11h.liftToTier2).toBe(false);
  });

  it('已落入 5h 上限必浪费红区且并发续航健康时直提 Tier 1 抢救', () => {
    // 剩 8 小时（最多约 2 个 5h 窗口，maxBurnable ≈ 20%），却还有 35% 周余量 -> 必浪费 ~15%
    const redZone = computeWeeklyUrgencyBoost(
      {
        weeklyUsedPct: 65,
        weeklyResetUtc: makeResetUtc(8),
        fiveHourUsedPct: 10,
        fiveHourResetUtc: makeResetUtc(3),
      },
      {
        now: BASE_NOW,
        runMin: 108,
        projectedRunMin: 108,
        healthyRunMin: 45,
        pacingConfig: PACING_CONFIG,
      },
    );

    expect(redZone.unburnableWastePct).toBeGreaterThanOrEqual(1);
    expect(redZone.promoteToTier1).toBe(true);
    expect(redZone.scoreBonus).toBeGreaterThanOrEqual(300);
    expect(redZone.tagSuffix).toBe('周额必浪费抢救');
  });

  it('周余量低于 5% 或缺少周重置时间时不触发任何周额提权', () => {
    const lowWeek = computeWeeklyUrgencyBoost(
      {
        weeklyUsedPct: 96, // 剩 4%
        weeklyResetUtc: makeResetUtc(12),
        fiveHourUsedPct: 10,
        fiveHourResetUtc: makeResetUtc(2),
      },
      {
        now: BASE_NOW,
        runMin: 108,
        projectedRunMin: 108,
        healthyRunMin: 45,
        pacingConfig: PACING_CONFIG,
      },
    );

    const noWeekReset = computeWeeklyUrgencyBoost(
      {
        weeklyUsedPct: 30,
        weeklyResetUtc: null,
        fiveHourUsedPct: 10,
        fiveHourResetUtc: makeResetUtc(2),
      },
      {
        now: BASE_NOW,
        runMin: 108,
        projectedRunMin: 108,
        healthyRunMin: 45,
        pacingConfig: PACING_CONFIG,
      },
    );

    expect(lowWeek.scoreBonus).toBe(0);
    expect(lowWeek.liftToTier2).toBe(false);
    expect(lowWeek.promoteToTier1).toBe(false);

    expect(noWeekReset.scoreBonus).toBe(0);
    expect(noWeekReset.liftToTier2).toBe(false);
    expect(noWeekReset.promoteToTier1).toBe(false);
  });
});

describe('排序方向默认规则与翻转辅助（smartSort）', () => {
  it('按排序模式返回自然默认方向并支持合法值归一化与翻转', () => {
    expect(getDefaultSortOrderForMode('index')).toBe('asc');
    expect(getDefaultSortOrderForMode('smart')).toBe('desc');
    expect(getDefaultSortOrderForMode('five_hour')).toBe('desc');
    expect(getDefaultSortOrderForMode('weekly')).toBe('desc');

    expect(normalizeSortOrder('asc', 'smart')).toBe('asc');
    expect(normalizeSortOrder('desc', 'index')).toBe('desc');
    expect(normalizeSortOrder('invalid', 'index')).toBe('asc');
    expect(normalizeSortOrder(null, 'weekly')).toBe('desc');

    expect(toggleSortOrder('asc')).toBe('desc');
    expect(toggleSortOrder('desc')).toBe('asc');
  });
});
