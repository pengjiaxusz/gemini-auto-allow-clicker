// 周额度连续时间基准、五小时上限不可跑完（必浪费）区域与分段节奏计算模块

export interface WeeklyPacingAccountData {
  weeklyUsedPct?: number | null;
  weeklyResetUtc?: string | null;
  weeklyRemaining?: number | null;
  fiveHourUsedPct?: number | null;
  fiveHourResetUtc?: string | null;
  fiveHourRemaining?: number | null;
}

export interface WeeklyPacingConfig {
  weeklyCycleMs: number;
  weeklyPaceSafeBandPct: number;
  weeklyPaceUnderThresholdPct: number;
  fiveHourCycleMs?: number;
  fiveHourMaxWeeklySharePct?: number;
}

export type WeeklyPacingZone = 'none' | 'under' | 'safe' | 'over' | 'depleted';

export interface WeeklyPacingResult {
  available: boolean;
  zone: WeeklyPacingZone;
  statusText: string;
  advice: string;
  expectedUsedPct: number | null;
  expectedRemPct: number | null;
  actualUsedPct: number | null;
  actualRemPct: number | null;
  deltaPct: number | null;
  deltaDays: number | null;
  safeBandPct: number;
  idealRemPct: number;
  safeStartPct: number;
  safeWidthPct: number;
  baseFillStartPct: number;
  baseFillWidthPct: number;
  underSurplusStartPct: number;
  underSurplusWidthPct: number;
  overDeficitStartPct: number;
  overDeficitWidthPct: number;
  maxBurnablePct: number;
  unburnableWastePct: number;
  unburnableWasteStartPct: number;
  unburnableWasteWidthPct: number;
}

const DEFAULT_FIVE_HOUR_CYCLE_MS = 5 * 60 * 60 * 1000;
const DEFAULT_FIVE_HOUR_MAX_WEEKLY_SHARE_PCT = 10;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

// 估算单个 5 小时窗口最多可消耗的周额度占比（优先用原始积分反推，缺省回退校准常量）
function estimateFiveHourWeeklySharePct(
  accData: WeeklyPacingAccountData | null | undefined,
  fallbackSharePct: number,
): number {
  const fRem = accData?.fiveHourRemaining;
  const wRem = accData?.weeklyRemaining;
  const fUsed = accData?.fiveHourUsedPct;
  const wUsed = accData?.weeklyUsedPct;
  if (
    typeof fRem === 'number' &&
    typeof wRem === 'number' &&
    typeof fUsed === 'number' &&
    typeof wUsed === 'number' &&
    fRem > 0 &&
    wRem > 0 &&
    fUsed >= 0 &&
    fUsed < 99 &&
    wUsed >= 0 &&
    wUsed < 99
  ) {
    const fiveCap = fRem / (1 - fUsed / 100);
    const weekCap = wRem / (1 - wUsed / 100);
    if (Number.isFinite(fiveCap) && Number.isFinite(weekCap) && weekCap > 0) {
      return clamp((fiveCap / weekCap) * 100, 1, 50);
    }
  }
  return clamp(fallbackSharePct, 1, 50);
}

// 计算周额度连续时间基准、必浪费红区（重置前按 5h 上限也无法跑完的部分）与分段几何
export function evaluateWeeklyPacingCore(
  accData: WeeklyPacingAccountData | null | undefined,
  config: WeeklyPacingConfig,
  now = Date.now(),
): WeeklyPacingResult {
  const usedPct = accData?.weeklyUsedPct;
  const resetUtc = accData?.weeklyResetUtc;
  const emptyResult: WeeklyPacingResult = {
    available: false,
    zone: 'none',
    statusText: '无节奏数据',
    advice: '',
    expectedUsedPct: null,
    expectedRemPct: null,
    actualUsedPct: null,
    actualRemPct: null,
    deltaPct: null,
    deltaDays: null,
    safeBandPct: config.weeklyPaceSafeBandPct,
    idealRemPct: 0,
    safeStartPct: 0,
    safeWidthPct: 0,
    baseFillStartPct: 0,
    baseFillWidthPct: 0,
    underSurplusStartPct: 0,
    underSurplusWidthPct: 0,
    overDeficitStartPct: 0,
    overDeficitWidthPct: 0,
    maxBurnablePct: 100,
    unburnableWastePct: 0,
    unburnableWasteStartPct: 0,
    unburnableWasteWidthPct: 0,
  };

  if (typeof usedPct !== 'number' || Number.isNaN(usedPct) || !resetUtc) {
    return emptyResult;
  }

  const resetMs = new Date(resetUtc).getTime();
  if (Number.isNaN(resetMs)) {
    return emptyResult;
  }

  const remMs = clamp(resetMs - now, 0, config.weeklyCycleMs);
  const remRatio = remMs / config.weeklyCycleMs;
  const expectedRemPct = clamp(remRatio * 100, 0, 100);
  const expectedUsedPct = clamp(100 - expectedRemPct, 0, 100);
  const actualUsedPct = clamp(usedPct, 0, 100);
  const actualRemPct = clamp(100 - actualUsedPct, 0, 100);
  const deltaPct = actualUsedPct - expectedUsedPct;
  const dayPct = 100 / 7;
  const deltaDays = deltaPct / dayPct;
  const safeBandPct = config.weeklyPaceSafeBandPct;

  // 计算重置前在 5 小时限额约束下最多能消耗的周额度上限（超出部分必浪费）
  const fiveHourCycleMs = config.fiveHourCycleMs || DEFAULT_FIVE_HOUR_CYCLE_MS;
  const sharePct = estimateFiveHourWeeklySharePct(
    accData,
    config.fiveHourMaxWeeklySharePct ?? DEFAULT_FIVE_HOUR_MAX_WEEKLY_SHARE_PCT,
  );
  const cur5hUsed = accData?.fiveHourUsedPct;
  const cur5hRemFrac =
    typeof cur5hUsed === 'number' && !Number.isNaN(cur5hUsed)
      ? clamp(1 - cur5hUsed / 100, 0, 1)
      : 1;
  let rem5hMs = 0;
  if (accData?.fiveHourResetUtc) {
    const fResetMs = new Date(accData.fiveHourResetUtc).getTime();
    if (!Number.isNaN(fResetMs)) {
      rem5hMs = clamp(fResetMs - now, 0, fiveHourCycleMs);
    }
  }
  const futureWindows =
    remMs <= rem5hMs ? 0 : Math.ceil((remMs - rem5hMs) / fiveHourCycleMs);
  const maxBurnablePct = clamp((cur5hRemFrac + futureWindows) * sharePct, 0, 100);
  const unburnableWastePct = actualRemPct > maxBurnablePct ? actualRemPct - maxBurnablePct : 0;

  let zone: WeeklyPacingZone = 'safe';
  let statusText = '节奏安全';
  let advice = '';

  if (actualRemPct <= 1.5) {
    zone = 'depleted';
    statusText = '周额耗尽';
    advice = '本周额度几乎归零，等待重置';
  } else if (deltaPct < -config.weeklyPaceUnderThresholdPct) {
    zone = 'under';
    const lagAbs = Math.abs(deltaPct);
    statusText =
      unburnableWastePct >= 1
        ? `必浪费 ${unburnableWastePct.toFixed(0)}%`
        : lagAbs >= 10
        ? '欠用较多·防浪费'
        : '欠用·可优先跑';
    advice =
      unburnableWastePct >= 1
        ? `按 5h 速率上限在周重置前最多可跑 ${maxBurnablePct.toFixed(1)}%，末尾 ${unburnableWastePct.toFixed(1)}% 已无法跑完`
        : `剩余比时间基准多 ${lagAbs.toFixed(1)}%（约 ${(lagAbs / dayPct).toFixed(2)} 天），建议优先分配任务防浪费`;
  } else if (deltaPct <= safeBandPct) {
    zone = 'safe';
    statusText = '节奏安全';
    const headRoom = Math.max(0, safeBandPct - deltaPct);
    advice = `已达消耗基准，距离透支警戒线还有 ${headRoom.toFixed(1)}% 安全缓冲`;
  } else {
    zone = 'over';
    const overAmt = deltaPct - safeBandPct;
    statusText = overAmt >= 10 ? '超支偏快·减速' : '略超安全带';
    advice = `剩余低于安全下限 ${overAmt.toFixed(1)}%，建议减速避免后半周掉并行`;
  }

  // 剩余量进度条分段几何（0% 在左，100% 在右）：
  // [0, baseFillEndPct] 为基础剩余段，[idealRemPct, burnableEndPct] 为欠用可抢救黄条，
  // [burnableEndPct, actualRemPct] 为最右侧尾部必浪费红区，各段严格不重叠
  const idealRemPct = expectedRemPct;
  const safeStartPct = Math.max(0, idealRemPct - safeBandPct);
  const safeWidthPct = Math.max(0, idealRemPct - safeStartPct);
  const unburnableWasteWidthPct = clamp(unburnableWastePct, 0, actualRemPct);
  const burnableEndPct = Math.max(0, actualRemPct - unburnableWasteWidthPct);
  const unburnableWasteStartPct = burnableEndPct;
  const baseFillStartPct = 0;
  const baseFillEndPct =
    zone === 'under' ? Math.min(idealRemPct, burnableEndPct) : burnableEndPct;
  const baseFillWidthPct = Math.max(0, baseFillEndPct - baseFillStartPct);
  const underSurplusStartPct = idealRemPct;
  const underSurplusWidthPct =
    zone === 'under' ? Math.max(0, burnableEndPct - idealRemPct) : 0;
  const overDeficitStartPct = actualRemPct;
  const overDeficitWidthPct =
    zone === 'over' || zone === 'depleted' ? Math.max(0, safeStartPct - actualRemPct) : 0;

  return {
    available: true,
    zone,
    statusText,
    advice,
    expectedUsedPct,
    expectedRemPct,
    actualUsedPct,
    actualRemPct,
    deltaPct,
    deltaDays,
    safeBandPct,
    idealRemPct,
    safeStartPct,
    safeWidthPct,
    baseFillStartPct,
    baseFillWidthPct,
    underSurplusStartPct,
    underSurplusWidthPct,
    overDeficitStartPct,
    overDeficitWidthPct,
    maxBurnablePct,
    unburnableWastePct,
    unburnableWasteStartPct,
    unburnableWasteWidthPct,
  };
}
