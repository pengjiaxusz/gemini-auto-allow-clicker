import { render } from 'preact';
import type { WeeklyPacingResult } from '../../core/pacing';

// Preact 周额度分段节奏进度条组件：支持尾部必浪费红区、调亮安全超跑线、欠用斜纹与超支缺口

export interface WeeklyPacingBarProps {
  pacing: WeeklyPacingResult;
  barHeightPx: number;
  uiAttr: string;
}

export function WeeklyPacingBar({ pacing, barHeightPx, uiAttr }: WeeklyPacingBarProps) {
  const paceSummary =
    pacing.unburnableWastePct >= 1
      ? `重置前必浪费 ${pacing.unburnableWastePct.toFixed(1)}%`
      : pacing.zone === 'under'
      ? `多剩 ${Math.abs(pacing.deltaPct || 0).toFixed(1)}%`
      : pacing.zone === 'over'
      ? `超支 ${Math.abs(pacing.deltaPct || 0).toFixed(1)}%`
      : '达标';
  const titleText = `周节奏：${pacing.statusText}｜当前剩余 ${(pacing.actualRemPct || 0).toFixed(1)}% / 基准剩余 ${(pacing.expectedRemPct || 0).toFixed(1)}%（${paceSummary}）`;
  const rootAttrs: Record<string, string> = {
    [uiAttr]: 'weekly-pace-bar',
    title: titleText,
  };

  return (
    <div
      {...rootAttrs}
      style={{
        position: 'relative',
        width: '100%',
        padding: '2px 0',
        marginTop: '1px',
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: `${barHeightPx}px`,
          borderRadius: '999px',
          background: 'rgba(255, 255, 255, 0.065)',
          overflow: 'hidden',
        }}
      >
        {/* 安全超跑带底槽（位于时间基准线左侧：[基准-安全带, 基准]） */}
        <div
          data-pace-part="safe-band"
          style={{
            position: 'absolute',
            top: '0',
            bottom: '0',
            left: `${pacing.safeStartPct.toFixed(2)}%`,
            width: `${pacing.safeWidthPct.toFixed(2)}%`,
            background: 'rgba(255, 255, 255, 0.11)',
            borderLeft: '1px solid rgba(186, 230, 253, 0.48)',
            boxSizing: 'border-box',
          }}
        />

        {/* 尾部必浪费红区：按 5h 限额在周重置前绝对跑不完的剩余额度（位于剩余条最右端） */}
        {pacing.unburnableWasteWidthPct > 0.3 ? (
          <div
            data-pace-part="unburnable-waste"
            style={{
              position: 'absolute',
              top: '0',
              bottom: '0',
              left: `${pacing.unburnableWasteStartPct.toFixed(2)}%`,
              width: `${pacing.unburnableWasteWidthPct.toFixed(2)}%`,
              background: 'linear-gradient(90deg, rgba(220, 38, 38, 0.92), rgba(239, 68, 68, 0.84))',
            }}
          />
        ) : null}

        {/* 可正常消耗的基础剩余段 */}
        {pacing.baseFillWidthPct > 0.1 ? (
          <div
            data-pace-part="base-fill"
            style={{
              position: 'absolute',
              top: '0',
              bottom: '0',
              left: `${pacing.baseFillStartPct.toFixed(2)}%`,
              width: `${pacing.baseFillWidthPct.toFixed(2)}%`,
              background:
                pacing.zone === 'safe'
                  ? 'rgba(255, 255, 255, 0.52)'
                  : 'rgba(255, 255, 255, 0.34)',
            }}
          />
        ) : null}

        {/* 欠用多余剩余段（仍可在重置前跑完的浅琥珀斜纹） */}
        {pacing.underSurplusWidthPct > 0.3 ? (
          <div
            data-pace-part="under-surplus"
            style={{
              position: 'absolute',
              top: '0',
              bottom: '0',
              left: `${pacing.underSurplusStartPct.toFixed(2)}%`,
              width: `${pacing.underSurplusWidthPct.toFixed(2)}%`,
              backgroundImage:
                'repeating-linear-gradient(-45deg, rgba(250, 204, 21, 0.36), rgba(250, 204, 21, 0.36) 2.5px, transparent 2.5px, transparent 5px)',
              borderTop: '1px solid rgba(250, 204, 21, 0.28)',
              borderBottom: '1px solid rgba(250, 204, 21, 0.28)',
              boxSizing: 'border-box',
            }}
          />
        ) : null}

        {/* 超支透支缺口（低于安全带下限时的珊瑚红斜纹） */}
        {pacing.overDeficitWidthPct > 0.3 ? (
          <div
            data-pace-part="over-deficit"
            style={{
              position: 'absolute',
              top: '0',
              bottom: '0',
              left: `${pacing.overDeficitStartPct.toFixed(2)}%`,
              width: `${pacing.overDeficitWidthPct.toFixed(2)}%`,
              backgroundImage:
                'repeating-linear-gradient(45deg, rgba(248, 113, 113, 0.78), rgba(248, 113, 113, 0.78) 3px, rgba(248, 113, 113, 0.42) 3px, rgba(248, 113, 113, 0.42) 6px)',
            }}
          />
        ) : null}
      </div>

      {/* 允许超跑下限标线（比时间基准线略柔和，但一眼可辨） */}
      {pacing.safeWidthPct > 0.3 ? (
        <div
          data-pace-part="safe-limit-marker"
          style={{
            position: 'absolute',
            top: '1px',
            left: `calc(${pacing.safeStartPct.toFixed(2)}% - 0.75px)`,
            width: '1.5px',
            height: `${barHeightPx + 2}px`,
            background: 'rgba(186, 230, 253, 0.68)',
            borderRadius: '1px',
            pointerEvents: 'none',
          }}
        />
      ) : null}

      {/* 实时时间基准游标（剩余量视角：随时间从右向左移动） */}
      <div
        data-pace-part="ideal-cursor"
        style={{
          position: 'absolute',
          top: '0',
          left: `calc(${pacing.idealRemPct.toFixed(2)}% - 0.75px)`,
          width: '1.5px',
          height: `${barHeightPx + 4}px`,
          background: 'rgba(255, 255, 255, 0.92)',
          borderRadius: '1px',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
}

// 供运行时在普通 DOM 节点中直接渲染 Preact 进度条组件
export function mountWeeklyPacingBarElement(
  pacing: WeeklyPacingResult,
  barHeightPx: number,
  uiAttr: string,
): HTMLDivElement | null {
  if (!pacing || !pacing.available) return null;
  const wrapper = document.createElement('div');
  wrapper.style.width = '100%';
  render(<WeeklyPacingBar pacing={pacing} barHeightPx={barHeightPx} uiAttr={uiAttr} />, wrapper);
  return (wrapper.firstElementChild as HTMLDivElement) || wrapper;
}
