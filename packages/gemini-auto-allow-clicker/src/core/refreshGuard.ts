// 跨标签页谷歌人机验证刷新联动门禁模块

export interface RegistryTabLike {
  tabId?: string;
  title?: string;
  refreshMode?: string;
  offline?: boolean;
  retainedClosed?: boolean;
  sleeping?: boolean;
  closedAt?: number | null;
  lastHeartbeatAt?: number | null;
  verifyTargetAt?: number | null;
  verifyPaused?: boolean;
}

export interface RegistryAccountLike {
  tabs?: Record<string, RegistryTabLike>;
}

export interface AccountRegistryLike {
  accounts?: Record<string, RegistryAccountLike>;
}

export interface BlockingGoogleVerifyTab {
  accountIndex: string;
  tabId: string;
  title: string;
  lastHeartbeatAt: number;
  verifyTargetAt: number | null;
  verifyPaused: boolean;
}

export interface FindBlockingGoogleVerifyOptions {
  currentTabId?: string;
  now?: number;
  heartbeatStaleMs?: number;
  closedGraceMs?: number;
}

export interface ComputeGoogleVerifyDeferOptions {
  baseDeferMs?: number;
  jitterMs?: number;
}

const DEFAULT_HEARTBEAT_STALE_MS = 3 * 60 * 1000;
const DEFAULT_CLOSED_GRACE_MS = 3500;
const DEFAULT_VERIFY_DEFER_MS = 15 * 1000;

export function findBlockingGoogleVerifyTab(
  registry: AccountRegistryLike | null | undefined,
  options: FindBlockingGoogleVerifyOptions = {},
): BlockingGoogleVerifyTab | null {
  if (!registry || !registry.accounts || typeof registry.accounts !== 'object') {
    return null;
  }

  const currentTabId = String(options.currentTabId || '');
  const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
  const heartbeatStaleMs =
    typeof options.heartbeatStaleMs === 'number' && options.heartbeatStaleMs > 0
      ? options.heartbeatStaleMs
      : DEFAULT_HEARTBEAT_STALE_MS;
  const closedGraceMs =
    typeof options.closedGraceMs === 'number' && options.closedGraceMs >= 0
      ? options.closedGraceMs
      : DEFAULT_CLOSED_GRACE_MS;

  let best: BlockingGoogleVerifyTab | null = null;

  for (const [accountKey, acc] of Object.entries(registry.accounts)) {
    const tabs = acc?.tabs;
    if (!tabs || typeof tabs !== 'object') continue;

    for (const [tid, tab] of Object.entries(tabs)) {
      if (!tab || typeof tab !== 'object') continue;
      const effectiveTabId = String(tab.tabId || tid);
      if (currentTabId && effectiveTabId === currentTabId) continue;
      if (tab.refreshMode !== 'google_verify') continue;

      // 过滤已关闭、离线、休眠或心跳超时的陈旧记录，避免历史残留永久锁死全局刷新
      if (tab.offline || tab.retainedClosed || tab.sleeping) continue;
      if (typeof tab.closedAt === 'number' && now - tab.closedAt >= closedGraceMs) continue;
      if (typeof tab.lastHeartbeatAt !== 'number' || !Number.isFinite(tab.lastHeartbeatAt)) continue;
      if (now - tab.lastHeartbeatAt > heartbeatStaleMs) continue;

      const candidate: BlockingGoogleVerifyTab = {
        accountIndex: accountKey,
        tabId: effectiveTabId,
        title: String(tab.title || '').trim(),
        lastHeartbeatAt: tab.lastHeartbeatAt,
        verifyTargetAt:
          typeof tab.verifyTargetAt === 'number' && Number.isFinite(tab.verifyTargetAt)
            ? tab.verifyTargetAt
            : null,
        verifyPaused: Boolean(tab.verifyPaused),
      };

      if (!best || candidate.lastHeartbeatAt > best.lastHeartbeatAt) {
        best = candidate;
      }
    }
  }

  return best;
}

export function computeGoogleVerifyDeferMs(
  options: ComputeGoogleVerifyDeferOptions = {},
): number {
  const baseDeferMs =
    typeof options.baseDeferMs === 'number' && options.baseDeferMs > 0
      ? options.baseDeferMs
      : DEFAULT_VERIFY_DEFER_MS;
  const jitterMs =
    typeof options.jitterMs === 'number' && options.jitterMs >= 0 ? options.jitterMs : 0;
  return baseDeferMs + jitterMs;
}
