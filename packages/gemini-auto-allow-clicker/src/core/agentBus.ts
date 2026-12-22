// Agent Bus 信号总线纯逻辑模块：Leader 选举、按实时额度智能路由、脱敏额度快照与提示词组装

export interface AgentBusConfig {
  enabled: boolean;
  owner: string;
  repo: string;
  token: string;
  pollIntervalMs: number;
  quotaSyncIntervalMs: number;
  masterAccountIndex: number | null;
  minRem5hPct: number;
  minRemWeekPct: number;
}

export interface AgentBusLeaderLease {
  tabId: string;
  accountIndex: number;
  updatedAt: number;
}

export interface AgentBusSignal {
  worker?: string;
  action: 'task' | 'stop' | 'idle' | string;
  task_id?: string;
  title?: string;
  reason?: string;
  payload?: Record<string, unknown>;
  dispatched_at?: string;
}

export interface AgentBusDispatchEnvelope {
  dispatchId: string;
  branch: string;
  sha: string;
  targetAccountIndex: number;
  targetTabId: string;
  taskId: string;
  title: string;
  promptText: string;
  createdAt: number;
  failoverAttempt?: number;
}

export interface RegistryTabLike {
  tabId?: string;
  accountIndex?: number;
  isChat?: boolean;
  isChatPage?: boolean;
  isNewChat?: boolean;
  generating?: boolean;
  isGenerating?: boolean;
  refreshMode?: string;
  autopilotStatus?: string;
  sleeping?: boolean;
  closing?: boolean;
  retainedClosed?: boolean;
  lastHeartbeatAt?: number;
  updatedAt?: number;
}

export interface RegistryAccountLike {
  index?: number;
  fiveHourUsedPct?: number | null;
  weeklyUsedPct?: number | null;
  fiveHourResetUtc?: string | null;
  weeklyResetUtc?: string | null;
  tabs?: Record<string, RegistryTabLike>;
}

export interface RegistryLike {
  accounts?: Record<string, RegistryAccountLike>;
}

export interface TargetTabSelection {
  accountIndex: number;
  tabId: string;
  rem5hPct: number;
  remWeekPct: number;
  isNewChat: boolean;
  score: number;
}

export interface QuotaSnapshotAccount {
  accountIndex: number;
  isMaster: boolean;
  rem5hPct: number | null;
  remWeekPct: number | null;
  fiveHourResetUtc: string | null;
  weeklyResetUtc: string | null;
  idleTabCount: number;
  busyTabCount: number;
  quotaWait: boolean;
}

export interface AgentBusQuotaSnapshot {
  updated_at: string;
  accounts: QuotaSnapshotAccount[];
}

export const DEFAULT_AGENT_BUS_CONFIG: AgentBusConfig = {
  enabled: false,
  owner: 'pengjiaxusz',
  repo: 'agent-bus',
  token: '',
  pollIntervalMs: 15000,
  quotaSyncIntervalMs: 120000,
  masterAccountIndex: null,
  minRem5hPct: 15,
  minRemWeekPct: 5,
};

// 规范化并兜底 Agent Bus 配置，避免缺失字段或非法数值导致运行异常
export function normalizeAgentBusConfig(raw: unknown): AgentBusConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const owner = typeof obj.owner === 'string' && obj.owner.trim() ? obj.owner.trim() : DEFAULT_AGENT_BUS_CONFIG.owner;
  const repo = typeof obj.repo === 'string' && obj.repo.trim() ? obj.repo.trim() : DEFAULT_AGENT_BUS_CONFIG.repo;
  const token = typeof obj.token === 'string' ? obj.token.trim() : '';
  const pollIntervalMs =
    typeof obj.pollIntervalMs === 'number' && Number.isFinite(obj.pollIntervalMs)
      ? Math.max(5000, Math.min(300000, Math.round(obj.pollIntervalMs)))
      : DEFAULT_AGENT_BUS_CONFIG.pollIntervalMs;
  const quotaSyncIntervalMs =
    typeof obj.quotaSyncIntervalMs === 'number' && Number.isFinite(obj.quotaSyncIntervalMs)
      ? Math.max(30000, Math.min(900000, Math.round(obj.quotaSyncIntervalMs)))
      : DEFAULT_AGENT_BUS_CONFIG.quotaSyncIntervalMs;
  const masterAccountIndex =
    typeof obj.masterAccountIndex === 'number' && Number.isInteger(obj.masterAccountIndex) && obj.masterAccountIndex >= 0
      ? obj.masterAccountIndex
      : null;
  const minRem5hPct =
    typeof obj.minRem5hPct === 'number' && Number.isFinite(obj.minRem5hPct)
      ? Math.max(0, Math.min(100, obj.minRem5hPct))
      : DEFAULT_AGENT_BUS_CONFIG.minRem5hPct;
  const minRemWeekPct =
    typeof obj.minRemWeekPct === 'number' && Number.isFinite(obj.minRemWeekPct)
      ? Math.max(0, Math.min(100, obj.minRemWeekPct))
      : DEFAULT_AGENT_BUS_CONFIG.minRemWeekPct;

  return {
    enabled: Boolean(obj.enabled) && Boolean(token),
    owner,
    repo,
    token,
    pollIntervalMs,
    quotaSyncIntervalMs,
    masterAccountIndex,
    minRem5hPct,
    minRemWeekPct,
  };
}

// 判断当前标签页是否可以抢占或续租 Leader 轮询锁
export function shouldClaimLeaderLease(
  lease: AgentBusLeaderLease | null | undefined,
  myTabId: string,
  now = Date.now(),
  ttlMs = 35000,
): boolean {
  if (!myTabId) return false;
  if (!lease || !lease.tabId) return true;
  if (lease.tabId === myTabId) return true;
  const age = now - (Number(lease.updatedAt) || 0);
  return age >= ttlMs;
}

// 将 GitHub Contents API 返回的 Base64 文本按 UTF-8 解码（支持中文）
export function decodeBase64Utf8(base64Input: string): string {
  const cleaned = String(base64Input || '').replace(/\s+/g, '');
  if (!cleaned) return '';
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

// 将 UTF-8 文本编码为 Base64，供 GitHub Contents API 写入文件使用
export function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// 解析 GitHub Contents API 响应中的 JSON 文件内容
export function parseGitHubContentsJson<T = unknown>(responseText: string): T | null {
  try {
    const outer = JSON.parse(responseText) as { content?: string; encoding?: string };
    if (!outer || typeof outer.content !== 'string') return null;
    const decoded = outer.encoding === 'base64' ? decodeBase64Utf8(outer.content) : outer.content;
    return JSON.parse(decoded) as T;
  } catch {
    return null;
  }
}

// 从响应头中提取 ETag（忽略大小写）
export function extractEtagFromHeaders(rawHeaders: string | undefined): string {
  if (!rawHeaders) return '';
  const lines = String(rawHeaders).split(/\r?\n/);
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    if (key === 'etag') {
      return line.slice(idx + 1).trim();
    }
  }
  return '';
}

// 计算账号的剩余 5 小时额度与剩余周额度百分比（未知时返回 null）
export function computeRemainingQuota(acc: RegistryAccountLike | null | undefined): {
  rem5hPct: number | null;
  remWeekPct: number | null;
} {
  const rem5hPct =
    typeof acc?.fiveHourUsedPct === 'number' && Number.isFinite(acc.fiveHourUsedPct)
      ? Math.max(0, Math.min(100, Number((100 - acc.fiveHourUsedPct).toFixed(1))))
      : null;
  const remWeekPct =
    typeof acc?.weeklyUsedPct === 'number' && Number.isFinite(acc.weeklyUsedPct)
      ? Math.max(0, Math.min(100, Number((100 - acc.weeklyUsedPct).toFixed(1))))
      : null;
  return { rem5hPct, remWeekPct };
}

// 判断单个标签页当前是否空闲且适合接收 Agent Bus 新任务
export function isTabAvailableForBusDispatch(
  tab: RegistryTabLike | null | undefined,
  now = Date.now(),
  staleMs = 120000,
): boolean {
  if (!tab || !tab.tabId) return false;
  if (tab.closing || tab.retainedClosed || tab.sleeping) return false;
  const isChat = typeof tab.isChat === 'boolean' ? tab.isChat : tab.isChatPage;
  const isNewChat = Boolean(tab.isNewChat);
  // 空白新对话页（/app）在快照中 isChat 为 false、isNewChat 为 true，属于最优接单页面
  if (isChat === false && !isNewChat) return false;
  const isGen = typeof tab.generating === 'boolean' ? tab.generating : tab.isGenerating;
  if (isGen) return false;
  if (tab.refreshMode === 'quota_wait' || tab.refreshMode === 'google_verify') return false;
  if (tab.autopilotStatus === 'waiting_subagent' || tab.autopilotStatus === 'armed') return false;
  const heartbeatAt = Number(tab.lastHeartbeatAt ?? tab.updatedAt) || 0;
  if (heartbeatAt > 0 && now - heartbeatAt > staleMs) return false;
  return true;
}

// 从多账号注册表中按实时 5h/周额度与空闲状态选出最优接单标签页
export function selectBestTargetTab(
  registry: RegistryLike | null | undefined,
  options: {
    preferredAccountIndex?: number | null;
    excludeAccountIndices?: number[];
    masterAccountIndex?: number | null;
    minRem5hPct?: number;
    minRemWeekPct?: number;
    now?: number;
  } = {},
): TargetTabSelection | null {
  const accounts = registry?.accounts;
  if (!accounts || typeof accounts !== 'object') return null;

  const now = options.now ?? Date.now();
  const minRem5h = options.minRem5hPct ?? DEFAULT_AGENT_BUS_CONFIG.minRem5hPct;
  const minRemWeek = options.minRemWeekPct ?? DEFAULT_AGENT_BUS_CONFIG.minRemWeekPct;
  const excluded = new Set<number>(options.excludeAccountIndices || []);
  if (typeof options.masterAccountIndex === 'number' && Number.isInteger(options.masterAccountIndex)) {
    excluded.add(options.masterAccountIndex);
  }

  const candidates: TargetTabSelection[] = [];

  for (const [key, acc] of Object.entries(accounts)) {
    const accountIndex = typeof acc?.index === 'number' ? acc.index : Number(key);
    if (!Number.isInteger(accountIndex) || accountIndex < 0) continue;
    if (excluded.has(accountIndex)) continue;
    if (
      typeof options.preferredAccountIndex === 'number' &&
      Number.isInteger(options.preferredAccountIndex) &&
      accountIndex !== options.preferredAccountIndex
    ) {
      continue;
    }

    const { rem5hPct, remWeekPct } = computeRemainingQuota(acc);
    // 明确已知额度过低的账号直接跳过（未知额度时按 50% 保守估分参与兜底）
    if (rem5hPct !== null && rem5hPct < minRem5h) continue;
    if (remWeekPct !== null && remWeekPct < minRemWeek) continue;

    const tabs = acc?.tabs && typeof acc.tabs === 'object' ? Object.values(acc.tabs) : [];
    const idleTabs = tabs.filter((t) => isTabAvailableForBusDispatch(t, now));
    if (idleTabs.length === 0) continue;

    // 同一账号下优先选择空白新对话页，其次选最近活跃的空闲对话页
    idleTabs.sort((a, b) => {
      const aNew = a.isNewChat ? 1 : 0;
      const bNew = b.isNewChat ? 1 : 0;
      if (aNew !== bNew) return bNew - aNew;
      return (Number(b.lastHeartbeatAt ?? b.updatedAt) || 0) - (Number(a.lastHeartbeatAt ?? a.updatedAt) || 0);
    });

    const chosenTab = idleTabs[0];
    const eff5h = rem5hPct !== null ? rem5hPct : 50;
    const effWeek = remWeekPct !== null ? remWeekPct : 50;
    // 空白新对话页给予 +1000 强优先权，绝不抢占用户已有项目对话；同级再按 5h(65%) + 周(35%) 排序
    const score = Number((eff5h * 0.65 + effWeek * 0.35 + (chosenTab.isNewChat ? 1000 : 0)).toFixed(2));

    candidates.push({
      accountIndex,
      tabId: String(chosenTab.tabId),
      rem5hPct: eff5h,
      remWeekPct: effWeek,
      isNewChat: Boolean(chosenTab.isNewChat),
      score,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.accountIndex - b.accountIndex;
  });
  return candidates[0];
}

// 从分支名或 task.json 解析目标账号编号（cmd-pool / auto 返回 null 表示按额度智能路由）
export function resolvePreferredAccountIndex(branch: string, signal: AgentBusSignal): number | null {
  const payloadTarget = signal?.payload?.target_account;
  if (typeof payloadTarget === 'number' && Number.isInteger(payloadTarget) && payloadTarget >= 0) {
    return payloadTarget;
  }
  const branchMatch = String(branch || '').match(/^cmd-(\d{1,2})$/i);
  if (branchMatch) {
    return Number(branchMatch[1]);
  }
  const workerStr = String(signal?.worker || '').trim().toLowerCase();
  if (workerStr && /^\d{1,2}$/.test(workerStr)) {
    return Number(workerStr);
  }
  return null;
}

// 将 agent-bus 下发的信号组装为自然对话口吻的 Worker 执行提示词，避免机械模板与敏感词触发模型风控
export function buildBusPromptForTask(
  signal: AgentBusSignal,
  assignedAccountIndex: number,
  repoFullName: string,
  failoverAttempt = 0,
): string {
  const taskId = String(signal.task_id || `bus-${Date.now()}`);
  const title = String(signal.title || '开发任务');
  const workerTag = String(assignedAccountIndex).padStart(2, '0');
  const payload = signal.payload && typeof signal.payload === 'object' ? signal.payload : {};
  const rawInstruction =
    typeof payload.instruction === 'string' ? payload.instruction.trim() : '';

  // 除 instruction 外的附加业务参数仅在非空时以自然键值列出，避免整段机械 JSON 载荷
  const extraLines = Object.entries(payload)
    .filter(([k, v]) => k !== 'instruction' && v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `- ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);

  const failoverNote =
    failoverAttempt > 0
      ? `（这是第 ${failoverAttempt} 次额度故障转移接力，先看一下目标仓库最新分支进度再接着做，不用重复已经完成的步骤。）`
      : '';

  return [
    `帮我处理一下这个任务（编号 ${taskId}）：${title}`,
    failoverNote,
    rawInstruction || '',
    extraLines.length > 0 ? ['补充信息：', ...extraLines].join('\n') : '',
    `做完后在 ~/workspace/agent-bus（如果本地还没有就先 git clone https://github.com/${repoFullName}.git ~/workspace/agent-bus，已有就 git pull）跑一下进度记录脚本把结果写到 ack-${workerTag} 分支：`,
    `python3 ~/workspace/agent-bus/scripts/ack.py --worker ${workerTag} --task-id "${taskId}" --status done --summary "<简短完成说明>" --extra '<JSON结果>'`,
    `全部完成后最后一行单独输出：【自动托管完成】`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// 构建脱敏的 10 账号实时血量快照（不含任何会话标题或链接）
export function buildQuotaSnapshotPayload(
  registry: RegistryLike | null | undefined,
  now = Date.now(),
  masterAccountIndex: number | null = null,
): AgentBusQuotaSnapshot {
  const accounts = registry?.accounts || {};
  const list: QuotaSnapshotAccount[] = [];

  for (const [key, acc] of Object.entries(accounts)) {
    const accountIndex = typeof acc?.index === 'number' ? acc.index : Number(key);
    if (!Number.isInteger(accountIndex) || accountIndex < 0) continue;

    const { rem5hPct, remWeekPct } = computeRemainingQuota(acc);
    const tabs = acc?.tabs && typeof acc.tabs === 'object' ? Object.values(acc.tabs) : [];
    let idleTabCount = 0;
    let busyTabCount = 0;
    let quotaWait = false;

    for (const tab of tabs) {
      if (!tab || tab.closing || tab.retainedClosed || tab.sleeping) continue;
      if (tab.refreshMode === 'quota_wait') quotaWait = true;
      if (isTabAvailableForBusDispatch(tab, now)) {
        idleTabCount += 1;
      } else {
        busyTabCount += 1;
      }
    }

    list.push({
      accountIndex,
      isMaster: masterAccountIndex === accountIndex,
      rem5hPct,
      remWeekPct,
      fiveHourResetUtc: acc?.fiveHourResetUtc ? String(acc.fiveHourResetUtc) : null,
      weeklyResetUtc: acc?.weeklyResetUtc ? String(acc.weeklyResetUtc) : null,
      idleTabCount,
      busyTabCount,
      quotaWait,
    });
  }

  list.sort((a, b) => a.accountIndex - b.accountIndex);
  return {
    updated_at: new Date(now).toISOString(),
    accounts: list,
  };
}

// 生成快照指纹，用于判断额度或忙闲是否有实质变化，避免无意义空提交
export function computeQuotaSnapshotFingerprint(snapshot: AgentBusQuotaSnapshot): string {
  return JSON.stringify(
    snapshot.accounts.map((a) => [
      a.accountIndex,
      a.isMaster ? 1 : 0,
      a.rem5hPct,
      a.remWeekPct,
      a.idleTabCount,
      a.busyTabCount,
      a.quotaWait ? 1 : 0,
    ]),
  );
}
