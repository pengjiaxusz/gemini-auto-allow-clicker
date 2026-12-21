import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCrossTabSyncCoalescer,
  extractRegistrySavedAtFast,
} from '../src/core/crossTabSync';

describe('跨标签页与跨源同步合并器（crossTabSync）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('将窗口内的多路同版本通知合并为一次刷新，并去重相同或更旧的 savedAt', () => {
    const onFlush = vi.fn();
    const coalescer = createCrossTabSyncCoalescer({ debounceMs: 80, onFlush });

    expect(coalescer.notify({ source: 'broadcast', savedAt: 1000 })).toBe(true);
    expect(coalescer.notify({ source: 'storage', savedAt: 1000 })).toBe(false);
    expect(coalescer.notify({ source: 'gm', savedAt: 1000 })).toBe(false);
    expect(coalescer.notify({ source: 'gm', savedAt: 900 })).toBe(false);

    expect(onFlush).not.toHaveBeenCalled();

    vi.advanceTimersByTime(80);
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush).toHaveBeenCalledWith({
      savedAt: 1000,
      force: false,
      sources: ['broadcast'],
    });
    expect(coalescer.getLastAppliedSavedAt()).toBe(1000);

    // 已经处理过的旧/同 savedAt 非强制信号直接跳过
    expect(coalescer.notify({ source: 'storage', savedAt: 1000 })).toBe(false);
    expect(coalescer.notify({ source: 'poll', savedAt: 950 })).toBe(false);
    vi.advanceTimersByTime(100);
    expect(onFlush).toHaveBeenCalledTimes(1);
  });

  it('合并窗口内收到更新的 savedAt 时保留最大值并只触发一次刷新', () => {
    const onFlush = vi.fn();
    const coalescer = createCrossTabSyncCoalescer({ debounceMs: 80, onFlush });

    expect(coalescer.notify({ source: 'broadcast', savedAt: 1000 })).toBe(true);
    vi.advanceTimersByTime(30);
    expect(coalescer.notify({ source: 'gm', savedAt: 1200 })).toBe(true);
    vi.advanceTimersByTime(50);

    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush).toHaveBeenCalledWith({
      savedAt: 1200,
      force: false,
      sources: ['broadcast', 'gm'],
    });
    expect(coalescer.getLastAppliedSavedAt()).toBe(1200);
  });

  it('强制刷新可以穿透 savedAt 去重，并在合并窗口内提升为 force', () => {
    const onFlush = vi.fn();
    const coalescer = createCrossTabSyncCoalescer({ debounceMs: 80, onFlush });

    coalescer.markAppliedSavedAt(2000);
    expect(coalescer.notify({ source: 'storage', savedAt: 2000 })).toBe(false);
    expect(coalescer.notify({ source: 'focus', savedAt: 2000, force: true })).toBe(true);
    vi.advanceTimersByTime(80);

    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush).toHaveBeenCalledWith({
      savedAt: 2000,
      force: true,
      sources: ['focus'],
    });
  });

  it('dispose 后取消未执行的定时器并不再响应新信号', () => {
    const onFlush = vi.fn();
    const coalescer = createCrossTabSyncCoalescer({ debounceMs: 80, onFlush });

    expect(coalescer.notify({ source: 'broadcast', savedAt: 3000 })).toBe(true);
    coalescer.dispose();
    vi.advanceTimersByTime(200);
    expect(onFlush).not.toHaveBeenCalled();

    expect(coalescer.notify({ source: 'gm', savedAt: 4000, force: true })).toBe(false);
    vi.advanceTimersByTime(200);
    expect(onFlush).not.toHaveBeenCalled();
  });

  it('extractRegistrySavedAtFast 可轻量提取 savedAt 并容忍异常输入', () => {
    expect(extractRegistrySavedAtFast('{"accounts":{},"savedAt":1700000000123}')).toBe(
      1700000000123,
    );
    expect(extractRegistrySavedAtFast('{"savedAt": 42, "accounts": {}}')).toBe(42);
    expect(extractRegistrySavedAtFast('not-json')).toBe(0);
    expect(extractRegistrySavedAtFast('')).toBe(0);
    expect(extractRegistrySavedAtFast(null)).toBe(0);
  });
});
