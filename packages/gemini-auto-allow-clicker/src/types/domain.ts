// 核心业务领域类型定义

export type AutopilotStatus =
  | 'idle'
  | 'armed'
  | 'done'
  | 'turn_done'
  | 'turn_stopped'
  | 'waiting_subagent'
  | 'needs_user'
  | 'limit_reached';

export type PanelViewMode = 'account' | 'status';

export type AccountSortMode = 'smart' | 'index' | 'rem5h' | 'remWeek';

export type StatusCategoryKey =
  | 'all'
  | 'needs_user'
  | 'turn_stopped'
  | 'running'
  | 'waiting_subagent'
  | 'done'
  | 'idle'
  | 'problem';

export interface SubagentTextMatch {
  text: string;
  count: number | null;
}

export interface ActiveSubagentIndicator {
  type: 'waiting_subagent';
  source: 'native';
  count: number | null;
  reason: string;
  interruptedPending?: boolean;
}

export interface SentinelParseResult {
  type: 'continue' | 'done' | 'turn_done' | 'waiting_subagent' | 'needs_user';
  rawLine: string;
  reason?: string;
  fallback?: boolean;
}

export interface PinnedSessionItem {
  url: string;
  title: string;
  accountIndex: number | null;
  pinnedAt: number;
}

export interface TabSnapshot {
  tabId: string;
  accountIndex: number;
  title?: string;
  url?: string;
  pathname?: string;
  isChatPage?: boolean;
  isNewChat?: boolean;
  enabled?: boolean;
  isGenerating?: boolean;
  refreshMode?: string;
  autopilotStatus?: AutopilotStatus | string;
  autopilotReason?: string;
  sleeping?: boolean;
  closing?: boolean;
  retainedClosed?: boolean;
  updatedAt?: number;
  createdAt?: number;
  closedAt?: number;
  frozenAt?: number;
}
