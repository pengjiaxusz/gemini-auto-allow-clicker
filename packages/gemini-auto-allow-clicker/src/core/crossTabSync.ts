// 跨标签页与跨源状态同步合并器：防抖合并多路通知并按 savedAt 单调去重

export type CrossTabSyncSource =
  | 'broadcast'
  | 'storage'
  | 'gm'
  | 'focus'
  | 'visibility'
  | 'poll';

export interface CrossTabSyncSignal {
  source: CrossTabSyncSource;
  savedAt?: number;
  force?: boolean;
}

export interface CrossTabSyncFlushEvent {
  savedAt: number;
  force: boolean;
  sources: CrossTabSyncSource[];
}

export interface CrossTabSyncCoalescerOptions {
  debounceMs?: number;
  onFlush: (event: CrossTabSyncFlushEvent) => void;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface CrossTabSyncCoalescer {
  notify: (signal: CrossTabSyncSignal) => boolean;
  flush: () => void;
  markAppliedSavedAt: (savedAt: number) => void;
  getLastAppliedSavedAt: () => number;
  dispose: () => void;
}

export function extractRegistrySavedAtFast(raw: string | null | undefined): number {
  if (!raw || typeof raw !== 'string') return 0;
  // 优先用轻量正则提取 savedAt，避免每次事件都全量 JSON.parse 注册表
  const match = raw.match(/"savedAt"\s*:\s*(\d+)/);
  if (match && match[1]) {
    const num = Number(match[1]);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }
  return 0;
}

function normalizeSavedAt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function createCrossTabSyncCoalescer(
  options: CrossTabSyncCoalescerOptions,
): CrossTabSyncCoalescer {
  const debounceMs = Math.max(0, Number(options.debounceMs ?? 80) || 0);
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));

  let disposed = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let lastAppliedSavedAt = 0;
  let pendingSavedAt = 0;
  let pendingForce = false;
  const pendingSources = new Set<CrossTabSyncSource>();

  function clearPendingTimer() {
    if (timerId !== null) {
      try {
        clearTimer(timerId);
      } catch {
        // 忽略清理异常
      }
      timerId = null;
    }
  }

  function flush() {
    if (disposed) return;
    clearPendingTimer();
    if (pendingSources.size === 0) return;

    const event: CrossTabSyncFlushEvent = {
      savedAt: pendingSavedAt,
      force: pendingForce,
      sources: Array.from(pendingSources),
    };
    if (pendingSavedAt > lastAppliedSavedAt) {
      lastAppliedSavedAt = pendingSavedAt;
    }
    pendingSavedAt = 0;
    pendingForce = false;
    pendingSources.clear();

    options.onFlush(event);
  }

  function notify(signal: CrossTabSyncSignal): boolean {
    if (disposed) return false;
    const savedAt = normalizeSavedAt(signal.savedAt);
    const force = Boolean(signal.force);
    const watermark = Math.max(lastAppliedSavedAt, pendingSavedAt);

    // 对非强制刷新按 savedAt 做单调去重，防止多路通道重复解析重绘
    if (!force && savedAt > 0 && savedAt <= watermark) {
      return false;
    }

    if (savedAt > pendingSavedAt) {
      pendingSavedAt = savedAt;
    }
    if (force) {
      pendingForce = true;
    }
    pendingSources.add(signal.source);

    if (timerId === null) {
      timerId = setTimer(flush, debounceMs);
    }
    return true;
  }

  function markAppliedSavedAt(savedAt: number) {
    const normalized = normalizeSavedAt(savedAt);
    if (normalized > lastAppliedSavedAt) {
      lastAppliedSavedAt = normalized;
    }
  }

  function getLastAppliedSavedAt(): number {
    return lastAppliedSavedAt;
  }

  function dispose() {
    disposed = true;
    clearPendingTimer();
    pendingSources.clear();
    pendingSavedAt = 0;
    pendingForce = false;
  }

  return {
    notify,
    flush,
    markAppliedSavedAt,
    getLastAppliedSavedAt,
    dispose,
  };
}
