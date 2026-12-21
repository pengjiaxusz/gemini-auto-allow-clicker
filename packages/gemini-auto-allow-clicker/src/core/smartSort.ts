import {
  evaluateWeeklyPacingCore,
  type WeeklyPacingAccountData,
  type WeeklyPacingConfig,
  type WeeklyPacingResult,
} from './pacing';

// 账号智能排序周额度临期重置与防浪费提权计算模块（含排序方向归一化辅助函数）

export type SortDirection = 'asc' | 'desc';

export function getDefaultSortOrderForMode(mode: string): SortDirection {
  return mode === 'index' ? 'asc' : 'desc';
}

export function normalizeSortOrder(raw: unknown, mode: string): SortDirection {
  if (raw === 'asc' || raw === 'desc') return raw;
  return getDefaultSortOrderForMode(mode);
}

export function toggleSortOrder(order: SortDirection): SortDirection {
  return order === 'asc' ? 'desc' : 'asc';
}

export interface WeeklyUrgencyBoostResult {
  scoreBonus: number;
  promoteToTier1: boolean;
  liftToTier2: boolean;
  weeklyRemHours: number | null;
  surplusPct: number;
  unburnableWastePct: number;
  tagSuffix: string;
  detailNote: string;
  pacing: WeeklyPacingResult;
}

export interface WeeklyUrgencyOptions {
  now?: number;
  runMin: number;
  projectedRunMin: number;
  healthyRunMin: number;
  pacingConfig: WeeklyPacingConfig;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function formatCompactHours(hours: number): string {
  const safeHours = Math.max(0, Math.round(hours));
  const days = Math.floor(safeHours / 24);
  const remH = safeHours % 24;
  if (days > 0) {
    return remH > 0 ? `${days}d${remH}h` : `${days}d`;
  }
  return `${remH}h`;
}

export function computeWeeklyUrgencyBoost(
  accData: WeeklyPacingAccountData | null | undefined,
  options: WeeklyUrgencyOptions,
): WeeklyUrgencyBoostResult {
  const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
  const pacing = evaluateWeeklyPacingCore(accData, options.pacingConfig, now);

  const empty: WeeklyUrgencyBoostResult = {
    scoreBonus: 0,
    promoteToTier1: false,
    liftToTier2: false,
    weeklyRemHours: null,
    surplusPct: 0,
    unburnableWastePct: pacing.unburnableWastePct,
    tagSuffix: '',
    detailNote: '',
    pacing,
  };

  if (!pacing.available || pacing.actualRemPct === null || pacing.expectedRemPct === null) {
    return empty;
  }

  // 周余量低于 5% 时由护栏降权沉底，不触发防浪费提权
  if (pacing.actualRemPct < 5) {
    return empty;
  }

  const resetMs = accData?.weeklyResetUtc ? new Date(accData.weeklyResetUtc).getTime() : NaN;
  if (Number.isNaN(resetMs)) {
    return empty;
  }

  const weeklyRemHours = clamp((resetMs - now) / 3600000, 0, options.pacingConfig.weeklyCycleMs / 3600000);
  const surplusPct = Math.max(0, pacing.actualRemPct - pacing.expectedRemPct);
  const burnPressure =
    pacing.maxBurnablePct > 0 ? clamp(pacing.actualRemPct / pacing.maxBurnablePct, 0, 1.5) : 0;
  const unburnableWastePct = Math.max(0, pacing.unburnableWastePct);

  // 距周重置 ≤ 72h（3 天）起平滑抬升时间紧迫度，≤ 48h（2 天）与 ≤ 24h（1 天）陡峭递增
  let timeUrgency = 0;
  if (weeklyRemHours < 72) {
    if (weeklyRemHours >= 48) {
      timeUrgency = ((72 - weeklyRemHours) / 24) * 0.35;
    } else if (weeklyRemHours >= 24) {
      timeUrgency = 0.35 + ((48 - weeklyRemHours) / 24) * 0.45;
    } else {
      timeUrgency = 0.8 + ((24 - weeklyRemHours) / 24) * 0.2;
    }
  }

  // 结合相对时间基准的盈余比例、剩余 5h 窗口消耗压力及必浪费红区综合评估防浪费系数
  const surplusFactor = clamp(surplusPct / 15, 0, 1);
  const burnPressureFactor = clamp((burnPressure - 0.25) / 0.65, 0, 1);
  const unburnableFactor = unburnableWastePct >= 1 ? 1 : 0;
  const wasteFactor = Math.max(surplusFactor, burnPressureFactor, unburnableFactor);

  let scoreBonus = Math.round(timeUrgency * (0.35 + 0.65 * wasteFactor) * 320);
  if (unburnableWastePct >= 1) {
    scoreBonus = Math.min(380, scoreBonus + 80);
  }

  // 已进入 5h 上限必浪费红区且并发续航健康时直接提至 Tier 1 抢救；
  // 临期高紧迫度（scoreBonus >= 120）且裸 5h 余量仍充足时避免被沉到拥挤/备用低档位
  const promoteToTier1 =
    unburnableWastePct >= 1 && options.projectedRunMin >= options.healthyRunMin;
  const liftToTier2 =
    !promoteToTier1 && scoreBonus >= 120 && options.runMin >= options.healthyRunMin;

  let tagSuffix = '';
  let detailNote = '';
  if (promoteToTier1) {
    tagSuffix = '周额必浪费抢救';
    detailNote = `周额剩 ${pacing.actualRemPct.toFixed(1)}%（${formatCompactHours(weeklyRemHours)} 后重置，必浪费 ${unburnableWastePct.toFixed(0)}%，提权 +${scoreBonus}）`;
  } else if (scoreBonus >= 120) {
    tagSuffix = '周额临期防浪费';
    detailNote = `周额剩 ${pacing.actualRemPct.toFixed(1)}%（${formatCompactHours(weeklyRemHours)} 后重置，防浪费提权 +${scoreBonus}）`;
  } else if (scoreBonus >= 40) {
    detailNote = `周额剩 ${pacing.actualRemPct.toFixed(1)}%（${formatCompactHours(weeklyRemHours)} 后重置，临期加分 +${scoreBonus}）`;
  }

  return {
    scoreBonus,
    promoteToTier1,
    liftToTier2,
    weeklyRemHours,
    surplusPct,
    unburnableWastePct,
    tagSuffix,
    detailNote,
    pacing,
  };
}
