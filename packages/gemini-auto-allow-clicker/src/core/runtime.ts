// @ts-nocheck
// 油猴主运行时引擎（逐步向严格 TypeScript 子模块拆分迁移中）
import pkg from '../../package.json' with { type: 'json' };
import { compareSemver as compareSemverCore, parseSemverParts as parseSemverPartsCore } from './semver';
import {
  extractGeminiContinueUrl as extractGeminiContinueUrlCore,
  isChatPath as isChatPathCore,
  isNewChatPath as isNewChatPathCore,
  normalizePinnedSessionUrl as normalizePinnedSessionUrlCore,
  sanitizeGeminiUrl as sanitizeGeminiUrlCore,
} from './url';
import {
  detectActiveSubagentIndicator as detectActiveSubagentIndicatorCore,
  extractReadableTextExcluding as extractReadableTextExcludingCore,
  matchNativeSubagentRunningText as matchNativeSubagentRunningTextCore,
} from './subagent';
import { parseLastLineSentinel as parseLastLineSentinelCore } from './sentinel';
import { evaluateWeeklyPacingCore } from './pacing';
import {
  computeWeeklyUrgencyBoost as computeWeeklyUrgencyBoostCore,
  getDefaultSortOrderForMode as getDefaultSortOrderForModeCore,
  normalizeSortOrder as normalizeSortOrderCore,
  toggleSortOrder as toggleSortOrderCore,
} from './smartSort';
import {
  computeGoogleVerifyDeferMs as computeGoogleVerifyDeferMsCore,
  findBlockingGoogleVerifyTab as findBlockingGoogleVerifyTabCore,
} from './refreshGuard';
import {
  createCrossTabSyncCoalescer,
  extractRegistrySavedAtFast,
} from './crossTabSync';
import { mountWeeklyPacingBarElement } from '../ui/components/WeeklyPacingBar';
import { renderGoogleVerifyBanner } from '../ui/components/GoogleVerifyBanner';
import {
  buildBusPromptForTask as buildBusPromptForTaskCore,
  buildQuotaSnapshotPayload as buildQuotaSnapshotPayloadCore,
  computeQuotaSnapshotFingerprint as computeQuotaSnapshotFingerprintCore,
  encodeUtf8Base64 as encodeUtf8Base64Core,
  extractEtagFromHeaders as extractEtagFromHeadersCore,
  normalizeAgentBusConfig as normalizeAgentBusConfigCore,
  parseGitHubContentsJson as parseGitHubContentsJsonCore,
  resolvePreferredAccountIndex as resolvePreferredAccountIndexCore,
  selectBestTargetTab as selectBestTargetTabCore,
  shouldClaimLeaderLease as shouldClaimLeaderLeaseCore,
} from './agentBus';

export function bootUserscript(): void {
  // 保留核心模块引用，便于运行时与单测共享同一实现
  void compareSemverCore;
  void parseSemverPartsCore;
  void extractGeminiContinueUrlCore;
  void isChatPathCore;
  void isNewChatPathCore;
  void normalizePinnedSessionUrlCore;
  void sanitizeGeminiUrlCore;
  void matchNativeSubagentRunningTextCore;
  void parseLastLineSentinelCore;

  const SCRIPT_VERSION = (typeof GM_info !== 'undefined' && GM_info?.script?.version) || pkg.version;
  const RUNTIME_INSTANCE_ID = `rt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  let runtimeDisposed = false;
  const managedIntervals = new Set();
  const managedTimeouts = new Set();
  const managedListeners = [];
  const gmValueChangeListenerIds = [];
  const activeObservers = new Set();
  let restoreHistoryMethods = null;

  function addManagedListener(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, options);
    managedListeners.push({ target, type, handler, options });
  }

  function managedSetInterval(fn, ms) {
    const id = window.setInterval(() => {
      if (runtimeDisposed) return;
      fn();
    }, ms);
    managedIntervals.add(id);
    return id;
  }

  function managedSetTimeout(fn, ms) {
    const id = window.setTimeout(() => {
      managedTimeouts.delete(id);
      if (runtimeDisposed) return;
      fn();
    }, ms);
    managedTimeouts.add(id);
    return id;
  }

  // ================== Google /sorry/ 验证页自动退避跳回 ==================

  function isGoogleSorryPage() {
    const host = (window.location.hostname || '').toLowerCase();
    const path = (window.location.pathname || '').toLowerCase();
    return (host === 'www.google.com' || host === 'google.com') && path.startsWith('/sorry');
  }

  function extractGeminiContinueUrl(searchStr = window.location.search) {
    try {
      const params = new URLSearchParams(searchStr);
      const raw = params.get('continue');
      if (!raw) return null;
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'gemini.google.com') {
        return parsed.toString();
      }
    } catch {}
    return null;
  }

  const IS_GOOGLE_SORRY = isGoogleSorryPage();
  const SORRY_CONTINUE_URL = IS_GOOGLE_SORRY ? extractGeminiContinueUrl() : null;
  if (IS_GOOGLE_SORRY && !SORRY_CONTINUE_URL) {
    return;
  }

  let sorryVerifyState = null;
  let verifyBannerHostEl = null;

  function formatVerifyCountdown(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${String(rem).padStart(2, '0')}`;
  }

  function refreshGoogleVerifyBannerUI() {
    if (!verifyBannerHostEl) return;
    if (!sorryVerifyState) {
      renderGoogleVerifyBanner(verifyBannerHostEl, null);
      return;
    }
    const rem = Math.max(0, sorryVerifyState.targetAt - Date.now());
    renderGoogleVerifyBanner(verifyBannerHostEl, {
      attempts: sorryVerifyState.attempts,
      paused: sorryVerifyState.paused,
      navigating: sorryVerifyState.navigating,
      countdownText: formatVerifyCountdown(rem),
      onJumpNow: () => sorryVerifyState.triggerJump('手动点击立即跳回'),
      onTogglePause: () => sorryVerifyState.togglePause(),
    });
  }

  function initGoogleSorryAutoRecovery() {
    if (window.self !== window.top || !SORRY_CONTINUE_URL) return;
    const continueUrl = SORRY_CONTINUE_URL;

    // 1. 持有 Web Lock，防止浏览器对后台 /sorry 标签页执行冻结
    try {
      if (navigator.locks && typeof navigator.locks.request === 'function') {
        const lockName = `__gemini_sorry_keepalive__:${Date.now()}_${Math.random()
          .toString(36)
          .slice(2, 7)}`;
        navigator.locks.request(lockName, () => new Promise(() => {})).catch(() => {});
      }
    } catch {}

    const STORAGE_KEY = '__GEMINI_AUTO_ALLOW_SORRY_RECOVERY_V1__';
    const BACKOFF_STEPS_SEC = [90, 180, 300, 480];
    const RESET_WINDOW_MS = 30 * 60 * 1000;
    const NAV_RETRY_TIMEOUT_MS = 25 * 1000;

    let attempts = 1;
    try {
      const prev = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
      if (
        prev &&
        prev.continueUrl === continueUrl &&
        typeof prev.lastAt === 'number' &&
        Date.now() - prev.lastAt < RESET_WINDOW_MS
      ) {
        attempts = Math.max(1, (Number(prev.attempts) || 0) + 1);
      }
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ continueUrl, attempts, lastAt: Date.now() })
      );
    } catch {}

    const baseSec = BACKOFF_STEPS_SEC[Math.min(attempts - 1, BACKOFF_STEPS_SEC.length - 1)];
    const jitterSec = Math.floor(Math.random() * (attempts <= 1 ? 20 : 35));
    const totalWaitMs = (baseSec + jitterSec) * 1000;
    let tickTimerId = null;
    let retryTimerId = null;

    const state = {
      active: true,
      continueUrl,
      attempts,
      paused: false,
      navigating: false,
      targetAt: Date.now() + totalWaitMs,
      triggerJump(reason = '倒计时结束') {
        if (state.navigating) return;
        state.navigating = true;
        if (tickTimerId !== null) {
          window.clearInterval(tickTimerId);
          tickTimerId = null;
        }
        refreshGoogleVerifyBannerUI();
        console.log(`[Gemini Auto Allow] /sorry 页触发跳回（${reason}）: ${continueUrl}`);
        window.location.replace(continueUrl);

        retryTimerId = window.setTimeout(() => {
          state.navigating = false;
          if (state.paused) return;
          console.warn('[Gemini Auto Allow] /sorry 页首次跳回超时未完成，执行兜底重试');
          window.location.assign(continueUrl);
        }, NAV_RETRY_TIMEOUT_MS);
      },
      togglePause() {
        state.paused = !state.paused;
        if (state.paused) {
          if (retryTimerId !== null) {
            window.clearTimeout(retryTimerId);
            retryTimerId = null;
          }
          state.navigating = false;
        } else {
          state.targetAt = Date.now() + 60 * 1000;
          if (tickTimerId === null) {
            tickTimerId = managedSetInterval(tick, 1000);
          }
        }
        refreshGoogleVerifyBannerUI();
        upsertCurrentTabHeartbeat(false);
        updateUsageUI(true);
        updateCollapsedPillUI();
      },
    };
    sorryVerifyState = state;

    const tick = () => {
      if (state.navigating) return;
      if (!state.paused && state.targetAt - Date.now() <= 0) {
        state.triggerJump('退避倒计时结束');
        return;
      }
      refreshGoogleVerifyBannerUI();
    };

    tickTimerId = managedSetInterval(tick, 1000);
    console.log(
      `[Gemini Auto Allow] 检测到 Google /sorry 验证页（第 ${attempts} 次），将在 ${Math.round(
        totalWaitMs / 1000
      )}s 后自动跳回并已接入统一助手面板: ${continueUrl}`
    );
  }

  // 保留原生可见性 getter，用于脚本内部感知真实的 Tab 切换（不影响对外伪装）
  const nativeHiddenGetter =
    Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')?.get ||
    Object.getOwnPropertyDescriptor(Document.prototype, 'webkitHidden')?.get ||
    null;
  const nativeVisibilityStateGetter =
    Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')?.get ||
    Object.getOwnPropertyDescriptor(Document.prototype, 'webkitVisibilityState')?.get ||
    null;

  function getRealTabHidden() {
    try {
      if (nativeHiddenGetter) {
        return Boolean(nativeHiddenGetter.call(document));
      }
      if (nativeVisibilityStateGetter) {
        return nativeVisibilityStateGetter.call(document) !== 'visible';
      }
    } catch {}
    return false;
  }

  const tabActivatedListeners = new Set();
  let lastRealTabHidden = getRealTabHidden();

  function handleRealVisibilityChange() {
    const nowHidden = getRealTabHidden();
    if (nowHidden === lastRealTabHidden) return;
    const becameVisible = lastRealTabHidden && !nowHidden;
    lastRealTabHidden = nowHidden;
    if (becameVisible) {
      for (const cb of tabActivatedListeners) {
        try {
          cb('visibilitychange');
        } catch (err) {
          console.warn('[Gemini Auto Allow] Tab 激活回调异常:', err);
        }
      }
    }
  }

  // 1. 最早时机伪装页面可见性（通过全局桥接确保热更新幂等且不残留旧监听）
  function spoofPageVisibility() {
    try {
      if (!globalThis.__GEMINI_AUTO_ALLOW_VISIBILITY_BRIDGE__) {
        globalThis.__GEMINI_AUTO_ALLOW_VISIBILITY_BRIDGE__ = {
          onVisibilityChange: null,
          installed: false,
        };
      }
      const bridge = globalThis.__GEMINI_AUTO_ALLOW_VISIBILITY_BRIDGE__;
      bridge.onVisibilityChange = () => {
        if (!runtimeDisposed) {
          handleRealVisibilityChange();
        }
      };

      if (!bridge.installed) {
        bridge.installed = true;
        Object.defineProperty(document, 'hidden', {
          get: () => false,
          configurable: true,
        });
        Object.defineProperty(document, 'visibilityState', {
          get: () => 'visible',
          configurable: true,
        });
        Object.defineProperty(document, 'webkitHidden', {
          get: () => false,
          configurable: true,
        });
        Object.defineProperty(document, 'webkitVisibilityState', {
          get: () => 'visible',
          configurable: true,
        });

        const blockVisibilityEvent = (e) => {
          if (typeof bridge.onVisibilityChange === 'function') {
            bridge.onVisibilityChange();
          }
          e.stopImmediatePropagation();
        };
        document.addEventListener('visibilitychange', blockVisibilityEvent, true);
        document.addEventListener('webkitvisibilitychange', blockVisibilityEvent, true);
        window.addEventListener('visibilitychange', blockVisibilityEvent, true);
      }
    } catch (err) {
      console.warn('[Gemini Auto Allow] 可见性伪装注入异常:', err);
    }
  }

  spoofPageVisibility();

  const CONFIG = {
    targetLabels: new Set(['allow', '允许']),
    dismissDialogButtonLabels: new Set([
      '知道了',
      '我知道了',
      'got it',
      'ok',
      'dismiss',
      'continue',
    ]),
    breakReminderDialogPatterns: [
      // 简体中文：Gemini 长时间对话“休息一下”遮挡弹窗
      {
        id: 'take_a_break_zh_cn',
        requiredAny: ['休息一下', '聊了好一会儿', '稍微休息一下'],
        contextAny: ['ai 助理', 'ai助理', '不是真人', 'gemini'],
      },
      // 繁体中文：Gemini 长时间对话“休息一下”遮挡弹窗
      {
        id: 'take_a_break_zh_tw',
        requiredAny: ['休息一下', '稍作休息', '聊了一會兒', '聊了好一會兒'],
        contextAny: ['ai 助理', 'ai助理', '不是真人', 'gemini'],
      },
      // 英文：Gemini "Take a break" 长时间对话遮挡弹窗
      {
        id: 'take_a_break_en',
        requiredAny: [
          'take a break',
          'taking a break',
          'taking a short break',
          'chatting with gemini for a while',
        ],
        contextAny: ['ai assistant', 'not a real person', 'feeling tired', 'gemini'],
      },
    ],
    dialogTextMaxLength: 1200, // 遮挡弹窗文本最大匹配长度，避免误匹配整页容器
    dialogClickDelayMinMs: 800, // 检测到遮挡弹窗后随机延迟点击下限（0.8 秒）
    dialogClickDelayMaxMs: 1800, // 检测到遮挡弹窗后随机延迟点击上限（1.8 秒）
    stuckTriggerPhrases: [
      'are you sure you want to proceed with this action?',
      '您确定要继续执行此操作吗？',
      '您确定要继续执行此操作吗',
    ],
    quotaTriggerPhrases: [
      '已达到当前用量限额',
      '额外用量已用完',
      "you've reached your current usage limit",
      'you’ve reached your current usage limit',
      'out of extra usage',
    ],
    chatPathPattern: /^(?:\/u\/\d+)?\/(?:app|gem)(?:\/|$)/i,
    newChatPathPattern: /^(?:\/u\/\d+)?\/app\/?$/i,

    // ===== 刷新频率与跨 Tab 全局节流 =====
    normalRefreshIntervalMs: 10 * 60 * 1000, // 单 Tab 常规自动刷新间隔：10 分钟
    stuckRefreshIntervalMs: 3 * 60 * 1000, // 卡住快速恢复刷新间隔：3 分钟
    stuckConfirmGraceMs: 8 * 1000, // 卡住确认观察期：连续 8 秒无可用允许按钮才切入 3 分钟卡住态
    globalRefreshCooldownMs: 2 * 60 * 1000, // 跨 Tab 全局刷新节流：每 2 分钟全局最多自动刷新 1 个 Tab
    globalRefreshJitterMinMs: 1500, // 排队顺延最小随机抖动（1.5 秒，防多 Tab 同毫秒撞车）
    globalRefreshJitterMaxMs: 5000, // 排队顺延最大随机抖动（5 秒）
    globalRefreshStorageKey: '__GEMINI_AUTO_ALLOW_GLOBAL_REFRESH__',
    globalRefreshLockName: '__gemini_auto_allow_global_refresh_lock__',

    // ===== 多账号额度汇总与跨 Tab 同步 =====
    multiAccountStorageKey: '__GEMINI_AUTO_ALLOW_ACCOUNTS_V1__',
    nonChatTabsStorageKey: '__GEMINI_AUTO_ALLOW_NONCHAT_TABS_V1__',
    pinnedSessionsStorageKey: '__GEMINI_AUTO_ALLOW_PINNED_SESSIONS_V1__',
    tabFocusStorageKey: '__GEMINI_AUTO_ALLOW_FOCUS_TAB_V1__',
    tabIdSessionKey: '__GEMINI_AUTO_ALLOW_TAB_ID_V1__',
    tabCreatedAtSessionKey: '__GEMINI_AUTO_ALLOW_TAB_CREATED_AT_V1__',
    tabAliveLockPrefix: '__gemini_auto_allow_tab_alive__:',
    accountHeartbeatIntervalMs: 15 * 1000, // Tab 心跳间隔（15 秒，有 Web Locks 精确兜底无需高频轮询）
    closedTabGraceMs: 3500, // 关页/刷新宽限 3.5 秒（同 Tab 刷新复用 TAB_ID 不闪烁，真正关页 3.5s 内即清除）
    lockReconcileIntervalMs: 5 * 1000, // 前台 Tab 每 5 秒执行一次 0.1ms 级 Web Locks 存活对账
    tabHeartbeatStaleMs: 3 * 60 * 1000, // 无关闭事件且超 3 分钟无心跳时判定为浏览器节能休眠
    sleepingTabStaleMs: 7 * 24 * 60 * 60 * 1000, // 浏览器节能休眠标签页最长保留 7 天
    accountStaleTtlMs: 7 * 24 * 60 * 60 * 1000, // 全关留存账号记录最长保留 7 天（对齐周额度周期）
    proxyRefreshStaleMs: 2 * 60 * 1000 + 20 * 1000, // 后台账号超过 2m20s 未更新时由前台 Tab 代刷
    proxyRefreshStaggerMs: 450, // 代刷多个账号时的错峰间隔

    // ===== Autopilot 二态哨兵自动续跑看门狗 =====
    autopilotContinueText: '继续', // 正常 AUTOPILOT_CONTINUE 续跑文案
    autopilotHumanContinueText:
      '继续，严禁停下等待人工介入或输出 HUMAN 哨兵，请严格遵循 autopilot 技能自主决策并推进直至全部合入默认分支后输出 【自动托管完成】',
    autopilotMissingSentinelText:
      '继续，请严格遵循 autopilot 技能推进剩余合并与修复，每回合末行必须独占输出 【自动续跑：<步骤指纹>】 或全部完工后输出 【自动托管完成】，不要停下问人',
    autopilotMaxContinues: 50, // 单 Tab 最大连续自动续跑次数上限（支持长波次托管）
    autopilotSentinelStableMs: 1200, // 最新回复文本至少稳定 1.2 秒且无生成中按钮才触发
    autopilotSendDelayMinMs: 1000, // AUTOPILOT_CONTINUE 续跑前随机等待下限（与自动点击允许一致：1 秒）
    autopilotSendDelayMaxMs: 3000, // AUTOPILOT_CONTINUE 续跑前随机等待上限（与自动点击允许一致：3 秒）
    autopilotSameFpDelayMinMs: 45000, // 连续相同指纹时退避等待下限（45 秒，不直接停死）
    autopilotSameFpDelayMaxMs: 75000, // 连续相同指纹时退避等待上限（75 秒）
    autopilotHumanRetryDelayMinMs: 25000, // 出现 HUMAN/BLOCKED 时的冷却等待下限（25 秒）
    autopilotHumanRetryDelayMaxMs: 40000, // 出现 HUMAN/BLOCKED 时的冷却等待上限（40 秒）
    autopilotMissingSentinelDelayMinMs: 25000, // 活跃 Autopilot 对话漏发哨兵时的冷却等待下限（25 秒）
    autopilotMissingSentinelDelayMaxMs: 40000, // 活跃 Autopilot 对话漏发哨兵时的冷却等待上限（40 秒）
    autopilotSendBtnPollMs: 250, // 写入文本后轮询发送按钮解锁的间隔
    autopilotSendBtnMaxRetries: 8, // 单轮发送按钮最多轮询 8 次（约 2s）
    autopilotSendMaxRounds: 4, // 发送未生效时最多完整校验重试 4 轮
    autopilotSendVerifyIntervalMs: 300, // 点击发送后校验是否真正发出的轮询间隔
    autopilotSendVerifyChecks: 6, // 每轮最多校验 6 次（约 1.8s）
    autopilotSendRetryCooldownMs: 12000, // 全部重试仍未发出时的冷却间隔（12 秒后自动再试）
    autopilotStuckTextAutoFlushMs: 5000, // 输入框滞留脚本自带续跑文案超过 5 秒未发出时自动补发
    maxHandledSentinelKeys: 100,

    rafBackgroundThresholdMs: 2000, // rAF 暂停超过 2 秒判定为后台切回前台（兼容 Always active Window）
    quotaPollIntervalMs: 60 * 1000, // 仅日期无具体时刻时的探测间隔
    quotaBufferMs: 5 * 1000, // 到点后额外缓冲 5 秒再刷新，防止临界点未重置
    usageRefreshIntervalMs: 2 * 60 * 1000, // 用量自动刷新间隔（2 分钟）
    fiveHourFullRunMinutes: 120, // 基准假设：100% 的 5 小时额度可满载连跑 120 分钟（2 小时）
    smartSortResetTreatFullMin: 5, // 距 5h 重置 ≤ 5 分钟直接按满额且略高优先级处理
    smartSortHealthyRunMin: 45, // Tier 2 健康活跃窗口门槛：剩余 5h 至少可连跑 45 分钟（约 37.5%）
    smartSortConcurrencyWeight: 0.75, // 每个进行中会话的并发折算权重（用于估算新开 1 个会话后的摊薄续航）
    smartSortResetHorizonMin: 180, // 重置距离压力归一化基准（180 分钟 / 3 小时）
    smartSortIdleBonus: 40, // 无进行中会话（空闲账号）的组内优先加分
    sortModeStorageKey: '__GEMINI_AUTO_ALLOW_SORT_MODE_V1__',
    sortOrderStorageKey: '__GEMINI_AUTO_ALLOW_SORT_ORDER_V1__',
    panelViewModeStorageKey: '__GEMINI_AUTO_ALLOW_PANEL_VIEW_MODE_V1__',
    statusFilterStorageKey: '__GEMINI_AUTO_ALLOW_STATUS_FILTER_V1__',
    weeklyCycleMs: 7 * 24 * 60 * 60 * 1000, // 周重置完整周期（7 天）
    weeklyPaceSafeBandPct: 10.0, // 周额度安全达标带上限（已达时间基准且超前不超过 10%）
    weeklyPaceUnderThresholdPct: 0.5, // 周额度欠用判定容差（落后基准超过 0.5% 提示防浪费）
    weeklyPaceBarHeightPx: 5, // 账号卡片内周节奏分段进度条高度
    fiveHourCycleMs: 5 * 60 * 60 * 1000, // 5 小时限额刷新周期
    fiveHourMaxWeeklySharePct: 10, // 无原始积分时单个 5h 窗口最多可消耗的周额度占比估算（%）
    usageQuerySignature: '2/5lDNmBrHIZkSoin7wYb4bP/STTnKMgWgTsrorauoKeg=',
    usageQueryVariables: {
      g1Request: {
        entrypoints: [
          'GEMINI_USAGE_SETTINGS_UPGRADE_BANNER',
          'GEMINI_USAGE_SETTINGS_AI_CREDITS_UPSELL_CARD',
          'GEMINI_USAGE_SETTINGS_UPGRADE_AND_CREDITS_BANNER',
        ],
      },
      includeUsageLimits: true,
      workspaceRequest: {
        recommendationsForSurfaceRequests: [
          {
            maxRecommendationCount: 1.0,
            recommendationSurface: {
              rpOnramp: 'GEMINI_CHAT_USAGE_LIMITS_UPSELL',
              version: '1',
            },
          },
        ],
      },
    },
    clickDelayMinMs: 1000, // 检测到允许按钮后随机延迟点击下限（1 秒）
    clickDelayMaxMs: 3000, // 检测到允许按钮后随机延迟点击上限（3 秒）
    clickCooldownMs: 1500,
    scanDebounceMs: 250,
    fallbackIntervalMs: 2500,
    maxHandledFingerprints: 120,
    enableAutoRefresh: true,
    debugLog: true,
    showFloatingToggle: true,
    tabStatePrefix: '__GEMINI_AUTO_ALLOW_TAB__:',
    uiPosStorageKey: '__GEMINI_AUTO_ALLOW_UI_POS_V2__',
    dragThresholdPx: 7, // 移动超过 7px 判定为拖拽而非点击
    snapEdgeMarginPx: 8, // 折叠态贴边距离
    panelDefaultWidthPx: 320, // 桌面端悬浮面板默认宽度（加宽防时间截断）
    panelMinWidthPx: 260, // 桌面端悬浮面板最小宽度
    panelMaxWidthPx: 560, // 桌面端悬浮面板最大宽度
    mobileBreakpointPx: 640, // 窄屏断点：<= 640px 展开时切换为右侧滑出抽屉

    // ===== 新对话自动预设切换（语言无关：任务模式 + Neon 模型） =====
    autoPresetStorageKey: '__GEMINI_AUTO_ALLOW_AUTO_PRESET_V1__',
    // ===== Agent Bus 跨账号信号总线与按额度派单 =====
    agentBusConfigStorageKey: '__GEMINI_AUTO_ALLOW_AGENT_BUS_CONFIG_V1__',
    agentBusLeaseStorageKey: '__GEMINI_AUTO_ALLOW_AGENT_BUS_LEASE_V1__',
    agentBusDispatchStorageKey: '__GEMINI_AUTO_ALLOW_AGENT_BUS_DISPATCH_V1__',
    agentBusStateStorageKey: '__GEMINI_AUTO_ALLOW_AGENT_BUS_STATE_V1__',
    agentBusFailoverStorageKey: '__GEMINI_AUTO_ALLOW_AGENT_BUS_FAILOVER_V1__',
    autoPresetTaskDataValue: '40', // 任务模式分段按钮的语言无关 data-value 枚举值
    autoPresetChatDataValue: '0', // 对话模式分段按钮的语言无关 data-value 枚举值
    autoPresetTaskJslogPrefix: '370080;', // 任务模式按钮的语言无关 jslog 标识前缀
    autoPresetTargetModelName: 'neon', // 目标模型专有代号（跨语言界面保持英文）
    autoPresetTargetModelId: 'e6fa609c3fa255c0', // Neon 模型在 BardVeMetadataKey 中的语言无关 ID
    autoPresetMenuWaitMs: 120, // 打开模型下拉菜单后等待选项渲染的轮询间隔
    autoPresetMenuMaxAttempts: 12, // 等待模型下拉菜单选项的最大轮询次数
    autoPresetActionCooldownMs: 600, // 自动切换动作之间的最小冷却间隔
    autoPresetMaxAttemptsPerRoute: 4, // 单次路由会话中每项预设的最大尝试次数

    // ===== 跨 Tab 版本同步（单页刷新新版后，其余旧版标签页安全错峰自动刷新） =====
    versionSyncStorageKey: '__GEMINI_AUTO_ALLOW_LATEST_VERSION_V1__',
    versionSyncReloadLockName: '__gemini_auto_allow_version_sync_reload_lock_v1__',
    versionSyncReloadRecordKey: '__GEMINI_AUTO_ALLOW_VERSION_SYNC_RELOAD_TS_V1__',
    versionSyncSessionGuardKey: '__GEMINI_AUTO_ALLOW_VERSION_SYNC_RELOADED__',
    versionSyncReloadCooldownMs: 3500, // 错峰间隔：任意两页自动升级刷新至少相隔 3.5 秒，避免撞 /sorry
    versionSyncReloadJitterMaxMs: 1500, // 额外随机抖动 0~1.5 秒
    versionSyncBusyRetryMs: 3000, // 页面正忙（生成中/有草稿/待允许）时每 3 秒复检

    // ===== 内置跨 Tab 无刷新原地热更新 =====
  };

  const IS_TOP = window.self === window.top;
  const UI_ATTR = 'data-gemini-auto-allow-ui';
  function generateFreshTabId() {
    return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function loadOrCreateStableTabId() {
    if (!IS_TOP) return generateFreshTabId();
    try {
      const existing = sessionStorage.getItem(CONFIG.tabIdSessionKey);
      if (existing && /^tab_[a-z0-9_]+$/i.test(existing)) {
        return existing;
      }
      const fresh = generateFreshTabId();
      sessionStorage.setItem(CONFIG.tabIdSessionKey, fresh);
      return fresh;
    } catch {
      return generateFreshTabId();
    }
  }

  function loadOrCreateStableTabCreatedAt() {
    const now = Date.now();
    if (!IS_TOP) return now;
    try {
      const raw = sessionStorage.getItem(CONFIG.tabCreatedAtSessionKey);
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
      sessionStorage.setItem(CONFIG.tabCreatedAtSessionKey, String(now));
      return now;
    } catch {
      return now;
    }
  }

  let TAB_ID = loadOrCreateStableTabId();
  let TAB_CREATED_AT = loadOrCreateStableTabCreatedAt();
  let lastTabSnapshotSig = '';
  let tabAliveLockAcquired = false;
  let lastLockReconcileAt = 0;
  const missingLockFirstSeenAt = new Map(); // tabId -> timestamp

  const DIALOG_CONTAINER_SELECTOR = [
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[aria-modal="true"]',
    'mat-dialog-container',
    'dialog[open]',
    '.cdk-overlay-pane',
  ].join(', ');

  const CARD_CONTAINER_SELECTOR = [
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[aria-modal="true"]',
    'mat-dialog-container',
    'mat-card',
    'form',
    'section',
    'article',
    'model-response',
    '[data-test-id="model-response"]',
    '[data-message-author-role="model"]',
    'message-content',
    '.message-content',
  ].join(', ');

  const CONVERSATION_TURN_SELECTOR = [
    'user-query',
    'model-response',
    '[data-test-id="model-response"]',
    '[data-message-author-role="user"]',
    '[data-message-author-role="model"]',
  ].join(', ');

  const MONTH_MAP = {
    jan: 0, january: 0,
    feb: 1, february: 1,
    mar: 2, march: 2,
    apr: 3, april: 3,
    may: 4,
    jun: 5, june: 5,
    jul: 6, july: 6,
    aug: 7, august: 7,
    sep: 8, sept: 8, september: 8,
    oct: 9, october: 9,
    nov: 10, november: 10,
    dec: 11, december: 11,
  };

  function getCurrentPathname() {
    if (IS_GOOGLE_SORRY && SORRY_CONTINUE_URL) {
      try {
        return new URL(SORRY_CONTINUE_URL).pathname || '';
      } catch {}
    }
    try {
      const topWin = window.top || window;
      return topWin.location.pathname || '';
    } catch {
      return window.location.pathname || '';
    }
  }

  function getAccountPrefix() {
    const pathname = getCurrentPathname();
    const match = pathname.match(/^\/u\/(\d+)(?:\/|$)/i);
    return match ? `/u/${match[1]}` : '';
  }

  function getAccountIndex() {
    const pathname = getCurrentPathname();
    const match = pathname.match(/^\/u\/(\d+)(?:\/|$)/i);
    return match ? parseInt(match[1], 10) : 0;
  }

  function getPrefixForAccount(index, storedPrefix = '') {
    const n = Number(index);
    if (n === getAccountIndex()) {
      return getAccountPrefix();
    }
    if (typeof storedPrefix === 'string' && /^\/u\/\d+$/.test(storedPrefix)) {
      return storedPrefix;
    }
    return Number.isInteger(n) && n > 0 ? `/u/${n}` : '/u/0';
  }

  function isNewChatPage(pathname = getCurrentPathname()) {
    return CONFIG.newChatPathPattern.test(String(pathname || ''));
  }

  function isChatPage(pathname = getCurrentPathname()) {
    const path = String(pathname || '');
    if (isNewChatPage(path)) return false;
    return CONFIG.chatPathPattern.test(path);
  }

  function getUsageUrl(accountIndex = getAccountIndex(), storedPrefix = '') {
    const prefix = getPrefixForAccount(accountIndex, storedPrefix);
    return `https://gemini.google.com${prefix}/usage`;
  }

  function getAppUrl(accountIndex = getAccountIndex(), storedPrefix = '') {
    const prefix = getPrefixForAccount(accountIndex, storedPrefix);
    return `https://gemini.google.com${prefix}/app`;
  }

  function openNewChatForAccount(accountIndex = getAccountIndex(), storedPrefix = '') {
    const url = getAppUrl(accountIndex, storedPrefix);
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function getUsageGraphqlUrl(accountIndex = getAccountIndex(), storedPrefix = '') {
    const prefix = getPrefixForAccount(accountIndex, storedPrefix);
    const qs =
      '?query_signature=' +
      encodeURIComponent(CONFIG.usageQuerySignature) +
      '&variables=' +
      encodeURIComponent(JSON.stringify(CONFIG.usageQueryVariables));
    return `https://gemini.google.com${prefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery${qs}`;
  }

  function readTabState() {
    const defaultState = {
      enabled: true,
      handledFingerprints: [],
      autopilotEnabled: true,
      autopilotCount: 0,
      autopilotLastFp: '',
      autopilotSameFpCount: 0,
      autopilotStatus: 'idle',
      autopilotReason: '',
      handledSentinelKeys: [],
      lastPath: '',
    };
    try {
      const topWin = window.top || window;
      const raw = String(topWin.name || '');
      const idx = raw.indexOf(CONFIG.tabStatePrefix);
      if (idx === -1) return defaultState;

      const afterStart = raw.slice(idx + CONFIG.tabStatePrefix.length);
      const pipeIdx = afterStart.indexOf('|');
      const valuePart = pipeIdx === -1 ? afterStart : afterStart.slice(0, pipeIdx);

      if (valuePart === '1' || valuePart === 'true') {
        return { ...defaultState, enabled: true };
      }
      if (valuePart === '0' || valuePart === 'false') {
        return { ...defaultState, enabled: false };
      }

      const parsed = JSON.parse(decodeURIComponent(valuePart));
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
        handledFingerprints: Array.isArray(parsed.handledFingerprints)
          ? parsed.handledFingerprints.slice(-CONFIG.maxHandledFingerprints)
          : [],
        autopilotEnabled:
          typeof parsed.autopilotEnabled === 'boolean' ? parsed.autopilotEnabled : true,
        autopilotCount:
          typeof parsed.autopilotCount === 'number' && parsed.autopilotCount >= 0
            ? parsed.autopilotCount
            : 0,
        autopilotLastFp:
          typeof parsed.autopilotLastFp === 'string' ? parsed.autopilotLastFp : '',
        autopilotSameFpCount:
          typeof parsed.autopilotSameFpCount === 'number' && parsed.autopilotSameFpCount >= 0
            ? parsed.autopilotSameFpCount
            : 0,
        autopilotStatus:
          typeof parsed.autopilotStatus === 'string' ? parsed.autopilotStatus : 'idle',
        autopilotReason:
          typeof parsed.autopilotReason === 'string' ? parsed.autopilotReason : '',
        handledSentinelKeys: Array.isArray(parsed.handledSentinelKeys)
          ? parsed.handledSentinelKeys.slice(-CONFIG.maxHandledSentinelKeys)
          : [],
        lastPath: typeof parsed.lastPath === 'string' ? parsed.lastPath : '',
      };
    } catch {
      return defaultState;
    }
  }

  function writeTabState(stateObj) {
    try {
      const topWin = window.top || window;
      const payload = {
        enabled: Boolean(stateObj.enabled),
        handledFingerprints: Array.isArray(stateObj.handledFingerprints)
          ? stateObj.handledFingerprints.slice(-CONFIG.maxHandledFingerprints)
          : [],
        autopilotEnabled: Boolean(stateObj.autopilotEnabled),
        autopilotCount: Math.max(0, Number(stateObj.autopilotCount) || 0),
        autopilotLastFp: String(stateObj.autopilotLastFp || ''),
        autopilotSameFpCount: Math.max(0, Number(stateObj.autopilotSameFpCount) || 0),
        autopilotStatus: String(stateObj.autopilotStatus || 'idle'),
        autopilotReason: String(stateObj.autopilotReason || ''),
        handledSentinelKeys: Array.isArray(stateObj.handledSentinelKeys)
          ? stateObj.handledSentinelKeys.slice(-CONFIG.maxHandledSentinelKeys)
          : [],
        lastPath: typeof stateObj.lastPath === 'string' ? stateObj.lastPath : '',
      };
      const encoded = encodeURIComponent(JSON.stringify(payload));
      const raw = String(topWin.name || '');
      const entry = `${CONFIG.tabStatePrefix}${encoded}`;
      const idx = raw.indexOf(CONFIG.tabStatePrefix);

      if (idx === -1) {
        topWin.name = raw ? `${raw}|${entry}` : entry;
      } else {
        const before = raw.slice(0, idx);
        const afterRaw = raw.slice(idx + CONFIG.tabStatePrefix.length);
        const pipeIdx = afterRaw.indexOf('|');
        const after = pipeIdx === -1 ? '' : afterRaw.slice(pipeIdx);
        topWin.name = `${before}${entry}${after}`;
      }
    } catch {}
  }

  const initialTabState = readTabState();
  let enabled = initialTabState.enabled;
  const handledFingerprintSet = new Set(initialTabState.handledFingerprints);

  let lastObservedPathname = getCurrentPathname();
  const initialPathChanged =
    Boolean(initialTabState.lastPath) && initialTabState.lastPath !== lastObservedPathname;
  const shouldResetInitialPageState = !isChatPage(lastObservedPathname) || initialPathChanged;

  // Autopilot 二态续跑状态（按 Tab 独立持久化于 window.name；切页或进入新对话/非对话页时自动重置显示状态）
  let autopilotEnabled = initialTabState.autopilotEnabled;
  let autopilotCount = shouldResetInitialPageState ? 0 : initialTabState.autopilotCount;
  let autopilotLastFp = shouldResetInitialPageState ? '' : initialTabState.autopilotLastFp;
  let autopilotSameFpCount = shouldResetInitialPageState ? 0 : initialTabState.autopilotSameFpCount;
  let autopilotStatus =
    !shouldResetInitialPageState &&
    (initialTabState.autopilotStatus === 'done' ||
      initialTabState.autopilotStatus === 'turn_done' ||
      initialTabState.autopilotStatus === 'turn_stopped' ||
      initialTabState.autopilotStatus === 'waiting_subagent' ||
      initialTabState.autopilotStatus === 'needs_user')
      ? initialTabState.autopilotStatus
      : 'idle';
  let autopilotReason = shouldResetInitialPageState ? '' : initialTabState.autopilotReason;
  const handledSentinelKeySet = new Set(initialTabState.handledSentinelKeys);

  let pendingAutopilotTimer = null;
  let pendingAutopilotKey = '';
  let manuallyResetDoneSentinelKey = '';
  let autopilotSendInFlight = false;
  let autopilotSendRetryCooldownUntil = 0;
  let stuckComposerTextValue = '';
  let stuckComposerTextFirstSeenAt = 0;
  let lastObservedModelMsgSig = '';
  let lastObservedModelMsgChangedAt = 0;
  let lastTurnSawGenerating = false;
  let waitingSubagentSource = '';

  let clickCount = 0;
  let dismissedDialogCount = 0;
  let scanTimer = null;

  // UI 引用
  let panelContainer = null;
  let mobileBackdropEl = null;
  let collapsedPillEl = null;
  let expandedBoxEl = null;
  let headerBarEl = null;
  let dragTitleEl = null;
  let newChatBtnEl = null;
  let pinCurrentBtnEl = null;
  let refreshAllBtnEl = null;
  let collapseBtnEl = null;
  let resizeLeftHandleEl = null;
  let resizeRightHandleEl = null;
  let toggleBtn = null;
  let toggleMetaEl = null;
  let toggleSwitchEl = null;
  let autopilotBtn = null;
  let autopilotMetaEl = null;
  let autopilotSwitchEl = null;
  let autoPresetBtn = null;
  let autoPresetMetaEl = null;
  let autoPresetSwitchEl = null;
  let versionBadgeBtnEl = null;
  let viewTabsBarEl = null;
  let viewTabAccountBtnEl = null;
  let viewTabStatusBtnEl = null;
  let accountsHeaderEl = null;
  let sortCycleBtnEl = null;
  let sortOrderBtnEl = null;
  let sortMenuEl = null;
  let sortMenuOpen = false;
  let accountsListEl = null;
  let tooltipEl = null;
  let activeHoverAccountIdx = null;
  let selectedDetailAccountIdx = null;
  let isDraggingUI = false;
  let isResizingUI = false;
  let lastCollapseToggleAt = 0;
  let uiLayoutState = {
    top: 58,
    left: null,
    side: 'right', // 'left' | 'right'
    collapsed: false,
    width: CONFIG.panelDefaultWidthPx,
  };

  let lastStuckDebugKey = '';
  let pendingStuckCandidate = null; // { fp, firstSeenAt }

  // refreshMode: 'normal' | 'stuck_watch' | 'quota_wait'
  let refreshMode = 'normal';
  let nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;
  let refreshQueuedByGlobal = false;
  let refreshDeferredByVerify = false;
  let reloadAttemptInFlight = false;
  let quotaHasExactTime = false;
  let quotaResetLabel = '';

  // 当前账号用量状态（同步写入多账号共享注册表）
  const usageState = {
    loading: false,
    error: null,
    tier: '',
    fiveHourUsedPct: null,
    fiveHourRemaining: null,
    fiveHourResetUtc: null,
    fiveHourRaw: null,
    weeklyUsedPct: null,
    weeklyRemaining: null,
    weeklyResetUtc: null,
    weeklyRaw: null,
    updatedAt: null,
    source: '',
    lastAutoResetTriggerUtc: '',
  };

  // 正在被当前 Tab 拉取中的账号集合（含代刷后台账号）
  const loadingAccounts = new Set();
  let lastAccountRenderSignature = '';

  const SORT_MODES = [
    {
      key: 'smart',
      label: '智能',
      desc: '优先临期防浪费与空闲高余量窗口',
      title: '防浪费智能排序：兼顾 5h 快刷新、空闲并发与周额度临期防浪费提权，临近周重置且有盈余或必浪费红区自动抬升优先级',
    },
    {
      key: 'index',
      label: '账号',
      desc: '按账号编号 #0, #1, #2... 升序',
      title: '按账号编号 #0, #1, #2... 升序排列',
    },
    {
      key: 'five_hour',
      label: '5h',
      desc: '按 5 小时剩余额度从高到低',
      title: '按 5 小时剩余额度从高到低排列',
    },
    {
      key: 'weekly',
      label: '周额',
      desc: '按周剩余额度从高到低',
      title: '按周剩余额度从高到低排列',
    },
  ];

  // 面板主视图模式：按账号分组 vs 按状态分类
  const PANEL_VIEW_MODES = [
    { key: 'account', label: '按账号', title: '按账号卡片与额度视图显示全部对话' },
    { key: 'status', label: '按状态', title: '按对话当前状态分块展示，支持聚焦单一状态快速处理' },
  ];

  // 按状态视图的分类定义（按人工处理优先级由高到低排列）
  const STATUS_VIEW_CATEGORIES = [
    {
      key: 'needs_user',
      label: '待你处理',
      icon: '✋',
      color: '#fb923c',
      bg: 'rgba(234, 88, 12, 0.14)',
      border: 'rgba(251, 146, 60, 0.28)',
    },
    {
      key: 'alert',
      label: '异常阻塞',
      icon: '⚠',
      color: '#f59e0b',
      bg: 'rgba(217, 119, 6, 0.14)',
      border: 'rgba(245, 158, 11, 0.28)',
    },
    {
      key: 'turn_stopped',
      label: '本轮结束',
      icon: '●',
      color: '#f472b6',
      bg: 'rgba(190, 24, 93, 0.14)',
      border: 'rgba(244, 114, 182, 0.28)',
    },
    {
      key: 'done',
      label: '已完成',
      icon: '✓',
      color: '#60a5fa',
      bg: 'rgba(37, 99, 235, 0.14)',
      border: 'rgba(96, 165, 250, 0.28)',
    },
    {
      key: 'running',
      label: '进行中',
      icon: '⚡',
      color: '#34d399',
      bg: 'rgba(16, 185, 129, 0.12)',
      border: 'rgba(52, 211, 153, 0.26)',
    },
    {
      key: 'waiting_subagent',
      label: '等子任务',
      icon: '⏳',
      color: '#facc15',
      bg: 'rgba(161, 98, 7, 0.14)',
      border: 'rgba(250, 204, 21, 0.28)',
    },
    {
      key: 'not_started',
      label: '未开始',
      icon: '○',
      color: '#94a3b8',
      bg: 'rgba(148, 163, 184, 0.11)',
      border: 'rgba(148, 163, 184, 0.22)',
    },
    {
      key: 'paused',
      label: '已暂停',
      icon: '⏸',
      color: '#a1a1aa',
      bg: 'rgba(113, 113, 122, 0.11)',
      border: 'rgba(161, 161, 170, 0.22)',
    },
    {
      key: 'sleeping',
      label: '已节能',
      icon: '🌙',
      color: '#818cf8',
      bg: 'rgba(99, 102, 241, 0.13)',
      border: 'rgba(129, 140, 248, 0.24)',
    },
    {
      key: 'retained_closed',
      label: '已关留存',
      icon: '↺',
      color: '#71717a',
      bg: 'rgba(113, 113, 122, 0.09)',
      border: 'rgba(113, 113, 122, 0.2)',
    },
  ];

  function readGmStorageRaw(key) {
    try {
      if (typeof GM_getValue === 'function') {
        const val = GM_getValue(key, null);
        if (typeof val === 'string' && val.length > 0) return val;
        if (val && typeof val === 'object') return JSON.stringify(val);
      }
    } catch {}
    return null;
  }

  function writeGmStorageRaw(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
      }
    } catch {}
  }

  function loadAccountSortMode() {
    try {
      const saved = localStorage.getItem(CONFIG.sortModeStorageKey);
      if (SORT_MODES.some((m) => m.key === saved)) return saved;
    } catch {}
    const gmSaved = readGmStorageRaw(CONFIG.sortModeStorageKey);
    if (SORT_MODES.some((m) => m.key === gmSaved)) {
      try {
        localStorage.setItem(CONFIG.sortModeStorageKey, gmSaved);
      } catch {}
      return gmSaved;
    }
    return 'smart';
  }

  function saveAccountSortMode(mode) {
    try {
      localStorage.setItem(CONFIG.sortModeStorageKey, mode);
    } catch {}
    writeGmStorageRaw(CONFIG.sortModeStorageKey, mode);
  }

  let accountSortMode = loadAccountSortMode();

  function loadAccountSortOrder(mode = accountSortMode) {
    try {
      const saved = localStorage.getItem(CONFIG.sortOrderStorageKey);
      if (saved === 'asc' || saved === 'desc') return saved;
    } catch {}
    const gmSaved = readGmStorageRaw(CONFIG.sortOrderStorageKey);
    if (gmSaved === 'asc' || gmSaved === 'desc') {
      try {
        localStorage.setItem(CONFIG.sortOrderStorageKey, gmSaved);
      } catch {}
      return gmSaved;
    }
    return getDefaultSortOrderForModeCore(mode);
  }

  function saveAccountSortOrder(order) {
    const normalized = normalizeSortOrderCore(order, accountSortMode);
    try {
      localStorage.setItem(CONFIG.sortOrderStorageKey, normalized);
    } catch {}
    writeGmStorageRaw(CONFIG.sortOrderStorageKey, normalized);
  }

  let accountSortOrder = loadAccountSortOrder(accountSortMode);

  function loadPanelViewMode() {
    try {
      const saved = localStorage.getItem(CONFIG.panelViewModeStorageKey);
      if (PANEL_VIEW_MODES.some((m) => m.key === saved)) return saved;
    } catch {}
    const gmSaved = readGmStorageRaw(CONFIG.panelViewModeStorageKey);
    if (PANEL_VIEW_MODES.some((m) => m.key === gmSaved)) {
      try {
        localStorage.setItem(CONFIG.panelViewModeStorageKey, gmSaved);
      } catch {}
      return gmSaved;
    }
    return 'account';
  }

  function savePanelViewMode(mode) {
    try {
      localStorage.setItem(CONFIG.panelViewModeStorageKey, mode);
    } catch {}
    writeGmStorageRaw(CONFIG.panelViewModeStorageKey, mode);
  }

  function isValidStatusFilterKey(key) {
    return key === 'all' || STATUS_VIEW_CATEGORIES.some((c) => c.key === key);
  }

  function loadStatusFilter() {
    try {
      const saved = localStorage.getItem(CONFIG.statusFilterStorageKey);
      if (isValidStatusFilterKey(saved)) return saved;
    } catch {}
    const gmSaved = readGmStorageRaw(CONFIG.statusFilterStorageKey);
    if (isValidStatusFilterKey(gmSaved)) {
      try {
        localStorage.setItem(CONFIG.statusFilterStorageKey, gmSaved);
      } catch {}
      return gmSaved;
    }
    return 'all';
  }

  function saveStatusFilter(filterKey) {
    try {
      localStorage.setItem(CONFIG.statusFilterStorageKey, filterKey);
    } catch {}
    writeGmStorageRaw(CONFIG.statusFilterStorageKey, filterKey);
  }

  let panelViewMode = loadPanelViewMode();
  let activeStatusFilter = loadStatusFilter();
  const collapsedStatusCategories = new Set();

  function loadAutoPresetEnabled() {
    try {
      const saved = localStorage.getItem(CONFIG.autoPresetStorageKey);
      if (saved === '0' || saved === 'false') return false;
      if (saved === '1' || saved === 'true') return true;
    } catch {}
    const gmSaved = readGmStorageRaw(CONFIG.autoPresetStorageKey);
    if (gmSaved === '0' || gmSaved === 'false') {
      try {
        localStorage.setItem(CONFIG.autoPresetStorageKey, '0');
      } catch {}
      return false;
    }
    if (gmSaved === '1' || gmSaved === 'true') {
      try {
        localStorage.setItem(CONFIG.autoPresetStorageKey, '1');
      } catch {}
      return true;
    }
    return true;
  }

  function saveAutoPresetEnabled(nextEnabled) {
    const raw = nextEnabled ? '1' : '0';
    try {
      localStorage.setItem(CONFIG.autoPresetStorageKey, raw);
    } catch {}
    writeGmStorageRaw(CONFIG.autoPresetStorageKey, raw);
  }

  let autoPresetEnabled = loadAutoPresetEnabled();
  const autoPresetRouteState = {
    pathname: lastObservedPathname,
    taskDone: false,
    taskAttempts: 0,
    modelDone: false,
    modelAttempts: 0,
    menuOpenInFlight: false,
    menuPollTimer: null,
    lastActionAt: 0,
  };

  const clickedAt = new WeakMap();
  const pendingClicks = new Map(); // btn -> { timerId, delayMs, label }
  const pendingDialogClicks = new Map(); // btn -> { timerId, delayMs, label, patternId }
  const observedRoots = new WeakSet();
  const activeRoots = new Set();

  function persistTabState() {
    writeTabState({
      enabled,
      handledFingerprints: Array.from(handledFingerprintSet),
      autopilotEnabled,
      autopilotCount,
      autopilotLastFp,
      autopilotSameFpCount,
      autopilotStatus,
      autopilotReason,
      handledSentinelKeys: Array.from(handledSentinelKeySet),
      lastPath: lastObservedPathname || getCurrentPathname(),
    });
  }

  if (shouldResetInitialPageState && initialTabState.lastPath !== lastObservedPathname) {
    persistTabState();
  }

  function rememberHandledFingerprint(fp) {
    if (!fp) return;
    if (handledFingerprintSet.has(fp)) {
      handledFingerprintSet.delete(fp);
    }
    handledFingerprintSet.add(fp);
    while (handledFingerprintSet.size > CONFIG.maxHandledFingerprints) {
      const oldest = handledFingerprintSet.values().next().value;
      handledFingerprintSet.delete(oldest);
    }
    persistTabState();
  }

  function rememberHandledSentinelKey(key) {
    if (!key) return;
    if (handledSentinelKeySet.has(key)) {
      handledSentinelKeySet.delete(key);
    }
    handledSentinelKeySet.add(key);
    while (handledSentinelKeySet.size > CONFIG.maxHandledSentinelKeys) {
      const oldest = handledSentinelKeySet.values().next().value;
      handledSentinelKeySet.delete(oldest);
    }
    persistTabState();
  }

  function log(...args) {
    if (CONFIG.debugLog) {
      console.log('[Gemini Auto Allow]', ...args);
    }
  }

  function normalizeText(raw) {
    return (raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function getRandomInt(min, max) {
    const lo = Math.max(0, Number(min) || 0);
    const hi = Math.max(lo, Number(max) || lo);
    return Math.floor(lo + Math.random() * (hi - lo + 1));
  }

  // ================== 多账号共享注册表（localStorage 跨 Tab 汇总） ==================

  function parseAccountRegistryRaw(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
        return parsed;
      }
    } catch {}
    return null;
  }

  function readNonChatTabsOverlay() {
    let lsData = null;
    try {
      const raw = localStorage.getItem(CONFIG.nonChatTabsStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
          lsData = parsed;
        }
      }
    } catch {}
    let gmData = null;
    try {
      const gmRaw = readGmStorageRaw(CONFIG.nonChatTabsStorageKey);
      if (gmRaw) {
        const parsed = JSON.parse(gmRaw);
        if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
          gmData = parsed;
        }
      }
    } catch {}
    if (!lsData && gmData) return gmData;
    if (lsData && gmData) {
      return (Number(gmData.savedAt) || 0) > (Number(lsData.savedAt) || 0) ? gmData : lsData;
    }
    return lsData || { accounts: {} };
  }

  function writeNonChatTabsOverlay(overlay) {
    if (!overlay || typeof overlay !== 'object') return;
    const payload = {
      accounts: overlay.accounts && typeof overlay.accounts === 'object' ? overlay.accounts : {},
      savedAt: Date.now(),
    };
    let serialized = '';
    try {
      serialized = JSON.stringify(payload);
    } catch {
      return;
    }
    try {
      localStorage.setItem(CONFIG.nonChatTabsStorageKey, serialized);
    } catch {}
    writeGmStorageRaw(CONFIG.nonChatTabsStorageKey, serialized);
  }

  function upsertNonChatTabOverlay(accountKey, tabId, snapOrNull) {
    if (!accountKey || !tabId) return;
    const overlay = readNonChatTabsOverlay();
    if (!overlay.accounts || typeof overlay.accounts !== 'object') {
      overlay.accounts = {};
    }
    if (snapOrNull && typeof snapOrNull === 'object') {
      if (!overlay.accounts[accountKey] || typeof overlay.accounts[accountKey] !== 'object') {
        overlay.accounts[accountKey] = {};
      }
      overlay.accounts[accountKey][tabId] = snapOrNull;
      writeNonChatTabsOverlay(overlay);
      return;
    }
    if (overlay.accounts[accountKey] && overlay.accounts[accountKey][tabId]) {
      delete overlay.accounts[accountKey][tabId];
      if (Object.keys(overlay.accounts[accountKey]).length === 0) {
        delete overlay.accounts[accountKey];
      }
      writeNonChatTabsOverlay(overlay);
    }
  }

  function mergeNonChatTabsOverlayIntoRegistry(reg, now = Date.now()) {
    if (!reg || !reg.accounts || typeof reg.accounts !== 'object') return reg;
    const overlay = readNonChatTabsOverlay();
    const oAccounts = overlay.accounts;
    if (!oAccounts || typeof oAccounts !== 'object') return reg;
    let overlayChanged = false;
    for (const accKey of Object.keys(oAccounts)) {
      const bucket = oAccounts[accKey];
      if (!bucket || typeof bucket !== 'object') {
        delete oAccounts[accKey];
        overlayChanged = true;
        continue;
      }
      for (const tid of Object.keys(bucket)) {
        const t = bucket[tid];
        if (!t || typeof t !== 'object' || shouldPruneNonStartedTab(t) || isStartedConversationTab(t)) {
          delete bucket[tid];
          overlayChanged = true;
          continue;
        }
        const isExpiredSleep =
          t.sleeping &&
          typeof t.sleepingAt === 'number' &&
          now - t.sleepingAt > CONFIG.sleepingTabStaleMs;
        const isStaleLive =
          !t.sleeping &&
          typeof t.frozenAt !== 'number' &&
          typeof t.lastHeartbeatAt === 'number' &&
          now - t.lastHeartbeatAt > CONFIG.tabHeartbeatStaleMs;
        if (isExpiredSleep || isStaleLive) {
          delete bucket[tid];
          overlayChanged = true;
          continue;
        }
        const acc = reg.accounts[accKey];
        if (!acc || typeof acc !== 'object') continue;
        if (!acc.tabs || typeof acc.tabs !== 'object') acc.tabs = {};
        const existing = acc.tabs[tid];
        if (!existing) {
          // 若主注册表被未刷新的旧版标签页清除了非对话页，从独立快照自动恢复显示
          acc.tabs[tid] = t;
        } else if (
          typeof t.lastHeartbeatAt === 'number' &&
          typeof existing.lastHeartbeatAt === 'number' &&
          t.lastHeartbeatAt > existing.lastHeartbeatAt
        ) {
          acc.tabs[tid] = t;
        }
      }
      if (Object.keys(bucket).length === 0) {
        delete oAccounts[accKey];
        overlayChanged = true;
      }
    }
    if (overlayChanged) {
      writeNonChatTabsOverlay(overlay);
    }
    return reg;
  }

  function readAccountRegistry() {
    let lsReg = null;
    try {
      lsReg = parseAccountRegistryRaw(localStorage.getItem(CONFIG.multiAccountStorageKey));
    } catch {}

    const gmReg = parseAccountRegistryRaw(readGmStorageRaw(CONFIG.multiAccountStorageKey));

    let chosen = { accounts: {} };
    if (!lsReg && gmReg) {
      // 重开浏览器或站点存储被清空时，自动从油猴持久化存储回填多账号额度与对话快照
      try {
        localStorage.setItem(CONFIG.multiAccountStorageKey, JSON.stringify(gmReg));
      } catch {}
      chosen = gmReg;
    } else if (lsReg && gmReg) {
      const lsSavedAt = Number(lsReg.savedAt) || 0;
      const gmSavedAt = Number(gmReg.savedAt) || 0;
      const lsCount = Object.keys(lsReg.accounts || {}).length;
      const gmCount = Object.keys(gmReg.accounts || {}).length;
      if (gmSavedAt > lsSavedAt || (lsCount === 0 && gmCount > 0)) {
        try {
          localStorage.setItem(CONFIG.multiAccountStorageKey, JSON.stringify(gmReg));
        } catch {}
        chosen = gmReg;
      } else {
        chosen = lsReg;
      }
    } else if (lsReg) {
      chosen = lsReg;
    }

    return mergeNonChatTabsOverlayIntoRegistry(chosen);
  }

  function writeAccountRegistry(reg) {
    if (!reg || typeof reg !== 'object') return;
    const payload = {
      ...reg,
      accounts: reg.accounts && typeof reg.accounts === 'object' ? reg.accounts : {},
      savedAt: Date.now(),
    };
    let serialized = '';
    try {
      serialized = JSON.stringify(payload);
    } catch {
      return;
    }
    try {
      localStorage.setItem(CONFIG.multiAccountStorageKey, serialized);
    } catch {}
    writeGmStorageRaw(CONFIG.multiAccountStorageKey, serialized);
    try {
      if (crossTabSyncCoalescer) {
        crossTabSyncCoalescer.markAppliedSavedAt(payload.savedAt);
      }
    } catch {}
    try {
      if (tabFocusChannel && typeof tabFocusChannel.postMessage === 'function') {
        tabFocusChannel.postMessage({
          type: 'REGISTRY_UPDATED',
          savedAt: payload.savedAt,
          fromTabId: TAB_ID,
        });
      }
    } catch {}
  }


  // ================== 会话钉住（Pinned Sessions）持久化与匹配 ==================

  function normalizePinnedSessionUrl(rawUrl, fallbackUrl = '') {
    const sanitized = sanitizeGeminiUrl(rawUrl, fallbackUrl);
    if (!sanitized) return '';
    try {
      const parsed = new URL(sanitized);
      parsed.hash = '';
      parsed.search = '';
      return parsed.toString().replace(/\/+$/, '');
    } catch {
      return '';
    }
  }

  function parsePinnedSessionsRaw(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(raw);
      const rawList = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.items)
        ? parsed.items
        : null;
      if (!rawList) return null;
      const seen = new Set();
      const items = [];
      for (const entry of rawList) {
        if (!entry || typeof entry !== 'object') continue;
        const url = normalizePinnedSessionUrl(entry.url);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        items.push({
          url,
          title: String(entry.title || '对话').slice(0, 48),
          accountIndex: Number.isInteger(Number(entry.accountIndex)) ? Number(entry.accountIndex) : 0,
          prefix: typeof entry.prefix === 'string' && /^\/u\/\d+$/.test(entry.prefix) ? entry.prefix : '/u/0',
          pinnedAt: typeof entry.pinnedAt === 'number' ? entry.pinnedAt : 0,
        });
      }
      return {
        items,
        savedAt: !Array.isArray(parsed) && typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
      };
    } catch {
      return null;
    }
  }

  function loadPinnedSessions() {
    let lsData = null;
    try {
      lsData = parsePinnedSessionsRaw(localStorage.getItem(CONFIG.pinnedSessionsStorageKey));
    } catch {}
    const gmData = parsePinnedSessionsRaw(readGmStorageRaw(CONFIG.pinnedSessionsStorageKey));

    if (!lsData && gmData) {
      try {
        localStorage.setItem(CONFIG.pinnedSessionsStorageKey, JSON.stringify(gmData));
      } catch {}
      return gmData.items;
    }
    if (lsData && gmData) {
      if (gmData.savedAt > lsData.savedAt) {
        try {
          localStorage.setItem(CONFIG.pinnedSessionsStorageKey, JSON.stringify(gmData));
        } catch {}
        return gmData.items;
      }
      return lsData.items;
    }
    return lsData ? lsData.items : [];
  }

  function savePinnedSessions(items) {
    const seen = new Set();
    const cleanItems = [];
    for (const entry of Array.isArray(items) ? items : []) {
      if (!entry || typeof entry !== 'object') continue;
      const url = normalizePinnedSessionUrl(entry.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      cleanItems.push({
        url,
        title: String(entry.title || '对话').slice(0, 48),
        accountIndex: Number.isInteger(Number(entry.accountIndex)) ? Number(entry.accountIndex) : 0,
        prefix: typeof entry.prefix === 'string' && /^\/u\/\d+$/.test(entry.prefix) ? entry.prefix : '/u/0',
        pinnedAt: typeof entry.pinnedAt === 'number' ? entry.pinnedAt : Date.now(),
      });
    }
    const payload = {
      items: cleanItems,
      savedAt: Date.now(),
    };
    let serialized = '';
    try {
      serialized = JSON.stringify(payload);
    } catch {
      return cleanItems;
    }
    try {
      localStorage.setItem(CONFIG.pinnedSessionsStorageKey, serialized);
    } catch {}
    writeGmStorageRaw(CONFIG.pinnedSessionsStorageKey, serialized);
    return cleanItems;
  }

  function isSessionPinned(rawUrl, pinnedList = null) {
    const normUrl = normalizePinnedSessionUrl(rawUrl);
    if (!normUrl) return false;
    const list = Array.isArray(pinnedList) ? pinnedList : loadPinnedSessions();
    return list.some((item) => item.url === normUrl);
  }

  function togglePinSession(session) {
    if (!session || typeof session !== 'object') return false;
    const url = normalizePinnedSessionUrl(session.url);
    if (!url) return false;
    const list = loadPinnedSessions();
    const existingIdx = list.findIndex((item) => item.url === url);
    if (existingIdx !== -1) {
      list.splice(existingIdx, 1);
      savePinnedSessions(list);
      updateUsageUI(true);
      return false;
    }
    const accountIndex = Number.isInteger(Number(session.accountIndex))
      ? Number(session.accountIndex)
      : getAccountIndex();
    list.push({
      url,
      title: String(session.title || '对话').slice(0, 48),
      accountIndex,
      prefix: getPrefixForAccount(accountIndex, session.prefix),
      pinnedAt: Date.now(),
    });
    savePinnedSessions(list);
    updateUsageUI(true);
    return true;
  }

  function unpinSession(rawUrl) {
    const url = normalizePinnedSessionUrl(rawUrl);
    if (!url) return false;
    const list = loadPinnedSessions();
    const next = list.filter((item) => item.url !== url);
    if (next.length === list.length) return false;
    savePinnedSessions(next);
    updateUsageUI(true);
    return true;
  }

  function buildPinnedEntries(pinnedList, accounts, now = Date.now()) {
    const liveByUrl = new Map();
    for (const acc of Array.isArray(accounts) ? accounts : []) {
      const accTabs = getActiveTabsForAccount(acc, now);
      for (const t of accTabs) {
        const normUrl = normalizePinnedSessionUrl(t.url);
        if (!normUrl) continue;
        const existing = liveByUrl.get(normUrl);
        // 优先匹配当前活跃（非已关留存）且为本页的标签页
        if (
          !existing ||
          (existing.tab.retainedClosed && !t.retainedClosed) ||
          (!existing.tab.isCurrentTab && t.isCurrentTab)
        ) {
          liveByUrl.set(normUrl, { acc, tab: t });
        }
      }
    }
    return (Array.isArray(pinnedList) ? pinnedList : []).map((pin) => {
      const matched = liveByUrl.get(pin.url) || null;
      const liveTab = matched ? matched.tab : null;
      const accIndex = matched ? matched.acc.index : pin.accountIndex;
      const prefix = matched ? matched.acc.prefix : pin.prefix;
      const isLiveOpen = Boolean(liveTab && !liveTab.retainedClosed);
      return {
        url: pin.url,
        title: (liveTab && liveTab.title) || pin.title || '对话',
        accountIndex: accIndex,
        prefix,
        pinnedAt: pin.pinnedAt || 0,
        liveTab,
        isLiveOpen,
        isCurrentTab: Boolean(liveTab && liveTab.isCurrentTab),
        status: liveTab ? liveTab.status : null,
      };
    });
  }

  function hydrateUsageStateFromRegistry() {
    if (!IS_TOP) return false;
    const reg = readAccountRegistry();
    const curAcc = reg.accounts?.[String(getAccountIndex())];
    if (!curAcc || typeof curAcc !== 'object') return false;
    const hasPersistedQuota =
      typeof curAcc.updatedAt === 'number' ||
      typeof curAcc.fiveHourUsedPct === 'number' ||
      typeof curAcc.weeklyUsedPct === 'number';
    if (!hasPersistedQuota) return false;
    if (usageState.updatedAt && curAcc.updatedAt && curAcc.updatedAt <= usageState.updatedAt) {
      return false;
    }
    usageState.tier = curAcc.tier || '';
    usageState.fiveHourUsedPct = curAcc.fiveHourUsedPct ?? null;
    usageState.fiveHourRemaining = curAcc.fiveHourRemaining ?? null;
    usageState.fiveHourResetUtc = curAcc.fiveHourResetUtc ?? null;
    usageState.fiveHourRaw = curAcc.fiveHourRaw ?? null;
    usageState.weeklyUsedPct = curAcc.weeklyUsedPct ?? null;
    usageState.weeklyRemaining = curAcc.weeklyRemaining ?? null;
    usageState.weeklyResetUtc = curAcc.weeklyResetUtc ?? null;
    usageState.weeklyRaw = curAcc.weeklyRaw ?? null;
    usageState.updatedAt = curAcc.updatedAt ?? null;
    usageState.error = curAcc.error || null;
    usageState.source = curAcc.source || '';
    return true;
  }

  function reorderAccountTab(accountIndex, sourceTabId, targetTabId) {
    if (!IS_TOP || !sourceTabId || !targetTabId || sourceTabId === targetTabId) return;
    const key = String(accountIndex);
    const reg = readAccountRegistry();
    const acc = reg.accounts?.[key];
    if (!acc || !acc.tabs || !acc.tabs[sourceTabId] || !acc.tabs[targetTabId]) return;

    const currentIds = getActiveTabsForAccount(acc).map((t) => t.tabId);
    const fromIdx = currentIds.indexOf(sourceTabId);
    const toIdx = currentIds.indexOf(targetTabId);
    if (fromIdx === -1 || toIdx === -1) return;

    currentIds.splice(fromIdx, 1);
    currentIds.splice(toIdx, 0, sourceTabId);
    acc.tabOrder = currentIds;

    writeAccountRegistry(reg);
    updateUsageUI(true);
  }

  function isStartedConversationTab(tab) {
    if (!tab || typeof tab !== 'object') return false;
    if (tab.isNewChat || isNewChatPage(tab.path)) return false;
    if (tab.isChat === false) return false;
    if (typeof tab.path === 'string' && tab.path.length > 0 && !isChatPage(tab.path)) {
      return false;
    }
    return true;
  }

  function shouldPruneNonStartedTab(tab) {
    if (!tab || typeof tab !== 'object' || isStartedConversationTab(tab)) return false;
    return Boolean(
      tab.retainedClosed ||
        typeof tab.retainedClosedAt === 'number' ||
        typeof tab.closedAt === 'number'
    );
  }

  function isNonClosedTabRecord(tab) {
    return Boolean(
      tab &&
        typeof tab === 'object' &&
        !tab.offline &&
        !tab.retainedClosed &&
        typeof tab.closedAt !== 'number' &&
        isStartedConversationTab(tab)
    );
  }

  function hasOtherNonClosedTabs(tabs, excludeTabId) {
    if (!tabs || typeof tabs !== 'object') return false;
    for (const [oid, ot] of Object.entries(tabs)) {
      if (oid === excludeTabId) continue;
      if (isNonClosedTabRecord(ot)) return true;
    }
    return false;
  }

  function sanitizeGeminiUrl(rawUrl, fallbackUrl = '') {
    try {
      const parsed = new URL(String(rawUrl || ''));
      if (parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'gemini.google.com') {
        return parsed.toString();
      }
    } catch {}
    return fallbackUrl;
  }

  function purgeRetainedClosedTabs(acc) {
    if (!acc || !acc.tabs || typeof acc.tabs !== 'object') return false;
    let purged = false;
    for (const [tid, t] of Object.entries(acc.tabs)) {
      if (t && typeof t === 'object' && t.retainedClosed) {
        delete acc.tabs[tid];
        purged = true;
      }
    }
    return purged;
  }

  function finalizeClosedTabsForAccount(acc, now = Date.now()) {
    if (!acc || !acc.tabs || typeof acc.tabs !== 'object') return false;
    const tabs = acc.tabs;
    let changed = false;

    for (const [tid, t] of Object.entries(tabs)) {
      if (tid === TAB_ID) continue;
      if (shouldPruneNonStartedTab(t)) {
        delete tabs[tid];
        changed = true;
      }
    }

    const hasLiveOrSleeping = Object.values(tabs).some((t) => isNonClosedTabRecord(t));
    if (hasLiveOrSleeping) {
      if (purgeRetainedClosedTabs(acc)) changed = true;
      for (const [tid, t] of Object.entries(tabs)) {
        if (!t || typeof t !== 'object') continue;
        if (tid === TAB_ID || t.retainedClosed) continue;
        if (typeof t.closedAt === 'number' && now - t.closedAt >= CONFIG.closedTabGraceMs) {
          // 账号仍有其他未关闭或节能 Tab：真正关闭的 Tab 不保留
          delete tabs[tid];
          changed = true;
        }
      }
      return changed;
    }

    // 账号已无任何存活或节能 Tab：检查所有已过宽限期的关闭 Tab，仅保留最后关闭的 1 个
    const expiredClosed = [];
    for (const [tid, t] of Object.entries(tabs)) {
      if (!t || typeof t !== 'object') continue;
      if (tid === TAB_ID || t.retainedClosed) continue;
      if (typeof t.closedAt === 'number' && now - t.closedAt >= CONFIG.closedTabGraceMs) {
        expiredClosed.push([tid, t]);
      }
    }
    if (expiredClosed.length === 0) return changed;

    expiredClosed.sort((a, b) => (b[1].closedAt || 0) - (a[1].closedAt || 0));
    const [latestTid, latestTab] = expiredClosed[0];

    for (const [tid, t] of Object.entries(tabs)) {
      if (tid === latestTid) continue;
      if (t && typeof t === 'object' && (t.retainedClosed || expiredClosed.some(([etid]) => etid === tid))) {
        delete tabs[tid];
        changed = true;
      }
    }

    if (!latestTab.retainedClosed) {
      latestTab.retainedClosed = true;
      if (typeof latestTab.retainedClosedAt !== 'number') {
        latestTab.retainedClosedAt = now;
      }
      delete latestTab.sleeping;
      delete latestTab.sleepingAt;
      changed = true;
    }

    return changed;
  }

  function dismissAccountTab(accountIndex, targetTabId) {
    if (!IS_TOP || !targetTabId) return;
    const key = String(accountIndex);
    const reg = readAccountRegistry();
    const acc = reg.accounts?.[key];
    if (!acc || !acc.tabs || !acc.tabs[targetTabId]) return;
    delete acc.tabs[targetTabId];
    upsertNonChatTabOverlay(key, targetTabId, null);
    if (Array.isArray(acc.tabOrder)) {
      acc.tabOrder = acc.tabOrder.filter((id) => id !== targetTabId);
    }
    writeAccountRegistry(reg);
    updateUsageUI(true);
  }

  function pruneAccountRegistry(reg, now = Date.now()) {
    let changed = false;
    const accounts = reg.accounts || {};
    const curKey = String(getAccountIndex());

    for (const key of Object.keys(accounts)) {
      const acc = accounts[key];
      if (!acc || typeof acc !== 'object') {
        delete accounts[key];
        changed = true;
        continue;
      }
      const tabs = acc.tabs && typeof acc.tabs === 'object' ? acc.tabs : {};

      // 先清理损坏条目、旧版本遗留的 offline 标记以及已确认关闭的非对话页（存活/挂起期保留显示）
      for (const tid of Object.keys(tabs)) {
        const t = tabs[tid];
        if (!t || typeof t !== 'object' || t.offline || shouldPruneNonStartedTab(t)) {
          delete tabs[tid];
          changed = true;
        }
      }

      for (const tid of Object.keys(tabs)) {
        const t = tabs[tid];
        if (!t) continue;
        if (tid === TAB_ID) continue;
        if (t.retainedClosed || typeof t.closedAt === 'number') continue;

        if (t.sleeping) {
          if (typeof t.sleepingAt === 'number' && now - t.sleepingAt > CONFIG.sleepingTabStaleMs) {
            delete tabs[tid];
            changed = true;
          }
          continue;
        }

        // 未触发关闭事件但心跳超时：非对话页视作关闭直接清理，进行中对话保留为节能态
        if (
          typeof t.lastHeartbeatAt === 'number' &&
          now - t.lastHeartbeatAt > CONFIG.tabHeartbeatStaleMs
        ) {
          if (!isStartedConversationTab(t)) {
            delete tabs[tid];
            upsertNonChatTabOverlay(key, tid, null);
          } else {
            t.sleeping = true;
            if (typeof t.sleepingAt !== 'number') {
              t.sleepingAt = now;
            }
          }
          changed = true;
        }
      }

      if (finalizeClosedTabsForAccount(acc, now)) {
        changed = true;
      }

      const stillHasLiveOrSleeping = Object.values(tabs).some((t) => isNonClosedTabRecord(t));
      const lastSeen = Number(acc.lastSeenAt) || Number(acc.updatedAt) || 0;

      // 全关账号默认保留额度与留存 Tab 信息，仅在无活跃/节能 Tab 且超长期 TTL 时清理
      if (key !== curKey && !stillHasLiveOrSleeping) {
        const expired = lastSeen > 0 && now - lastSeen > CONFIG.accountStaleTtlMs;
        if (expired) {
          delete accounts[key];
          changed = true;
        }
      }
    }

    return changed;
  }

  function getCleanTabTitle() {
    if (IS_GOOGLE_SORRY && SORRY_CONTINUE_URL) {
      try {
        const normTarget = normalizePinnedSessionUrl(SORRY_CONTINUE_URL);
        const reg = readAccountRegistry();
        const acc = reg?.accounts?.[String(getAccountIndex())];
        if (acc && acc.tabs) {
          for (const t of Object.values(acc.tabs)) {
            if (t && normalizePinnedSessionUrl(t.url) === normTarget && t.title && t.title !== '谷歌人机验证') {
              return t.title;
            }
          }
        }
      } catch {}
      return '谷歌人机验证';
    }
    try {
      const raw = String(document.title || '')
        .replace(/^\s*(?:Google\s+)?Gemini\s*[-–—|·:]\s*/i, '')
        .replace(/\s*[-–—|·:]\s*(?:Google\s+)?Gemini\s*$/i, '')
        .trim();
      if (raw && !/^(?:Google\s+)?Gemini$/i.test(raw)) {
        return raw.slice(0, 36);
      }
    } catch {}
    const path = getCurrentPathname();
    if (/\/usage(?:\/|$)/i.test(path)) return '用量页';
    if (isNewChatPage(path)) return '新对话';
    const appMatch = path.match(/\/(?:app|gem)\/([^/?#]+)/i);
    if (appMatch) return `对话 ${appMatch[1].slice(0, 6)}`;
    return isChatPage(path) ? '新对话' : path || '页面';
  }

  function getCurrentTabUrl() {
    if (IS_GOOGLE_SORRY && SORRY_CONTINUE_URL) {
      return SORRY_CONTINUE_URL.slice(0, 300);
    }
    try {
      const origin = String(window.location.origin || '');
      const path = String(window.location.pathname || '');
      const search = String(window.location.search || '');
      return `${origin}${path}${search}`.slice(0, 300);
    } catch {
      return '';
    }
  }

  function buildCurrentTabSnapshot(now = Date.now()) {
    const generating = isGeminiGenerating();
    const pendingAllow = pendingClicks.size > 0;
    return {
      tabId: TAB_ID,
      createdAt: TAB_CREATED_AT,
      lastHeartbeatAt: now,
      title: getCleanTabTitle(),
      path: getCurrentPathname(),
      url: getCurrentTabUrl(),
      isChat: isChatPage(),
      isNewChat: isNewChatPage(),
      enabled: Boolean(enabled),
      autopilotEnabled: Boolean(autopilotEnabled),
      autopilotStatus: String(autopilotStatus || 'idle'),
      autopilotCount: Number(autopilotCount) || 0,
      refreshMode: IS_GOOGLE_SORRY ? 'google_verify' : String(refreshMode || 'normal'),
      verifyTargetAt: IS_GOOGLE_SORRY && sorryVerifyState ? sorryVerifyState.targetAt : null,
      verifyPaused: IS_GOOGLE_SORRY && sorryVerifyState ? Boolean(sorryVerifyState.paused) : false,
      verifyAttempts: IS_GOOGLE_SORRY && sorryVerifyState ? sorryVerifyState.attempts : 0,
      generating: Boolean(generating),
      pendingAllow: Boolean(pendingAllow),
      quotaResetLabel: String(quotaResetLabel || ''),
      hasWebLock: Boolean(tabAliveLockAcquired),
      busTaskId: activeAgentBusTask ? String(activeAgentBusTask.taskId || '') : '',
      busTaskTitle: activeAgentBusTask ? String(activeAgentBusTask.title || '') : '',
      busTaskAt: activeAgentBusTask ? Number(activeAgentBusTask.receivedAt || 0) : 0,
    };
  }

  function getTabSnapshotSig(snap) {
    return [
      snap.title,
      snap.path || '',
      snap.isChat ? 1 : 0,
      snap.isNewChat ? 1 : 0,
      snap.enabled ? 1 : 0,
      snap.autopilotEnabled ? 1 : 0,
      snap.autopilotStatus,
      snap.autopilotCount,
      snap.refreshMode,
      snap.generating ? 1 : 0,
      snap.pendingAllow ? 1 : 0,
      snap.quotaResetLabel,
      snap.busTaskId || '',
    ].join('|');
  }

  function getLastKnownConversationStatus(tab) {
    if (!tab || typeof tab !== 'object') return '';
    if (tab.isNewChat || isNewChatPage(tab.path)) return '新对话';
    if (tab.isChat === false) return '非对话';
    if (tab.autopilotStatus === 'done' || tab.autopilotStatus === 'turn_done') return '已完成';
    if (tab.autopilotStatus === 'waiting_subagent') return '等子任务';
    if (tab.autopilotStatus === 'needs_user') return '待你处理';
    if (tab.autopilotStatus === 'turn_stopped') return '本轮结束';
    if (!tab.enabled) return '已暂停';
    if (tab.refreshMode === 'quota_wait') {
      return tab.quotaResetLabel ? `限额(${tab.quotaResetLabel})` : '限额';
    }
    if (tab.refreshMode === 'google_verify') return '谷歌验证';
    if (tab.refreshMode === 'stuck_watch') return '卡住';
    if (tab.autopilotStatus === 'limit_reached') return '达上限';
    if (tab.generating) return '生成中';
    if (tab.pendingAllow) return '待允许';
    if (tab.autopilotStatus === 'pending') return '续跑中';
    return '运行中';
  }

  function classifyTabRecord(tab) {
    if (!tab || typeof tab !== 'object') {
      return {
        group: 'paused',
        icon: '⏸',
        shortLabel: '未知',
        label: '未知状态',
        color: '#cbd5e1',
        bg: 'rgba(100, 116, 139, 0.3)',
      };
    }
    if (tab.retainedClosed) {
      const lastKnownLabel = getLastKnownConversationStatus(tab);
      return {
        group: 'retained_closed',
        icon: '⏸',
        shortLabel: '已关留存',
        lastKnownLabel,
        label: lastKnownLabel
          ? `账号全关留存 · 上次状态：${lastKnownLabel}（点击可重新打开该对话）`
          : '账号全关留存（点击可重新打开该对话）',
        color: '#a1a1aa',
        bg: 'rgba(113, 113, 122, 0.24)',
      };
    }
    if (tab.sleeping || typeof tab.frozenAt === 'number') {
      const lastKnownLabel = getLastKnownConversationStatus(tab);
      return {
        group: 'sleeping',
        icon: '🌙',
        shortLabel: '已节能',
        lastKnownLabel,
        label: lastKnownLabel
          ? `浏览器节能休眠/挂起中 · 上次状态：${lastKnownLabel}（可能仍保留在标签栏）`
          : '浏览器节能休眠/挂起中（可能仍保留在标签栏）',
        color: '#a5b4fc',
        bg: 'rgba(99, 102, 241, 0.24)',
      };
    }
    if (tab.refreshMode === 'google_verify') {
      let suffix = '';
      if (tab.verifyPaused) {
        suffix = '·暂停';
      } else if (typeof tab.verifyTargetAt === 'number' && tab.verifyTargetAt > Date.now()) {
        suffix = ` ${formatVerifyCountdown(tab.verifyTargetAt - Date.now())}`;
      }
      return {
        group: 'google_verify',
        icon: '🛡',
        shortLabel: `谷歌验证${suffix}`,
        label: tab.verifyPaused
          ? '谷歌人机验证中（自动跳回已暂停）'
          : `谷歌人机验证中${suffix ? `（${suffix.trim()} 后自动跳回）` : ''}`,
        color: '#fdba74',
        bg: 'rgba(234, 88, 12, 0.34)',
      };
    }
    if (tab.isNewChat || isNewChatPage(tab.path)) {
      return {
        group: 'paused',
        icon: '⏸',
        shortLabel: '新对话',
        label: '新对话页（未启用自动允许/刷新/续跑）',
        color: '#cbd5e1',
        bg: 'rgba(100, 116, 139, 0.3)',
      };
    }
    if (tab.isChat === false) {
      return {
        group: 'paused',
        icon: '⏸',
        shortLabel: '非对话',
        label: '非对话页（暂停）',
        color: '#cbd5e1',
        bg: 'rgba(100, 116, 139, 0.3)',
      };
    }
    if (tab.autopilotStatus === 'done') {
      return {
        group: 'done',
        icon: '✓',
        shortLabel: '已完成',
        label: '已完成（已停刷）',
        color: '#93c5fd',
        bg: 'rgba(37, 99, 235, 0.36)',
      };
    }
    if (tab.autopilotStatus === 'turn_done') {
      return {
        group: 'done',
        icon: '✓',
        shortLabel: '已完成',
        label: tab.autopilotReason ? `已完成：${tab.autopilotReason}` : '已完成（本轮已结束）',
        color: '#93c5fd',
        bg: 'rgba(37, 99, 235, 0.36)',
      };
    }
    if (tab.autopilotStatus === 'waiting_subagent') {
      return {
        group: 'waiting_subagent',
        icon: '⏳',
        shortLabel: '等子任务',
        label: tab.autopilotReason
          ? `等待子任务：${tab.autopilotReason}`
          : '后台子任务仍在运行（勿视为已完成）',
        color: '#fde047',
        bg: 'rgba(161, 98, 7, 0.38)',
      };
    }
    if (tab.autopilotStatus === 'needs_user') {
      return {
        group: 'needs_user',
        icon: '✋',
        shortLabel: '待你处理',
        label: tab.autopilotReason ? `待你处理：${tab.autopilotReason}` : '待你处理（等待你的回复或决策）',
        color: '#fdba74',
        bg: 'rgba(234, 88, 12, 0.36)',
      };
    }
    if (tab.autopilotStatus === 'turn_stopped') {
      return {
        group: 'turn_stopped',
        icon: '●',
        shortLabel: '本轮结束',
        label: '本轮已停止生成（未附显式状态，请切回确认）',
        color: '#f9a8d4',
        bg: 'rgba(190, 24, 93, 0.36)',
      };
    }
    if (!tab.enabled) {
      return {
        group: 'paused',
        icon: '⏸',
        shortLabel: '已暂停',
        label: '已暂停',
        color: '#cbd5e1',
        bg: 'rgba(100, 116, 139, 0.34)',
      };
    }
    if (tab.refreshMode === 'quota_wait') {
      return {
        group: 'quota',
        icon: '⏳',
        shortLabel: '限额',
        label: tab.quotaResetLabel ? `限额等待 (${tab.quotaResetLabel})` : '限额等待',
        color: '#d8b4fe',
        bg: 'rgba(124, 58, 237, 0.36)',
      };
    }
    if (tab.refreshMode === 'stuck_watch') {
      return {
        group: 'stuck',
        icon: '⚠',
        shortLabel: '卡住',
        label: '卡住恢复中',
        color: '#fdba74',
        bg: 'rgba(217, 119, 6, 0.36)',
      };
    }
    if (tab.autopilotStatus === 'limit_reached') {
      return {
        group: 'limit',
        icon: '⛔',
        shortLabel: '达上限',
        label: `续跑达上限 (${tab.autopilotCount || 0})`,
        color: '#fca5a5',
        bg: 'rgba(194, 65, 12, 0.38)',
      };
    }
    if (tab.generating) {
      return {
        group: 'running',
        icon: '⚡',
        shortLabel: '生成中',
        label: '模型生成中',
        color: '#7dd3fc',
        bg: 'rgba(2, 132, 199, 0.38)',
      };
    }
    if (tab.pendingAllow) {
      return {
        group: 'running',
        icon: '▶',
        shortLabel: '待允许',
        label: '待点允许',
        color: '#6ee7b7',
        bg: 'rgba(5, 150, 105, 0.38)',
      };
    }
    if (tab.autopilotStatus === 'pending') {
      return {
        group: 'running',
        icon: '▶',
        shortLabel: '续跑中',
        label: '准备自动续跑',
        color: '#7dd3fc',
        bg: 'rgba(2, 132, 199, 0.36)',
      };
    }
    return {
      group: 'running',
      icon: '▶',
      shortLabel: '运行中',
      label: tab.autopilotEnabled ? '托管运行中' : '自动允许运行中',
      color: '#5eead4',
      bg: 'rgba(15, 118, 110, 0.34)',
    };
  }

  function getActiveTabsForAccount(acc, now = Date.now()) {
    const rawTabs = acc?.tabs && typeof acc.tabs === 'object' ? acc.tabs : {};
    const list = [];
    for (const [tid, t] of Object.entries(rawTabs)) {
      if (!t || typeof t !== 'object') continue;
      if (t.offline || shouldPruneNonStartedTab(t)) continue;
      if (
        !t.retainedClosed &&
        typeof t.closedAt === 'number' &&
        now - t.closedAt > CONFIG.closedTabGraceMs
      ) {
        continue;
      }
      list.push({
        ...t,
        tabId: tid,
        isCurrentTab: tid === TAB_ID,
        status: classifyTabRecord(t),
      });
    }
    const orderArr = Array.isArray(acc?.tabOrder) ? acc.tabOrder : [];
    const orderMap = new Map();
    orderArr.forEach((id, idx) => {
      if (typeof id === 'string' && !orderMap.has(id)) {
        orderMap.set(id, idx);
      }
    });
    list.sort((a, b) => {
      const ia = orderMap.has(a.tabId) ? orderMap.get(a.tabId) : Infinity;
      const ib = orderMap.has(b.tabId) ? orderMap.get(b.tabId) : Infinity;
      if (ia !== ib) return ia - ib;
      const ca = Number(a.createdAt) || 0;
      const cb = Number(b.createdAt) || 0;
      if (ca !== cb) return ca - cb;
      return String(a.tabId).localeCompare(String(b.tabId));
    });
    return list;
  }

  function summarizeAllTabs(accounts) {
    const counts = {
      total: 0,
      running: 0,
      done: 0,
      waiting_subagent: 0,
      needs_user: 0,
      turn_stopped: 0,
      paused: 0,
      quota: 0,
      stuck: 0,
      google_verify: 0,
      limit: 0,
      sleeping: 0,
      retained_closed: 0,
    };
    const now = Date.now();
    for (const acc of accounts) {
      const tabs = getActiveTabsForAccount(acc, now);
      for (const t of tabs) {
        const g = t.status.group;
        if (g !== 'retained_closed') {
          counts.total += 1;
        }
        if (counts[g] !== undefined) counts[g] += 1;
      }
    }
    return counts;
  }

  // 将单条会话记录映射到「按状态」视图的唯一分类键（独立区分未开始新对话与已暂停）
  function getStatusViewCategoryKey(tab) {
    const status = tab?.status || classifyTabRecord(tab);
    const group = status?.group || 'paused';
    if (group === 'needs_user') return 'needs_user';
    if (group === 'stuck' || group === 'quota' || group === 'limit' || group === 'google_verify') return 'alert';
    if (group === 'turn_stopped') return 'turn_stopped';
    if (group === 'done') return 'done';
    if (group === 'running') return 'running';
    if (group === 'waiting_subagent') return 'waiting_subagent';
    if (group === 'sleeping') return 'sleeping';
    if (group === 'retained_closed') return 'retained_closed';
    if (group === 'paused' && (tab?.isNewChat || isNewChatPage(tab?.path))) {
      return 'not_started';
    }
    return 'paused';
  }

  // 按当前账号排序顺序收集所有活跃会话并归类到各状态分块
  function groupTabsByStatusCategory(accounts, now = Date.now()) {
    const bucketMap = new Map();
    for (const cat of STATUS_VIEW_CATEGORIES) {
      bucketMap.set(cat.key, []);
    }
    let totalCount = 0;
    for (const acc of accounts) {
      const accTabs = getActiveTabsForAccount(acc, now);
      for (const tab of accTabs) {
        const categoryKey = getStatusViewCategoryKey(tab);
        const list = bucketMap.get(categoryKey) || bucketMap.get('paused');
        list.push({ acc, tab, categoryKey });
        totalCount += 1;
      }
    }
    const buckets = STATUS_VIEW_CATEGORIES.map((cat) => ({
      ...cat,
      items: bucketMap.get(cat.key) || [],
    }));
    const byKey = new Map(buckets.map((b) => [b.key, b]));
    return { totalCount, buckets, byKey };
  }

  function upsertCurrentTabHeartbeat(closing = false) {
    if (!IS_TOP) return;
    const now = Date.now();
    const idx = getAccountIndex();
    const key = String(idx);
    const reg = readAccountRegistry();
    pruneAccountRegistry(reg, now);

    if (!reg.accounts[key]) {
      reg.accounts[key] = {
        index: idx,
        prefix: getAccountPrefix(),
        tier: '',
        fiveHourUsedPct: null,
        fiveHourRemaining: null,
        fiveHourResetUtc: null,
        fiveHourRaw: null,
        weeklyUsedPct: null,
        weeklyRemaining: null,
        weeklyResetUtc: null,
        weeklyRaw: null,
        updatedAt: null,
        error: null,
        source: '',
        lastSeenAt: now,
        tabs: {},
      };
    }

    const acc = reg.accounts[key];
    acc.index = idx;
    acc.prefix = getAccountPrefix();
    if (!acc.tabs || typeof acc.tabs !== 'object') acc.tabs = {};

    if (closing) {
      upsertNonChatTabOverlay(key, TAB_ID, null);
      if (!isChatPage()) {
        // 非正在对话页在真正关闭时直接清理，不进入已关留存
        let removed = false;
        if (acc.tabs[TAB_ID]) {
          delete acc.tabs[TAB_ID];
          removed = true;
        }
        if (Array.isArray(acc.tabOrder) && acc.tabOrder.includes(TAB_ID)) {
          acc.tabOrder = acc.tabOrder.filter((id) => id !== TAB_ID);
          removed = true;
        }
        lastTabSnapshotSig = '';
        writeAccountRegistry(reg);
        if (removed) broadcastTabClosed();
        return;
      }
      if (acc.tabs[TAB_ID]) {
        acc.tabs[TAB_ID].closedAt = now;
        delete acc.tabs[TAB_ID].frozenAt;
        delete acc.tabs[TAB_ID].sleeping;
        delete acc.tabs[TAB_ID].sleepingAt;
        delete acc.tabs[TAB_ID].retainedClosed;
        delete acc.tabs[TAB_ID].retainedClosedAt;
      }
    } else {
      acc.lastSeenAt = now;
      if (isChatPage()) {
        purgeRetainedClosedTabs(acc);
      }
      const snap = buildCurrentTabSnapshot(now);
      lastTabSnapshotSig = getTabSnapshotSig(snap);
      if (!IS_GOOGLE_SORRY && snap.url) {
      const curNorm = normalizePinnedSessionUrl(snap.url);
      for (const [otherId, otherTab] of Object.entries(acc.tabs)) {
        if (
          otherId !== TAB_ID &&
          otherTab &&
          otherTab.refreshMode === 'google_verify' &&
          normalizePinnedSessionUrl(otherTab.url) === curNorm
        ) {
          delete acc.tabs[otherId];
        }
      }
    }
    acc.tabs[TAB_ID] = snap;
      if (isChatPage()) {
        upsertNonChatTabOverlay(key, TAB_ID, null);
      } else {
        upsertNonChatTabOverlay(key, TAB_ID, snap);
      }
    }

    writeAccountRegistry(reg);
  }

  function upsertCurrentTabFrozen() {
    if (!IS_TOP) return;
    const now = Date.now();
    const idx = getAccountIndex();
    const key = String(idx);
    const reg = readAccountRegistry();
    pruneAccountRegistry(reg, now);

    const acc = reg.accounts?.[key];
    if (!acc || typeof acc !== 'object') return;
    if (!acc.tabs || typeof acc.tabs !== 'object') acc.tabs = {};
    const existing = acc.tabs[TAB_ID] || buildCurrentTabSnapshot(now);
    existing.frozenAt = now;
    existing.sleeping = true;
    if (typeof existing.sleepingAt !== 'number') {
      existing.sleepingAt = now;
    }
    delete existing.closedAt;
    delete existing.retainedClosed;
    delete existing.retainedClosedAt;
    acc.tabs[TAB_ID] = existing;
    if (!isChatPage()) {
      upsertNonChatTabOverlay(key, TAB_ID, existing);
    }
    writeAccountRegistry(reg);
  }

  function handlePageClosing(e) {
    // bfcache 页面挂起（persisted === true）属于浏览器节流/缓存，并非真正关闭标签页
    if (e && e.type === 'pagehide' && e.persisted) {
      upsertCurrentTabFrozen();
      return;
    }
    upsertCurrentTabHeartbeat(true);
    broadcastTabClosed();
  }

  function handlePageShow(e) {
    if (e && e.persisted) {
      acquireTabAliveLock();
      upsertCurrentTabHeartbeat(false);
    }
  }

  function syncCurrentTabStatusIfChanged() {
    if (!IS_TOP) return;
    const snap = buildCurrentTabSnapshot();
    const sig = getTabSnapshotSig(snap);
    if (sig !== lastTabSnapshotSig) {
      upsertCurrentTabHeartbeat(false);
      updateUsageUI(false);
    }
  }

  function saveAccountUsageToRegistry(idx, data, storedPrefix = '') {
    if (!IS_TOP) return;
    const now = Date.now();
    const key = String(idx);
    const reg = readAccountRegistry();
    pruneAccountRegistry(reg, now);

    const existing = reg.accounts[key] || {
      index: idx,
      prefix: storedPrefix || getPrefixForAccount(idx),
      tabs: {},
      lastSeenAt: now,
    };

    reg.accounts[key] = {
      ...existing,
      index: idx,
      prefix: existing.prefix || storedPrefix || getPrefixForAccount(idx),
      tier: data.tier ?? existing.tier ?? '',
      fiveHourUsedPct:
        data.fiveHourUsedPct !== undefined ? data.fiveHourUsedPct : existing.fiveHourUsedPct,
      fiveHourRemaining:
        data.fiveHourRemaining !== undefined
          ? data.fiveHourRemaining
          : existing.fiveHourRemaining,
      fiveHourResetUtc:
        data.fiveHourResetUtc !== undefined ? data.fiveHourResetUtc : existing.fiveHourResetUtc,
      fiveHourRaw:
        data.fiveHourRaw !== undefined ? data.fiveHourRaw : existing.fiveHourRaw ?? null,
      weeklyUsedPct:
        data.weeklyUsedPct !== undefined ? data.weeklyUsedPct : existing.weeklyUsedPct,
      weeklyRemaining:
        data.weeklyRemaining !== undefined ? data.weeklyRemaining : existing.weeklyRemaining,
      weeklyResetUtc:
        data.weeklyResetUtc !== undefined ? data.weeklyResetUtc : existing.weeklyResetUtc,
      weeklyRaw:
        data.weeklyRaw !== undefined ? data.weeklyRaw : existing.weeklyRaw ?? null,
      updatedAt: data.updatedAt ?? existing.updatedAt ?? null,
      error: data.error !== undefined ? data.error : null,
      source: data.source ?? existing.source ?? '',
      lastSeenAt: idx === getAccountIndex() ? now : existing.lastSeenAt || now,
    };

    writeAccountRegistry(reg);
  }

  function removeAccountFromRegistry(idx) {
    if (!IS_TOP) return;
    const key = String(idx);
    if (idx === getAccountIndex()) return;
    const reg = readAccountRegistry();
    if (reg.accounts && reg.accounts[key]) {
      delete reg.accounts[key];
      writeAccountRegistry(reg);
    }
    if (selectedDetailAccountIdx === idx) {
      selectedDetailAccountIdx = null;
    }
    updateUsageUI(true);
  }

  function clearOtherAccountsFromRegistry() {
    if (!IS_TOP) return;
    const curKey = String(getAccountIndex());
    const reg = readAccountRegistry();
    const kept = {};
    if (reg.accounts && reg.accounts[curKey]) {
      kept[curKey] = reg.accounts[curKey];
    }
    writeAccountRegistry({ accounts: kept });
    if (selectedDetailAccountIdx !== getAccountIndex()) {
      selectedDetailAccountIdx = null;
    }
    updateUsageUI(true);
  }

  function getSortedRegisteredAccounts() {
    const reg = readAccountRegistry();
    const curIdx = getAccountIndex();
    const curKey = String(curIdx);
    const now = Date.now();
    const changed = pruneAccountRegistry(reg, now);
    if (changed) {
      writeAccountRegistry(reg);
    }

    const list = Object.values(reg.accounts || {});
    if (!reg.accounts || !reg.accounts[curKey]) {
      list.push({
        index: curIdx,
        prefix: getAccountPrefix(),
        tier: usageState.tier,
        fiveHourUsedPct: usageState.fiveHourUsedPct,
        fiveHourRemaining: usageState.fiveHourRemaining,
        fiveHourResetUtc: usageState.fiveHourResetUtc,
        fiveHourRaw: usageState.fiveHourRaw,
        weeklyUsedPct: usageState.weeklyUsedPct,
        weeklyRemaining: usageState.weeklyRemaining,
        weeklyResetUtc: usageState.weeklyResetUtc,
        weeklyRaw: usageState.weeklyRaw,
        updatedAt: usageState.updatedAt,
        error: usageState.error,
        source: usageState.source,
        lastSeenAt: now,
        tabs: { [TAB_ID]: { lastHeartbeatAt: now } },
      });
    }

    sortAccountsByMode(list, accountSortMode, now, accountSortOrder);
    return list;
  }

  function countRunningSessionsForAccount(acc, now = Date.now()) {
    const activeTabs = getActiveTabsForAccount(acc, now);
    let runningCount = 0;
    for (const tab of activeTabs) {
      const cls = classifyTabRecord(tab);
      // 仅统计真正在消耗额度的进行中会话，严格排除已完成(done)、已暂停/新对话/非对话(paused)、已节能(sleeping)与已关留存
      if (cls.group === 'running' || cls.group === 'stuck') {
        runningCount += 1;
      }
    }
    return runningCount;
  }

  function computeSmartAccountScore(acc, now = Date.now()) {
    const used5h = acc?.fiveHourUsedPct;
    const usedWeek = acc?.weeklyUsedPct;
    const has5h = typeof used5h === 'number' && !Number.isNaN(used5h);
    const hasWeek = typeof usedWeek === 'number' && !Number.isNaN(usedWeek);
    const activeRunningCount = countRunningSessionsForAccount(acc, now);

    if (!has5h) {
      return {
        score: -2000,
        tier: 8,
        tag: '无数据',
        detail: '暂未获取到 5h 额度',
        activeRunningCount,
        projectedRunMin: 0,
      };
    }

    const remPct = Math.max(0, Math.min(100, 100 - used5h));
    const weekRemPct = hasWeek ? Math.max(0, Math.min(100, 100 - usedWeek)) : 100;
    const fullRunMin = CONFIG.fiveHourFullRunMinutes; // 120m
    const treatFullMin = CONFIG.smartSortResetTreatFullMin; // 5m
    const healthyRunMin = CONFIG.smartSortHealthyRunMin; // 45m
    const concurrencyWeight = CONFIG.smartSortConcurrencyWeight; // 0.75
    const resetHorizonMin = CONFIG.smartSortResetHorizonMin; // 180m
    const idleBonus = CONFIG.smartSortIdleBonus; // 40
    const runMin = (remPct / 100) * fullRunMin;
    // 并发视角下新开 1 个会话后的预计单会话续航时间
    const projectedRunMin = runMin / (1 + activeRunningCount * concurrencyWeight);
    const sessionSummary =
      activeRunningCount > 0
        ? `进行中 ${activeRunningCount} 个，并发续航 ~${Math.round(projectedRunMin)}m`
        : '空闲（0 进行中）';

    // 极端周额度耗尽直接沉底（Tier 7）
    if (hasWeek && weekRemPct <= 1) {
      return {
        score: -1000 + weekRemPct,
        tier: 7,
        tag: '周额耗尽',
        detail: `周余量仅 ${formatPct(weekRemPct)}；${sessionSummary}`,
        activeRunningCount,
        projectedRunMin,
      };
    }

    const resetMs = acc?.fiveHourResetUtc ? new Date(acc.fiveHourResetUtc).getTime() : NaN;
    const hasReset = !Number.isNaN(resetMs);
    const resetMin = hasReset ? Math.max(0, (resetMs - now) / 60000) : NaN;
    // 距重置越长，进行中会话拥挤带来的惩罚权重越高（0 ~ 1）
    const resetHorizonFactor = hasReset ? Math.min(1, resetMin / resetHorizonMin) : 1;

    // 5h 已耗尽且距重置 > 5 分钟 -> 冷却等待区（Tier 6）
    if (remPct <= 1 && (!hasReset || resetMin > treatFullMin)) {
      const subScore = hasReset ? Math.max(0, 500 - resetMin) : 0;
      return {
        score: subScore,
        tier: 6,
        tag: '5h冷却',
        detail: hasReset ? `已耗尽，距重置 ${Math.ceil(resetMin)}m` : '5h 额度已耗尽',
        activeRunningCount,
        projectedRunMin,
      };
    }

    // 5 档分层 EDF + 并发负载调度：
    // 每档基数间隔 1000，组内 subScore 严格落在 [0, 600]，确保高档位绝不被低档位反超
    let baseTier = 4;
    let subScore = 0;
    let baseTag = '常规可用';
    let detail = '';

    if (hasReset && resetMin <= treatFullMin) {
      // Tier 3a：距重置 ≤ 5 分钟 -> 视作满额 120m，且略优先于未开窗满额备用号
      baseTier = 3;
      const loadPenalty = activeRunningCount * 20;
      subScore = Math.max(
        0,
        400 + (treatFullMin - resetMin) * 10 - loadPenalty + (activeRunningCount === 0 ? idleBonus : 0)
      ) + remPct * 0.01;
      baseTag = '≤5m满血';
      detail = `距重置仅 ${Math.ceil(resetMin)}m，视作满额 ${fullRunMin}m；${sessionSummary}`;
    } else if (!hasReset) {
      // Tier 3b：尚未开启 5h 倒计时的备用号 -> 留作备用池，无进行中会话优先
      baseTier = 3;
      const basePoolScore = remPct >= 99 ? 300 : Math.min(290, 100 + projectedRunMin);
      const loadPenalty = activeRunningCount * 60;
      subScore = Math.max(
        0,
        basePoolScore - loadPenalty + (activeRunningCount === 0 ? idleBonus : 0)
      );
      baseTag = remPct >= 99 ? '满额备用' : '未开窗';
      detail = `尚未开启 5h 倒计时，留作备用（单会话 ~${Math.round(runMin)}m）；${sessionSummary}`;
    } else if (projectedRunMin >= resetMin) {
      // Tier 1：必浪费抢救区（即便计入当前进行中会话并发摊薄，续航仍 ≥ 距重置时间，多开会话也不会打空）
      // 组内按 resetMin 升序（最先过期的先抢救），轻微偏好进行中会话更少者
      baseTier = 1;
      const wasteRiskMin = Math.max(0, projectedRunMin - resetMin);
      const mildLoadPenalty = activeRunningCount * 15;
      subScore =
        Math.max(0, 500 - resetMin - mildLoadPenalty + (activeRunningCount === 0 ? 20 : 0)) +
        remPct * 0.01;
      baseTag = '快过期抢救';
      detail = `并发续航 ~${Math.round(projectedRunMin)}m ≥ 距重置 ${Math.ceil(
        resetMin
      )}m（不用将浪费 ~${Math.round(wasteRiskMin)}m）；${sessionSummary}`;
    } else if (projectedRunMin >= healthyRunMin) {
      // Tier 2：健康活跃窗口（并发摊薄后仍可连跑 ≥ 45m）
      // 距重置越长且进行中会话越多，扣分越重；0 进行中会话获空闲加分靠前排
      baseTier = 2;
      const loadPenalty = activeRunningCount * (45 + 75 * resetHorizonFactor);
      subScore =
        Math.max(0, 500 - resetMin - loadPenalty + (activeRunningCount === 0 ? idleBonus : 0)) +
        remPct * 0.01;
      if (activeRunningCount === 0) {
        baseTag = resetMin <= 120 ? '空闲·早重置' : '空闲优先';
      } else {
        baseTag = resetMin <= 120 ? '早重置优先' : `活跃(${activeRunningCount}并发)`;
      }
      detail = `可跑 ${Math.round(runMin)}m / 距重置 ${Math.ceil(resetMin)}m；${sessionSummary}`;
    } else {
      // Tier 4：低余量或长重置周期下的并发拥挤账号（并发摊薄后 < 45m）
      // 自动排在健康空闲号与满额备用号之后，组内优先选并发续航更高且负载更低者
      baseTier = 4;
      const crowdPenalty = activeRunningCount * (30 + 50 * resetHorizonFactor);
      subScore = Math.max(
        0,
        Math.min(500, projectedRunMin * 2 + Math.max(0, 300 - resetMin) * 0.1 - crowdPenalty)
      );
      baseTag = activeRunningCount > 0 && runMin >= healthyRunMin ? '会话拥挤' : '余量偏少';
      detail =
        activeRunningCount > 0 && runMin >= healthyRunMin
          ? `距重置 ${Math.ceil(resetMin)}m 且${sessionSummary}（拥挤后排）`
          : `仅可跑 ${Math.round(runMin)}m（<${healthyRunMin}m），距重置 ${Math.ceil(
              resetMin
            )}m；${sessionSummary}`;
    }

    // 周额度临期重置与防浪费提权：临近周重置且存在未用盈余/必浪费红区时抬升优先级
    const weeklyBoost = computeWeeklyUrgencyBoostCore(acc, {
      now,
      runMin,
      projectedRunMin,
      healthyRunMin,
      pacingConfig: {
        weeklyCycleMs: CONFIG.weeklyCycleMs,
        weeklyPaceSafeBandPct: CONFIG.weeklyPaceSafeBandPct,
        weeklyPaceUnderThresholdPct: CONFIG.weeklyPaceUnderThresholdPct,
        fiveHourCycleMs: CONFIG.fiveHourCycleMs,
        fiveHourMaxWeeklySharePct: CONFIG.fiveHourMaxWeeklySharePct,
      },
    });
    if (weeklyBoost.promoteToTier1 && baseTier > 1) {
      baseTier = 1;
      baseTag = weeklyBoost.tagSuffix || '周额必浪费抢救';
    } else if (weeklyBoost.liftToTier2 && (baseTier === 3 || baseTier === 4)) {
      if (baseTier === 4 && hasReset) {
        const tier2LoadPenalty = activeRunningCount * (45 + 75 * resetHorizonFactor);
        subScore = Math.max(0, 500 - resetMin - tier2LoadPenalty) + remPct * 0.01;
      }
      baseTier = 2;
      baseTag = weeklyBoost.tagSuffix || baseTag;
    }
    if (weeklyBoost.scoreBonus > 0) {
      subScore = Math.min(900, subScore + weeklyBoost.scoreBonus);
    }
    if (weeklyBoost.detailNote) {
      detail += `；${weeklyBoost.detailNote}`;
    }

    // 周额度护栏：≥15% 零干涉；5%–15% 且非临期防浪费时降 1 档；<5% 沉底到可用号最末（Tier 5）
    let effectiveTier = baseTier;
    let tag = baseTag;
    if (hasWeek && weekRemPct < 5) {
      effectiveTier = 5;
      tag = '周额极低';
      detail += `；周余量仅 ${formatPct(weekRemPct)}（沉底）`;
    } else if (hasWeek && weekRemPct < 15 && weeklyBoost.scoreBonus < 120) {
      effectiveTier = Math.min(5, baseTier + 1);
      tag = `${baseTag}·周额低`;
      detail += `；周余量 ${formatPct(weekRemPct)}（降 1 档）`;
    }

    // Tier 1 -> 5000, Tier 2 -> 4000, Tier 3 -> 3000, Tier 4 -> 2000, Tier 5 -> 1000
    const tierBase = (6 - effectiveTier) * 1000;
    return {
      score: tierBase + subScore,
      tier: effectiveTier,
      tag,
      detail,
      activeRunningCount,
      projectedRunMin,
      weeklyUrgencyBonus: weeklyBoost.scoreBonus,
    };
  }

  function sortAccountsByMode(list, mode = accountSortMode, now = Date.now(), order) {
    const resolvedOrder =
      order === 'asc' || order === 'desc'
        ? order
        : mode === accountSortMode
        ? accountSortOrder
        : getDefaultSortOrderForModeCore(mode);
    const dir = resolvedOrder === 'asc' ? 1 : -1;
    const numIdx = (x) => Number(x?.index) || 0;
    const rem5h = (x) =>
      typeof x?.fiveHourUsedPct === 'number' && !Number.isNaN(x.fiveHourUsedPct)
        ? Math.max(0, Math.min(100, 100 - x.fiveHourUsedPct))
        : -1;
    const remWeek = (x) =>
      typeof x?.weeklyUsedPct === 'number' && !Number.isNaN(x.weeklyUsedPct)
        ? Math.max(0, Math.min(100, 100 - x.weeklyUsedPct))
        : -1;
    const resetMsOf = (x) => {
      const ms = x?.fiveHourResetUtc ? new Date(x.fiveHourResetUtc).getTime() : NaN;
      return Number.isNaN(ms) ? Infinity : ms;
    };

    if (mode === 'index') {
      list.sort((a, b) => dir * (numIdx(a) - numIdx(b)));
      return;
    }

    if (mode === 'five_hour') {
      list.sort((a, b) => {
        const ra = rem5h(a);
        const rb = rem5h(b);
        // 无数据账号在升序与降序下均稳定置底
        if ((ra < 0) !== (rb < 0)) return ra < 0 ? 1 : -1;
        const diff = ra - rb;
        if (Math.abs(diff) > 0.05) return dir * diff;
        const rDiff = resetMsOf(a) - resetMsOf(b);
        if (rDiff !== 0) return resolvedOrder === 'desc' ? rDiff : -rDiff;
        return numIdx(a) - numIdx(b);
      });
      return;
    }

    if (mode === 'weekly') {
      list.sort((a, b) => {
        const wa = remWeek(a);
        const wb = remWeek(b);
        // 无数据账号在升序与降序下均稳定置底
        if ((wa < 0) !== (wb < 0)) return wa < 0 ? 1 : -1;
        const diff = wa - wb;
        if (Math.abs(diff) > 0.05) return dir * diff;
        const fDiff = rem5h(a) - rem5h(b);
        if (Math.abs(fDiff) > 0.05) return dir * fDiff;
        return numIdx(a) - numIdx(b);
      });
      return;
    }

    // 默认：智能防浪费排序（支持降序高优先在前 / 升序低优先在前，无数据账号稳定置底）
    const scoreCache = new Map();
    for (const acc of list) {
      scoreCache.set(acc.index, computeSmartAccountScore(acc, now).score);
    }
    list.sort((a, b) => {
      const sa = scoreCache.get(a.index) ?? -9999;
      const sb = scoreCache.get(b.index) ?? -9999;
      if ((sa <= -2000) !== (sb <= -2000)) return sa <= -2000 ? 1 : -1;
      const diff = sa - sb;
      if (Math.abs(diff) > 0.01) return dir * diff;
      return numIdx(a) - numIdx(b);
    });
  }

  // ================== 跨 Tab 全局刷新限流（localStorage + Web Locks 原子互斥） ==================

  function readGlobalRefreshRecord() {
    try {
      const raw = localStorage.getItem(CONFIG.globalRefreshStorageKey);
      if (!raw) return { lastRefreshAt: 0, lastTabId: '', reason: '' };
      const parsed = JSON.parse(raw);
      return {
        lastRefreshAt:
          typeof parsed.lastRefreshAt === 'number' && Number.isFinite(parsed.lastRefreshAt)
            ? parsed.lastRefreshAt
            : 0,
        lastTabId: typeof parsed.lastTabId === 'string' ? parsed.lastTabId : '',
        reason: typeof parsed.reason === 'string' ? parsed.reason : '',
      };
    } catch {
      return { lastRefreshAt: 0, lastTabId: '', reason: '' };
    }
  }

  function writeGlobalRefreshRecord(record) {
    try {
      localStorage.setItem(CONFIG.globalRefreshStorageKey, JSON.stringify(record));
    } catch {}
  }

  async function tryExecuteCoordinatedReload(reasonLabel) {
    if (!IS_TOP || reloadAttemptInFlight) return false;
    reloadAttemptInFlight = true;

    const runCriticalSection = () => {
      const now = Date.now();
      // 若跨账号注册表中存在其他存活的谷歌人机验证页，先暂缓刷新避免连环撞入 /sorry
      const verifyBlocker = findBlockingGoogleVerifyTabCore(readAccountRegistry(), {
        currentTabId: TAB_ID,
        now,
        heartbeatStaleMs: CONFIG.tabHeartbeatStaleMs,
        closedGraceMs: CONFIG.closedTabGraceMs,
      });
      if (verifyBlocker) {
        const deferMs = computeGoogleVerifyDeferMsCore({
          baseDeferMs: 15 * 1000,
          jitterMs: getRandomInt(
            CONFIG.globalRefreshJitterMinMs,
            CONFIG.globalRefreshJitterMaxMs
          ),
        });
        nextRefreshAt = Math.max(nextRefreshAt, now + deferMs);
        refreshDeferredByVerify = true;
        refreshQueuedByGlobal = false;
        log(
          `检测到其他标签页（#${verifyBlocker.accountIndex}）正处于谷歌人机验证中，暂缓本 Tab [${reasonLabel}] 自动刷新，${Math.ceil(
            deferMs / 1000
          )}s 后复检`
        );
        updateToggleUI();
        return false;
      }

      refreshDeferredByVerify = false;
      const rec = readGlobalRefreshRecord();
      const elapsed = now - rec.lastRefreshAt;

      if (rec.lastRefreshAt > 0 && elapsed < CONFIG.globalRefreshCooldownMs) {
        const remainingGlobalMs = CONFIG.globalRefreshCooldownMs - elapsed;
        const jitterMs = getRandomInt(
          CONFIG.globalRefreshJitterMinMs,
          CONFIG.globalRefreshJitterMaxMs
        );
        const deferUntil = now + remainingGlobalMs + jitterMs;
        nextRefreshAt = Math.max(nextRefreshAt, deferUntil);
        refreshQueuedByGlobal = true;
        log(
          `跨 Tab 刷新限流生效（${rec.lastTabId || '其他 Tab'} 在 ${Math.round(
            elapsed / 1000
          )}s 前刚刷新），本 Tab [${reasonLabel}] 顺延 ${Math.ceil(
            (deferUntil - now) / 1000
          )}s 后重试`
        );
        updateToggleUI();
        return false;
      }

      refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
      writeGlobalRefreshRecord({
        lastRefreshAt: now,
        lastTabId: TAB_ID,
        reason: reasonLabel,
      });
      log(
        `已通过跨 Tab 刷新限流门禁（全局间隔 ≥ ${Math.round(
          CONFIG.globalRefreshCooldownMs / 60000
        )}m），执行 [${reasonLabel}] 页面刷新...`
      );
      window.location.reload();
      return true;
    };

    try {
      if (navigator.locks && typeof navigator.locks.request === 'function') {
        return await navigator.locks.request(CONFIG.globalRefreshLockName, async () =>
          runCriticalSection()
        );
      }
      return runCriticalSection();
    } catch (err) {
      console.warn('[Gemini Auto Allow] 跨 Tab 刷新互斥锁异常，回退直接检测:', err);
      return runCriticalSection();
    } finally {
      reloadAttemptInFlight = false;
    }
  }

  // ================== Web Locks 零开销精确存活检测（关页/崩溃/休眠回收即时清除） ==================

  function acquireTabAliveLock() {
    if (!IS_TOP || !navigator.locks || typeof navigator.locks.request !== 'function') {
      return;
    }

    // 热更新后本 Tab 已持有同 TAB_ID 的独占存活锁时直接复用，避免误判复制标签页或闪烁离线态
    if (globalThis.__GEMINI_AUTO_ALLOW_HELD_LOCK_TAB_ID__ === TAB_ID) {
      tabAliveLockAcquired = true;
      upsertCurrentTabHeartbeat(false);
      return;
    }

    const tryAcquire = (candidateId, allowRetryOnDuplicate) => {
      const lockName = `${CONFIG.tabAliveLockPrefix}${candidateId}`;
      navigator.locks
        .request(lockName, { ifAvailable: true }, (lock) => {
          if (!lock) {
            // 命中重复标签页（浏览器复制了 sessionStorage）：立刻分配全新 TAB_ID 避免冲突
            if (allowRetryOnDuplicate) {
              const freshId = generateFreshTabId();
              const freshCreatedAt = Date.now();
              TAB_ID = freshId;
              TAB_CREATED_AT = freshCreatedAt;
              try {
                sessionStorage.setItem(CONFIG.tabIdSessionKey, freshId);
                sessionStorage.setItem(CONFIG.tabCreatedAtSessionKey, String(freshCreatedAt));
              } catch {}
              log(`检测到复制标签页，已重新分配独立 TAB_ID: ${freshId}`);
              tryAcquire(freshId, false);
            }
            return;
          }
          tabAliveLockAcquired = true;
          globalThis.__GEMINI_AUTO_ALLOW_HELD_LOCK_TAB_ID__ = candidateId;
          upsertCurrentTabHeartbeat(false);
          // 保持独占锁直至当前标签页关闭、刷新或崩溃（由浏览器内核自动即时释放）
          return new Promise(() => {});
        })
        .catch(() => {});
    };

    tryAcquire(TAB_ID, true);
  }

  async function reconcileLiveTabsWithLocks(force = false) {
    if (!IS_TOP || !navigator.locks || typeof navigator.locks.query !== 'function') return;
    if (!force && getRealTabHidden()) return;

    const now = Date.now();
    if (!force && now - lastLockReconcileAt < CONFIG.lockReconcileIntervalMs) return;
    lastLockReconcileAt = now;

    let heldTabIds;
    try {
      const state = await navigator.locks.query();
      heldTabIds = new Set();
      for (const item of state?.held || []) {
        if (typeof item?.name === 'string' && item.name.startsWith(CONFIG.tabAliveLockPrefix)) {
          heldTabIds.add(item.name.slice(CONFIG.tabAliveLockPrefix.length));
        }
      }
    } catch {
      return;
    }

    const reg = readAccountRegistry();
    const accounts = reg.accounts || {};
    let changed = false;

    for (const accKey of Object.keys(accounts)) {
      const acc = accounts[accKey];
      const tabs = acc?.tabs && typeof acc.tabs === 'object' ? acc.tabs : null;
      if (!tabs) continue;

      for (const tid of Object.keys(tabs)) {
        if (tid === TAB_ID) {
          missingLockFirstSeenAt.delete(tid);
          continue;
        }
        const t = tabs[tid];
        if (!t || typeof t !== 'object') {
          missingLockFirstSeenAt.delete(tid);
          delete tabs[tid];
          changed = true;
          continue;
        }

        // 仅对启用了 Web Locks 的 Tab 做实时锁对账；旧版 Tab 沿用心跳超时机制兼容
        if (!t.hasWebLock) continue;

        if (heldTabIds.has(tid)) {
          missingLockFirstSeenAt.delete(tid);
          if (typeof t.closedAt === 'number') {
            delete t.closedAt;
            changed = true;
          }
          if (
            t.sleeping ||
            typeof t.sleepingAt === 'number' ||
            typeof t.frozenAt === 'number' ||
            t.retainedClosed ||
            typeof t.retainedClosedAt === 'number'
          ) {
            delete t.sleeping;
            delete t.sleepingAt;
            delete t.frozenAt;
            delete t.retainedClosed;
            delete t.retainedClosedAt;
            changed = true;
          }
          if (t.offline) {
            delete t.offline;
            delete t.offlineAt;
            delete t.offlineReason;
            changed = true;
          }
        } else if (t.offline) {
          missingLockFirstSeenAt.delete(tid);
          delete tabs[tid];
          changed = true;
        } else if (t.retainedClosed || typeof t.closedAt === 'number') {
          missingLockFirstSeenAt.delete(tid);
          if (!isStartedConversationTab(t)) {
            delete tabs[tid];
            upsertNonChatTabOverlay(accKey, tid, null);
            changed = true;
          }
        } else {
          // 锁已释放但未触发关闭事件：非对话页在心跳仍新鲜期间绝不误判为关闭
          const hasFreshHeartbeat =
            typeof t.lastHeartbeatAt === 'number' &&
            now - t.lastHeartbeatAt <= CONFIG.tabHeartbeatStaleMs;
          if (!isStartedConversationTab(t)) {
            if (hasFreshHeartbeat) {
              missingLockFirstSeenAt.delete(tid);
              continue;
            }
            const firstMissing = missingLockFirstSeenAt.get(tid) || now;
            if (!missingLockFirstSeenAt.has(tid)) {
              missingLockFirstSeenAt.set(tid, firstMissing);
            }
            if (now - firstMissing >= CONFIG.closedTabGraceMs) {
              missingLockFirstSeenAt.delete(tid);
              delete tabs[tid];
              upsertNonChatTabOverlay(accKey, tid, null);
              changed = true;
            }
          } else if (!t.sleeping) {
            const firstMissing = missingLockFirstSeenAt.get(tid) || now;
            if (!missingLockFirstSeenAt.has(tid)) {
              missingLockFirstSeenAt.set(tid, firstMissing);
            }
            if (now - firstMissing >= CONFIG.closedTabGraceMs) {
              missingLockFirstSeenAt.delete(tid);
              t.sleeping = true;
              if (typeof t.sleepingAt !== 'number') {
                t.sleepingAt = now;
              }
              changed = true;
            }
          }
        }
      }

      if (finalizeClosedTabsForAccount(acc, now)) {
        changed = true;
      }
    }

    if (changed) {
      writeAccountRegistry(reg);
      updateUsageUI(true);
    }
  }

  function broadcastTabClosed() {
    if (!IS_TOP || !tabFocusChannel) return;
    try {
      tabFocusChannel.postMessage({
        type: 'TAB_CLOSED',
        tabId: TAB_ID,
        ts: Date.now(),
      });
    } catch {}
  }

  // ================== 跨 Tab 一键聚焦跳转（@grant window.focus + 双通道广播） ==================

  let lastHandledFocusReqId = '';
  let tabFocusChannel = null;
  if (IS_TOP && typeof BroadcastChannel === 'function') {
    try {
      tabFocusChannel = new BroadcastChannel('__gemini_auto_allow_focus_v1__');
    } catch {}
  }

  function handleIncomingFocusRequest(payload) {
    if (!IS_TOP || !payload || typeof payload !== 'object') return;
    if (payload.targetTabId !== TAB_ID) return;
    if (!payload.reqId || payload.reqId === lastHandledFocusReqId) return;
    if (typeof payload.ts === 'number' && Date.now() - payload.ts > 5000) return;

    lastHandledFocusReqId = payload.reqId;
    try {
      window.focus();
      log(`收到来自 ${payload.fromTabId || '其他 Tab'} 的切页请求，已触发 window.focus()`);
    } catch (err) {
      console.warn('[Gemini Auto Allow] window.focus() 调用失败:', err);
    }
  }

  function requestFocusTab(targetTabId) {
    if (!IS_TOP || !targetTabId || targetTabId === TAB_ID) return;
    const payload = {
      reqId: `${TAB_ID}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      targetTabId,
      fromTabId: TAB_ID,
      ts: Date.now(),
    };
    if (tabFocusChannel) {
      try {
        tabFocusChannel.postMessage(payload);
      } catch {}
    }
    try {
      localStorage.setItem(CONFIG.tabFocusStorageKey, JSON.stringify(payload));
    } catch {}
    log(`已向目标 Tab (${targetTabId}) 发送一键聚焦跳转请求`);
  }

  // ================== 跨 Tab 版本同步（单页刷新新版，其余旧页安全错峰自动更新） ==================

  let pendingVersionSyncTarget = '';
  let versionSyncTimer = null;
  let versionSyncAttemptInFlight = false;

  function parseSemverParts(ver) {
    if (typeof ver !== 'string') return null;
    const cleaned = ver.trim().replace(/^v/i, '');
    if (!/^\d+(?:\.\d+)*$/.test(cleaned)) return null;
    return cleaned.split('.').map((part) => Number.parseInt(part, 10));
  }

  function compareSemver(a, b) {
    const pa = parseSemverParts(a);
    const pb = parseSemverParts(b);
    if (!pa || !pb) return 0;
    const maxLen = Math.max(pa.length, pb.length);
    for (let i = 0; i < maxLen; i += 1) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  function readLatestVersionRecord() {
    let best = null;
    try {
      const raw = localStorage.getItem(CONFIG.versionSyncStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.version === 'string') {
          best = parsed;
        }
      }
    } catch {}
    try {
      if (typeof GM_getValue === 'function') {
        const gmRaw = GM_getValue(CONFIG.versionSyncStorageKey, null);
        const parsed = typeof gmRaw === 'string' ? JSON.parse(gmRaw) : gmRaw;
        if (parsed && typeof parsed.version === 'string') {
          if (!best || compareSemver(parsed.version, best.version) > 0) {
            best = parsed;
          }
        }
      }
    } catch {}
    return best;
  }

  function writeLatestVersionRecord(version) {
    const payload = {
      type: 'SCRIPT_VERSION_ANNOUNCE',
      version,
      tabId: TAB_ID,
      ts: Date.now(),
    };
    try {
      localStorage.setItem(CONFIG.versionSyncStorageKey, JSON.stringify(payload));
    } catch {}
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(CONFIG.versionSyncStorageKey, JSON.stringify(payload));
      }
    } catch {}
    if (tabFocusChannel) {
      try {
        tabFocusChannel.postMessage(payload);
      } catch {}
    }
    return payload;
  }

  function getVersionSyncSessionGuard() {
    try {
      return sessionStorage.getItem(CONFIG.versionSyncSessionGuardKey) || '';
    } catch {
      return '';
    }
  }

  function setVersionSyncSessionGuard(version) {
    try {
      sessionStorage.setItem(CONFIG.versionSyncSessionGuardKey, String(version || ''));
    } catch {}
  }

  function readVersionSyncLastReloadTs() {
    try {
      const raw = localStorage.getItem(CONFIG.versionSyncReloadRecordKey);
      const ts = Number(raw);
      return Number.isFinite(ts) && ts > 0 ? ts : 0;
    } catch {
      return 0;
    }
  }

  function writeVersionSyncLastReloadTs(ts) {
    try {
      localStorage.setItem(CONFIG.versionSyncReloadRecordKey, String(ts));
    } catch {}
  }

  function hasUnsentComposerDraft() {
    try {
      const inputEl =
        findGeminiComposerInput() ||
        document.querySelector(
          'rich-textarea .ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]'
        );
      if (!inputEl) return false;
      const text = String(inputEl.innerText || inputEl.textContent || '')
        .replace(/\u200B/g, '')
        .trim();
      return text.length > 0;
    } catch {
      return false;
    }
  }

  function isTabSafeForVersionReload() {
    if (isGeminiGenerating()) {
      return { safe: false, reason: '模型正在输出回复' };
    }
    if (pendingClicks.size > 0 || pendingDialogClicks.size > 0) {
      return { safe: false, reason: '存在待执行的自动点击动作' };
    }
    if (pendingAutopilotTimer !== null || autopilotStatus === 'pending') {
      return { safe: false, reason: 'Autopilot 正在执行续跑发送' };
    }
    if (hasUnsentComposerDraft()) {
      return { safe: false, reason: '输入框存在未发送草稿' };
    }
    return { safe: true, reason: '' };
  }

  function scheduleVersionSyncReload(targetVersion, delayMs) {
    if (!IS_TOP || runtimeDisposed || !targetVersion) return;
    if (compareSemver(targetVersion, SCRIPT_VERSION) <= 0) return;
    if (!pendingVersionSyncTarget || compareSemver(targetVersion, pendingVersionSyncTarget) > 0) {
      pendingVersionSyncTarget = targetVersion;
    }
    if (versionSyncTimer !== null) {
      window.clearTimeout(versionSyncTimer);
      managedTimeouts.delete(versionSyncTimer);
      versionSyncTimer = null;
    }
    const waitMs = Math.max(0, Math.round(delayMs));
    versionSyncTimer = managedSetTimeout(() => {
      versionSyncTimer = null;
      void attemptVersionSyncReload();
    }, waitMs);
  }

  async function attemptVersionSyncReload() {
    if (!IS_TOP || runtimeDisposed || versionSyncAttemptInFlight) return false;
    const targetVersion = pendingVersionSyncTarget;
    if (!targetVersion || compareSemver(targetVersion, SCRIPT_VERSION) <= 0) {
      pendingVersionSyncTarget = '';
      return false;
    }

    const guardedVersion = getVersionSyncSessionGuard();
    if (guardedVersion && compareSemver(guardedVersion, targetVersion) >= 0) {
      log(
        `跨 Tab 版本同步已跳过：本会话已针对 v${guardedVersion} 执行过一次自动刷新（防死循环保护）`
      );
      pendingVersionSyncTarget = '';
      return false;
    }

    const safety = isTabSafeForVersionReload();
    if (!safety.safe) {
      log(
        `检测到新版 v${targetVersion}，但当前页暂不适合刷新（${safety.reason}），${Math.round(
          CONFIG.versionSyncBusyRetryMs / 1000
        )}s 后复检`
      );
      scheduleVersionSyncReload(targetVersion, CONFIG.versionSyncBusyRetryMs);
      return false;
    }

    versionSyncAttemptInFlight = true;
    const runCriticalSection = () => {
      const now = Date.now();
      const lastTs = readVersionSyncLastReloadTs();
      const elapsed = now - lastTs;
      if (lastTs > 0 && elapsed >= 0 && elapsed < CONFIG.versionSyncReloadCooldownMs) {
        const remain =
          CONFIG.versionSyncReloadCooldownMs -
          elapsed +
          getRandomInt(0, CONFIG.versionSyncReloadJitterMaxMs);
        log(
          `跨 Tab 版本同步错峰排队：其他标签页刚执行升级刷新，本页顺延 ${Math.ceil(
            remain / 1000
          )}s 后自动更新至 v${targetVersion}`
        );
        scheduleVersionSyncReload(targetVersion, remain);
        return false;
      }

      writeVersionSyncLastReloadTs(now);
      setVersionSyncSessionGuard(targetVersion);
      pendingVersionSyncTarget = '';
      log(
        `检测到其他标签页已升级至 v${targetVersion}（当前 v${SCRIPT_VERSION}），自动刷新本页完成同步更新...`
      );
      window.location.reload();
      return true;
    };

    try {
      if (navigator.locks && typeof navigator.locks.request === 'function') {
        return await navigator.locks.request(CONFIG.versionSyncReloadLockName, async () =>
          runCriticalSection()
        );
      }
      return runCriticalSection();
    } catch (err) {
      console.warn('[Gemini Auto Allow] 跨 Tab 版本同步互斥锁异常，回退直接执行:', err);
      return runCriticalSection();
    } finally {
      versionSyncAttemptInFlight = false;
    }
  }

  function handleIncomingVersionAnnouncement(payload) {
    if (!IS_TOP || runtimeDisposed || !payload || typeof payload !== 'object') return false;
    const incomingVer = typeof payload.version === 'string' ? payload.version.trim() : '';
    if (!incomingVer || compareSemver(incomingVer, SCRIPT_VERSION) <= 0) return false;

    const guardedVersion = getVersionSyncSessionGuard();
    if (guardedVersion && compareSemver(guardedVersion, incomingVer) >= 0) {
      return false;
    }

    const jitterMs = getRandomInt(300, 1200);
    log(
      `收到跨 Tab 新版广播（v${incomingVer} > 当前 v${SCRIPT_VERSION}），已加入安全错峰自动更新队列`
    );
    scheduleVersionSyncReload(incomingVer, jitterMs);
    return true;
  }

  function announceCurrentVersion() {
    if (!IS_TOP || runtimeDisposed) return;
    const stored = readLatestVersionRecord();
    if (stored && compareSemver(stored.version, SCRIPT_VERSION) > 0) {
      handleIncomingVersionAnnouncement(stored);
      return;
    }
    if (!stored || compareSemver(SCRIPT_VERSION, stored.version) > 0) {
      writeLatestVersionRecord(SCRIPT_VERSION);
      log(`已向其他标签页广播当前脚本版本 v${SCRIPT_VERSION}`);
    }
  }

  function checkStoredVersionForSync() {
    if (!IS_TOP || runtimeDisposed) return;
    const stored = readLatestVersionRecord();
    if (stored && compareSemver(stored.version, SCRIPT_VERSION) > 0) {
      handleIncomingVersionAnnouncement(stored);
    }
  }

  function syncCurrentAccountUsageFromRegistry() {
    const reg = readAccountRegistry();
    const curAcc = reg.accounts?.[String(getAccountIndex())];
    if (curAcc && curAcc.updatedAt && (!usageState.updatedAt || curAcc.updatedAt > usageState.updatedAt)) {
      usageState.tier = curAcc.tier || '';
      usageState.fiveHourUsedPct = curAcc.fiveHourUsedPct ?? null;
      usageState.fiveHourRemaining = curAcc.fiveHourRemaining ?? null;
      usageState.fiveHourResetUtc = curAcc.fiveHourResetUtc ?? null;
      usageState.fiveHourRaw = curAcc.fiveHourRaw ?? null;
      usageState.weeklyUsedPct = curAcc.weeklyUsedPct ?? null;
      usageState.weeklyRemaining = curAcc.weeklyRemaining ?? null;
      usageState.weeklyResetUtc = curAcc.weeklyResetUtc ?? null;
      usageState.weeklyRaw = curAcc.weeklyRaw ?? null;
      usageState.updatedAt = curAcc.updatedAt;
      usageState.error = curAcc.error || null;
      usageState.source = curAcc.source || '';
    }
  }

  const crossTabSyncCoalescer = createCrossTabSyncCoalescer({
    debounceMs: 80,
    setTimer: (fn, ms) => window.setTimeout(() => {
      if (runtimeDisposed) return;
      fn();
    }, ms),
    clearTimer: (id) => window.clearTimeout(id),
    onFlush: (event) => {
      if (runtimeDisposed) return;
      const prevSynced = lastSyncedGmRegistrySavedAt;
      if (event.savedAt > lastSyncedGmRegistrySavedAt) {
        lastSyncedGmRegistrySavedAt = event.savedAt;
      }
      if (event.force || event.savedAt === 0 || event.savedAt > prevSynced) {
        syncCurrentAccountUsageFromRegistry();
        syncUILayoutFromStorage();
        updateUsageUI(true);
        updateCollapsedPillUI();
      }
    },
  });

  if (tabFocusChannel) {
    addManagedListener(tabFocusChannel, 'message', (e) => {
      if (runtimeDisposed) return;
      const data = e.data;
      if (data && data.type === 'REGISTRY_UPDATED') {
        if (data.fromTabId && data.fromTabId === TAB_ID) return;
        crossTabSyncCoalescer.notify({
          source: 'broadcast',
          savedAt: Number(data.savedAt) || 0,
          force: false,
        });
        return;
      }
      if (data && data.type === 'TAB_CLOSED') {
        managedSetTimeout(() => {
          void reconcileLiveTabsWithLocks(true);
        }, CONFIG.closedTabGraceMs + 150);
        return;
      }
      if (data && data.type === 'SCRIPT_VERSION_ANNOUNCE') {
        handleIncomingVersionAnnouncement(data);
        return;
      }
      handleIncomingFocusRequest(data);
    });
  }

  // 监听跨 Tab 存储广播（全局刷新限流 + 多账号额度实时同步 + 跨 Tab 聚焦 + 跨 Tab 版本同步）
  if (IS_TOP) {
    addManagedListener(window, 'pageshow', () => {
      if (runtimeDisposed) return;
      checkStoredVersionForSync();
    });
    addManagedListener(window, 'storage', (e) => {
      if (runtimeDisposed) return;
      if (e.key === CONFIG.versionSyncStorageKey && e.newValue) {
        try {
          handleIncomingVersionAnnouncement(JSON.parse(e.newValue));
        } catch {}
        return;
      }
      if (runtimeDisposed) return;
      if (e.key === CONFIG.globalRefreshStorageKey && e.newValue) {
        try {
          const rec = JSON.parse(e.newValue);
          if (!rec || rec.lastTabId === TAB_ID) return;
          const minAllowedAt =
            (Number(rec.lastRefreshAt) || Date.now()) +
            CONFIG.globalRefreshCooldownMs +
            getRandomInt(CONFIG.globalRefreshJitterMinMs, CONFIG.globalRefreshJitterMaxMs);
          if (nextRefreshAt < minAllowedAt && refreshMode !== 'quota_wait') {
            nextRefreshAt = minAllowedAt;
            refreshQueuedByGlobal = true;
            log(
              `感知到其他 Tab (${rec.lastTabId}) 刚执行刷新，本 Tab 自动顺延至 ${new Date(
                minAllowedAt
              ).toLocaleTimeString()}`
            );
            updateToggleUI();
          }
        } catch {}
      } else if (e.key === CONFIG.pinnedSessionsStorageKey || e.key === CONFIG.nonChatTabsStorageKey) {
        crossTabSyncCoalescer.notify({ source: 'storage', force: true });
      } else if (e.key === CONFIG.multiAccountStorageKey) {
        // 同步本账号最新数据（按 savedAt 经合并器去重防抖，避免同一次更新被多路通道重复解析重绘）
        const nextSavedAt = extractRegistrySavedAtFast(e.newValue);
        crossTabSyncCoalescer.notify({
          source: 'storage',
          savedAt: nextSavedAt,
          force: nextSavedAt === 0,
        });
      } else if (e.key === CONFIG.tabFocusStorageKey && e.newValue) {
        try {
          handleIncomingFocusRequest(JSON.parse(e.newValue));
        } catch {}
      } else if (e.key === CONFIG.sortModeStorageKey || e.key === CONFIG.sortOrderStorageKey) {
        accountSortMode = loadAccountSortMode();
        accountSortOrder = loadAccountSortOrder(accountSortMode);
        updateSortBarUI();
        if (sortMenuOpen) renderSortDropdownMenu();
        crossTabSyncCoalescer.notify({ source: 'storage', force: true });
      } else if (e.key === CONFIG.panelViewModeStorageKey) {
        panelViewMode = loadPanelViewMode();
        updateViewTabsUI();
        crossTabSyncCoalescer.notify({ source: 'storage', force: true });
      } else if (e.key === CONFIG.statusFilterStorageKey) {
        activeStatusFilter = loadStatusFilter();
        crossTabSyncCoalescer.notify({ source: 'storage', force: true });
      } else if (e.key === CONFIG.uiPosStorageKey) {
        syncUILayoutFromStorage();

      }
    });
  }

  // ================== Autopilot 二态哨兵检测与自动续跑 ==================

  const SENTINEL_PATTERNS = {
    // 兼容新版中文方头括号、英文仓方头括号与旧版大写英文哨兵
    continue: /^(?:【(?:自动续跑|auto-resume)(?:\s*[：:]\s*(.+?))?】|AUTOPILOT_CONTINUE(?:\s*:\s*(.+))?)$/i,
    humanOrBlocked: /^AUTOPILOT_(?:BLOCKED_HUMAN|BLOCKED(?:_[A-Z0-9_]+)?|HUMAN(?:_[A-Z0-9_]+)?)(?:\s*:\s*(.+))?$/i,
    done: /^(?:【\s*(?:自动托管完成|auto-finished)(?:\s*[：:]\s*.+?)?\s*】|\[\s*(?:自动托管完成|auto-finished)(?:\s*[：:]\s*.+?)?\s*\]|AUTOPILOT_DONE(?:\s*[:：]\s*.+)?)$/i,
    turnDone: /^(?:【\s*(?:已完成|本轮完成|turn-done|done)(?:\s*[：:]\s*(.+?))?\s*】|\[\s*(?:已完成|本轮完成|turn-done|done)(?:\s*[：:]\s*(.+?))?\s*\])$/i,
    waitingSubagent: /^(?:【\s*(?:等待子任务|子任务运行中|后台运行中|waiting-subagent|subagent-running|WAITING_FOR_SUBAGENTS)(?:\s*[：:-]\s*(.+?))?\s*】|\[\s*(?:等待子任务|子任务运行中|后台运行中|waiting-subagent|subagent-running|WAITING_FOR_SUBAGENTS)(?:\s*[：:-]\s*(.+?))?\s*\]|WAITING_FOR_SUBAGENTS(?:\s*[：:-]\s*(.+))?)$/i,
    needsUser: /^(?:【\s*(?:待人工|需要人工|等待人工|needs-user|waiting-user)(?:\s*[：:]\s*(.+?))?\s*】|\[\s*(?:待人工|需要人工|等待人工|needs-user|waiting-user)(?:\s*[：:]\s*(.+?))?\s*\])$/i,
  };

  const UNFINISHED_HANDOFF_PATTERNS = [
    /如需继续推进/,
    /如需我继续/,
    /是否需要我继续/,
    /是否继续推进/,
    /待下一波跟进/,
    /我可以(?:直接)?启动第\s*\d+\s*波/,
    /if you(?:'d| would) like me to (?:proceed|continue)/i,
    /would you like me to (?:proceed|continue)/i,
  ];

  const AUTOPILOT_OWN_TEXTS = new Set([
    CONFIG.autopilotContinueText,
    CONFIG.autopilotHumanContinueText,
    CONFIG.autopilotMissingSentinelText,
  ]);

  function isGeminiGenerating() {
    const stopSelectors = [
      'button[aria-label*="Stop" i]',
      'button[aria-label*="停止"]',
      'button[mattooltip*="Stop" i]',
      'button[mattooltip*="停止"]',
    ];
    for (const root of activeRoots) {
      for (const sel of stopSelectors) {
        const btns = root.querySelectorAll(sel);
        for (const b of btns) {
          if (b.closest(`[${UI_ATTR}]`)) continue;
          if (isClickable(b)) return true;
        }
      }
    }
    return false;
  }

  const NATIVE_SUBAGENT_RUNNING_PATTERNS = [
    /^(\d+)\s*[个個]\s*(?:子智能[体體]|子智慧體|子代理程式|子代理|子任[务務])\s*(?:正在[运運]行|正在[执執]行|[运運]行中|[执執]行中)(?:\s*[（(]\s*(?:共|总计|總計)\s*\d+\s*[个個]?\s*[）)])?$/i,
    /^(?:子智能[体體]|子智慧體|子代理程式|子代理|子任[务務])\s*(?:正在[运運]行|正在[执執]行|[运運]行中|[执執]行中)(?:\s*[（(]\s*(?:共|总计|總計)\s*\d+\s*[个個]?\s*[）)])?$/i,
    /^(\d+)\s*(?:(?:of|\/)\s*\d+\s+)?sub[- ]?agents?\s+(?:(?:is|are)\s+)?running(?:\s*\(\s*(?:of\s+\d+|\d+\s+total|total\s+\d+)\s*\))?$/i,
    /^sub[- ]?agents?\s+(?:(?:is|are)\s+)?running(?:\s*\(\s*(?:of\s+\d+|\d+\s+total|total\s+\d+)\s*\))?$/i,
  ];

  const NATIVE_SUBAGENT_STATUS_ROW_SELECTOR = 'remy-subagents-status-row, .subagents-status-row';

  function normalizeSubagentIndicatorText(raw) {
    return String(raw || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function matchNativeSubagentRunningText(raw) {
    const text = normalizeSubagentIndicatorText(raw);
    if (!text || text.length > 64) return null;
    for (const re of NATIVE_SUBAGENT_RUNNING_PATTERNS) {
      const m = text.match(re);
      if (m) {
        const countNum = m[1] ? Number(m[1]) : 0;
        return {
          text,
          count: Number.isFinite(countNum) && countNum > 0 ? countNum : null,
        };
      }
    }
    return null;
  }

  function isVisibleModelTurnNode(el) {
    if (!el || !isElementVisibleForResponse(el)) return false;
    if (el.closest?.(`[${UI_ATTR}]`)) return false;
    if (el.closest?.('user-query, [data-message-author-role="user"]')) return false;
    if (isThoughtElement(el)) return false;
    return true;
  }

  function getLatestVisibleModelTurnContainer() {
    const turnSelectors = [
      'model-response',
      '[data-test-id="model-response"]',
      '[data-message-author-role="model"]',
    ];
    for (const turnSel of turnSelectors) {
      let latest = null;
      for (const root of activeRoots) {
        if (!root || typeof root.querySelectorAll !== 'function') continue;
        const nodes = root.querySelectorAll(turnSel);
        for (const el of nodes) {
          if (!isVisibleModelTurnNode(el)) continue;
          latest = el;
        }
      }
      if (latest) return latest;
    }
    return null;
  }

  function getActiveUserTurnModelContainers() {
    // 同一轮用户消息下，子智能体中途回传会插入空 user-query 与新的 model-response；
    // 收集最后一条非空用户消息之后的全部可见 model-response，避免漏掉挂在第一段回复上的子智能体指示器。
    const timelineSelector =
      'user-query, [data-message-author-role="user"], model-response, [data-test-id="model-response"], [data-message-author-role="model"]';
    const timeline = [];
    let hasNonEmptyUserQuery = false;

    for (const root of activeRoots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      const nodes = root.querySelectorAll(timelineSelector);
      for (const el of nodes) {
        const tag = String(el.tagName || '').toLowerCase();
        const role = typeof el.getAttribute === 'function' ? el.getAttribute('data-message-author-role') : '';
        const isUser = tag === 'user-query' || role === 'user';
        if (isUser) {
          if (!isElementVisibleForResponse(el) || el.closest?.(`[${UI_ATTR}]`)) continue;
          const text = normalizeSubagentIndicatorText(extractReadableNodeText(el));
          if (text) {
            hasNonEmptyUserQuery = true;
            timeline.push({ kind: 'user', el });
          }
          continue;
        }
        if (!isVisibleModelTurnNode(el)) continue;
        timeline.push({ kind: 'model', el });
      }
    }

    if (hasNonEmptyUserQuery) {
      const activeTurns = [];
      for (let i = timeline.length - 1; i >= 0; i--) {
        if (timeline[i].kind === 'user') break;
        activeTurns.unshift(timeline[i].el);
      }
      if (activeTurns.length > 0) return activeTurns;
    }

    const latestTurn = getLatestVisibleModelTurnContainer();
    return latestTurn ? [latestTurn] : [];
  }

  function isIgnoredSubagentCandidate(el, activeTurnSet) {
    if (!el || !isElementVisibleForResponse(el)) return true;
    if (el.closest?.(`[${UI_ATTR}]`)) return true;
    if (el.closest?.('user-query, [data-message-author-role="user"]')) return true;
    if (isThoughtElement(el)) return true;
    // 排除正文 markdown 段落，避免模型回复正文提及“1 个子智能体正在运行”时误报
    if (el.closest?.('.markdown')) return true;
    if (activeTurnSet && activeTurnSet.size > 0 && typeof el.closest === 'function') {
      const parentTurn = el.closest('model-response, [data-test-id="model-response"], [data-message-author-role="model"]');
      if (parentTurn && !activeTurnSet.has(parentTurn)) return true;
    }
    return false;
  }

  function detectActiveSubagentIndicator() {
    return detectActiveSubagentIndicatorCore(activeRoots, UI_ATTR);
  }

  function getUserTurnCount() {
    let count = 0;
    for (const root of activeRoots) {
      const nodes = root.querySelectorAll('user-query, [data-message-author-role="user"]');
      for (const el of nodes) {
        if (!el.isConnected || el.closest(`[${UI_ATTR}]`)) continue;
        count += 1;
      }
    }
    return count;
  }

  const THOUGHT_CONTAINER_SELECTOR =
    'model-thoughts, .model-thoughts, [data-test-id*="thought" i], .thoughts-container, spark-thinking-steps, .spark-thinking-container';

  function isThoughtElement(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest(THOUGHT_CONTAINER_SELECTOR));
  }

  function isElementVisibleForResponse(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        const style = window.getComputedStyle(el);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) {
          return false;
        }
      } catch {}
    }
    return true;
  }

  function extractReadableNodeText(el) {
    if (!el) return '';
    // 优先读取渲染后的 innerText，仅在测试 mock 环境或可见节点缺少 innerText 时回退 textContent
    if (typeof el.innerText === 'string') {
      const trimmedInner = el.innerText.trim();
      if (trimmedInner) return trimmedInner;
    }
    return String(el.textContent || '').trim();
  }

  function collectLeafContentTexts(container, selector) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    const matched = [];
    const nodes = container.querySelectorAll(selector);
    for (const el of nodes) {
      if (!isElementVisibleForResponse(el)) continue;
      if (el.closest?.(`[${UI_ATTR}]`)) continue;
      if (el.closest?.('user-query, [data-message-author-role="user"]')) continue;
      if (isThoughtElement(el)) continue;
      matched.push(el);
    }
    // 过滤被外层同选择器节点包裹的嵌套子节点，避免重复拼接同一段文本
    const topNodes = matched.filter(
      (node) => !matched.some((other) => other !== node && typeof other.contains === 'function' && other.contains(node))
    );
    const items = [];
    for (const el of topNodes) {
      const text = extractReadableNodeText(el);
      if (text) items.push({ el, text });
    }
    return items;
  }

  function findLatestModelResponse() {
    // 第一优先：先定位最新可见的模型回复外壳，再在其内部聚合正文内容（避免思考过程、隐藏节点或多块分段污染）
    const turnSelectors = [
      'model-response',
      '[data-test-id="model-response"]',
      '[data-message-author-role="model"]',
    ];
    for (const turnSel of turnSelectors) {
      const turns = [];
      for (const root of activeRoots) {
        if (!root || typeof root.querySelectorAll !== 'function') continue;
        const nodes = root.querySelectorAll(turnSel);
        for (const el of nodes) {
          if (!isElementVisibleForResponse(el)) continue;
          if (el.closest?.(`[${UI_ATTR}]`)) continue;
          if (el.closest?.('user-query, [data-message-author-role="user"]')) continue;
          if (isThoughtElement(el)) continue;
          turns.push(el);
        }
      }
      if (turns.length === 0) continue;

      const contentSelectors = ['message-content .markdown', 'message-content', '.model-response-text'];
      for (let i = turns.length - 1; i >= 0; i--) {
        const turnEl = turns[i];
        let hasContentPlaceholder = false;
        for (const contentSel of contentSelectors) {
          if (typeof turnEl.querySelectorAll === 'function') {
            const matchedPlaceholders = turnEl.querySelectorAll(contentSel);
            for (const placeholder of matchedPlaceholders) {
              if (!isElementVisibleForResponse(placeholder)) continue;
              if (placeholder.closest?.(`[${UI_ATTR}]`)) continue;
              if (placeholder.closest?.('user-query, [data-message-author-role="user"]')) continue;
              if (isThoughtElement(placeholder)) continue;
              hasContentPlaceholder = true;
              break;
            }
          }
          const blocks = collectLeafContentTexts(turnEl, contentSel);
          if (blocks.length > 0) {
            const combinedText = blocks.map((b) => b.text).join('\n').trim();
            if (combinedText) {
              return { count: turns.length, el: blocks[blocks.length - 1].el, text: combinedText };
            }
          }
        }
        // 存在正文占位节点但内容全为空时（如挂起态/思考中），禁止 fallback 抓取思考步骤或子智能体日志
        if (hasContentPlaceholder) continue;
        // 无正文占位节点时，直接在实时 DOM 上排除思考容器、插件 UI 与子智能体抽屉并读取可读文本，
        // 避免离屏 cloneNode 导致浏览器 innerText 退化为无换行的 textContent 进而吞掉末行哨兵
        const excludedFallbackSelector = `${THOUGHT_CONTAINER_SELECTOR}, [${UI_ATTR}], .subagent-drawer, .subagent-content`;
        const fallbackText = extractReadableTextExcludingCore(turnEl, excludedFallbackSelector);
        if (fallbackText) {
          return { count: turns.length, el: turnEl, text: fallbackText };
        }
      }
    }

    // 兜底：无外层 model-response 容器时按内容容器顺序查找，同样排除思考过程与隐藏元素
    const selectors = [
      'message-content .markdown',
      'message-content',
      '.model-response-text',
    ];

    for (const sel of selectors) {
      const found = [];
      for (const root of activeRoots) {
        if (!root || typeof root.querySelectorAll !== 'function') continue;
        const nodes = root.querySelectorAll(sel);
        for (const el of nodes) {
          if (!isElementVisibleForResponse(el)) continue;
          if (el.closest?.(`[${UI_ATTR}]`)) continue;
          if (el.closest?.('user-query, [data-message-author-role="user"]')) continue;
          if (isThoughtElement(el)) continue;
          const text = extractReadableNodeText(el);
          if (text) found.push({ el, text });
        }
      }
      if (found.length > 0) {
        const last = found[found.length - 1];
        return { count: found.length, el: last.el, text: last.text };
      }
    }
    return null;
  }

  function isAutopilotConversation() {
    if (autopilotCount > 0 || Boolean(autopilotLastFp)) return true;
    const markers = /\/autopilot\b|【自动续跑|【自动托管完成】|【auto-resume|【auto-finished】|AUTOPILOT_CONTINUE|AUTOPILOT_DONE|AUTOPILOT_BLOCKED/i;
    for (const root of activeRoots) {
      const turns = root.querySelectorAll(CONVERSATION_TURN_SELECTOR);
      for (const el of turns) {
        if (el.closest(`[${UI_ATTR}]`)) continue;
        const t = el.textContent || '';
        if (markers.test(t)) return true;
      }
    }
    return false;
  }

  function cleanSentinelCandidateLine(line) {
    return line
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .trim()
      .replace(/^(?:[-*•>]+\s*)+/, '')
      .replace(/^[`"'*_\s]+/, '')
      .replace(/[`"'*_。.;；!！\s]+$/, '')
      .trim();
  }

  function parseLastLineSentinel(text, allowMissingFallback = false) {
    if (!text) return null;
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.replace(/[\u200B-\u200D\uFEFF]/g, '').trim())
      .filter(Boolean);
    if (lines.length === 0) return null;

    // 从底部向上扫描最近 10 行，容忍尾部按钮/杂项文本、反引号或加粗包裹
    const scanStart = Math.max(0, lines.length - 10);
    for (let i = lines.length - 1; i >= scanStart; i--) {
      const cleaned = cleanSentinelCandidateLine(lines[i]);
      if (!cleaned) continue;

      if (SENTINEL_PATTERNS.done.test(cleaned)) {
        return { type: 'done', fingerprint: '', reason: '', rawLine: cleaned };
      }

      const mWaitingSubagent = cleaned.match(SENTINEL_PATTERNS.waitingSubagent);
      if (mWaitingSubagent) {
        return {
          type: 'waiting_subagent',
          fingerprint: '',
          reason: (
            mWaitingSubagent[1] ||
            mWaitingSubagent[2] ||
            mWaitingSubagent[3] ||
            '后台子任务仍在运行'
          ).trim(),
          rawLine: cleaned,
          heuristic: false,
        };
      }

      const mTurnDone = cleaned.match(SENTINEL_PATTERNS.turnDone);
      if (mTurnDone) {
        return {
          type: 'turn_done',
          fingerprint: '',
          reason: (mTurnDone[1] || mTurnDone[2] || '').trim(),
          rawLine: cleaned,
          heuristic: false,
        };
      }

      const mNeedsUser = cleaned.match(SENTINEL_PATTERNS.needsUser);
      if (mNeedsUser) {
        return {
          type: 'needs_user',
          fingerprint: '',
          reason: (mNeedsUser[1] || mNeedsUser[2] || '等待你的回复或决策').trim(),
          rawLine: cleaned,
          heuristic: false,
        };
      }

      const mHuman = cleaned.match(SENTINEL_PATTERNS.humanOrBlocked);
      if (mHuman) {
        return {
          type: 'human_override',
          fingerprint: '',
          reason: (mHuman[1] || '禁止人工停机，自动续跑').trim(),
          rawLine: cleaned,
        };
      }

      const mCont = cleaned.match(SENTINEL_PATTERNS.continue);
      if (mCont) {
        return {
          type: 'continue',
          fingerprint: (mCont[1] || mCont[2] || '').trim(),
          reason: '',
          rawLine: cleaned,
        };
      }
    }

    // 若为活跃 Autopilot 对话且回复尾部出现客套早停询问，按漏发哨兵自动拉回
    if (allowMissingFallback) {
      const tailText = lines.slice(-6).join('\n');
      if (UNFINISHED_HANDOFF_PATTERNS.some((re) => re.test(tailText))) {
        return {
          type: 'missing_sentinel_continue',
          fingerprint: '',
          reason: '检测到未收口早停话术',
          rawLine: lines[lines.length - 1].slice(0, 80),
        };
      }
    }

    return null;
  }

  function findGeminiComposerInput() {
    const selectors = [
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
      'textarea',
    ];
    for (const root of activeRoots) {
      for (const sel of selectors) {
        const els = root.querySelectorAll(sel);
        for (const el of els) {
          if (!el.isConnected || el.closest(`[${UI_ATTR}]`)) continue;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          return el;
        }
      }
    }
    return null;
  }

  function isStopButton(btn) {
    if (!btn) return false;
    const aria = String(btn.getAttribute('aria-label') || '');
    const tip = String(btn.getAttribute('mattooltip') || '');
    return /stop|停止/i.test(`${aria} ${tip}`);
  }

  function findGeminiSendButton(inputEl = null) {
    const selectors = [
      'button.send-button',
      'button.submit',
      'button[data-test-id="send-button"]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Submit" i]',
      'button[aria-label*="发送"]',
      'button[aria-label*="提交"]',
      'button[mattooltip*="Send" i]',
      'button[mattooltip*="Submit" i]',
      'button[mattooltip*="发送"]',
      'button[mattooltip*="提交"]',
    ];
    for (const root of activeRoots) {
      for (const sel of selectors) {
        const btns = root.querySelectorAll(sel);
        for (const btn of btns) {
          if (btn.closest(`[${UI_ATTR}]`) || isStopButton(btn)) continue;
          if (isClickable(btn)) return btn;
        }
      }
    }

    // 结构兜底：在输入框所在区域内按图标/容器查找发送按钮（适配新版箭头图标或不同本地化文案）
    const composer = inputEl && inputEl.isConnected ? inputEl : findGeminiComposerInput();
    const container = composer?.closest?.(
      'input-area-v2, .input-area-container, .input-area, .text-input-field, form'
    );
    if (container) {
      const containerBtns = container.querySelectorAll(
        '.send-button-container button, .input-buttons-wrapper-bottom button, button'
      );
      for (const btn of containerBtns) {
        if (btn.closest(`[${UI_ATTR}]`) || isStopButton(btn) || !isClickable(btn)) continue;
        const icon = btn.querySelector('mat-icon');
        const iconName = `${icon?.getAttribute('fonticon') || ''} ${
          icon?.getAttribute('data-mat-icon-name') || ''
        } ${icon?.textContent || ''}`.toLowerCase();
        if (
          iconName.includes('send') ||
          iconName.includes('arrow_upward') ||
          btn.classList.contains('send-button') ||
          btn.classList.contains('submit')
        ) {
          return btn;
        }
      }
    }
    return null;
  }

  function getComposerPlainText(inputEl) {
    if (!inputEl) return '';
    const raw =
      inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT'
        ? inputEl.value || ''
        : inputEl.innerText || inputEl.textContent || '';
    return raw.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ').trim();
  }

  function selectAllInsideEditable(el) {
    try {
      const sel = window.getSelection();
      if (!sel) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  function tryPasteIntoEditable(el, textToSend) {
    try {
      if (typeof DataTransfer !== 'function' || typeof ClipboardEvent !== 'function') {
        return false;
      }
      const dt = new DataTransfer();
      dt.setData('text/plain', textToSend);
      const pasteEvent = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(pasteEvent);
      return getComposerPlainText(el) === textToSend;
    } catch {
      return false;
    }
  }

  function dispatchComposerSyncEvents(el, textToSend) {
    try {
      el.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          composed: true,
          cancelable: false,
          data: textToSend,
          inputType: 'insertText',
        })
      );
    } catch {
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    try {
      el.dispatchEvent(
        new KeyboardEvent('keyup', {
          key: textToSend.slice(-1) || 'a',
          bubbles: true,
          composed: true,
        })
      );
    } catch {}
  }

  function writeTextIntoEditable(el, textToSend) {
    el.focus();

    selectAllInsideEditable(el);
    let ok = false;
    try {
      if (typeof document.execCommand === 'function') {
        ok = Boolean(document.execCommand('insertText', false, textToSend));
      }
    } catch {}
    if (ok && getComposerPlainText(el) === textToSend) {
      dispatchComposerSyncEvents(el, textToSend);
      return 'execCommand';
    }

    selectAllInsideEditable(el);
    if (tryPasteIntoEditable(el, textToSend)) {
      dispatchComposerSyncEvents(el, textToSend);
      return 'paste';
    }

    try {
      el.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          composed: true,
          cancelable: true,
          data: textToSend,
          inputType: 'insertText',
        })
      );
    } catch {}

    el.textContent = '';
    const p = document.createElement('p');
    p.textContent = textToSend;
    el.appendChild(p);
    el.classList.remove('ql-blank');
    dispatchComposerSyncEvents(el, textToSend);
    return 'quill-dom';
  }

  function setComposerText(inputEl, textToSend) {
    if (inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT') {
      inputEl.focus();
      const proto =
        inputEl.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) {
        setter.call(inputEl, textToSend);
      } else {
        inputEl.value = textToSend;
      }
      dispatchComposerSyncEvents(inputEl, textToSend);
      return 'textarea';
    }
    return writeTextIntoEditable(inputEl, textToSend);
  }

  function dispatchRobustClick(btn) {
    try {
      btn.focus?.({ preventScroll: true });
    } catch {}
    const eventInit = { bubbles: true, cancelable: true, composed: true, view: window };
    try {
      if (typeof PointerEvent === 'function') {
        btn.dispatchEvent(new PointerEvent('pointerdown', { ...eventInit, pointerId: 1, isPrimary: true }));
      }
      btn.dispatchEvent(new MouseEvent('mousedown', eventInit));
      if (typeof PointerEvent === 'function') {
        btn.dispatchEvent(new PointerEvent('pointerup', { ...eventInit, pointerId: 1, isPrimary: true }));
      }
      btn.dispatchEvent(new MouseEvent('mouseup', eventInit));
    } catch {}
    btn.click();
  }

  function dispatchEnterToSubmit(inputEl) {
    if (!inputEl || !inputEl.isConnected) return;
    inputEl.focus();
    const enterInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    inputEl.dispatchEvent(new KeyboardEvent('keydown', enterInit));
    inputEl.dispatchEvent(new KeyboardEvent('keypress', enterInit));
    inputEl.dispatchEvent(new KeyboardEvent('keyup', enterInit));
  }

  function hasAutopilotSendSucceeded(inputEl, prevUserTurnCount) {
    if (isGeminiGenerating()) return true;
    if (getUserTurnCount() > prevUserTurnCount) return true;
    const liveInput = inputEl && inputEl.isConnected ? inputEl : findGeminiComposerInput();
    if (liveInput && getComposerPlainText(liveInput).length === 0) return true;
    return false;
  }

  function triggerSendWithRetry(inputEl, textToSend, writeMethod, prevUserTurnCount, onDone, sendOpts = {}) {
    let round = 0;
    const startedOnNewChat = isNewChatPage();

    const checkSendConfirmed = (el) =>
      (startedOnNewChat && isChatPage()) || hasAutopilotSendSucceeded(el, prevUserTurnCount);

    const finish = (ok, detail) => {
      autopilotSendInFlight = false;
      if (typeof onDone === 'function') onDone(ok, detail);
    };

    const runRound = () => {
      round += 1;
      let btnAttempt = 0;

      const pageAllowed = isChatPage() || (Boolean(sendOpts?.allowNewChatPage) && isNewChatPage());
      if ((!sendOpts?.bypassAutopilotGuard && (!enabled || !autopilotEnabled)) || !pageAllowed) {
        finish(false, 'aborted');
        return;
      }

      if (checkSendConfirmed(inputEl)) {
        finish(true, writeMethod);
        return;
      }

      const liveInput = inputEl && inputEl.isConnected ? inputEl : findGeminiComposerInput();
      if (!liveInput) {
        finish(false, 'no_input');
        return;
      }
      inputEl = liveInput;

      // 从第 2 轮起重新同步/重写输入框文本，解决后台 Tab 下 Angular/Quill 未感知到输入的问题
      if (round > 1) {
        writeMethod = setComposerText(inputEl, textToSend);
      }

      const singleSubmit = Boolean(sendOpts?.singleSubmit);
      const maxVerifyChecks = singleSubmit ? 20 : CONFIG.autopilotSendVerifyChecks;
      const verifyIntervalMs = singleSubmit ? 500 : CONFIG.autopilotSendVerifyIntervalMs;

      const verifyAfterTrigger = (triggerDesc) => {
        let verifyCheck = 0;
        const checkSent = () => {
          verifyCheck += 1;
          if (checkSendConfirmed(inputEl)) {
            log(
              `Autopilot 已确认发出 "${textToSend.slice(0, 24)}${
                textToSend.length > 24 ? '…' : ''
              }"（第 ${round} 轮 / ${triggerDesc} / 写入: ${writeMethod}）`
            );
            finish(true, `${writeMethod}+${triggerDesc}`);
            return;
          }

          if (verifyCheck < maxVerifyChecks) {
            window.setTimeout(checkSent, verifyIntervalMs);
            return;
          }

          // 单次提交模式（Agent Bus 派单）禁止二次重写与重复点击发送，避免同一任务连发两次卡死对话
          if (singleSubmit) {
            log(
              `Agent Bus 单次提交等待 ${Math.round((maxVerifyChecks * verifyIntervalMs) / 1000)}s 后暂未检测到回执态，禁止重复发送`
            );
            finish(false, 'send_not_verified');
            return;
          }

          if (round < CONFIG.autopilotSendMaxRounds) {
            log(
              `Autopilot 第 ${round} 轮发送未生效（输入框仍有未发送文本），准备第 ${round + 1} 轮重试...`
            );
            window.setTimeout(runRound, 400);
          } else {
            log(
              `Autopilot 连续 ${round} 轮尝试发送均未生效，将在 ${Math.round(
                CONFIG.autopilotSendRetryCooldownMs / 1000
              )}s 后重新尝试`
            );
            finish(false, 'send_not_verified');
          }
        };

        window.setTimeout(checkSent, verifyIntervalMs);
      };

      const tryClickSend = () => {
        btnAttempt += 1;
        if (checkSendConfirmed(inputEl)) {
          finish(true, writeMethod);
          return;
        }

        const sendBtn = findGeminiSendButton(inputEl);
        if (sendBtn) {
          dispatchRobustClick(sendBtn);
          // 最后一轮若点击按钮后仍卡住，同时补一次 Enter 兜底（单次提交模式禁止二次触发）
          if (!singleSubmit && round === CONFIG.autopilotSendMaxRounds) {
            window.setTimeout(() => {
              if (!checkSendConfirmed(inputEl)) {
                dispatchEnterToSubmit(inputEl);
              }
            }, 350);
          }
          verifyAfterTrigger(`click#${btnAttempt}`);
          return;
        }

        if (btnAttempt < CONFIG.autopilotSendBtnMaxRetries) {
          window.setTimeout(tryClickSend, CONFIG.autopilotSendBtnPollMs);
          return;
        }

        dispatchEnterToSubmit(inputEl);
        verifyAfterTrigger('enter-fallback');
      };

      window.setTimeout(tryClickSend, CONFIG.autopilotSendBtnPollMs);
    };

    runRound();
  }

  function sendAutopilotContinueMessage(textToSend, onDone, sendOpts = {}) {
    if (autopilotSendInFlight) {
      if (typeof onDone === 'function') onDone(false, 'in_flight');
      return { ok: false, reason: 'in_flight' };
    }

    const inputEl = findGeminiComposerInput();
    if (!inputEl) {
      log('Autopilot 续跑失败：未找到 Gemini 输入框');
      if (typeof onDone === 'function') onDone(false, 'no_input');
      return { ok: false, reason: 'no_input' };
    }

    autopilotSendInFlight = true;
    const prevUserTurnCount = getUserTurnCount();

    try {
      const writeMethod = setComposerText(inputEl, textToSend);
      triggerSendWithRetry(
        inputEl,
        textToSend,
        writeMethod,
        prevUserTurnCount,
        (ok, detail) => {
          if (typeof onDone === 'function') onDone(ok, detail);
        },
        sendOpts,
      );
      return { ok: true, reason: writeMethod };
    } catch (err) {
      autopilotSendInFlight = false;
      console.error('[Gemini Auto Allow] Autopilot 自动发送异常:', err);
      if (typeof onDone === 'function') onDone(false, 'exception');
      return { ok: false, reason: 'exception' };
    }
  }

  function tryFlushStuckAutopilotComposerText(now = Date.now()) {
    if (
      autopilotSendInFlight ||
      pendingAutopilotTimer !== null ||
      now - lastAgentBusSendAt < 30000 ||
      now < autopilotSendRetryCooldownUntil ||
      autopilotStatus === 'done' ||
      autopilotStatus === 'limit_reached'
    ) {
      stuckComposerTextValue = '';
      stuckComposerTextFirstSeenAt = 0;
      return false;
    }

    const inputEl = findGeminiComposerInput();
    if (!inputEl) {
      stuckComposerTextValue = '';
      stuckComposerTextFirstSeenAt = 0;
      return false;
    }

    const curText = getComposerPlainText(inputEl);
    if (!curText || !AUTOPILOT_OWN_TEXTS.has(curText)) {
      stuckComposerTextValue = '';
      stuckComposerTextFirstSeenAt = 0;
      return false;
    }

    if (curText !== stuckComposerTextValue) {
      stuckComposerTextValue = curText;
      stuckComposerTextFirstSeenAt = now;
      return false;
    }

    if (now - stuckComposerTextFirstSeenAt < CONFIG.autopilotStuckTextAutoFlushMs) {
      return false;
    }

    stuckComposerTextValue = '';
    stuckComposerTextFirstSeenAt = 0;
    autopilotStatus = 'pending';
    autopilotReason = '补发滞留的续跑消息';
    updateAutopilotUI();
    log(`检测到输入框滞留未发出的续跑文案 "${curText.slice(0, 20)}"，自动触发补发...`);

    sendAutopilotContinueMessage(curText, (ok) => {
      if (ok) {
        autopilotStatus = 'idle';
        autopilotReason = '已补发滞留续跑文案';
        persistTabState();
        resetNormalRefresh('Autopilot 已自动补发滞留的续跑消息');
      } else {
        autopilotSendRetryCooldownUntil = Date.now() + CONFIG.autopilotSendRetryCooldownMs;
        autopilotStatus = 'idle';
      }
      updateAutopilotUI();
    });
    return true;
  }

  function cancelPendingAutopilot(reason = '') {
    if (pendingAutopilotTimer !== null) {
      window.clearTimeout(pendingAutopilotTimer);
      pendingAutopilotTimer = null;
      pendingAutopilotKey = '';
      if (autopilotStatus === 'pending') {
        autopilotStatus = 'idle';
      }
      if (reason) log(`已取消待执行的 Autopilot 自动续跑（${reason}）`);
      updateAutopilotUI();
    }
  }

  function buildSentinelKey(latest, sentinel) {
    return `${latest.count}|${sentinel.type}|${sentinel.rawLine}|${latest.text.length}`;
  }

  function resetAutopilotState(reason = '手动重置') {
    cancelPendingAutopilot(reason);
    const latest = findLatestModelResponse();
    const currentSentinel = latest ? parseLastLineSentinel(latest.text, false) : null;
    manuallyResetDoneSentinelKey =
      currentSentinel && currentSentinel.type === 'done'
        ? buildSentinelKey(latest, currentSentinel)
        : '';
    autopilotCount = 0;
    autopilotLastFp = '';
    autopilotSameFpCount = 0;
    autopilotStatus = 'idle';
    autopilotReason = '';
    waitingSubagentSource = '';
    autopilotSendRetryCooldownUntil = 0;
    stuckComposerTextValue = '';
    stuckComposerTextFirstSeenAt = 0;
    persistTabState();
    resetNormalRefresh(`Autopilot 状态重置（${reason}）`);
    updateAutopilotUI();
    updateCollapsedPillUI();
    log(`Autopilot 续跑计数器与完成态已重置（${reason}）`);
  }

  function scanAutopilotSentinel() {
    if (!IS_TOP || !enabled || !isChatPage()) return;
    if (refreshMode === 'quota_wait') {
      cancelPendingAutopilot('处于限额等待态');
      return;
    }

    if (isGeminiGenerating()) {
      lastTurnSawGenerating = true;
      // 用户或模型开始了新一轮生成时，自动解除之前的终态与等待态
      if (
        autopilotStatus === 'done' ||
        autopilotStatus === 'turn_done' ||
        autopilotStatus === 'turn_stopped' ||
        autopilotStatus === 'waiting_subagent' ||
        autopilotStatus === 'needs_user'
      ) {
        const prevStatus = autopilotStatus;
        autopilotStatus = 'idle';
        autopilotReason = '';
        waitingSubagentSource = '';
        if (prevStatus === 'done') {
          autopilotCount = 0;
          autopilotLastFp = '';
          autopilotSameFpCount = 0;
          resetNormalRefresh('检测到新一轮生成，解除 AUTOPILOT_DONE 停刷态');
        }
        persistTabState();
        syncCurrentTabStatusIfChanged();
        updateAutopilotUI();
        updateCollapsedPillUI();
      }
      stuckComposerTextValue = '';
      stuckComposerTextFirstSeenAt = 0;
      lastObservedModelMsgChangedAt = Date.now();
      cancelPendingAutopilot('模型仍在生成中');
      return;
    }

    if (autopilotSendInFlight) return;

    const now = Date.now();
    // 优先兜底补发输入框中滞留未发出的脚本续跑文案（如 "继续"）
    if (autopilotEnabled && tryFlushStuckAutopilotComposerText(now)) {
      return;
    }

    if (autopilotEnabled && now < autopilotSendRetryCooldownUntil) {
      return;
    }

    // 优先检测 Gemini 原生子智能体运行指示器（如“1 个子智能体正在运行”），无需依赖文本哨兵
    const activeSubagent = detectActiveSubagentIndicator();
    if (activeSubagent) {
      const nextReason = activeSubagent.reason || '后台子任务仍在运行';
      lastTurnSawGenerating = false;
      waitingSubagentSource = 'native';
      if (autopilotStatus !== 'waiting_subagent' || autopilotReason !== nextReason) {
        cancelPendingAutopilot('检测到原生子智能体运行中');
        autopilotStatus = 'waiting_subagent';
        autopilotReason = nextReason;
        persistTabState();
        syncCurrentTabStatusIfChanged();
        updateAutopilotUI();
        updateCollapsedPillUI();
        log(`检测到原生子智能体运行中：${nextReason}`);
      }
      return;
    }

    // 若先前仅因原生 DOM 指示器进入等待态且指示器已消失，解除等待态以便继续评估最新回复状态
    if (autopilotStatus === 'waiting_subagent' && waitingSubagentSource === 'native') {
      autopilotStatus = 'idle';
      autopilotReason = '';
      waitingSubagentSource = '';
      persistTabState();
      syncCurrentTabStatusIfChanged();
      updateAutopilotUI();
      updateCollapsedPillUI();
      log('原生子智能体运行指示器已消失，恢复常规状态评估');
    }

    const latest = findLatestModelResponse();
    if (!latest) return;

    const msgSig = `${latest.count}:${latest.text.length}:${latest.text.slice(-160)}`;
    if (msgSig !== lastObservedModelMsgSig) {
      lastObservedModelMsgSig = msgSig;
      lastObservedModelMsgChangedAt = now;
      manuallyResetDoneSentinelKey = '';
      return;
    }

    if (now - lastObservedModelMsgChangedAt < CONFIG.autopilotSentinelStableMs) {
      return;
    }

    const sentinel = parseLastLineSentinel(
      latest.text,
      Boolean(autopilotEnabled) && isAutopilotConversation(),
    );
    if (!sentinel) {
      // 无显式哨兵且刚观察到本轮从生成中停止时，标记中性弱态 turn_stopped，避免漏看且不误判语义
      if (
        lastTurnSawGenerating &&
        autopilotStatus !== 'done' &&
        autopilotStatus !== 'turn_done' &&
        autopilotStatus !== 'turn_stopped' &&
        autopilotStatus !== 'waiting_subagent' &&
        autopilotStatus !== 'needs_user' &&
        autopilotStatus !== 'limit_reached'
      ) {
        lastTurnSawGenerating = false;
        autopilotStatus = 'turn_stopped';
        autopilotReason = '';
        persistTabState();
        syncCurrentTabStatusIfChanged();
        updateAutopilotUI();
        updateCollapsedPillUI();
        log('本轮生成已停止（未附显式状态），标记为本轮结束');
      }
      return;
    }

    const sentinelKey = buildSentinelKey(latest, sentinel);

    if (sentinel.type === 'done') {
      // done 状态判定具备幂等性：只要当前未处于 done 且非针对本条回复的手动重置，就不应被历史 handledSentinelKeySet 拦死
      if (autopilotStatus === 'done') {
        return;
      }
      if (manuallyResetDoneSentinelKey && manuallyResetDoneSentinelKey === sentinelKey) {
        return;
      }
      cancelPendingAutopilot('检测到 AUTOPILOT_DONE');
      clearAllPendingClicks('检测到 AUTOPILOT_DONE');
      clearStuckWatch('检测到 AUTOPILOT_DONE');
      rememberHandledSentinelKey(sentinelKey);
      manuallyResetDoneSentinelKey = '';
      autopilotStatus = 'done';
      autopilotReason = '任务全部完成（已自动停止刷新）';
      autopilotCount = 0;
      autopilotLastFp = '';
      autopilotSameFpCount = 0;
      persistTabState();
      syncCurrentTabStatusIfChanged();
      updateToggleUI();
      updateAutopilotUI();
      updateCollapsedPillUI();
      updateUsageUI(true);
      log('检测到 AUTOPILOT_DONE，任务已全部完成，自动停止定时刷新与续跑');
      return;
    }

    if (sentinel.type === 'waiting_subagent') {
      // 主回复已停止但子任务仍在运行，显式保持等待态，严禁标为已完成
      const nextReason = sentinel.reason || '后台子任务仍在运行';
      lastTurnSawGenerating = false;
      if (autopilotStatus === 'waiting_subagent' && autopilotReason === nextReason) {
        return;
      }
      cancelPendingAutopilot('检测到后台子任务运行中');
      rememberHandledSentinelKey(sentinelKey);
      waitingSubagentSource = 'sentinel';
      autopilotStatus = 'waiting_subagent';
      autopilotReason = nextReason;
      persistTabState();
      syncCurrentTabStatusIfChanged();
      updateAutopilotUI();
      updateCollapsedPillUI();
      log(`检测到等待子任务状态：${nextReason}`);
      return;
    }

    if (sentinel.type === 'turn_done') {
      // 非托管显式完成态，标记为已完成但不触发 Autopilot 专用停刷逻辑
      const nextReason = sentinel.reason || '';
      lastTurnSawGenerating = false;
      if (autopilotStatus === 'turn_done' && autopilotReason === nextReason) {
        return;
      }
      cancelPendingAutopilot('检测到显式已完成状态');
      rememberHandledSentinelKey(sentinelKey);
      autopilotStatus = 'turn_done';
      autopilotReason = nextReason;
      persistTabState();
      syncCurrentTabStatusIfChanged();
      updateAutopilotUI();
      updateCollapsedPillUI();
      log(nextReason ? `检测到已完成状态：${nextReason}` : '检测到已完成状态');
      return;
    }

    if (sentinel.type === 'needs_user') {
      // 待人工断点严禁自动续跑，立即取消待发送定时器并同步橙色状态
      const nextReason = sentinel.reason || '等待你的回复或决策';
      lastTurnSawGenerating = false;
      if (autopilotStatus === 'needs_user' && autopilotReason === nextReason) {
        return;
      }
      cancelPendingAutopilot('检测到待人工介入');
      rememberHandledSentinelKey(sentinelKey);
      autopilotStatus = 'needs_user';
      autopilotReason = nextReason;
      persistTabState();
      syncCurrentTabStatusIfChanged();
      updateAutopilotUI();
      updateCollapsedPillUI();
      log(`检测到待人工状态：${nextReason}`);
      return;
    }

    if (!autopilotEnabled) {
      return;
    }

    if (handledSentinelKeySet.has(sentinelKey) || pendingAutopilotKey === sentinelKey) {
      return;
    }

    if (
      sentinel.type === 'continue' ||
      sentinel.type === 'human_override' ||
      sentinel.type === 'missing_sentinel_continue'
    ) {
      if (autopilotStatus === 'limit_reached') {
        return;
      }

      if (autopilotCount >= CONFIG.autopilotMaxContinues) {
        rememberHandledSentinelKey(sentinelKey);
        autopilotStatus = 'limit_reached';
        autopilotReason = `已达上限 ${CONFIG.autopilotMaxContinues} 次`;
        persistTabState();
        updateAutopilotUI();
        updateCollapsedPillUI();
        log(`Autopilot 达到最大连续续跑次数 (${CONFIG.autopilotMaxContinues})，已暂停自动续跑`);
        return;
      }

      const isSameFp =
        sentinel.type === 'continue' &&
        Boolean(sentinel.fingerprint) &&
        sentinel.fingerprint === autopilotLastFp;

      let delayMs;
      let textToSend;
      let modeDesc;

      if (sentinel.type === 'human_override') {
        delayMs = getRandomInt(
          CONFIG.autopilotHumanRetryDelayMinMs,
          CONFIG.autopilotHumanRetryDelayMaxMs
        );
        textToSend = CONFIG.autopilotHumanContinueText;
        modeDesc = `禁止 HUMAN 停机，冷却 ${(delayMs / 1000).toFixed(1)}s 后自动续跑`;
      } else if (sentinel.type === 'missing_sentinel_continue') {
        delayMs = getRandomInt(
          CONFIG.autopilotMissingSentinelDelayMinMs,
          CONFIG.autopilotMissingSentinelDelayMaxMs
        );
        textToSend = CONFIG.autopilotMissingSentinelText;
        modeDesc = `检测到早停话术，冷却 ${(delayMs / 1000).toFixed(1)}s 后自动拉回`;
      } else if (isSameFp) {
        delayMs = getRandomInt(
          CONFIG.autopilotSameFpDelayMinMs,
          CONFIG.autopilotSameFpDelayMaxMs
        );
        textToSend = CONFIG.autopilotContinueText;
        modeDesc = `相同指纹第 ${autopilotSameFpCount + 1} 次退避 ${(delayMs / 1000).toFixed(
          1
        )}s 后继续`;
      } else {
        delayMs = getRandomClickDelayMs();
        textToSend = CONFIG.autopilotContinueText;
        modeDesc = `${(delayMs / 1000).toFixed(1)}s 后自动续跑`;
      }

      pendingAutopilotKey = sentinelKey;
      autopilotStatus = 'pending';
      autopilotReason = sentinel.fingerprint || sentinel.reason || '准备续跑';
      syncCurrentTabStatusIfChanged();
      updateAutopilotUI();
      updateCollapsedPillUI();

      log(
        `检测到 ${sentinel.rawLine}（第 ${autopilotCount + 1}/${
          CONFIG.autopilotMaxContinues
        } 次续跑，${modeDesc}）`
      );

      pendingAutopilotTimer = window.setTimeout(() => {
        pendingAutopilotTimer = null;
        pendingAutopilotKey = '';

        if (!enabled || !autopilotEnabled || !isChatPage() || isGeminiGenerating()) {
          autopilotStatus = 'idle';
          updateAutopilotUI();
          return;
        }

        sendAutopilotContinueMessage(textToSend, (ok) => {
          if (ok) {
            rememberHandledSentinelKey(sentinelKey);
            autopilotCount += 1;
            if (sentinel.type === 'continue' && sentinel.fingerprint) {
              if (sentinel.fingerprint === autopilotLastFp) {
                autopilotSameFpCount += 1;
              } else {
                autopilotLastFp = sentinel.fingerprint;
                autopilotSameFpCount = 0;
              }
            } else {
              autopilotSameFpCount = 0;
            }
            autopilotStatus = 'idle';
            autopilotReason = sentinel.fingerprint || sentinel.reason || '';
            persistTabState();
            resetNormalRefresh(
              `Autopilot 已自动续跑（${autopilotCount}/${CONFIG.autopilotMaxContinues}）`
            );
            updateAutopilotUI();
          } else {
            // 发送未确认生效时绝不标记 sentinelKey 为已处理，冷却后自动重试
            autopilotSendRetryCooldownUntil = Date.now() + CONFIG.autopilotSendRetryCooldownMs;
            autopilotStatus = 'idle';
            updateAutopilotUI();
          }
        });
      }, delayMs);
    }
  }

  // ================== 允许按钮检测与点击（独立模块） ==================

  function extractCleanButtonText(el) {
    if (!el) return '';
    const chunks = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (
        parent &&
        !parent.closest(
          'mat-icon, svg, [aria-hidden="true"], .material-icons, .material-symbols-outlined, .google-symbols'
        )
      ) {
        const t = (node.nodeValue || '').trim();
        if (t) chunks.push(t);
      }
      node = walker.nextNode();
    }
    return normalizeText(chunks.join(' '));
  }

  function getButtonCandidateLabels(el) {
    const labels = [];
    const cleanText = extractCleanButtonText(el);
    if (cleanText) labels.push(cleanText);

    const ariaLabel = normalizeText(el.getAttribute?.('aria-label'));
    if (ariaLabel && !labels.includes(ariaLabel)) labels.push(ariaLabel);

    const rawText = normalizeText(el.textContent);
    if (rawText && !labels.includes(rawText)) labels.push(rawText);

    return labels;
  }

  function getButtonLabel(el) {
    const labels = getButtonCandidateLabels(el);
    const matched = labels.find((l) => CONFIG.targetLabels.has(l));
    return matched || labels[0] || '';
  }

  function isTargetButton(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.hasAttribute(UI_ATTR) || el.closest(`[${UI_ATTR}]`)) return false;
    const labels = getButtonCandidateLabels(el);
    return labels.some((l) => CONFIG.targetLabels.has(l));
  }

  function isDisabledButton(el) {
    if (!el) return false;
    return (
      Boolean(el.disabled) ||
      el.getAttribute('disabled') !== null ||
      el.getAttribute('aria-disabled') === 'true' ||
      el.classList?.contains?.('gem-button-disabled')
    );
  }

  function inspectClickable(el) {
    const reasons = [];
    if (!el || !el.isConnected) reasons.push('notConnected');
    if (el?.getAttribute?.('aria-hidden') === 'true') reasons.push('ariaHidden');
    if (el?.closest?.('[inert], [aria-hidden="true"]')) reasons.push('inertOrHiddenAncestor');
    if (el?.disabled) reasons.push('propDisabled');
    if (el?.getAttribute?.('disabled') !== null) reasons.push('attrDisabled');
    if (el?.getAttribute?.('aria-disabled') === 'true') reasons.push('ariaDisabled');
    if (el?.classList?.contains?.('gem-button-disabled')) reasons.push('classDisabled');

    if (reasons.length === 0 && el) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none') reasons.push('displayNone');
      if (style.visibility === 'hidden') reasons.push('visibilityHidden');
      if (style.pointerEvents === 'none') reasons.push('pointerEventsNone');
      if (parseFloat(style.opacity || '1') <= 0) reasons.push('opacityZero');
    }

    return { ok: reasons.length === 0, reasons };
  }

  function isClickable(el) {
    return inspectClickable(el).ok;
  }

  function isInCooldown(el) {
    const last = clickedAt.get(el);
    return typeof last === 'number' && Date.now() - last < CONFIG.clickCooldownMs;
  }

  function getRandomClickDelayMs() {
    return getRandomInt(CONFIG.clickDelayMinMs, CONFIG.clickDelayMaxMs);
  }

  function cancelPendingClick(btn, reason = '') {
    const entry = pendingClicks.get(btn);
    if (!entry) return;
    window.clearTimeout(entry.timerId);
    pendingClicks.delete(btn);
    if (reason) {
      log(`已取消按钮 "${entry.label}" 的延迟点击（${reason}）`);
    }
    updateToggleUI();
  }

  function cancelPendingDialogClick(btn, reason = '') {
    const entry = pendingDialogClicks.get(btn);
    if (!entry) return;
    window.clearTimeout(entry.timerId);
    pendingDialogClicks.delete(btn);
    if (reason) {
      log(`已取消遮挡弹窗按钮 "${entry.label}" 的延迟点击（${reason}）`);
    }
    updateToggleUI();
  }

  function clearAllPendingClicks(reason = '') {
    if (pendingClicks.size === 0 && pendingDialogClicks.size === 0) return;
    for (const [btn, entry] of pendingClicks.entries()) {
      window.clearTimeout(entry.timerId);
      pendingClicks.delete(btn);
    }
    for (const [btn, entry] of pendingDialogClicks.entries()) {
      window.clearTimeout(entry.timerId);
      pendingDialogClicks.delete(btn);
    }
    if (reason) {
      log(`已清理所有待执行的延迟点击（${reason}）`);
    }
    updateToggleUI();
  }

  function getCardContainer(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return el;
    const semantic = el.closest(CARD_CONTAINER_SELECTOR);
    if (semantic) return semantic;

    let cur = el.parentElement;
    for (
      let depth = 0;
      depth < 4 && cur && cur !== document.body && cur !== document.documentElement;
      depth++
    ) {
      if (cur.querySelector('button, [role="button"]')) {
        return cur;
      }
      cur = cur.parentElement;
    }

    return el.parentElement?.parentElement || el.parentElement || el;
  }

  function buildFingerprintsForElement(el) {
    const fps = [];
    const container = getCardContainer(el);
    if (container) {
      const t = normalizeText(container.textContent || '');
      if (t) fps.push(t.slice(0, 260));
    }
    const parent = el.parentElement;
    if (parent && parent !== container) {
      const pt = normalizeText(parent.textContent || '');
      if (pt) fps.push(pt.slice(0, 260));
    }
    return fps;
  }

  function rememberContainerStuckFingerprints(btn) {
    const fps = new Set(buildFingerprintsForElement(btn));
    const container = getCardContainer(btn);
    if (container) {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const raw = node.nodeValue;
        if (raw && raw.trim().length >= 6) {
          const norm = normalizeText(raw);
          if (CONFIG.stuckTriggerPhrases.some((p) => norm.includes(p)) && node.parentElement) {
            for (const fp of buildFingerprintsForElement(node.parentElement)) {
              fps.add(fp);
            }
          }
        }
        node = walker.nextNode();
      }
    }
    for (const fp of fps) {
      rememberHandledFingerprint(fp);
    }
  }

  function scheduleDelayedClick(btn) {
    if (pendingClicks.has(btn)) return;

    const label = getButtonLabel(btn);
    const delayMs = getRandomClickDelayMs();

    const timerId = window.setTimeout(() => {
      pendingClicks.delete(btn);

      if (!enabled || refreshMode === 'quota_wait') {
        updateToggleUI();
        return;
      }
      if (!isTargetButton(btn) || isInCooldown(btn) || !isClickable(btn)) {
        log(`按钮 "${label}" 在等待 ${(delayMs / 1000).toFixed(2)}s 后已消失或不可点击，跳过本次点击`);
        updateToggleUI();
        return;
      }

      const currentLabel = getButtonLabel(btn);
      clickedAt.set(btn, Date.now());

      try {
        rememberContainerStuckFingerprints(btn);
        btn.click();
        clickCount += 1;
        log(
          `已自动点击按钮 "${currentLabel}"（随机延迟 ${(delayMs / 1000).toFixed(
            2
          )}s，累计 ${clickCount} 次）`,
          btn
        );
        resetNormalRefresh('已点击可点击的允许按钮');
      } catch (err) {
        console.error('[Gemini Auto Allow] 点击失败:', err);
        updateToggleUI();
      }
    }, delayMs);

    pendingClicks.set(btn, { timerId, delayMs, label });
    updateToggleUI();
    log(`检测到可点击按钮 "${label}"，将在 ${(delayMs / 1000).toFixed(2)}s 后自动点击`, btn);
  }

  function scanAndClickAllowButtons(candidates) {
    for (const btn of Array.from(pendingClicks.keys())) {
      if (!btn.isConnected || !isTargetButton(btn) || !isClickable(btn)) {
        cancelPendingClick(btn, '按钮已消失或不可点击');
      }
    }

    let hasActiveAllowButton = pendingClicks.size > 0;

    for (const btn of candidates) {
      if (!isTargetButton(btn)) continue;
      if (!isClickable(btn)) continue;

      hasActiveAllowButton = true;
      if (isInCooldown(btn) || pendingClicks.has(btn)) continue;
      scheduleDelayedClick(btn);
    }

    return { hasActiveAllowButton };
  }

  // ================== 遮挡提示弹窗检测与自动关闭（休息一下等） ==================

  function getRandomDialogClickDelayMs() {
    return getRandomInt(CONFIG.dialogClickDelayMinMs, CONFIG.dialogClickDelayMaxMs);
  }

  function matchBreakReminderDialogText(text) {
    const norm = normalizeText(text);
    if (!norm || norm.length > CONFIG.dialogTextMaxLength) return null;
    for (const pattern of CONFIG.breakReminderDialogPatterns) {
      const hitRequired = pattern.requiredAny.some((kw) => norm.includes(kw));
      if (!hitRequired) continue;
      const hitContext = pattern.contextAny.some((kw) => norm.includes(kw));
      if (hitContext) return pattern.id;
    }
    return null;
  }

  function findBreakReminderDialog(btn) {
    if (!btn || btn.nodeType !== Node.ELEMENT_NODE) return null;
    if (btn.hasAttribute(UI_ATTR) || btn.closest?.(`[${UI_ATTR}]`)) return null;
    if (btn.closest?.(CONVERSATION_TURN_SELECTOR)) return null;

    const labels = getButtonCandidateLabels(btn);
    const matchedLabel = labels.find((l) => CONFIG.dismissDialogButtonLabels.has(l));
    if (!matchedLabel) return null;

    const dialog = btn.closest?.(DIALOG_CONTAINER_SELECTOR);
    if (!dialog) return null;
    if (dialog.hasAttribute?.(UI_ATTR) || dialog.closest?.(`[${UI_ATTR}]`)) return null;
    if (dialog.closest?.(CONVERSATION_TURN_SELECTOR)) return null;

    const patternId = matchBreakReminderDialogText(dialog.textContent || '');
    if (!patternId) return null;

    return { dialog, patternId, label: matchedLabel };
  }

  function scheduleDelayedDialogDismiss(btn, matchInfo) {
    if (pendingDialogClicks.has(btn)) return;

    const label = matchInfo.label;
    const patternId = matchInfo.patternId;
    const delayMs = getRandomDialogClickDelayMs();

    const timerId = window.setTimeout(() => {
      pendingDialogClicks.delete(btn);

      if (!enabled || refreshMode === 'quota_wait') {
        updateToggleUI();
        return;
      }
      const latestMatch = findBreakReminderDialog(btn);
      if (!latestMatch || isInCooldown(btn) || !isClickable(btn)) {
        log(
          `遮挡弹窗按钮 "${label}" 在等待 ${(delayMs / 1000).toFixed(2)}s 后已消失或不可点击，跳过本次点击`
        );
        updateToggleUI();
        return;
      }

      clickedAt.set(btn, Date.now());

      try {
        dispatchRobustClick(btn);
        dismissedDialogCount += 1;
        log(
          `已自动关闭遮挡弹窗 "${latestMatch.label}"（类型: ${latestMatch.patternId}，随机延迟 ${(
            delayMs / 1000
          ).toFixed(2)}s，累计关闭 ${dismissedDialogCount} 次）`,
          btn
        );
        updateToggleUI();
        // 关闭弹窗后立即复扫，第一时间释放被遮挡的允许按钮或 Autopilot 续跑
        scheduleScan();
      } catch (err) {
        console.error('[Gemini Auto Allow] 关闭遮挡弹窗失败:', err);
        updateToggleUI();
      }
    }, delayMs);

    pendingDialogClicks.set(btn, { timerId, delayMs, label, patternId });
    updateToggleUI();
    log(
      `检测到遮挡弹窗（类型: ${patternId}），将在 ${(delayMs / 1000).toFixed(2)}s 后自动点击 "${label}"`,
      btn
    );
  }

  function scanAndDismissBlockingDialogs(candidates) {
    for (const btn of Array.from(pendingDialogClicks.keys())) {
      if (!btn.isConnected || !findBreakReminderDialog(btn) || !isClickable(btn)) {
        cancelPendingDialogClick(btn, '遮挡弹窗已消失或不可点击');
      }
    }

    let hasActiveBlockingDialog = pendingDialogClicks.size > 0;

    for (const btn of candidates) {
      const matchInfo = findBreakReminderDialog(btn);
      if (!matchInfo) continue;
      if (!isClickable(btn)) continue;

      hasActiveBlockingDialog = true;
      if (isInCooldown(btn) || pendingDialogClicks.has(btn)) continue;
      scheduleDelayedDialogDismiss(btn, matchInfo);
    }

    return { hasActiveBlockingDialog };
  }


  // ================== 新对话自动切换任务模式与 Neon 模型（语言无关） ==================

  function clearAutoPresetMenuPollTimer() {
    if (autoPresetRouteState.menuPollTimer !== null) {
      window.clearTimeout(autoPresetRouteState.menuPollTimer);
      autoPresetRouteState.menuPollTimer = null;
    }
    autoPresetRouteState.menuOpenInFlight = false;
  }

  function resetAutoPresetRouteState(nextPath = getCurrentPathname()) {
    clearAutoPresetMenuPollTimer();
    autoPresetRouteState.pathname = String(nextPath || '');
    autoPresetRouteState.taskDone = false;
    autoPresetRouteState.taskAttempts = 0;
    autoPresetRouteState.modelDone = false;
    autoPresetRouteState.modelAttempts = 0;
    autoPresetRouteState.lastActionAt = 0;
  }

  function decodeBardVeMetadataFromJslog(jslog) {
    if (!jslog || typeof jslog !== 'string') return '';
    const match = jslog.match(/BardVeMetadataKey:([A-Za-z0-9+/_=-]+)/);
    if (!match || !match[1]) return '';
    try {
      const normalized = match[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      if (typeof atob === 'function') {
        return atob(padded);
      }
      if (typeof Buffer !== 'undefined') {
        return Buffer.from(padded, 'base64').toString('utf8');
      }
    } catch {}
    return '';
  }

  function queryAllAcrossRoots(selector) {
    const out = [];
    const seen = new Set();
    const roots = activeRoots.size > 0 ? activeRoots : [document];
    for (const root of roots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      try {
        for (const el of root.querySelectorAll(selector)) {
          if (el && !seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        }
      } catch {}
    }
    return out;
  }

  function isNeonTextMatch(rawText) {
    const text = normalizeText(rawText);
    if (!text) return false;
    return new RegExp(`\\b${CONFIG.autoPresetTargetModelName}\\b`, 'i').test(text);
  }

  function findTaskModeToggleTarget() {
    // 策略 1：优先匹配 gem-segmented-button-row 内 data-value="40" 或 jslog 前缀 370080; 的任务按钮
    const rows = queryAllAcrossRoots('gem-segmented-button-row');
    for (const row of rows) {
      if (!row || row.closest?.(`[${UI_ATTR}]`)) continue;
      const segments = Array.from(row.querySelectorAll?.('gem-segmented-button') || []);
      if (segments.length < 2) continue;

      let taskSeg = segments.find(
        (seg) => seg.getAttribute?.('data-value') === CONFIG.autoPresetTaskDataValue
      );
      if (!taskSeg) {
        taskSeg = segments.find((seg) => {
          const innerBtn = seg.querySelector?.('button');
          const jslog = innerBtn?.getAttribute?.('jslog') || '';
          return jslog.startsWith(CONFIG.autoPresetTaskJslogPrefix);
        });
      }
      if (!taskSeg) continue;

      const btn = taskSeg.querySelector?.('button') || taskSeg;
      const isSelected =
        Boolean(taskSeg.classList?.contains?.('gem-segmented-button-selected')) ||
        btn.getAttribute?.('aria-pressed') === 'true';
      return { row, segment: taskSeg, button: btn, isSelected };
    }

    // 策略 2：兜底按独立 jslog 前缀 370080; 定位任务按钮，完全不依赖界面文字语言
    const jslogBtns = queryAllAcrossRoots('button[jslog]');
    for (const btn of jslogBtns) {
      if (!btn || btn.closest?.(`[${UI_ATTR}]`)) continue;
      const jslog = btn.getAttribute?.('jslog') || '';
      if (!jslog.startsWith(CONFIG.autoPresetTaskJslogPrefix)) continue;
      const seg = btn.closest?.('gem-segmented-button') || null;
      const isSelected =
        Boolean(seg?.classList?.contains?.('gem-segmented-button-selected')) ||
        btn.getAttribute?.('aria-pressed') === 'true';
      return {
        row: btn.closest?.('gem-segmented-button-row') || null,
        segment: seg,
        button: btn,
        isSelected,
      };
    }

    return null;
  }

  function findModelPickerButton() {
    const directBtns = queryAllAcrossRoots('button[data-test-id="bard-mode-menu-button"]');
    for (const btn of directBtns) {
      if (btn && btn.isConnected !== false && !btn.closest?.(`[${UI_ATTR}]`)) {
        return btn;
      }
    }
    const fallbackBtns = queryAllAcrossRoots('bard-mode-switcher button[aria-haspopup="true"]');
    for (const btn of fallbackBtns) {
      if (btn && btn.isConnected !== false && !btn.closest?.(`[${UI_ATTR}]`)) {
        return btn;
      }
    }
    return null;
  }

  function isElementMatchedNeonModel(el) {
    if (!el) return false;
    // 1. 优先校验 jslog 中 BardVeMetadataKey 解码后的语言无关模型 ID
    const jslog = el.getAttribute?.('jslog') || '';
    if (jslog) {
      const decoded = decodeBardVeMetadataFromJslog(jslog);
      if (decoded && decoded.includes(CONFIG.autoPresetTargetModelId)) {
        return true;
      }
    }
    // 2. 校验 data-test-id 等语言无关属性
    const testId = (el.getAttribute?.('data-test-id') || '').toLowerCase();
    if (testId && testId.includes(CONFIG.autoPresetTargetModelName)) {
      return true;
    }
    // 3. 校验主标签文本（Neon 为专有名词，全语言界面统一展示）
    const primaryLabel = el.querySelector?.(
      '.picker-primary-text, [data-test-id="logo-pill-label-container"]'
    );
    if (primaryLabel && isNeonTextMatch(primaryLabel.textContent || '')) {
      return true;
    }
    return false;
  }

  function findOpenModelMenuContainers(pickerBtn) {
    const containers = [];
    const seen = new Set();
    const pushIfValid = (el) => {
      if (el && el.isConnected !== false && !seen.has(el) && !el.closest?.(`[${UI_ATTR}]`)) {
        seen.add(el);
        containers.push(el);
      }
    };

    // 1. 优先通过 aria-controls 精准定位触发按钮对应的菜单节点
    const controlsId = pickerBtn?.getAttribute?.('aria-controls') || '';
    if (controlsId && typeof document.getElementById === 'function') {
      pushIfValid(document.getElementById(controlsId));
    }

    // 2. 兜底扫描 Angular CDK Overlay 与标准菜单角色容器
    const menuSelectors = [
      '.cdk-overlay-container [role="menu"]',
      '.cdk-overlay-container [role="listbox"]',
      '.cdk-overlay-container .mat-mdc-menu-panel',
      '.cdk-overlay-pane',
      '[role="menu"]',
      'bard-mode-switcher gem-popover',
    ].join(', ');
    for (const el of queryAllAcrossRoots(menuSelectors)) {
      pushIfValid(el);
    }

    return containers;
  }

  function findNeonOptionInMenu(pickerBtn) {
    const containers = findOpenModelMenuContainers(pickerBtn);
    const itemSelector = [
      'button[data-test-id^="bard-mode-option-"]',
      'button[role="menuitem"]',
      'button[role="menuitemradio"]',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
      'button.mat-mdc-menu-item',
      'button',
    ].join(', ');

    for (const container of containers) {
      const items = Array.from(container.querySelectorAll?.(itemSelector) || []);
      for (const item of items) {
        if (!item || item === pickerBtn || item.closest?.(`[${UI_ATTR}]`)) continue;

        const jslog = item.getAttribute?.('jslog') || '';
        const decodedJslog = decodeBardVeMetadataFromJslog(jslog);
        const testId = (item.getAttribute?.('data-test-id') || '').toLowerCase();
        const text = extractCleanButtonText(item) || normalizeText(item.textContent || '');

        const matchedById = Boolean(
          decodedJslog && decodedJslog.includes(CONFIG.autoPresetTargetModelId)
        );
        const matchedByTestId = Boolean(
          testId && testId.includes(CONFIG.autoPresetTargetModelName)
        );
        const matchedByName = isNeonTextMatch(text);

        if (matchedById || matchedByTestId || matchedByName) {
          return item;
        }
      }
    }
    return null;
  }

  function closeModelMenuIfExpanded(pickerBtn) {
    if (!pickerBtn || pickerBtn.isConnected === false) return;
    if (pickerBtn.getAttribute?.('aria-expanded') === 'true') {
      dispatchRobustClick(pickerBtn);
    }
  }

  function pollForNeonMenuOption(pickerBtn, attempt = 0) {
    autoPresetRouteState.menuPollTimer = null;

    if (!autoPresetEnabled || !isNewChatPage()) {
      clearAutoPresetMenuPollTimer();
      updateAutoPresetUI();
      return;
    }

    if (pickerBtn && isElementMatchedNeonModel(pickerBtn)) {
      autoPresetRouteState.modelDone = true;
      clearAutoPresetMenuPollTimer();
      updateAutoPresetUI();
      return;
    }

    const neonOption = findNeonOptionInMenu(pickerBtn);
    if (neonOption) {
      if (isDisabledButton(neonOption) || !isClickable(neonOption)) {
        closeModelMenuIfExpanded(pickerBtn);
        autoPresetRouteState.modelDone = true;
        clearAutoPresetMenuPollTimer();
        log('模型下拉菜单中的 Neon 选项当前不可用，本次路由跳过自动切换');
        updateAutoPresetUI();
        return;
      }
      dispatchRobustClick(neonOption);
      autoPresetRouteState.modelDone = true;
      autoPresetRouteState.lastActionAt = Date.now();
      clearAutoPresetMenuPollTimer();
      log('已自动切换模型至 Neon');
      updateAutoPresetUI();
      return;
    }

    if (attempt + 1 >= CONFIG.autoPresetMenuMaxAttempts) {
      closeModelMenuIfExpanded(pickerBtn);
      autoPresetRouteState.modelDone = true;
      clearAutoPresetMenuPollTimer();
      log('模型下拉菜单中未找到 Neon 选项，已关闭菜单并停止本次路由重试');
      updateAutoPresetUI();
      return;
    }

    autoPresetRouteState.menuPollTimer = window.setTimeout(() => {
      pollForNeonMenuOption(pickerBtn, attempt + 1);
    }, CONFIG.autoPresetMenuWaitMs);
  }

  function ensureAutoPresetOnNewChat() {
    if (!IS_TOP || !autoPresetEnabled || !isNewChatPage()) {
      return false;
    }

    const currentPath = getCurrentPathname();
    if (autoPresetRouteState.pathname !== currentPath) {
      resetAutoPresetRouteState(currentPath);
    }

    if (autoPresetRouteState.taskDone && autoPresetRouteState.modelDone) {
      return false;
    }

    const now = Date.now();

    // 第一步：优先切换至任务模式（避免切模式后页面重置模型选择器）
    if (!autoPresetRouteState.taskDone) {
      const taskTarget = findTaskModeToggleTarget();
      if (taskTarget) {
        if (taskTarget.isSelected) {
          autoPresetRouteState.taskDone = true;
          updateAutoPresetUI();
        } else if (autoPresetRouteState.taskAttempts >= CONFIG.autoPresetMaxAttemptsPerRoute) {
          autoPresetRouteState.taskDone = true;
          updateAutoPresetUI();
        } else if (
          now - autoPresetRouteState.lastActionAt >= CONFIG.autoPresetActionCooldownMs &&
          !isDisabledButton(taskTarget.button) &&
          isClickable(taskTarget.button)
        ) {
          autoPresetRouteState.taskAttempts += 1;
          autoPresetRouteState.lastActionAt = now;
          dispatchRobustClick(taskTarget.button);
          log('已自动切换至任务模式（data-value=40）');
          updateAutoPresetUI();
          scheduleScan();
          return true;
        } else {
          return false;
        }
      }
    }

    // 第二步：切换模型至 Neon
    if (autoPresetRouteState.modelDone || autoPresetRouteState.menuOpenInFlight) {
      return false;
    }
    if (now - autoPresetRouteState.lastActionAt < CONFIG.autoPresetActionCooldownMs) {
      return false;
    }

    const pickerBtn = findModelPickerButton();
    if (!pickerBtn) {
      return false;
    }

    if (isElementMatchedNeonModel(pickerBtn)) {
      autoPresetRouteState.modelDone = true;
      updateAutoPresetUI();
      return false;
    }

    if (autoPresetRouteState.modelAttempts >= CONFIG.autoPresetMaxAttemptsPerRoute) {
      autoPresetRouteState.modelDone = true;
      updateAutoPresetUI();
      return false;
    }

    if (isDisabledButton(pickerBtn) || !isClickable(pickerBtn)) {
      return false;
    }

    autoPresetRouteState.modelAttempts += 1;
    autoPresetRouteState.lastActionAt = now;
    autoPresetRouteState.menuOpenInFlight = true;
    updateAutoPresetUI();

    if (pickerBtn.getAttribute?.('aria-expanded') !== 'true') {
      dispatchRobustClick(pickerBtn);
    }

    autoPresetRouteState.menuPollTimer = window.setTimeout(() => {
      pollForNeonMenuOption(pickerBtn, 0);
    }, CONFIG.autoPresetMenuWaitMs);
    return true;
  }

  function setAutoPresetEnabled(nextState) {
    autoPresetEnabled = Boolean(nextState);
    saveAutoPresetEnabled(autoPresetEnabled);
    if (!autoPresetEnabled) {
      clearAutoPresetMenuPollTimer();
    } else if (isNewChatPage()) {
      resetAutoPresetRouteState(getCurrentPathname());
      scheduleScan();
    }
    updateAutoPresetUI();
    log(
      autoPresetEnabled
        ? '已开启新对话自动切换 Neon 与任务模式'
        : '已关闭新对话自动切换 Neon 与任务模式'
    );
  }


  // ================== 内置跨 Tab 无刷新原地热更新与生命周期卸载 ==================

  function disposeCurrentRuntime(reason = '运行时卸载') {
    if (runtimeDisposed) return;
    runtimeDisposed = true;

    try {
      persistTabState();
    } catch {}

    clearAllPendingClicks(reason);
    cancelPendingAutopilot(reason);
    clearAutoPresetMenuPollTimer();
    clearStuckWatch(reason);

    if (scanTimer !== null) {
      window.clearTimeout(scanTimer);
      scanTimer = null;
    }

    for (const id of managedIntervals) {
      try {
        window.clearInterval(id);
      } catch {}
    }
    managedIntervals.clear();

    for (const id of managedTimeouts) {
      try {
        window.clearTimeout(id);
      } catch {}
    }
    managedTimeouts.clear();

    for (const obs of activeObservers) {
      try {
        obs.disconnect();
      } catch {}
    }
    activeObservers.clear();
    activeRoots.clear();

    for (const item of managedListeners) {
      try {
        item.target.removeEventListener(item.type, item.handler, item.options);
      } catch {}
    }
    managedListeners.length = 0;

    if (gmValueChangeListenerIds.length > 0 && typeof GM_removeValueChangeListener === 'function') {
      for (const listenerId of gmValueChangeListenerIds) {
        try {
          GM_removeValueChangeListener(listenerId);
        } catch {}
      }
    }
    gmValueChangeListenerIds.length = 0;

    try {
      crossTabSyncCoalescer.dispose();
    } catch {}

    if (tabFocusChannel) {
      try {
        tabFocusChannel.close();
      } catch {}
      tabFocusChannel = null;
    }

    if (typeof restoreHistoryMethods === 'function') {
      try {
        restoreHistoryMethods();
      } catch {}
      restoreHistoryMethods = null;
    }
    routeChangeListenersInstalled = false;

    if (globalThis.__GEMINI_AUTO_ALLOW_VISIBILITY_BRIDGE__) {
      globalThis.__GEMINI_AUTO_ALLOW_VISIBILITY_BRIDGE__.onVisibilityChange = null;
    }

    try {
      panelContainer?.remove?.();
      mobileBackdropEl?.remove?.();
      tooltipEl?.remove?.();
      sortMenuEl?.remove?.();
      const staleRootNodes = document.querySelectorAll?.(`[${UI_ATTR}="root"], [${UI_ATTR}="backdrop"], [${UI_ATTR}="tooltip"], [${UI_ATTR}="sort-menu"]`) || [];
      for (const node of staleRootNodes) {
        node.remove?.();
      }
    } catch {}

    panelContainer = null;
    mobileBackdropEl = null;
    tooltipEl = null;
    sortMenuEl = null;
    sortMenuOpen = false;

    if (globalThis.__GEMINI_AUTO_ALLOW_ACTIVE_RUNTIME__?.instanceId === RUNTIME_INSTANCE_ID) {
      globalThis.__GEMINI_AUTO_ALLOW_ACTIVE_RUNTIME__ = null;
    }

    log(`已卸载旧版运行时 v${SCRIPT_VERSION}（${reason}）`);
  }




  // ================== 用量拉取与解析（支持多账号代刷） ==================

  function extractUsageInfoFromHtml(html) {
    const needle = '\\"getUsageInfo\\":{';
    const i = html.indexOf(needle);
    if (i < 0) return null;

    const start = i + needle.length - 1;
    let depth = 0;
    for (let k = start; k < html.length; k++) {
      const c = html[k];
      if (c === '\\' && k + 1 < html.length && html[k + 1] === '"') {
        k++;
        continue;
      }
      if (c === '{') {
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) {
          const block = html.slice(start, k + 1);
          const unescaped = block.replace(/\\"/g, '"');
          return JSON.parse(unescaped);
        }
      }
    }
    return null;
  }

  async function fetchUsageViaGraphql(accountIndex = getAccountIndex(), storedPrefix = '') {
    const resp = await fetch(getUsageGraphqlUrl(accountIndex, storedPrefix), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const rawText = await resp.text();
    const cleaned = rawText.replace(/^\)\]\}'\s*\n?/, '');
    const payload = JSON.parse(cleaned);
    const root = Array.isArray(payload) ? payload[0] : payload;
    const info = root?.data?.viewer?.if_can_see_usage_limits?.rpcs?.getUsageInfo;
    if (!info || !Array.isArray(info.pools)) {
      throw new Error('GraphQL missing getUsageInfo.pools');
    }
    return info;
  }

  async function fetchUsageViaHtml(accountIndex = getAccountIndex(), storedPrefix = '') {
    const resp = await fetch(getUsageUrl(accountIndex, storedPrefix), {
      method: 'GET',
      credentials: 'include',
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const html = await resp.text();
    const info = extractUsageInfoFromHtml(html);
    if (!info || !Array.isArray(info.pools)) {
      throw new Error('HTML missing getUsageInfo.pools');
    }
    return info;
  }

  function pickRawPoolSnapshot(pool) {
    if (!pool || typeof pool !== 'object') return null;
    const raw = {};
    if (typeof pool.percentageUsed === 'number') {
      raw.percentageUsed = pool.percentageUsed;
    }
    if (pool.remainingCredits !== undefined && pool.remainingCredits !== null) {
      raw.remainingCredits = pool.remainingCredits;
    }
    for (const [k, v] of Object.entries(pool)) {
      if (k === 'poolType' || k === 'gxu' || k === 'percentageUsed' || k === 'remainingCredits') {
        continue;
      }
      if (typeof v === 'number' || (typeof v === 'string' && v.length <= 40)) {
        raw[k] = v;
      }
    }
    return Object.keys(raw).length > 0 ? raw : null;
  }

  function parseUsagePools(info, source) {
    const byType = {};
    for (const p of info.pools) {
      if (p?.poolType) byType[p.poolType] = p;
    }
    const five = byType.GXU_FIVE_HOURLY;
    const week = byType.GXU_WEEKLY;

    return {
      error: null,
      tier: info.subscriptionTier || '',
      fiveHourUsedPct:
        five && typeof five.percentageUsed === 'number'
          ? Math.round(five.percentageUsed * 10000) / 100
          : null,
      fiveHourRemaining: five?.remainingCredits ?? null,
      fiveHourResetUtc: five?.gxu?.windowRefreshesAt ?? null,
      fiveHourRaw: pickRawPoolSnapshot(five),
      weeklyUsedPct:
        week && typeof week.percentageUsed === 'number'
          ? Math.round(week.percentageUsed * 10000) / 100
          : null,
      weeklyRemaining: week?.remainingCredits ?? null,
      weeklyResetUtc: week?.gxu?.windowRefreshesAt ?? null,
      weeklyRaw: pickRawPoolSnapshot(week),
      updatedAt: Date.now(),
      source,
    };
  }

  async function fetchAccountUsage(accountIndex, storedPrefix = '', manual = false) {
    if (!IS_TOP || loadingAccounts.has(accountIndex)) return;
    loadingAccounts.add(accountIndex);
    const isCurrent = accountIndex === getAccountIndex();
    if (isCurrent) usageState.loading = true;
    updateUsageUI(true);

    let info = null;
    let source = '';
    let lastErr = null;

    try {
      info = await fetchUsageViaGraphql(accountIndex, storedPrefix);
      source = 'GraphQL';
    } catch (err) {
      lastErr = err;
      try {
        info = await fetchUsageViaHtml(accountIndex, storedPrefix);
        source = 'HTML';
      } catch (err2) {
        lastErr = err2;
      }
    }

    loadingAccounts.delete(accountIndex);
    if (isCurrent) usageState.loading = false;

    if (info && Array.isArray(info.pools)) {
      const parsed = parseUsagePools(info, source);
      if (isCurrent) {
        Object.assign(usageState, parsed);
      }
      saveAccountUsageToRegistry(accountIndex, parsed, storedPrefix);

      if (manual) {
        log(
          `账号 #${accountIndex} 刷新用量成功 (${source}): 5h已用=${formatPct(
            parsed.fiveHourUsedPct
          )} (重置 ${formatLocalTime(parsed.fiveHourResetUtc)}), 周已用=${formatPct(
            parsed.weeklyUsedPct
          )} (重置 ${formatLocalTime(parsed.weeklyResetUtc)})`
        );
      }
    } else {
      const errMsg = lastErr ? String(lastErr.message || lastErr) : 'PARSE_FAILED';
      if (isCurrent) {
        usageState.error = errMsg;
      }
      saveAccountUsageToRegistry(accountIndex, { error: errMsg }, storedPrefix);
      log(`账号 #${accountIndex} 用量获取失败:`, errMsg);
    }

    updateUsageUI(true);
  }

  async function refreshUsage(manual = false, includeOtherAccounts = false) {
    if (!IS_TOP) return;
    const curIdx = getAccountIndex();
    await fetchAccountUsage(curIdx, getAccountPrefix(), manual);

    if (!includeOtherAccounts) return;
    // 只有前台 Tab 才代刷后台账号，避免多 Tab 并发重复请求
    if (getRealTabHidden() && !manual) return;

    const accounts = getSortedRegisteredAccounts();
    const now = Date.now();
    for (const acc of accounts) {
      if (acc.index === curIdx) continue;
      const isStale =
        !acc.updatedAt || now - Number(acc.updatedAt) >= CONFIG.proxyRefreshStaleMs;
      if (manual || isStale) {
        await new Promise((r) => window.setTimeout(r, CONFIG.proxyRefreshStaggerMs));
        await fetchAccountUsage(acc.index, acc.prefix, manual);
      }
    }
  }

  function formatLocalTime(isoStr) {
    if (!isoStr) return '未开始 / 未知';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatPct(val) {
    if (typeof val !== 'number' || Number.isNaN(val)) return '--';
    const rounded = Math.round(val * 10) / 10;
    return `${rounded.toFixed(1)}%`;
  }

  function formatCountdownShort(ms) {
    if (ms <= 0) return '即将';
    const totalMin = Math.ceil(ms / 60000);
    const days = Math.floor(totalMin / (24 * 60));
    const hours = Math.floor((totalMin % (24 * 60)) / 60);
    const mins = totalMin % 60;
    if (days > 0) return `${days}d${hours}h`;
    if (hours > 0) return `${hours}h${mins}m`;
    return `${mins}m`;
  }

  const BUDGET_COLOR_STOPS = [
    { pos: 0.0, rgb: [185, 28, 28] },
    { pos: 0.35, rgb: [194, 65, 12] },
    { pos: 0.55, rgb: [180, 83, 9] },
    { pos: 0.78, rgb: [15, 118, 110] },
    { pos: 1.0, rgb: [21, 128, 61] },
  ];

  function getBudgetColor(score) {
    const s = Math.max(0, Math.min(1, score));
    for (let i = 0; i < BUDGET_COLOR_STOPS.length - 1; i++) {
      const a = BUDGET_COLOR_STOPS[i];
      const b = BUDGET_COLOR_STOPS[i + 1];
      if (s <= b.pos) {
        const t = (s - a.pos) / (b.pos - a.pos);
        const r = Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * t);
        const g = Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * t);
        const bl = Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * t);
        return `rgb(${r}, ${g}, ${bl})`;
      }
    }
    return 'rgb(21, 128, 61)';
  }

  function evaluateFiveHourBudget(accData = usageState) {
    const usedPct = accData?.fiveHourUsedPct;
    const resetUtc = accData?.fiveHourResetUtc;
    const isLoading = loadingAccounts.has(accData?.index ?? getAccountIndex());

    if (typeof usedPct !== 'number' || Number.isNaN(usedPct)) {
      return {
        btnText: isLoading ? '5h 加载中···' : accData?.error ? '5h 获取失败' : '5h --',
        chipText: isLoading ? '5h …' : accData?.error ? '5h 失败' : '5h --',
        pillPctText: isLoading ? '…' : '--',
        color: accData?.error && !accData?.updatedAt ? '#b91c1c' : '#475569',
        badge: isLoading ? '刷新中' : '无数据',
        verdict: '暂未获取到 5 小时额度信息',
        remPct: null,
        usedPct: null,
        runMin: null,
        resetText: '未知',
        countdownText: '--',
        remainingCredits: accData?.fiveHourRemaining ?? null,
      };
    }

    const remPct = Math.max(0, Math.min(100, Math.round((100 - usedPct) * 100) / 100));
    const runMin = (remPct / 100) * CONFIG.fiveHourFullRunMinutes;
    const runMinRounded = Math.round(runMin);

    const resetMs = resetUtc ? new Date(resetUtc).getTime() : NaN;
    const hasReset = !Number.isNaN(resetMs);
    const remMs = hasReset ? resetMs - Date.now() : NaN;
    const resetMin = hasReset ? Math.max(0, remMs / 60000) : NaN;
    const countdownText = hasReset ? formatCountdownShort(remMs) : '未开始';

    let score = 0.5;
    let badge = '正常';
    let verdict = '';

    const ampleMin = Math.round(CONFIG.fiveHourFullRunMinutes * 0.5); // 60m
    const tightMin = Math.round(CONFIG.fiveHourFullRunMinutes * 0.25); // 30m

    if (hasReset && resetMin <= CONFIG.smartSortResetTreatFullMin) {
      score = 0.98;
      badge = '即将满血';
      verdict = `距 5h 刷新仅 ${countdownText}，可视作满额（约 ${CONFIG.fiveHourFullRunMinutes}m）直接使用`;
    } else if (!hasReset) {
      if (remPct >= 99) {
        score = 1.0;
        badge = '满额待命';
        verdict = `尚未开启 5h 窗口，满额可连跑约 ${CONFIG.fiveHourFullRunMinutes} 分钟`;
      } else if (runMin >= ampleMin) {
        score = 0.9;
        badge = '充裕';
        verdict = `估算可连跑约 ${runMinRounded} 分钟，可放心开大任务`;
      } else if (runMin >= tightMin) {
        score = 0.55;
        badge = '偏紧';
        verdict = `估算可连跑约 ${runMinRounded} 分钟，注意控制任务体量`;
      } else {
        score = 0.15;
        badge = '告急';
        verdict = `仅可连跑约 ${runMinRounded} 分钟，随时可能触发限额`;
      }
    } else if (remPct <= 0.5) {
      if (resetMin <= 15) {
        score = 0.52;
        badge = '即将解封';
        verdict = `当前已撞限额，约 ${countdownText} 后刷新恢复`;
      } else if (resetMin <= 45) {
        score = 0.28;
        badge = '等待恢复';
        verdict = `当前已撞限额，需等待 ${countdownText} 刷新`;
      } else {
        score = 0.0;
        badge = '已撞限额';
        verdict = `当前已撞限额，距离重置还有 ${countdownText}`;
      }
    } else if (runMin >= resetMin) {
      score = 1.0;
      badge = '不断档 · 预算拉满';
      verdict = `可连跑约 ${runMinRounded}m ≥ 距重置 ${countdownText}，跑完前自动续杯`;
    } else {
      const waitMin = Math.max(0, resetMin - runMin);
      const waitText = formatCountdownShort(waitMin * 60000);

      if (runMin >= ampleMin) {
        score = 0.85 + 0.15 * Math.min(1, (runMin - ampleMin) / Math.max(1, ampleMin));
        badge = '充裕';
        verdict = `可连跑约 ${runMinRounded}m，余量充足，可放心开大任务`;
      } else if (waitMin <= 15) {
        score = 0.78 + 0.14 * (1 - waitMin / 15);
        badge = '宽松 · 快刷新';
        verdict = `可连跑约 ${runMinRounded}m，即使跑满最多等 ${Math.ceil(waitMin)}m 即刷新`;
      } else if (runMin >= tightMin) {
        score = 0.45 + 0.2 * ((runMin - tightMin) / Math.max(1, ampleMin - tightMin));
        badge = '偏紧';
        verdict = `可连跑约 ${runMinRounded}m，跑满后需等 ${waitText} 刷新，大任务易中断`;
      } else if (waitMin <= 45) {
        score = 0.4 + 0.15 * (1 - (waitMin - 15) / 30);
        badge = '偏紧 · 较快刷新';
        verdict = `仅可连跑约 ${runMinRounded}m，跑满后需等 ${Math.ceil(waitMin)}m 刷新`;
      } else {
        score = Math.max(0, 0.3 * (runMin / Math.max(1, tightMin)));
        badge = '告急';
        verdict = `仅可连跑约 ${runMinRounded}m，跑满后需等 ${waitText}，慎开重任务`;
      }
    }

    const spinMark = isLoading ? ' ↻' : '';
    const spinCompact = isLoading ? '↻' : '';
    const timeSuffix = hasReset ? `·${countdownText}` : '';
    const timeFull = hasReset ? ` · ${countdownText}` : '';
    return {
      btnText: `5h 剩${formatPct(remPct)}${timeFull}${spinMark}`,
      chipText: `5h ${formatPct(remPct, true)}${timeSuffix}${spinCompact}`,
      pillPctText: formatPct(remPct, true),
      color: getBudgetColor(score),
      badge,
      verdict,
      remPct,
      usedPct,
      runMin: runMinRounded,
      resetText: hasReset ? formatLocalTime(resetUtc) : '未开始',
      countdownText,
      remainingCredits: accData?.fiveHourRemaining ?? null,
    };
  }

  function evaluateWeeklyBudget(accData = usageState) {
    const usedPct = accData?.weeklyUsedPct;
    const resetUtc = accData?.weeklyResetUtc;
    const isLoading = loadingAccounts.has(accData?.index ?? getAccountIndex());

    if (typeof usedPct !== 'number' || Number.isNaN(usedPct)) {
      return {
        btnText: isLoading ? '周 加载中···' : accData?.error ? '周 获取失败' : '周 --',
        chipText: isLoading ? '周 …' : accData?.error ? '周 失败' : '周 --',
        color: accData?.error && !accData?.updatedAt ? '#b91c1c' : '#475569',
        badge: isLoading ? '刷新中' : '无数据',
        verdict: '暂未获取到周额度信息',
        remPct: null,
        usedPct: null,
        resetText: '未知',
        countdownText: '--',
        remainingCredits: accData?.weeklyRemaining ?? null,
      };
    }

    const remPct = Math.max(0, Math.min(100, Math.round((100 - usedPct) * 100) / 100));
    const remRatio = remPct / 100;
    const resetMs = resetUtc ? new Date(resetUtc).getTime() : NaN;
    const hasReset = !Number.isNaN(resetMs);
    const remMs = hasReset ? resetMs - Date.now() : NaN;
    const countdownText = hasReset ? formatCountdownShort(remMs) : '未知';

    let score = 0.5;
    let badge = '正常';
    let verdict = '';

    if (remPct <= 0.5) {
      if (hasReset && remMs <= 2 * 3600 * 1000) {
        score = 0.5;
        badge = '即将解封';
        verdict = `本周额度已耗尽，约 ${countdownText} 后周重置`;
      } else {
        score = 0.0;
        badge = '本周已用尽';
        verdict = `本周额度已耗尽，距周重置还有 ${countdownText}`;
      }
    } else if (!hasReset) {
      if (remPct >= 50) {
        score = 0.9;
        badge = '充裕';
        verdict = `本周还剩 ${formatPct(remPct)}，余量充足`;
      } else if (remPct >= 20) {
        score = 0.55;
        badge = '偏紧';
        verdict = `本周还剩 ${formatPct(remPct)}，留意消耗节奏`;
      } else {
        score = 0.15;
        badge = '告急';
        verdict = `本周仅剩 ${formatPct(remPct)}，建议省着用`;
      }
    } else if (
      (remMs <= 12 * 3600 * 1000 && remPct >= 10) ||
      (remMs <= 3 * 3600 * 1000 && remPct >= 3)
    ) {
      score = 1.0;
      badge = '即将周重置 · 充裕';
      verdict = `距周重置仅剩 ${countdownText}，当前剩余 ${formatPct(remPct)} 可放开使用`;
    } else {
      const timeRatio = Math.max(0.001, Math.min(1, remMs / CONFIG.weeklyCycleMs));
      const pace = remRatio / timeRatio;

      if (remPct < 10 && remMs > 12 * 3600 * 1000) {
        score = Math.min(0.22, (remPct / 10) * 0.22);
        badge = '周余量告急';
        verdict = `仅剩 ${formatPct(remPct)}，但距周重置还有 ${countdownText}，需严格控制`;
      } else if (remPct < 18 && remMs > 24 * 3600 * 1000) {
        score = Math.min(0.45, 0.25 + ((remPct - 10) / 8) * 0.2);
        badge = '周余量偏紧';
        verdict = `剩余 ${formatPct(remPct)}，距周重置还有 ${countdownText}，注意控制消耗`;
      } else if (pace >= 1.0 || remPct >= 60) {
        score = Math.min(1, 0.78 + 0.22 * Math.min(1, (pace - 0.8) / 0.8));
        badge = '充裕';
        verdict = `剩余 ${formatPct(remPct)} 领先于剩余周期（${countdownText}），可放心使用`;
      } else if (pace >= 0.55) {
        score = 0.48 + 0.25 * ((pace - 0.55) / 0.45);
        badge = '偏紧';
        verdict = `消耗略快于周期进度，剩余 ${formatPct(remPct)} 需撑过 ${countdownText}`;
      } else {
        score = Math.max(0, 0.4 * (pace / 0.55));
        badge = '告急';
        verdict = `消耗明显超前，仅剩 ${formatPct(remPct)} 需撑过 ${countdownText}`;
      }
    }

    const spinMark = isLoading ? ' ↻' : '';
    const spinCompact = isLoading ? '↻' : '';
    const timeSuffix = hasReset ? `·${countdownText}` : '';
    const timeFull = hasReset ? ` · ${countdownText}` : '';
    return {
      btnText: `周 剩${formatPct(remPct)}${timeFull}${spinMark}`,
      chipText: `周 ${formatPct(remPct, true)}${timeSuffix}${spinCompact}`,
      color: getBudgetColor(score),
      badge,
      verdict,
      remPct,
      usedPct,
      resetText: hasReset ? formatLocalTime(resetUtc) : '未知',
      countdownText,
      remainingCredits: accData?.weeklyRemaining ?? null,
    };
  }

  // 计算周额度连续时间基准、5h 限额不可跑完必浪费红区与分段节奏进度
  function evaluateWeeklyPacing(accData = usageState, now = Date.now()) {
    return evaluateWeeklyPacingCore(accData, CONFIG, now);
  }

  // 使用 Preact 组件渲染周额度分段节奏进度条（含最前端必浪费红区与调亮的超跑安全线）
  function buildWeeklyPacingBar(pacing) {
    return mountWeeklyPacingBarElement(pacing, CONFIG.weeklyPaceBarHeightPx, UI_ATTR);
  }

  function h(tag, styleObj = null, children = null, attrs = null) {
    const el = document.createElement(tag);
    if (styleObj) Object.assign(el.style, styleObj);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null && v !== undefined) el.setAttribute(k, String(v));
      }
    }
    if (children !== null && children !== undefined) {
      const list = Array.isArray(children) ? children : [children];
      for (const child of list) {
        if (child === null || child === undefined || child === false) continue;
        if (typeof child === 'string' || typeof child === 'number') {
          el.appendChild(document.createTextNode(String(child)));
        } else {
          el.appendChild(child);
        }
      }
    }
    return el;
  }

  function clearChildren(el) {
    if (!el) return;
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
    } else {
      while (el.firstChild) el.removeChild(el.firstChild);
    }
  }

  function createPinIcon(isPinned = false) {
    const svgNs = 'http://www.w3.org/2000/svg';
    const createNode = (tag) =>
      typeof document.createElementNS === 'function'
        ? document.createElementNS(svgNs, tag)
        : document.createElement(tag);
    const svg = createNode('svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none');
    if (svg.style) {
      svg.style.display = 'block';
      svg.style.pointerEvents = 'none';
      svg.style.flexShrink = '0';
    }
    const pathEl = createNode('path');
    // 标准斜置图钉轮廓：已钉住时实心填充，未钉住时仅描边
    pathEl.setAttribute(
      'd',
      'M16 3l5 5-1.5 1.5-2-.5L13.5 13l1 4-1.5 1.5-4.2-4.2L4 19l-.7-.7 4.7-4.8-4.2-4.2L5.3 7.8l4 1L13.3 4.8l-.5-2L14.3 1.3z'
    );
    pathEl.setAttribute('fill', isPinned ? 'currentColor' : 'none');
    pathEl.setAttribute('stroke', 'currentColor');
    pathEl.setAttribute('stroke-width', '1.8');
    pathEl.setAttribute('stroke-linecap', 'round');
    pathEl.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(pathEl);
    return svg;
  }

  function checkAutoResetRefresh() {
    if (usageState.loading) return;
    const now = Date.now();
    const candidates = [usageState.fiveHourResetUtc, usageState.weeklyResetUtc].filter(Boolean);
    for (const utc of candidates) {
      const ms = new Date(utc).getTime();
      if (
        !Number.isNaN(ms) &&
        now >= ms + CONFIG.quotaBufferMs &&
        usageState.lastAutoResetTriggerUtc !== utc
      ) {
        usageState.lastAutoResetTriggerUtc = utc;
        log(`检测到重置时间已到（${formatLocalTime(utc)}），自动刷新用量数据`);
        refreshUsage(false, false);
        break;
      }
    }
  }

  // ================== 额度提示解析与刷新看门狗（独立模块） ==================

  function parseQuotaResetTime(text) {
    const now = new Date();
    const currentYear = now.getFullYear();

    const zhMatch = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{2})/);
    if (zhMatch) {
      const month = parseInt(zhMatch[1], 10) - 1;
      const day = parseInt(zhMatch[2], 10);
      const hour = parseInt(zhMatch[3], 10);
      const minute = parseInt(zhMatch[4], 10);

      const target = new Date(currentYear, month, day, hour, minute, 0, 0);
      if (target.getTime() < now.getTime() - 180 * 24 * 3600 * 1000) {
        target.setFullYear(currentYear + 1);
      }
      return {
        hasExactTime: true,
        targetMs: target.getTime() + CONFIG.quotaBufferMs,
        label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      };
    }

    const enMatch = text.match(
      /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:,?\s+at|\s+at|,)?\s+(\d{1,2}):(\d{2})\s*(am|pm)?\b/i
    );
    if (enMatch) {
      const month = MONTH_MAP[enMatch[1].toLowerCase()];
      const day = parseInt(enMatch[2], 10);
      let hour = parseInt(enMatch[3], 10);
      const minute = parseInt(enMatch[4], 10);
      const meridiem = (enMatch[5] || '').toLowerCase();

      if (meridiem === 'pm' && hour < 12) hour += 12;
      if (meridiem === 'am' && hour === 12) hour = 0;

      const target = new Date(currentYear, month, day, hour, minute, 0, 0);
      if (target.getTime() < now.getTime() - 180 * 24 * 3600 * 1000) {
        target.setFullYear(currentYear + 1);
      }
      return {
        hasExactTime: true,
        targetMs: target.getTime() + CONFIG.quotaBufferMs,
        label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      };
    }

    return { hasExactTime: false, targetMs: null, label: '' };
  }

  function clearStuckWatch(reason = '') {
    pendingStuckCandidate = null;
    if (refreshMode === 'stuck_watch') {
      refreshMode = 'normal';
      lastStuckDebugKey = '';
      if (reason) log(`${reason}，退出 3 分钟快速恢复倒计时`);
      updateToggleUI();
      updateCollapsedPillUI();
    }
  }

  function resetNormalRefresh(reason = '') {
    refreshMode = 'normal';
    refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
    quotaHasExactTime = false;
    quotaResetLabel = '';
    lastStuckDebugKey = '';
    pendingStuckCandidate = null;
    nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;
    if (reason) {
      log(`${reason}，已重置为 ${Math.round(CONFIG.normalRefreshIntervalMs / 60000)} 分钟常规刷新`);
    }
    updateToggleUI();
    updateCollapsedPillUI();
  }

  function enterQuotaWaitMode(parsedTime) {
    if (!isChatPage()) return;
    clearAllPendingClicks('检测到用量限额提示');
    cancelPendingAutopilot('检测到用量限额提示');
    triggerAgentBusFailoverIfActive('当前账号触发 5h/周用量限额');
    pendingStuckCandidate = null;
    const now = Date.now();
    if (parsedTime.hasExactTime && parsedTime.targetMs) {
      const targetAt = parsedTime.targetMs > now ? parsedTime.targetMs : now + 15 * 1000;

      if (
        refreshMode !== 'quota_wait' ||
        !quotaHasExactTime ||
        Math.abs(nextRefreshAt - targetAt) > 5000
      ) {
        refreshMode = 'quota_wait';
        refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
        quotaHasExactTime = true;
        quotaResetLabel = parsedTime.label;
        nextRefreshAt = targetAt;
        log(`检测到用量限额提示，将于 ${parsedTime.label} 恢复后自动刷新`);
        updateToggleUI();
        updateCollapsedPillUI();
      }
    } else if (refreshMode !== 'quota_wait') {
      refreshMode = 'quota_wait';
      refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
      quotaHasExactTime = false;
      quotaResetLabel = '';
      nextRefreshAt = now + CONFIG.quotaPollIntervalMs;
      log('检测到用量限额提示（未包含具体时刻），进入等待额度探测模式，恢复后将自动刷新');
      updateToggleUI();
      updateCollapsedPillUI();
    }
  }

  function armStuckRefresh(item) {
    if (!isChatPage()) return;
    if (refreshMode === 'quota_wait') return;
    const targetTime = Date.now() + CONFIG.stuckRefreshIntervalMs;
    const debugKey = `${item.fp}__${item.scopeButtonsSummary}`;
    if (debugKey !== lastStuckDebugKey) {
      lastStuckDebugKey = debugKey;
      log('【触发3m卡住诊断】', {
        matchedPhrase: item.matchedPhrase,
        elTag: item.elTag,
        containerTag: item.containerTag,
        fp: item.fp,
        scopeButtons: item.scopeButtonsSummary,
      });
    }

    if (refreshMode !== 'stuck_watch') {
      refreshMode = 'stuck_watch';
      refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
      nextRefreshAt = Math.min(nextRefreshAt, targetTime);
      log(
        `连续 ${Math.round(
          CONFIG.stuckConfirmGraceMs / 1000
        )}s 检测到最新确认提示且无可用允许按钮，启动 ${Math.round(
          CONFIG.stuckRefreshIntervalMs / 60000
        )} 分钟快速恢复刷新`
      );
      updateToggleUI();
      updateCollapsedPillUI();
    }
  }

  function isFollowedByNewerConversationTurn(el) {
    if (!el || !el.isConnected) return false;
    let lastTurn = null;
    for (const root of activeRoots) {
      const turns = root.querySelectorAll(CONVERSATION_TURN_SELECTOR);
      if (turns.length > 0) {
        const candidate = turns[turns.length - 1];
        if (
          !lastTurn ||
          (lastTurn.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
        ) {
          lastTurn = candidate;
        }
      }
    }
    if (!lastTurn) return false;
    if (lastTurn === el || lastTurn.contains(el)) return false;
    return (el.compareDocumentPosition(lastTurn) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  }

  function evaluateStuckRefreshWatch(allStuckHits, candidates) {
    if (!isChatPage()) {
      clearStuckWatch();
      return;
    }

    if (isGeminiGenerating()) {
      clearStuckWatch('模型正在生成中');
      return;
    }

    if (allStuckHits.length === 0) {
      // 当最新回复处于“界面中断待同步”挂起态时，同样启用 3 分钟快速恢复刷新以拉回后台真实进度
      const activeSubagent = detectActiveSubagentIndicator();
      if (activeSubagent && activeSubagent.interruptedPending) {
        const interruptedFp = `interrupted_pending:${activeSubagent.reason || 'pending'}`;
        const now = Date.now();
        if (!pendingStuckCandidate || pendingStuckCandidate.fp !== interruptedFp) {
          pendingStuckCandidate = { fp: interruptedFp, firstSeenAt: now };
          return;
        }
        if (now - pendingStuckCandidate.firstSeenAt < CONFIG.stuckConfirmGraceMs) {
          return;
        }
        armStuckRefresh({
          fp: interruptedFp,
          matchedPhrase: activeSubagent.reason || 'Task processing was interrupted and remains pending.',
          elTag: 'spark-thinking-steps',
          containerTag: 'model-response',
          scopeButtonsSummary: 'interrupted_pending',
        });
        return;
      }
      clearStuckWatch('确认提示已消失');
      return;
    }

    const latestHit = allStuckHits[allStuckHits.length - 1];
    const el = latestHit.el;
    if (!el || !el.isConnected || isFollowedByNewerConversationTurn(el)) {
      clearStuckWatch('确认提示属于历史已过对话轮次');
      return;
    }

    const container = getCardContainer(el);
    const fps = buildFingerprintsForElement(el);
    const primaryFp = fps[0] || normalizeText(el.textContent).slice(0, 160);
    if (!primaryFp || isAlreadyHandled(fps)) {
      clearStuckWatch('最新确认提示已处理');
      return;
    }

    const scopeInfo = inspectScopeButtons(container, candidates);
    if (scopeInfo.hasClickable) {
      clearStuckWatch('卡片内存在可点击的允许按钮');
      return;
    }

    if (scopeInfo.hasDisabledAllow) {
      for (const fp of fps) {
        rememberHandledFingerprint(fp);
      }
      clearStuckWatch('卡片内允许按钮已置灰（已处理）');
      return;
    }

    const now = Date.now();
    if (!pendingStuckCandidate || pendingStuckCandidate.fp !== primaryFp) {
      pendingStuckCandidate = { fp: primaryFp, firstSeenAt: now };
      return;
    }

    if (now - pendingStuckCandidate.firstSeenAt < CONFIG.stuckConfirmGraceMs) {
      return;
    }

    armStuckRefresh({
      fp: primaryFp,
      matchedPhrase: latestHit.matchedPhrase,
      elTag: el.tagName.toLowerCase(),
      containerTag: container ? container.tagName.toLowerCase() : 'none',
      scopeButtonsSummary: scopeInfo.summary,
    });
  }

  // ================== DOM 监听与扫描调度 ==================

  function discoverShadowRootsInSubtree(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.shadowRoot) {
      observeRoot(node.shadowRoot);
      discoverShadowRootsInSubtree(node.shadowRoot);
    }
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    let current = walker.nextNode();
    while (current) {
      if (current.shadowRoot) {
        observeRoot(current.shadowRoot);
        discoverShadowRootsInSubtree(current.shadowRoot);
      }
      current = walker.nextNode();
    }
  }

  function observeRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);
    activeRoots.add(root);

    const observer = new MutationObserver((mutations) => {
      if (runtimeDisposed) return;
      for (const m of mutations) {
        if (m.type === 'childList' && m.addedNodes.length > 0) {
          for (const added of m.addedNodes) {
            if (added.nodeType === Node.ELEMENT_NODE) {
              discoverShadowRootsInSubtree(added);
            }
          }
        }
      }
      if (enabled || (autoPresetEnabled && isNewChatPage())) scheduleScan();
    });

    activeObservers.add(observer);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'aria-hidden', 'hidden'],
    });
  }

  function scanTextSignalsInRoot(root) {
    let foundQuotaText = null;
    const stuckElements = [];

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode) {
      const raw = textNode.nodeValue;
      if (raw && raw.trim().length >= 6) {
        const norm = normalizeText(raw);

        if (!foundQuotaText) {
          const hitQuota = CONFIG.quotaTriggerPhrases.some((p) => norm.includes(p));
          if (hitQuota) {
            const parentEl = textNode.parentElement;
            if (parentEl && !parentEl.closest(`[${UI_ATTR}]`)) {
              const card = getCardContainer(parentEl);
              foundQuotaText = (card ? card.textContent : raw) || raw;
            }
          }
        }

        const hitStuck = CONFIG.stuckTriggerPhrases.find((p) => norm.includes(p));
        if (hitStuck) {
          const parentEl = textNode.parentElement;
          if (parentEl && !parentEl.closest(`[${UI_ATTR}]`)) {
            stuckElements.push({ el: parentEl, matchedPhrase: hitStuck });
          }
        }
      }
      textNode = walker.nextNode();
    }

    return { foundQuotaText, stuckElements };
  }

  function inspectScopeButtons(scopeEl, allButtons) {
    const matchedBtns = [];
    if (!scopeEl) return { hasClickable: false, hasDisabledAllow: false, summary: 'noScope' };

    for (const btn of allButtons) {
      if (!isTargetButton(btn)) continue;
      if (!scopeEl.contains(btn)) continue;
      const info = inspectClickable(btn);
      matchedBtns.push({
        label: getButtonLabel(btn),
        ok: info.ok,
        disabled: isDisabledButton(btn),
        reasons: info.reasons,
      });
    }

    return {
      hasClickable: matchedBtns.some((b) => b.ok),
      hasDisabledAllow: matchedBtns.some((b) => b.disabled),
      summary: matchedBtns.length > 0 ? JSON.stringify(matchedBtns) : 'noneInScope',
    };
  }

  function isAlreadyHandled(fps) {
    return fps.some((fp) => fp && handledFingerprintSet.has(fp));
  }

  function scanAndClick() {
    if (isNewChatPage()) {
      ensureAutoPresetOnNewChat();
    }
    if (!enabled) return;

    const onChatPage = isChatPage();
    if (!onChatPage) {
      const reason = isNewChatPage() ? '位于新对话页面' : '位于非对话页面';
      clearAllPendingClicks(reason);
      cancelPendingAutopilot(reason);
      return;
    }

    for (const root of activeRoots) {
      if (root !== document && root.host && !root.host.isConnected) {
        activeRoots.delete(root);
      }
    }

    const candidates = [];
    let mergedQuotaText = null;
    const allStuckHits = [];

    for (const root of activeRoots) {
      const buttons = root.querySelectorAll('button, [role="button"]');
      for (const btn of buttons) {
        candidates.push(btn);
      }

      if (onChatPage) {
        const { foundQuotaText, stuckElements } = scanTextSignalsInRoot(root);
        if (foundQuotaText && !mergedQuotaText) {
          mergedQuotaText = foundQuotaText;
        }
        if (stuckElements.length > 0) {
          allStuckHits.push(...stuckElements);
        }
      }
    }

    if (onChatPage) {
      if (mergedQuotaText) {
        const parsedTime = parseQuotaResetTime(mergedQuotaText);
        enterQuotaWaitMode(parsedTime);
        return;
      } else if (refreshMode === 'quota_wait') {
        log('检测到用量限额提示已消失（额度已恢复），请求跨 Tab 限流刷新...');
        void tryExecuteCoordinatedReload('额度恢复');
        return;
      }
    }

    const { hasActiveBlockingDialog } = scanAndDismissBlockingDialogs(candidates);
    if (hasActiveBlockingDialog) {
      clearStuckWatch('检测到可关闭的休息提示弹窗');
      syncCurrentTabStatusIfChanged();
      return;
    }

    const { hasActiveAllowButton } = scanAndClickAllowButtons(candidates);
    if (hasActiveAllowButton) {
      clearStuckWatch('检测到可点击或待点击的允许按钮');
      syncCurrentTabStatusIfChanged();
      return;
    }

    if (!onChatPage) return;

    evaluateStuckRefreshWatch(allStuckHits, candidates);
    scanAutopilotSentinel();
  }

  function scheduleScan() {
    if (scanTimer !== null) return;
    scanTimer = window.setTimeout(() => {
      scanTimer = null;
      scanAndClick();
    }, CONFIG.scanDebounceMs);
  }

  function formatRemaining(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const hour = Math.floor(totalSec / 3600);
    const min = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;
    if (hour > 0) {
      return `${hour}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    }
    return `${min}:${String(sec).padStart(2, '0')}`;
  }

  function setEnabled(nextState) {
    enabled = Boolean(nextState);
    persistTabState();
    if (enabled) {
      resetNormalRefresh();
      scheduleScan();
    } else {
      clearAllPendingClicks('脚本已暂停');
      cancelPendingAutopilot('脚本已暂停');
      refreshMode = 'normal';
      refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
      quotaHasExactTime = false;
      quotaResetLabel = '';
      lastStuckDebugKey = '';
      pendingStuckCandidate = null;
      updateToggleUI();
    }
    updateAutopilotUI();
    updateCollapsedPillUI();
    log(enabled ? '已开启自动点击与定时刷新（当前 Tab）' : '已暂停自动点击与定时刷新（当前 Tab）');
  }

  function setAutopilotEnabled(nextState) {
    autopilotEnabled = Boolean(nextState);
    if (!autopilotEnabled) {
      cancelPendingAutopilot('手动暂停续跑');
    } else if (autopilotStatus === 'limit_reached' || autopilotStatus === 'done') {
      autopilotCount = 0;
      autopilotLastFp = '';
      autopilotStatus = 'idle';
      autopilotReason = '';
    }
    persistTabState();
    updateAutopilotUI();
    updateCollapsedPillUI();
    if (autopilotEnabled && enabled) scheduleScan();
    log(autopilotEnabled ? '已开启 Autopilot 哨兵自动续跑' : '已关闭 Autopilot 哨兵自动续跑');
  }

  // ================== 移动端友好悬浮 UI、贴边折叠与多账号面板 ==================

  function getViewportSize() {
    const vv = window.visualViewport;
    return {
      width: Math.max(240, Math.round(vv ? vv.width : window.innerWidth)),
      height: Math.max(240, Math.round(vv ? vv.height : window.innerHeight)),
    };
  }

  function clampPanelWidth(rawWidth, viewportWidth = getViewportSize().width) {
    const fallback = CONFIG.panelDefaultWidthPx;
    const numeric = typeof rawWidth === 'number' && Number.isFinite(rawWidth) ? rawWidth : fallback;
    const maxAllowed = Math.max(
      CONFIG.panelMinWidthPx,
      Math.min(CONFIG.panelMaxWidthPx, viewportWidth - CONFIG.snapEdgeMarginPx * 2)
    );
    return Math.round(Math.max(CONFIG.panelMinWidthPx, Math.min(maxAllowed, numeric)));
  }

  function isMobileViewport() {
    return getViewportSize().width <= CONFIG.mobileBreakpointPx;
  }

  function isMobileDrawerActive() {
    return !uiLayoutState.collapsed && isMobileViewport();
  }

  function loadUILayoutState() {
    const defaultMobileCollapsed = window.innerWidth <= CONFIG.mobileBreakpointPx;
    const fallback = {
      top: 58,
      left: null,
      side: 'right',
      collapsed: defaultMobileCollapsed,
      width: CONFIG.panelDefaultWidthPx,
    };
    try {
      let raw = localStorage.getItem(CONFIG.uiPosStorageKey);
      if (!raw) {
        raw = readGmStorageRaw(CONFIG.uiPosStorageKey);
        if (raw) {
          try {
            localStorage.setItem(CONFIG.uiPosStorageKey, raw);
          } catch {}
        }
      }
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        top: typeof parsed.top === 'number' && Number.isFinite(parsed.top) ? parsed.top : 58,
        left: typeof parsed.left === 'number' && Number.isFinite(parsed.left) ? parsed.left : null,
        side: parsed.side === 'left' ? 'left' : 'right',
        collapsed:
          typeof parsed.collapsed === 'boolean' ? parsed.collapsed : defaultMobileCollapsed,
        width:
          typeof parsed.width === 'number' && Number.isFinite(parsed.width)
            ? clampPanelWidth(parsed.width)
            : CONFIG.panelDefaultWidthPx,
      };
    } catch {
      return fallback;
    }
  }

  function saveUILayoutState() {
    let serialized = '';
    try {
      serialized = JSON.stringify(uiLayoutState);
    } catch {
      return;
    }
    try {
      localStorage.setItem(CONFIG.uiPosStorageKey, serialized);
    } catch {}
    writeGmStorageRaw(CONFIG.uiPosStorageKey, serialized);
  }

  // 方案 D 静默配色：仅对低余量做克制着色，正常状态保持中性灰白
  function getMutedQuotaTextColor(remPct, hasError = false) {
    if (typeof remPct !== 'number' || Number.isNaN(remPct)) {
      return hasError ? '#fca5a5' : '#71717a';
    }
    if (remPct <= 15) return '#fca5a5';
    if (remPct <= 30) return '#fcd34d';
    return '#e4e4e7';
  }

  function formatCompactPct(remPct, isLoading = false, hasError = false) {
    if (typeof remPct === 'number' && !Number.isNaN(remPct)) {
      return `${(Math.round(remPct * 10) / 10).toFixed(1)}%`;
    }
    if (isLoading) return '…';
    return hasError ? '!' : '--';
  }

  function formatRawQuotaSummary(rawObj, fallbackUsedPct, fallbackRemaining) {
    const parts = [];
    if (rawObj && typeof rawObj === 'object') {
      if (typeof rawObj.percentageUsed === 'number') {
        parts.push(`percentageUsed=${rawObj.percentageUsed}`);
      }
      if (rawObj.remainingCredits !== undefined && rawObj.remainingCredits !== null) {
        parts.push(`remainingCredits=${rawObj.remainingCredits}`);
      }
      for (const [k, v] of Object.entries(rawObj)) {
        if (k === 'percentageUsed' || k === 'remainingCredits') continue;
        parts.push(`${k}=${v}`);
      }
    }
    if (parts.length === 0) {
      if (typeof fallbackUsedPct === 'number' && !Number.isNaN(fallbackUsedPct)) {
        parts.push(`usedPct=${fallbackUsedPct}%`);
      }
      if (fallbackRemaining !== undefined && fallbackRemaining !== null) {
        parts.push(`remainingCredits=${fallbackRemaining}`);
      }
    }
    return parts.length > 0 ? parts.join(' · ') : '无原始数据';
  }

  function getStatusDotColor(group) {
    switch (group) {
      case 'running':
        return '#34d399';
      case 'done':
        return '#60a5fa';
      case 'waiting_subagent':
        return '#facc15';
      case 'needs_user':
        return '#fb923c';
      case 'turn_stopped':
        return '#f472b6';
      case 'quota':
        return '#c084fc';
      case 'stuck':
        return '#f59e0b';
      case 'google_verify':
        return '#fb923c';
      case 'limit':
        return '#f87171';
      case 'sleeping':
        return '#818cf8';
      case 'retained_closed':
        return '#71717a';
      default:
        return '#6b7280';
    }
  }

  function createQuietSwitch() {
    const track = document.createElement('span');
    Object.assign(track.style, {
      position: 'relative',
      display: 'inline-block',
      width: '28px',
      height: '15px',
      borderRadius: '999px',
      background: '#3f3f46',
      transition: 'background 0.16s ease',
      flexShrink: '0',
      boxSizing: 'border-box',
    });
    const knob = document.createElement('span');
    Object.assign(knob.style, {
      position: 'absolute',
      top: '2px',
      left: '2px',
      width: '11px',
      height: '11px',
      borderRadius: '50%',
      background: '#fafafa',
      transition: 'transform 0.16s ease',
      boxShadow: '0 1px 2px rgba(0, 0, 0, 0.35)',
    });
    track.appendChild(knob);
    track._knob = knob;
    return track;
  }

  function setQuietSwitchVisual(trackEl, isOn, trackColor = '#3b82f6') {
    if (!trackEl) return;
    trackEl.style.background = isOn ? trackColor : '#3f3f46';
    if (trackEl._knob) {
      trackEl._knob.style.transform = isOn ? 'translateX(13px)' : 'translateX(0px)';
    }
  }

  function bindGhostButtonHover(btn, activeBg = 'rgba(255, 255, 255, 0.08)') {
    btn.addEventListener('mouseenter', () => {
      btn.style.background = activeBg;
      btn.style.color = '#fafafa';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.background = 'transparent';
      btn.style.color = '#a1a1aa';
    });
  }

  function applyResponsivePanelStyles() {
    if (!panelContainer || !expandedBoxEl) return;
    const vp = getViewportSize();
    const drawerMode = isMobileDrawerActive();

    if (mobileBackdropEl) {
      mobileBackdropEl.style.display = drawerMode ? 'block' : 'none';
    }

    if (drawerMode) {
      // 手机端右侧滑出抽屉：宽 88vw（上限 380px）、全高、增大点击热区
      const drawerWidth = Math.min(Math.round(vp.width * 0.88), 380);
      panelContainer.style.top = '0px';
      panelContainer.style.left = 'auto';
      panelContainer.style.right = '0px';
      panelContainer.style.height = `${vp.height}px`;

      Object.assign(expandedBoxEl.style, {
        width: `${drawerWidth}px`,
        height: `${vp.height}px`,
        maxHeight: `${vp.height}px`,
        borderRadius: '14px 0 0 14px',
        padding: '14px 14px 22px 14px',
        gap: '10px',
        border: '1px solid rgba(255, 255, 255, 0.12)',
        borderRight: 'none',
      });

      if (headerBarEl) {
        headerBarEl.style.minHeight = '34px';
        headerBarEl.style.cursor = 'default';
      }
      if (dragTitleEl) dragTitleEl.style.fontSize = '13px';
      if (newChatBtnEl) {
        newChatBtnEl.style.height = '30px';
        newChatBtnEl.style.padding = '0 9px';
        newChatBtnEl.style.fontSize = '12px';
      }
      if (pinCurrentBtnEl) {
        pinCurrentBtnEl.style.width = '30px';
        pinCurrentBtnEl.style.height = '30px';
      }
      if (refreshAllBtnEl) {
        refreshAllBtnEl.style.width = '30px';
        refreshAllBtnEl.style.height = '30px';
        refreshAllBtnEl.style.fontSize = '13px';
      }
      if (collapseBtnEl) {
        collapseBtnEl.style.width = '30px';
        collapseBtnEl.style.height = '30px';
        collapseBtnEl.style.fontSize = '13px';
      }
      if (resizeLeftHandleEl) resizeLeftHandleEl.style.display = 'none';
      if (resizeRightHandleEl) resizeRightHandleEl.style.display = 'none';
    } else {
      // 桌面端悬浮窗：静默暗色圆角卡片，支持左右边缘拖拽调宽
      const targetWidth = clampPanelWidth(uiLayoutState.width, vp.width);
      uiLayoutState.width = targetWidth;
      panelContainer.style.height = 'auto';
      panelContainer.style.right = 'auto';

      Object.assign(expandedBoxEl.style, {
        width: `${targetWidth}px`,
        height: 'auto',
        maxHeight: `${Math.max(160, vp.height - CONFIG.snapEdgeMarginPx * 2)}px`,
        borderRadius: '12px',
        padding: '10px',
        gap: '8px',
        border: '1px solid rgba(255, 255, 255, 0.09)',
      });

      if (headerBarEl) {
        headerBarEl.style.minHeight = '24px';
        headerBarEl.style.cursor = 'grab';
      }
      if (dragTitleEl) dragTitleEl.style.fontSize = '12px';
      if (newChatBtnEl) {
        newChatBtnEl.style.height = '24px';
        newChatBtnEl.style.padding = '0 7px';
        newChatBtnEl.style.fontSize = '11px';
      }
      if (pinCurrentBtnEl) {
        pinCurrentBtnEl.style.width = '24px';
        pinCurrentBtnEl.style.height = '24px';
      }
      if (refreshAllBtnEl) {
        refreshAllBtnEl.style.width = '24px';
        refreshAllBtnEl.style.height = '24px';
        refreshAllBtnEl.style.fontSize = '12px';
      }
      if (collapseBtnEl) {
        collapseBtnEl.style.width = '24px';
        collapseBtnEl.style.height = '24px';
        collapseBtnEl.style.fontSize = '12px';
      }
      const showResize = !uiLayoutState.collapsed && vp.width > CONFIG.mobileBreakpointPx;
      if (resizeLeftHandleEl) resizeLeftHandleEl.style.display = showResize ? 'block' : 'none';
      if (resizeRightHandleEl) resizeRightHandleEl.style.display = showResize ? 'block' : 'none';
    }
  }

  function applyCollapsedVisual(isCollapsed) {
    hideTooltip();
    closeSortDropdownMenu();
    if (isCollapsed) {
      selectedDetailAccountIdx = null;
    }
    if (collapsedPillEl && expandedBoxEl) {
      collapsedPillEl.style.display = isCollapsed ? 'flex' : 'none';
      expandedBoxEl.style.display = isCollapsed ? 'none' : 'flex';
    }
    applyResponsivePanelStyles();
    window.requestAnimationFrame(() => {
      applyUIPosition(isCollapsed);
    });
    updateCollapsedPillUI();
  }

  function syncUILayoutFromStorage() {
    if (!panelContainer || isDraggingUI || isResizingUI) return;
    const latest = loadUILayoutState();
    uiLayoutState.top = latest.top;
    uiLayoutState.left = latest.left;
    uiLayoutState.side = latest.side;
    uiLayoutState.collapsed = latest.collapsed;
    uiLayoutState.width = latest.width;
    applyCollapsedVisual(uiLayoutState.collapsed);
  }

  function applyUIPosition(snapToEdge = false) {
    if (!panelContainer) return;
    applyResponsivePanelStyles();
    if (isMobileDrawerActive()) {
      return;
    }

    const vp = getViewportSize();
    const margin = CONFIG.snapEdgeMarginPx;
    const rect = panelContainer.getBoundingClientRect();
    const fallbackW = uiLayoutState.collapsed ? 108 : uiLayoutState.width || CONFIG.panelDefaultWidthPx;
    const w = Math.max(60, Math.round(rect.width || fallbackW));
    const h = Math.max(30, Math.round(rect.height || (uiLayoutState.collapsed ? 30 : 220)));

    const clampedTop = Math.max(margin, Math.min(vp.height - h - margin, uiLayoutState.top));
    uiLayoutState.top = Math.round(clampedTop);

    let targetLeft;
    if (uiLayoutState.collapsed || snapToEdge || uiLayoutState.left === null) {
      targetLeft = uiLayoutState.side === 'left' ? margin : vp.width - w - margin;
    } else {
      targetLeft = Math.max(margin, Math.min(vp.width - w - margin, uiLayoutState.left));
    }

    targetLeft = Math.max(margin, Math.min(vp.width - w - margin, targetLeft));
    uiLayoutState.left = Math.round(targetLeft);

    panelContainer.style.top = `${uiLayoutState.top}px`;
    panelContainer.style.left = `${uiLayoutState.left}px`;
    panelContainer.style.right = 'auto';
  }

  function setCollapsed(nextCollapsed, force = false) {
    const now = Date.now();
    if (!force && now - lastCollapseToggleAt < 450) {
      return;
    }
    lastCollapseToggleAt = now;
    uiLayoutState.collapsed = Boolean(nextCollapsed);
    applyCollapsedVisual(uiLayoutState.collapsed);
    window.requestAnimationFrame(() => {
      applyUIPosition(uiLayoutState.collapsed);
      saveUILayoutState();
    });
  }

  function hasCurrentTabAlert() {
    if (autopilotEnabled && autopilotStatus === 'limit_reached') {
      return true;
    }
    if (enabled && IS_TOP && CONFIG.enableAutoRefresh && (refreshMode === 'stuck_watch' || refreshMode === 'quota_wait')) {
      return true;
    }
    return false;
  }

  function updateCollapsedPillUI() {
    if (!collapsedPillEl) return;
    const curIdx = getAccountIndex();
    const accounts = getSortedRegisteredAccounts();
    const curAcc = accounts.find((a) => a.index === curIdx) || {
      index: curIdx,
      ...usageState,
    };
    const isLoading = loadingAccounts.has(curIdx);
    const eval5h = evaluateFiveHourBudget(curAcc);
    const evalWeek = evaluateWeeklyBudget(curAcc);
    const alertFlag = hasCurrentTabAlert();

    let dotColor = '#6b7280';
    if (enabled) {
      if (!isChatPage()) dotColor = '#71717a';
      else if (autopilotStatus === 'done' || autopilotStatus === 'turn_done') dotColor = getStatusDotColor('done');
      else if (autopilotStatus === 'waiting_subagent') dotColor = getStatusDotColor('waiting_subagent');
      else if (autopilotStatus === 'needs_user') dotColor = getStatusDotColor('needs_user');
      else if (autopilotStatus === 'turn_stopped') dotColor = getStatusDotColor('turn_stopped');
      else if (refreshMode === 'stuck_watch') dotColor = '#f59e0b';
      else if (refreshMode === 'quota_wait') dotColor = '#c084fc';
      else dotColor = '#34d399';
    }

    collapsedPillEl.style.background = 'rgba(24, 24, 27, 0.94)';
    collapsedPillEl.style.border = alertFlag
      ? '1px solid rgba(251, 191, 36, 0.55)'
      : '1px solid rgba(255, 255, 255, 0.12)';
    collapsedPillEl.style.opacity = enabled ? '0.96' : '0.8';

    clearChildren(collapsedPillEl);
    collapsedPillEl.appendChild(
      h('span', {
        width: '6px',
        height: '6px',
        borderRadius: '50%',
        background: dotColor,
        flexShrink: '0',
      })
    );
    collapsedPillEl.appendChild(
      h(
        'span',
        {
          fontWeight: '600',
          fontSize: '11px',
          color: '#fafafa',
          fontVariantNumeric: 'tabular-nums',
        },
        `#${curIdx}`
      )
    );
    const pill5hReset =
      eval5h.countdownText && eval5h.countdownText !== '--' ? `·${eval5h.countdownText}` : '';
    const pillWeekReset =
      evalWeek.countdownText && evalWeek.countdownText !== '--' ? `·${evalWeek.countdownText}` : '';
    const monoFont = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

    collapsedPillEl.appendChild(
      h(
        'span',
        {
          fontSize: '10.5px',
          fontFamily: monoFont,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
        },
        [
          h('span', { color: '#71717a', fontSize: '9.5px' }, '5h '),
          h(
            'span',
            { color: getMutedQuotaTextColor(eval5h.remPct, Boolean(curAcc.error)), fontWeight: '600' },
            formatCompactPct(eval5h.remPct, isLoading, Boolean(curAcc.error))
          ),
          pill5hReset ? h('span', { color: '#71717a', fontSize: '9.5px' }, pill5hReset) : null,
        ]
      )
    );
    collapsedPillEl.appendChild(
      h('span', { fontSize: '10px', color: '#3f3f46' }, '/')
    );
    collapsedPillEl.appendChild(
      h(
        'span',
        {
          fontSize: '10.5px',
          fontFamily: monoFont,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
        },
        [
          h('span', { color: '#71717a', fontSize: '9.5px' }, '周 '),
          h(
            'span',
            { color: getMutedQuotaTextColor(evalWeek.remPct, Boolean(curAcc.error)), fontWeight: '600' },
            formatCompactPct(evalWeek.remPct, isLoading, Boolean(curAcc.error))
          ),
          pillWeekReset ? h('span', { color: '#71717a', fontSize: '9.5px' }, pillWeekReset) : null,
        ]
      )
    );
    if (alertFlag) {
      collapsedPillEl.appendChild(
        h('span', { fontSize: '10.5px', color: '#fcd34d', lineHeight: '1' }, '!')
      );
    }
  }

  function updateAutopilotUI() {
    if (!autopilotBtn || !autopilotMetaEl || !autopilotSwitchEl) return;

    if (!autopilotEnabled) {
      autopilotMetaEl.textContent = `OFF · ${autopilotCount}/${CONFIG.autopilotMaxContinues}`;
      autopilotMetaEl.style.color = '#71717a';
      setQuietSwitchVisual(autopilotSwitchEl, false);
      autopilotBtn.title = '点击开启当前 Tab 的 Autopilot 哨兵自动续跑';
      return;
    }

    if (IS_TOP && !isChatPage()) {
      const onNewChat = isNewChatPage();
      autopilotMetaEl.textContent = onNewChat ? '新对话待机' : '非对话待机';
      autopilotMetaEl.style.color = '#a1a1aa';
      setQuietSwitchVisual(autopilotSwitchEl, true, '#52525b');
      autopilotBtn.title = onNewChat
        ? '当前为 /app 新对话页面，发送首条消息进入会话后自动启用续跑'
        : '当前为非对话页面，自动续跑暂不启用';
      return;
    }

    switch (autopilotStatus) {
      case 'pending':
        autopilotMetaEl.textContent = `续跑中… ${autopilotCount + 1}/${CONFIG.autopilotMaxContinues}`;
        autopilotMetaEl.style.color = '#93c5fd';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#3b82f6');
        autopilotBtn.title = `即将自动发送 "${CONFIG.autopilotContinueText}"（${autopilotReason}）`;
        break;
      case 'done':
        autopilotMetaEl.textContent = '已完工停刷 ✓';
        autopilotMetaEl.style.color = '#93c5fd';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#2563eb');
        autopilotBtn.title = '检测到 AUTOPILOT_DONE，已自动停止刷新与续跑（点击可重置恢复）';
        break;
      case 'turn_done':
        autopilotMetaEl.textContent = '已完成 ✓';
        autopilotMetaEl.style.color = '#93c5fd';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#2563eb');
        autopilotBtn.title = autopilotReason ? `已完成：${autopilotReason}` : '当前对话已显式结束';
        break;
      case 'waiting_subagent':
        autopilotMetaEl.textContent = '等子任务';
        autopilotMetaEl.style.color = '#fde047';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#ca8a04');
        autopilotBtn.title = autopilotReason ? `等待子任务：${autopilotReason}` : '后台子任务仍在运行';
        break;
      case 'turn_stopped':
        autopilotMetaEl.textContent = '本轮结束';
        autopilotMetaEl.style.color = '#f9a8d4';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#db2777');
        autopilotBtn.title = '本轮已停止生成（未附显式状态，请切回确认）';
        break;
      case 'needs_user':
        autopilotMetaEl.textContent = '待你处理';
        autopilotMetaEl.style.color = '#fdba74';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#ea580c');
        autopilotBtn.title = autopilotReason || '当前对话等待你的回复或决策（不会自动续跑）';
        break;
      case 'limit_reached':
        autopilotMetaEl.textContent = `达上限 ${autopilotCount}`;
        autopilotMetaEl.style.color = '#fcd34d';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#d97706');
        autopilotBtn.title = `已达最大连续自动续跑次数 ${CONFIG.autopilotMaxContinues}（点击重置）`;
        break;
      default:
        autopilotMetaEl.textContent = `${autopilotCount}/${CONFIG.autopilotMaxContinues}`;
        autopilotMetaEl.style.color = '#a1a1aa';
        setQuietSwitchVisual(autopilotSwitchEl, true, '#3b82f6');
        autopilotBtn.title = '二态续跑：AUTOPILOT_CONTINUE/HUMAN 自动延迟发继续并校验送达，AUTOPILOT_DONE 自动停刷';
        break;
    }
  }


  function updateAutoPresetUI() {
    if (!autoPresetBtn || !autoPresetMetaEl || !autoPresetSwitchEl) return;

    if (!autoPresetEnabled) {
      autoPresetMetaEl.textContent = '已关闭';
      autoPresetMetaEl.style.color = '#71717a';
      setQuietSwitchVisual(autoPresetSwitchEl, false);
      autoPresetBtn.title = '点击开启新对话页自动切换任务模式与 Neon 模型（全局保存）';
      return;
    }

    if (!isNewChatPage()) {
      autoPresetMetaEl.textContent = '新对话生效';
      autoPresetMetaEl.style.color = '#a1a1aa';
      setQuietSwitchVisual(autoPresetSwitchEl, true, '#06b6d4');
      autoPresetBtn.title = '已开启：进入 /app 新对话页时自动切换任务模式与 Neon 模型（点击关闭）';
      return;
    }

    if (autoPresetRouteState.menuOpenInFlight) {
      autoPresetMetaEl.textContent = '切换中...';
      autoPresetMetaEl.style.color = '#67e8f9';
      setQuietSwitchVisual(autoPresetSwitchEl, true, '#06b6d4');
      autoPresetBtn.title = '正在自动切换任务模式与 Neon 模型';
      return;
    }

    if (autoPresetRouteState.taskDone && autoPresetRouteState.modelDone) {
      autoPresetMetaEl.textContent = '已就绪 ✓';
      autoPresetMetaEl.style.color = '#4ade80';
      setQuietSwitchVisual(autoPresetSwitchEl, true, '#06b6d4');
      autoPresetBtn.title = '当前新对话页已完成自动预设检查（手动改选后不再覆盖）';
      return;
    }

    autoPresetMetaEl.textContent = '待命';
    autoPresetMetaEl.style.color = '#a1a1aa';
    setQuietSwitchVisual(autoPresetSwitchEl, true, '#06b6d4');
    autoPresetBtn.title = '已开启：等待页面加载完成后自动切换任务模式与 Neon 模型（点击关闭）';
  }


  function updateToggleUI() {
    if (!toggleBtn || !toggleMetaEl || !toggleSwitchEl) return;

    if (!enabled) {
      toggleMetaEl.textContent = `OFF · ${clickCount}`;
      toggleMetaEl.style.color = '#71717a';
      setQuietSwitchVisual(toggleSwitchEl, false);
      return;
    }

    if (IS_TOP && CONFIG.enableAutoRefresh && !isChatPage()) {
      toggleMetaEl.textContent = isNewChatPage() ? `新对话 · ${clickCount}` : `暂停 · ${clickCount}`;
      toggleMetaEl.style.color = '#a1a1aa';
      setQuietSwitchVisual(toggleSwitchEl, true, '#52525b');
      return;
    }

    if (IS_TOP && CONFIG.enableAutoRefresh && autopilotStatus === 'done') {
      toggleMetaEl.textContent = '已完工停刷 ✓';
      toggleMetaEl.style.color = '#93c5fd';
      setQuietSwitchVisual(toggleSwitchEl, true, '#2563eb');
      return;
    }

    if (IS_TOP && CONFIG.enableAutoRefresh && refreshMode === 'quota_wait') {
      const rem = formatRemaining(nextRefreshAt - Date.now());
      toggleMetaEl.textContent = quotaHasExactTime
        ? `限额 ${quotaResetLabel} · ${rem}`
        : `限额探测 · ${rem}`;
      toggleMetaEl.style.color = '#d8b4fe';
      setQuietSwitchVisual(toggleSwitchEl, true, '#7c3aed');
      return;
    }

    if (pendingDialogClicks.size > 0) {
      toggleMetaEl.textContent = `待关弹窗 · ${clickCount}`;
      toggleMetaEl.style.color = '#93c5fd';
      setQuietSwitchVisual(toggleSwitchEl, true, '#2563eb');
      return;
    }

    if (pendingClicks.size > 0) {
      toggleMetaEl.textContent = `待点允许 · ${clickCount}`;
      toggleMetaEl.style.color = '#6ee7b7';
      setQuietSwitchVisual(toggleSwitchEl, true, '#059669');
      return;
    }

    const isStuckWatch = IS_TOP && CONFIG.enableAutoRefresh && refreshMode === 'stuck_watch';
    const prefixTag = refreshDeferredByVerify ? '等验证 ' : isStuckWatch ? '卡住 ' : refreshQueuedByGlobal ? '排队 ' : '';
    const refreshSuffix =
      IS_TOP && CONFIG.enableAutoRefresh
        ? `${prefixTag}${formatRemaining(nextRefreshAt - Date.now())}`
        : 'ON';

    toggleMetaEl.textContent = `${refreshSuffix} · ${clickCount}`;
    if (isStuckWatch) {
      toggleMetaEl.style.color = '#fcd34d';
      setQuietSwitchVisual(toggleSwitchEl, true, '#d97706');
    } else {
      toggleMetaEl.style.color = '#a1a1aa';
      setQuietSwitchVisual(toggleSwitchEl, true, '#3b82f6');
    }
  }

  function positionTooltip(anchorEl) {
    if (!tooltipEl || !anchorEl || !panelContainer) return;
    const vp = getViewportSize();
    const panelRect = panelContainer.getBoundingClientRect();
    const anchorRect = anchorEl.getBoundingClientRect();
    const tipWidth = 240;

    const showOnRight = panelRect.left < tipWidth + 16;
    const left = showOnRight
      ? Math.min(vp.width - tipWidth - 8, panelRect.right + 8)
      : Math.max(8, panelRect.left - tipWidth - 8);
    const top = Math.max(8, Math.min(vp.height - 200, anchorRect.top - 4));

    tooltipEl.style.left = `${Math.round(left)}px`;
    tooltipEl.style.top = `${Math.round(top)}px`;
  }

  function renderAccountDetailInto(targetEl, acc, interactive = false) {
    clearChildren(targetEl);
    const eval5h = evaluateFiveHourBudget(acc);
    const evalWeek = evaluateWeeklyBudget(acc);
    const evalPace = evaluateWeeklyPacing(acc);
    const smartInfo = computeSmartAccountScore(acc);
    const updatedText = acc.updatedAt
      ? new Date(acc.updatedAt).toLocaleTimeString()
      : '未更新';
    const isCurrent = acc.index === getAccountIndex();
    const isLoading = loadingAccounts.has(acc.index);
    const tierStr = acc.tier ? ` · ${acc.tier}` : '';

    if (!interactive) {
      targetEl.appendChild(
        h(
          'div',
          {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '6px',
            marginBottom: '5px',
          },
          [
            h(
              'span',
              { fontWeight: '600', fontSize: '11.5px', color: '#fafafa' },
              `账号 #${acc.index}${isCurrent ? ' · 当前' : ''}${tierStr}`
            ),
            h(
              'span',
              { fontSize: '10.5px', color: '#a1a1aa' },
              eval5h.badge
            ),
          ]
        )
      );
    }

    const summaryLine =
      eval5h.runMin !== null
        ? `${smartInfo.tag} · 可连跑约 ${eval5h.runMin}m`
        : `${smartInfo.tag} · ${smartInfo.detail}`;
    targetEl.appendChild(
      h(
        'div',
        {
          fontSize: '10.5px',
          lineHeight: '1.4',
          color: '#d4d4d8',
          marginBottom: '4px',
        },
        summaryLine
      )
    );

    const rows = [
      h('div', { fontVariantNumeric: 'tabular-nums' }, [
        h('span', { color: '#71717a' }, '5h：'),
        h('span', { color: getMutedQuotaTextColor(eval5h.remPct), fontWeight: '600' }, formatPct(eval5h.remPct)),
        h('span', { color: '#71717a' }, ` · 重置 ${eval5h.resetText} (${eval5h.countdownText})`),
      ]),
      h('div', { fontVariantNumeric: 'tabular-nums' }, [
        h('span', { color: '#71717a' }, '周：'),
        h('span', { color: getMutedQuotaTextColor(evalWeek.remPct), fontWeight: '600' }, formatPct(evalWeek.remPct)),
        h('span', { color: '#71717a' }, ` · 重置 ${evalWeek.resetText} (${evalWeek.countdownText})`),
      ]),
    ];

    if (evalPace.available) {
      const deltaColor =
        evalPace.zone === 'under'
          ? '#facc15'
          : evalPace.zone === 'over'
          ? '#f87171'
          : '#e4e4e7';
      const paceLabel =
        evalPace.zone === 'under'
          ? `欠用 ${Math.abs(evalPace.deltaPct).toFixed(1)}% (${Math.abs(evalPace.deltaDays).toFixed(2)}d)`
          : evalPace.zone === 'over'
          ? `超支 ${Math.abs(evalPace.deltaPct).toFixed(1)}% (${Math.abs(evalPace.deltaDays).toFixed(2)}d)`
          : evalPace.zone === 'depleted'
          ? '已耗尽'
          : `安全 +${Math.max(0, evalPace.deltaPct).toFixed(1)}%`;
      rows.push(
        h(
          'div',
          {
            marginTop: '4px',
            padding: '6px 8px',
            borderRadius: '7px',
            background: 'rgba(255, 255, 255, 0.025)',
            border: '1px solid rgba(255, 255, 255, 0.06)',
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
            fontSize: '10px',
            color: '#a1a1aa',
          },
          [
            h(
              'div',
              {
                display: 'flex',
                justifyContent: 'space-between',
                gap: '8px',
                fontVariantNumeric: 'tabular-nums',
              },
              [
                h('span', null, [
                  '当前剩余 ',
                  h('span', { color: '#f4f4f5', fontWeight: '600' }, `${evalPace.actualRemPct.toFixed(1)}%`),
                ]),
                h('span', null, [
                  '基准剩余 ',
                  h('span', { color: '#f4f4f5', fontWeight: '600' }, `${evalPace.expectedRemPct.toFixed(1)}%`),
                ]),
              ]
            ),
            h(
              'div',
              {
                display: 'flex',
                justifyContent: 'space-between',
                gap: '8px',
                fontVariantNumeric: 'tabular-nums',
              },
              [
                h('span', null, [
                  '节奏状态 ',
                  h('span', { color: deltaColor, fontWeight: '600' }, paceLabel),
                ]),
                h(
                  'span',
                  { color: '#71717a' },
                  `安全余量 ${evalPace.safeStartPct.toFixed(0)}~${evalPace.idealRemPct.toFixed(0)}%`
                ),
              ]
            ),
            h('div', { color: '#a1a1aa', lineHeight: '1.38' }, evalPace.advice),
          ]
        )
      );
    }

    const raw5hText = formatRawQuotaSummary(
      acc.fiveHourRaw,
      acc.fiveHourUsedPct,
      acc.fiveHourRemaining
    );
    const rawWeekText = formatRawQuotaSummary(
      acc.weeklyRaw,
      acc.weeklyUsedPct,
      acc.weeklyRemaining
    );
    rows.push(
      h(
        'div',
        {
          marginTop: '3px',
          paddingTop: '3px',
          borderTop: '1px solid rgba(255, 255, 255, 0.06)',
          fontSize: '9.5px',
          color: '#71717a',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          wordBreak: 'break-all',
        },
        [
          h('div', null, `原始 5h: ${raw5hText}`),
          h('div', null, `原始 周: ${rawWeekText}`),
        ]
      )
    );

    if (acc.error) {
      rows.push(
        h('div', { color: '#fca5a5', marginTop: '2px' }, `异常：${acc.error}`)
      );
    }

    rows.push(
      h(
        'div',
        {
          marginTop: '3px',
          fontSize: '9.5px',
          color: '#71717a',
          display: 'flex',
          justifyContent: 'space-between',
          fontVariantNumeric: 'tabular-nums',
        },
        [
          h('span', null, `/u/${acc.index}${tierStr}`),
          h('span', null, `更新 ${updatedText}`),
        ]
      )
    );

    targetEl.appendChild(
      h(
        'div',
        { display: 'flex', flexDirection: 'column', gap: '2.5px', fontSize: '10.5px', lineHeight: '1.38' },
        rows
      )
    );

    if (interactive) {
      const actionBtnBase = {
        padding: '3px 7px',
        borderRadius: '6px',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        background: 'transparent',
        color: '#d4d4d8',
        fontSize: '10.5px',
        fontWeight: '500',
        cursor: 'pointer',
        transition: 'background 0.14s ease, color 0.14s ease',
      };
      const mkActionBtn = (text, attrs, extraStyle = {}) => {
        const b = h('button', { ...actionBtnBase, ...extraStyle }, text, { type: 'button', ...attrs });
        b.addEventListener('mouseenter', () => {
          b.style.background = 'rgba(255, 255, 255, 0.08)';
        });
        b.addEventListener('mouseleave', () => {
          b.style.background = 'transparent';
        });
        return b;
      };
      const btns = [
        mkActionBtn(isLoading ? '刷新中…' : '↻ 刷新', {
          'data-acc-action': 'refresh',
          'data-acc-idx': acc.index,
        }),
        mkActionBtn('Usage ↗', {
          'data-acc-action': 'usage',
          'data-acc-idx': acc.index,
        }),
      ];
      if (!isCurrent) {
        btns.push(
          mkActionBtn('打开', {
            'data-acc-action': 'open',
            'data-acc-idx': acc.index,
          }),
          mkActionBtn(
            '移除',
            {
              'data-acc-action': 'remove',
              'data-acc-idx': acc.index,
              title: '从列表中移除此账号',
            },
            { color: '#fca5a5', borderColor: 'rgba(248, 113, 113, 0.22)' }
          )
        );
      }
      targetEl.appendChild(
        h('div', { display: 'flex', gap: '5px', marginTop: '7px', flexWrap: 'wrap' }, btns)
      );
    }
  }

  function renderTooltipForAccount(acc, anchorEl) {
    if (!tooltipEl || !acc || !anchorEl || uiLayoutState.collapsed || isDraggingUI) return;
    if (window.innerWidth <= 640) return;
    renderAccountDetailInto(tooltipEl, acc, false);
    positionTooltip(anchorEl);
    tooltipEl.style.display = 'block';
  }

  function hideTooltip() {
    activeHoverAccountIdx = null;
    if (tooltipEl) {
      tooltipEl.style.display = 'none';
    }
  }

  function updateViewTabsUI() {
    const tabPairs = [
      { key: 'account', el: viewTabAccountBtnEl },
      { key: 'status', el: viewTabStatusBtnEl },
    ];
    for (const pair of tabPairs) {
      if (!pair.el) continue;
      const isActive = panelViewMode === pair.key;
      pair.el.setAttribute('aria-selected', isActive ? 'true' : 'false');
      pair.el.setAttribute('data-active', isActive ? '1' : '0');
      Object.assign(pair.el.style, {
        background: isActive ? 'rgba(255, 255, 255, 0.11)' : 'transparent',
        color: isActive ? '#fafafa' : '#a1a1aa',
        fontWeight: isActive ? '600' : '500',
        boxShadow: isActive ? '0 1px 2px rgba(0, 0, 0, 0.28)' : 'none',
      });
    }
  }

  function setPanelViewMode(mode) {
    if (!PANEL_VIEW_MODES.some((m) => m.key === mode)) return;
    if (panelViewMode === mode) return;
    panelViewMode = mode;
    savePanelViewMode(mode);
    hideTooltip();
    closeSortDropdownMenu();
    updateViewTabsUI();
    updateUsageUI(true);
    log(`面板视图已切换为: ${mode}`);
  }

  function setStatusFilter(filterKey) {
    if (!isValidStatusFilterKey(filterKey)) return;
    activeStatusFilter = filterKey;
    saveStatusFilter(filterKey);
    updateUsageUI(true);
  }

  function updateSortBarUI() {
    if (!sortCycleBtnEl) return;
    const current = SORT_MODES.find((m) => m.key === accountSortMode) || SORT_MODES[0];
    const arrow = sortMenuOpen ? '▴' : '▾';
    sortCycleBtnEl.textContent = `排序：${current.label} ${arrow}`;
    sortCycleBtnEl.title = `${current.title}（点击展开排序菜单）`;
    sortCycleBtnEl.setAttribute('aria-expanded', sortMenuOpen ? 'true' : 'false');
    sortCycleBtnEl.style.background = sortMenuOpen ? 'rgba(255, 255, 255, 0.1)' : 'transparent';
    sortCycleBtnEl.style.color = sortMenuOpen ? '#fafafa' : '#a1a1aa';

    if (sortOrderBtnEl) {
      const isAsc = accountSortOrder === 'asc';
      sortOrderBtnEl.textContent = isAsc ? '↑' : '↓';
      const orderText = isAsc ? '升序' : '倒序';
      const nextOrderText = isAsc ? '倒序' : '升序';
      sortOrderBtnEl.title = `当前排序方向：${orderText}（点击切换为${nextOrderText}）`;
      sortOrderBtnEl.setAttribute('aria-label', `切换排序方向，当前${orderText}`);
      sortOrderBtnEl.setAttribute('data-sort-order', accountSortOrder);
    }
  }

  function positionSortDropdownMenu() {
    if (!sortMenuEl || !sortCycleBtnEl) return;
    const btnRect =
      typeof sortCycleBtnEl.getBoundingClientRect === 'function'
        ? sortCycleBtnEl.getBoundingClientRect()
        : { right: 300, bottom: 120, top: 96 };
    const vp = getViewportSize();
    const margin = 8;
    const menuWidth = sortMenuEl.offsetWidth || 216;
    const menuHeight = sortMenuEl.offsetHeight || 184;

    let left = btnRect.right - menuWidth;
    if (left < margin) left = margin;
    if (left + menuWidth > vp.width - margin) {
      left = Math.max(margin, vp.width - margin - menuWidth);
    }

    let top = btnRect.bottom + 4;
    if (top + menuHeight > vp.height - margin && btnRect.top - menuHeight - 4 >= margin) {
      top = btnRect.top - menuHeight - 4;
    } else if (top + menuHeight > vp.height - margin) {
      top = Math.max(margin, vp.height - margin - menuHeight);
    }

    sortMenuEl.style.left = `${Math.round(left)}px`;
    sortMenuEl.style.top = `${Math.round(top)}px`;
  }

  function renderSortDropdownMenu() {
    if (!sortMenuEl) return;
    clearChildren(sortMenuEl);

    for (const mode of SORT_MODES) {
      const isSelected = mode.key === accountSortMode;
      const itemBtn = h(
        'button',
        {
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          gap: '2px',
          padding: '6px 8px',
          border: 'none',
          borderRadius: '6px',
          background: isSelected ? 'rgba(59, 130, 246, 0.16)' : 'transparent',
          color: isSelected ? '#93c5fd' : '#e4e4e7',
          fontFamily: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
          boxSizing: 'border-box',
          transition: 'background 0.12s ease, color 0.12s ease',
        },
        [
          h(
            'div',
            {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              fontSize: '11.5px',
              fontWeight: isSelected ? '600' : '500',
            },
            [
              h('span', null, mode.label),
              h(
                'span',
                {
                  fontSize: '11px',
                  color: '#60a5fa',
                  opacity: isSelected ? '1' : '0',
                },
                '✓'
              ),
            ]
          ),
          h(
            'div',
            {
              fontSize: '10px',
              color: isSelected ? '#bfdbfe' : '#71717a',
              lineHeight: '1.35',
            },
            mode.desc || mode.title
          ),
        ],
        {
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': isSelected ? 'true' : 'false',
          'data-sort-mode': mode.key,
          title: mode.title,
        }
      );

      itemBtn.addEventListener('mouseenter', () => {
        if (!isSelected) itemBtn.style.background = 'rgba(255, 255, 255, 0.07)';
      });
      itemBtn.addEventListener('mouseleave', () => {
        itemBtn.style.background = isSelected ? 'rgba(59, 130, 246, 0.16)' : 'transparent';
      });
      itemBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setAccountSortMode(mode.key);
        closeSortDropdownMenu();
      });

      sortMenuEl.appendChild(itemBtn);
    }
  }

  function openSortDropdownMenu() {
    if (!sortMenuEl || !sortCycleBtnEl) return;
    hideTooltip();
    if (document.body && sortMenuEl.parentNode !== document.body) {
      document.body.appendChild(sortMenuEl);
    }
    sortMenuEl.style.zIndex = '2147483647';
    sortMenuOpen = true;
    renderSortDropdownMenu();
    sortMenuEl.style.display = 'flex';
    positionSortDropdownMenu();
    updateSortBarUI();
  }

  function closeSortDropdownMenu() {
    if (!sortMenuOpen && (!sortMenuEl || sortMenuEl.style.display === 'none')) return;
    sortMenuOpen = false;
    if (sortMenuEl) {
      sortMenuEl.style.display = 'none';
    }
    updateSortBarUI();
  }

  function toggleSortDropdownMenu() {
    if (sortMenuOpen) {
      closeSortDropdownMenu();
    } else {
      openSortDropdownMenu();
    }
  }

  function setAccountSortMode(mode) {
    if (!SORT_MODES.some((m) => m.key === mode)) return;
    const modeChanged = accountSortMode !== mode;
    accountSortMode = mode;
    saveAccountSortMode(mode);
    if (modeChanged) {
      accountSortOrder = getDefaultSortOrderForModeCore(mode);
      saveAccountSortOrder(accountSortOrder);
    }
    updateSortBarUI();
    if (sortMenuOpen) renderSortDropdownMenu();
    updateUsageUI(true);
    log(`账号列表排序已切换为: ${mode} (${accountSortOrder})`);
  }

  function setAccountSortOrder(order) {
    const normalized = normalizeSortOrderCore(order, accountSortMode);
    accountSortOrder = normalized;
    saveAccountSortOrder(normalized);
    updateSortBarUI();
    updateUsageUI(true);
    log(`账号列表排序方向已切换为: ${normalized}`);
  }

  function toggleAccountSortOrder() {
    setAccountSortOrder(toggleSortOrderCore(accountSortOrder));
  }

  function cycleAccountSortMode() {
    const idx = SORT_MODES.findIndex((m) => m.key === accountSortMode);
    const next = SORT_MODES[(idx + 1) % SORT_MODES.length];
    if (next) {
      setAccountSortMode(next.key);
    }
  }

  // 解析标签页关联的 Agent Bus 派单元数据（优先取心跳快照，其次取最近 10 分钟内的派单信封）
  function getTabBusTaskMeta(tab, lastBusDispatch, nowMs) {
    if (tab && typeof tab.busTaskId === 'string' && tab.busTaskId.trim()) {
      return {
        taskId: tab.busTaskId.trim(),
        title: typeof tab.busTaskTitle === 'string' ? tab.busTaskTitle.trim() : '',
      };
    }
    if (
      lastBusDispatch &&
      lastBusDispatch.targetTabId &&
      tab &&
      lastBusDispatch.targetTabId === tab.tabId &&
      nowMs - (Number(lastBusDispatch.createdAt) || 0) < 600000
    ) {
      return {
        taskId: String(lastBusDispatch.taskId || '').trim(),
        title: String(lastBusDispatch.title || '').trim(),
      };
    }
    return null;
  }

  // 构建纯文字微缩胶囊徽标（不含 emoji），标识当前标签页的自动派单状态
  function createBusTaskBadge(busMeta, isDone) {
    const label = isDone ? '派单完' : '已接单';
    const titleText = `自动派单：${busMeta.taskId}${busMeta.title ? ` · ${busMeta.title}` : ''}`;
    return h(
      'span',
      {
        fontSize: '9.5px',
        fontWeight: '600',
        lineHeight: '1.35',
        padding: '0 4px',
        borderRadius: '4px',
        color: isDone ? '#86efac' : '#38bdf8',
        background: isDone ? 'rgba(34, 197, 94, 0.14)' : 'rgba(56, 189, 248, 0.14)',
        border: isDone ? '1px solid rgba(34, 197, 94, 0.32)' : '1px solid rgba(56, 189, 248, 0.35)',
        flexShrink: '0',
        whiteSpace: 'nowrap',
      },
      label,
      { title: titleText }
    );
  }

  // 渲染「按状态」视图：顶部状态筛选胶囊 + 分块状态卡片
  function renderStatusViewInto(containerEl, accounts, curIdx, nowForTabs, lastBusDispatch = null) {
    const grouped = groupTabsByStatusCategory(accounts, nowForTabs);

    // 顶部状态筛选胶囊栏（始终显示「全部」，并动态展示当前有对话或被选中的状态）
    const filterBar = document.createElement('div');
    filterBar.setAttribute(UI_ATTR, 'status-filter-bar');
    Object.assign(filterBar.style, {
      display: 'flex',
      flexWrap: 'wrap',
      gap: '4px',
      padding: '1px 0 3px 0',
      boxSizing: 'border-box',
    });

    const buildFilterPill = (key, label, count, dotColor = null) => {
      const isSelected = activeStatusFilter === key;
      const pillBtn = h(
        'button',
        {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          height: '22px',
          padding: '0 7px',
          borderRadius: '999px',
          border: isSelected
            ? `1px solid ${dotColor || 'rgba(255, 255, 255, 0.35)'}`
            : '1px solid rgba(255, 255, 255, 0.08)',
          background: isSelected ? 'rgba(255, 255, 255, 0.13)' : 'rgba(255, 255, 255, 0.03)',
          color: isSelected ? '#fafafa' : '#a1a1aa',
          fontSize: '10px',
          fontWeight: isSelected ? '600' : '500',
          fontFamily: 'inherit',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
          transition: 'background 0.12s ease, border-color 0.12s ease, color 0.12s ease',
          WebkitTapHighlightColor: 'transparent',
        },
        [
          dotColor
            ? h('span', {
                width: '5px',
                height: '5px',
                borderRadius: '50%',
                background: dotColor,
                flexShrink: '0',
              })
            : null,
          h('span', null, label),
          h(
            'span',
            {
              color: isSelected ? '#e4e4e7' : '#71717a',
              fontSize: '9.5px',
            },
            String(count)
          ),
        ],
        {
          type: 'button',
          'data-status-filter': key,
          'aria-pressed': isSelected ? 'true' : 'false',
          title:
            key === 'all'
              ? '显示全部分类状态卡片'
              : isSelected
              ? '点击取消筛选，回到全部状态'
              : `只看「${label}」状态的对话`,
        }
      );

      pillBtn.addEventListener('mouseenter', () => {
        if (!isSelected) {
          pillBtn.style.background = 'rgba(255, 255, 255, 0.07)';
          pillBtn.style.color = '#e4e4e7';
        }
      });
      pillBtn.addEventListener('mouseleave', () => {
        if (!isSelected) {
          pillBtn.style.background = 'rgba(255, 255, 255, 0.03)';
          pillBtn.style.color = '#a1a1aa';
        }
      });
      pillBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (key === 'all') {
          setStatusFilter('all');
        } else {
          setStatusFilter(activeStatusFilter === key ? 'all' : key);
        }
      });
      return pillBtn;
    };

    filterBar.appendChild(buildFilterPill('all', '全部', grouped.totalCount, null));
    for (const bucket of grouped.buckets) {
      if (bucket.items.length > 0 || activeStatusFilter === bucket.key) {
        filterBar.appendChild(
          buildFilterPill(bucket.key, bucket.label, bucket.items.length, bucket.color)
        );
      }
    }
    containerEl.appendChild(filterBar);

    const visibleBuckets =
      activeStatusFilter === 'all'
        ? grouped.buckets.filter((b) => b.items.length > 0)
        : [grouped.byKey.get(activeStatusFilter)].filter((b) => b && b.items.length > 0);

    if (visibleBuckets.length === 0) {
      const selectedCat =
        activeStatusFilter !== 'all' ? grouped.byKey.get(activeStatusFilter) : null;
      const emptyCard = h(
        'div',
        {
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '6px',
          padding: '14px 10px',
          borderRadius: '8px',
          background: 'rgba(255, 255, 255, 0.025)',
          border: '1px solid rgba(255, 255, 255, 0.06)',
          color: '#71717a',
          fontSize: '11px',
          textAlign: 'center',
        },
        [
          h(
            'span',
            null,
            selectedCat ? `当前没有「${selectedCat.label}」状态的对话` : '暂无活跃对话'
          ),
          selectedCat
            ? (() => {
                const resetBtn = h(
                  'button',
                  {
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    borderRadius: '6px',
                    background: 'rgba(255, 255, 255, 0.06)',
                    color: '#d4d4d8',
                    fontSize: '10.5px',
                    padding: '3px 9px',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  },
                  '查看全部状态',
                  { type: 'button', 'data-status-filter': 'all' }
                );
                resetBtn.addEventListener('click', (e) => {
                  e.stopPropagation();
                  setStatusFilter('all');
                });
                return resetBtn;
              })()
            : null,
        ],
        { [UI_ATTR]: 'status-empty' }
      );
      containerEl.appendChild(emptyCard);
      return;
    }

    for (const bucket of visibleBuckets) {
      const canCollapse = activeStatusFilter === 'all';
      const isBucketCollapsed = canCollapse && collapsedStatusCategories.has(bucket.key);

      const card = document.createElement('div');
      card.setAttribute(UI_ATTR, `status-group-${bucket.key}`);
      Object.assign(card.style, {
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: '3px',
        padding: '6px 8px',
        borderRadius: '8px',
        background: bucket.bg,
        border: `1px solid ${bucket.border}`,
        boxSizing: 'border-box',
        userSelect: 'none',
      });

      const headerBtn = h(
        'div',
        {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '6px',
          cursor: canCollapse ? 'pointer' : 'default',
          padding: '0 2px 1px 2px',
        },
        [
          h(
            'div',
            {
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              minWidth: '0',
            },
            [
              h('span', {
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                background: bucket.color,
                flexShrink: '0',
              }),
              h(
                'span',
                {
                  fontSize: '11px',
                  fontWeight: '600',
                  color: bucket.color,
                },
                bucket.label
              ),
              h(
                'span',
                {
                  fontSize: '10px',
                  color: '#a1a1aa',
                  fontVariantNumeric: 'tabular-nums',
                },
                `· ${bucket.items.length}`
              ),
            ]
          ),
          canCollapse
            ? h(
                'span',
                {
                  fontSize: '10px',
                  color: '#71717a',
                  flexShrink: '0',
                },
                isBucketCollapsed ? '▸' : '▾'
              )
            : null,
        ],
        {
          title: canCollapse
            ? isBucketCollapsed
              ? `展开「${bucket.label}」分组`
              : `折叠「${bucket.label}」分组`
            : `${bucket.label}（${bucket.items.length} 条对话）`,
        }
      );

      if (canCollapse) {
        headerBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (collapsedStatusCategories.has(bucket.key)) {
            collapsedStatusCategories.delete(bucket.key);
          } else {
            collapsedStatusCategories.add(bucket.key);
          }
          updateUsageUI(true);
        });
      }
      card.appendChild(headerBtn);

      if (!isBucketCollapsed) {
        const listWrap = document.createElement('div');
        Object.assign(listWrap.style, {
          display: 'flex',
          flexDirection: 'column',
          gap: '1.5px',
          width: '100%',
        });

        for (const { acc, tab: t } of bucket.items) {
          const apText = t.autopilotCount > 0 ? ` · 续${t.autopilotCount}` : '';
          const dotColor = getStatusDotColor(t.status.group);
          const isSleeping = t.status.group === 'sleeping';
          const isRetainedClosed = t.status.group === 'retained_closed';
          const isMutedTab = isSleeping || isRetainedClosed;
          const isWarnStatus =
            t.status.group === 'stuck' || t.status.group === 'quota' || t.status.group === 'limit';

          let rightStatusLabel = '';
          if (t.isCurrentTab) {
            rightStatusLabel = '本页';
          } else if (bucket.key === 'alert') {
            rightStatusLabel = t.status.shortLabel;
          } else if (bucket.key === 'running' && t.status.shortLabel !== '运行中') {
            rightStatusLabel = t.status.shortLabel;
          } else if (
            (isSleeping || isRetainedClosed) &&
            t.status.lastKnownLabel &&
            t.status.lastKnownLabel !== '运行中'
          ) {
            rightStatusLabel = t.status.lastKnownLabel;
          }

          const busMeta = getTabBusTaskMeta(t, lastBusDispatch, nowForTabs);
          const rightNodes = [];
          if (busMeta && busMeta.taskId) {
            rightNodes.push(createBusTaskBadge(busMeta, t.status.group === 'done'));
          }
          if (rightStatusLabel) {
            rightNodes.push(
              h(
                'span',
                {
                  fontSize: '10px',
                  color: isWarnStatus
                    ? '#fcd34d'
                    : t.isCurrentTab
                    ? '#e4e4e7'
                    : isSleeping
                    ? '#a5b4fc'
                    : '#71717a',
                  flexShrink: '0',
                  whiteSpace: 'nowrap',
                },
                rightStatusLabel
              )
            );
          }

          if (isMutedTab && !t.isCurrentTab) {
            const dismissBtn = h(
              'button',
              {
                border: 'none',
                background: 'transparent',
                color: '#71717a',
                fontSize: '11px',
                lineHeight: '1',
                padding: '0 2px',
                cursor: 'pointer',
                flexShrink: '0',
              },
              '×',
              { type: 'button', title: '清除该留存标签页记录' }
            );
            dismissBtn.addEventListener('mouseenter', () => {
              dismissBtn.style.color = '#f87171';
            });
            dismissBtn.addEventListener('mouseleave', () => {
              dismissBtn.style.color = '#71717a';
            });
            dismissBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              dismissAccountTab(acc.index, t.tabId);
            });
            rightNodes.push(dismissBtn);
          }

          const actionHint = t.isCurrentTab
            ? ''
            : isRetainedClosed
            ? '（点击重新打开该对话）'
            : isSleeping
            ? '（浏览器节能中，点击尝试切换，若已关闭可点右侧 × 清除）'
            : '（点击直接切换到该 Tab）';

          const rowLine = h(
            'div',
            {
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              width: '100%',
              padding: '2.5px 3px',
              borderRadius: '4px',
              cursor: t.isCurrentTab ? 'default' : 'pointer',
              opacity: isRetainedClosed ? '0.78' : '1',
              transition: 'color 0.14s ease, background 0.14s ease',
              boxSizing: 'border-box',
            },
            [
              h('span', {
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                background: dotColor,
                flexShrink: '0',
              }),
              h(
                'span',
                {
                  fontSize: '9.5px',
                  color: acc.index === curIdx ? '#cbd5e1' : '#71717a',
                  fontWeight: acc.index === curIdx ? '600' : '500',
                  flexShrink: '0',
                  fontVariantNumeric: 'tabular-nums',
                },
                `#${acc.index}`
              ),
              h(
                'span',
                {
                  flex: '1',
                  fontSize: '10.5px',
                  color: t.isCurrentTab ? '#fafafa' : isMutedTab ? '#94a3b8' : '#d4d4d8',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
                `${t.title || '对话'}${apText}`
              ),
              ...rightNodes,
            ],
            {
              title: `[账号 #${acc.index}] ${t.status.label} | ${t.title || '对话'}${
                t.autopilotCount > 0 ? ` | 续跑 ${t.autopilotCount} 次` : ''
              }${actionHint}`,
            }
          );

          if (!t.isCurrentTab) {
            rowLine.addEventListener('mouseenter', () => {
              rowLine.style.background = 'rgba(255, 255, 255, 0.06)';
              if (rowLine.children[2]) rowLine.children[2].style.color = '#fafafa';
            });
            rowLine.addEventListener('mouseleave', () => {
              rowLine.style.background = 'transparent';
              if (rowLine.children[2]) {
                rowLine.children[2].style.color = isMutedTab ? '#94a3b8' : '#d4d4d8';
              }
            });
            rowLine.addEventListener('click', (e) => {
              e.stopPropagation();
              if (isRetainedClosed) {
                const fallbackUrl = getAppUrl(acc.index, acc.prefix);
                const targetUrl = sanitizeGeminiUrl(t.url, fallbackUrl);
                window.open(targetUrl, '_blank', 'noopener,noreferrer');
              } else {
                requestFocusTab(t.tabId);
              }
            });
          }

          listWrap.appendChild(rowLine);
        }

        card.appendChild(listWrap);
      }

      containerEl.appendChild(card);
    }
  }

  function updateUsageUI(forceRender = false) {
    updateCollapsedPillUI();
    if (!accountsListEl) return;

    const accounts = getSortedRegisteredAccounts();
    const curIdx = getAccountIndex();
    const globalTabSummary = summarizeAllTabs(accounts);

    const busCfg = loadAgentBusConfig();
    const lastBusDispatch = readAgentBusJsonValue(CONFIG.agentBusDispatchStorageKey, null);

    if (accountsHeaderEl) {
      clearChildren(accountsHeaderEl);
      const alertCount = globalTabSummary.stuck + globalTabSummary.quota + globalTabSummary.limit;
      const labelText =
        alertCount > 0
          ? `${accounts.length} 账号 · ${globalTabSummary.total} 对话 · ${alertCount} 异常`
          : `${accounts.length} 账号 · ${globalTabSummary.total} 对话`;
      const headerWrap = h(
        'span',
        {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          flexWrap: 'wrap',
        },
        [
          h(
            'span',
            {
              color: alertCount > 0 ? '#fcd34d' : '#71717a',
              fontVariantNumeric: 'tabular-nums',
            },
            labelText
          ),
          busCfg.enabled
            ? h(
                'span',
                {
                  fontSize: '9.5px',
                  fontWeight: '600',
                  lineHeight: '1.35',
                  padding: '0 5px',
                  borderRadius: '4px',
                  color: '#38bdf8',
                  background: 'rgba(56, 189, 248, 0.12)',
                  border: '1px solid rgba(56, 189, 248, 0.28)',
                  whiteSpace: 'nowrap',
                },
                '总线 ON',
                {
                  title: lastBusDispatch?.taskId
                    ? `最近派单：${lastBusDispatch.taskId} -> 账号 #${lastBusDispatch.targetAccountIndex}`
                    : '自动派单监听中',
                }
              )
            : null,
        ]
      );
      accountsHeaderEl.appendChild(headerWrap);
    }

    // 计算渲染签名避免每秒无变化时重建 DOM（防止点击/滚动被打断）
    const nowForTabs = Date.now();
    const pinnedList = loadPinnedSessions();
    const pinnedEntries = buildPinnedEntries(pinnedList, accounts, nowForTabs);
    const pinnedUrlSet = new Set(pinnedList.map((p) => p.url));

    if (pinCurrentBtnEl) {
      const currentNormUrl = isChatPage() ? normalizePinnedSessionUrl(location.href) : '';
      const isCurrentPinned = Boolean(currentNormUrl && pinnedUrlSet.has(currentNormUrl));
      const canPinCurrent = Boolean(currentNormUrl);
      const nextPinState = !canPinCurrent ? 'disabled' : isCurrentPinned ? 'unpin' : 'pin';
      if (pinCurrentBtnEl.getAttribute('data-pin-action') !== nextPinState) {
        pinCurrentBtnEl.setAttribute('data-pin-action', nextPinState);
        clearChildren(pinCurrentBtnEl);
        pinCurrentBtnEl.appendChild(createPinIcon(isCurrentPinned));
      }
      pinCurrentBtnEl.disabled = !canPinCurrent;
      pinCurrentBtnEl.style.cursor = canPinCurrent ? 'pointer' : 'default';
      pinCurrentBtnEl.style.opacity = canPinCurrent ? '1' : '0.35';
      pinCurrentBtnEl.style.color = isCurrentPinned ? '#fbbf24' : '#a1a1aa';
      pinCurrentBtnEl.style.background = isCurrentPinned ? 'rgba(251, 191, 36, 0.12)' : 'transparent';
      pinCurrentBtnEl.title = !canPinCurrent
        ? '当前不是具体对话页面，无法置顶'
        : isCurrentPinned
        ? '取消置顶当前会话'
        : '置顶当前会话（在顶部快捷区显示）';
      pinCurrentBtnEl.setAttribute(
        'aria-label',
        !canPinCurrent ? '当前不是具体对话页面，无法置顶' : isCurrentPinned ? '取消置顶当前会话' : '置顶当前会话'
      );
    }
    const pinnedSig = pinnedEntries
      .map(
        (entry) =>
          `${entry.url}:${entry.accountIndex}:${entry.title}:${entry.isLiveOpen ? 1 : 0}:${
            entry.isCurrentTab ? 1 : 0
          }:${entry.status ? entry.status.group : 'closed'}`
      )
      .join(',');
    const sigParts = accounts.map((acc) => {
      const e5 = evaluateFiveHourBudget(acc);
      const ew = evaluateWeeklyBudget(acc);
      const ep = evaluateWeeklyPacing(acc, nowForTabs);
      const accTabs = getActiveTabsForAccount(acc, nowForTabs);
      const tabsSig = accTabs
        .map(
          (t) =>
            `${t.tabId}:${t.status.group}:${t.status.shortLabel}:${t.title || ''}:${
              t.autopilotCount || 0
            }:${t.sleeping ? 1 : 0}:${t.retainedClosed ? 1 : 0}:${t.busTaskId || ''}`
        )
        .join(',');
      return [
        acc.index,
        e5.remPct ?? '',
        e5.countdownText,
        ew.remPct ?? '',
        ew.countdownText,
        ep.available ? `${ep.zone}:${Math.round(ep.idealRemPct * 2)}` : '',
        acc.error || '',
        loadingAccounts.has(acc.index) ? 1 : 0,
        selectedDetailAccountIdx === acc.index ? 1 : 0,
        tabsSig,
      ].join('|');
    });
    const collapsedSig = Array.from(collapsedStatusCategories).sort().join(',');
    const busSig = `${busCfg.enabled ? 1 : 0}:${busCfg.masterAccountIndex ?? ''}:${lastBusDispatch?.dispatchId || ''}`;
    const nextSig = `${panelViewMode}::${activeStatusFilter}::${collapsedSig}::${accountSortMode}::${busSig}::${pinnedSig}::` + sigParts.join(';;');

    if (!forceRender && nextSig === lastAccountRenderSignature) {
      return;
    }
    lastAccountRenderSignature = nextSig;

    clearChildren(accountsListEl);

    if (panelViewMode === 'status') {
      renderStatusViewInto(accountsListEl, accounts, curIdx, nowForTabs, lastBusDispatch);
      if (!uiLayoutState.collapsed && !isDraggingUI) {
        window.requestAnimationFrame(() => applyUIPosition(false));
      }
      return;
    }

    // 顶部置顶展示所有已钉住会话，方便跨账号一键跳转或重新打开
    if (pinnedEntries.length > 0) {
      const pinnedCard = document.createElement('div');
      Object.assign(pinnedCard.style, {
        display: 'flex',
        flexDirection: 'column',
        gap: '3px',
        padding: '6px 8px',
        borderRadius: '8px',
        background: 'rgba(251, 191, 36, 0.06)',
        border: '1px solid rgba(251, 191, 36, 0.22)',
        marginBottom: '4px',
        boxSizing: 'border-box',
      });

      const pinnedHeader = h(
        'div',
        {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: '10px',
          color: '#fbbf24',
          fontWeight: '600',
          padding: '0 2px 2px 2px',
          fontVariantNumeric: 'tabular-nums',
        },
        [h('span', null, `已钉住 · ${pinnedEntries.length}`)]
      );
      pinnedCard.appendChild(pinnedHeader);

      for (const entry of pinnedEntries) {
        const dotColor = entry.status ? getStatusDotColor(entry.status.group) : '#71717a';
        const apText =
          entry.liveTab && entry.liveTab.autopilotCount > 0
            ? ` · 续${entry.liveTab.autopilotCount}`
            : '';
        const isWarnStatus =
          entry.status &&
          (entry.status.group === 'stuck' ||
            entry.status.group === 'quota' ||
            entry.status.group === 'limit');

        const unpinBtn = h(
          'button',
          {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '18px',
            height: '18px',
            border: 'none',
            borderRadius: '4px',
            background: 'transparent',
            color: '#fbbf24',
            padding: '0',
            cursor: 'pointer',
            flexShrink: '0',
            opacity: '0.92',
            position: 'relative',
            zIndex: '1',
            transition: 'opacity 0.14s ease, background 0.14s ease',
          },
          createPinIcon(true),
          { type: 'button', title: '取消钉住该会话', 'aria-label': '取消钉住该会话', 'data-pin-action': 'unpin' }
        );
        unpinBtn.addEventListener('mouseenter', () => {
          unpinBtn.style.opacity = '1';
          unpinBtn.style.background = 'rgba(251, 191, 36, 0.16)';
        });
        unpinBtn.addEventListener('mouseleave', () => {
          unpinBtn.style.opacity = '0.92';
          unpinBtn.style.background = 'transparent';
        });
        const stopPinBubble = (e) => {
          e.stopPropagation();
        };
        unpinBtn.addEventListener('mousedown', stopPinBubble);
        unpinBtn.addEventListener('pointerdown', stopPinBubble);
        unpinBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          unpinSession(entry.url);
        });

        const jumpLabel = entry.isCurrentTab
          ? '本页'
          : entry.isLiveOpen
          ? isWarnStatus
            ? entry.status.shortLabel
            : ''
          : '打开';

        const pinnedRow = h(
          'div',
          {
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            width: '100%',
            padding: '2px 2px',
            borderRadius: '4px',
            cursor: entry.isCurrentTab ? 'default' : 'pointer',
            boxSizing: 'border-box',
            transition: 'background 0.14s ease',
          },
          [
            h('span', {
              width: '6px',
              height: '6px',
              borderRadius: '50%',
              background: dotColor,
              flexShrink: '0',
            }),
            h(
              'span',
              {
                fontSize: '9.5px',
                color: '#94a3b8',
                flexShrink: '0',
                fontVariantNumeric: 'tabular-nums',
              },
              `#${entry.accountIndex}`
            ),
            h(
              'span',
              {
                flex: '1',
                fontSize: '10.5px',
                color: entry.isCurrentTab ? '#fef3c7' : entry.isLiveOpen ? '#e4e4e7' : '#a1a1aa',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
              `${entry.title}${apText}`
            ),
            jumpLabel
              ? h(
                  'span',
                  {
                    fontSize: '10px',
                    color: isWarnStatus ? '#fcd34d' : '#71717a',
                    flexShrink: '0',
                    whiteSpace: 'nowrap',
                  },
                  jumpLabel
                )
              : null,
            unpinBtn,
          ],
          {
            title: `[已钉住 · 账号 #${entry.accountIndex}] ${entry.title}${
              entry.isCurrentTab
                ? '（当前页）'
                : entry.isLiveOpen
                ? '（点击直接切换到该 Tab）'
                : '（未打开，点击重新打开该对话）'
            }`,
          }
        );

        if (!entry.isCurrentTab) {
          pinnedRow.addEventListener('mouseenter', () => {
            pinnedRow.style.background = 'rgba(255, 255, 255, 0.06)';
          });
          pinnedRow.addEventListener('mouseleave', () => {
            pinnedRow.style.background = 'transparent';
          });
          pinnedRow.addEventListener('click', (e) => {
            e.stopPropagation();
            if (entry.isLiveOpen && entry.liveTab && entry.liveTab.tabId) {
              requestFocusTab(entry.liveTab.tabId);
            } else {
              const fallbackUrl = getAppUrl(entry.accountIndex, entry.prefix);
              const targetUrl = sanitizeGeminiUrl(entry.url, fallbackUrl);
              window.open(targetUrl, '_blank', 'noopener,noreferrer');
            }
          });
        }

        pinnedCard.appendChild(pinnedRow);
      }

      accountsListEl.appendChild(pinnedCard);
    }

    for (const acc of accounts) {
      const isCurrent = acc.index === curIdx;
      const isSelected = selectedDetailAccountIdx === acc.index;
      const isLoading = loadingAccounts.has(acc.index);
      const eval5h = evaluateFiveHourBudget(acc);
      const evalWeek = evaluateWeeklyBudget(acc);
      const evalPace = evaluateWeeklyPacing(acc, nowForTabs);
      const accTabs = getActiveTabsForAccount(acc, nowForTabs);

      const baseCardBg = isCurrent
        ? 'rgba(255, 255, 255, 0.045)'
        : 'rgba(255, 255, 255, 0.022)';
      const baseCardBorder = isSelected
        ? '1px solid rgba(96, 165, 250, 0.42)'
        : isCurrent
        ? '1px solid rgba(255, 255, 255, 0.13)'
        : '1px solid transparent';

      const row = document.createElement('div');
      row.setAttribute(UI_ATTR, `acc-row-${acc.index}`);
      Object.assign(row.style, {
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: '3px',
        padding: '6px 8px',
        borderRadius: '8px',
        border: baseCardBorder,
        background: baseCardBg,
        color: '#e4e4e7',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        boxSizing: 'border-box',
        textAlign: 'left',
        transition: 'background 0.14s ease, border-color 0.14s ease',
        userSelect: 'none',
        WebkitTapHighlightColor: 'transparent',
      });

      const topBar = document.createElement('div');
      Object.assign(topBar.style, {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '6px',
        width: '100%',
        cursor: 'pointer',
      });
      topBar.addEventListener('click', (e) => {
        e.stopPropagation();
        hideTooltip();
        selectedDetailAccountIdx = selectedDetailAccountIdx === acc.index ? null : acc.index;
        updateUsageUI(true);
      });

      const isMasterAcc = busCfg.enabled && busCfg.masterAccountIndex === acc.index;
      const accNameEl = h(
        'span',
        {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          whiteSpace: 'nowrap',
          flexShrink: '0',
        },
        [
          h(
            'span',
            {
              fontSize: '11.5px',
              fontWeight: '600',
              color: isCurrent ? '#fafafa' : '#a1a1aa',
            },
            `#${acc.index}${isCurrent ? '·当前' : ''}`
          ),
          isMasterAcc
            ? h(
                'span',
                {
                  fontSize: '9.5px',
                  fontWeight: '600',
                  lineHeight: '1.3',
                  padding: '0 4px',
                  borderRadius: '4px',
                  color: '#cbd5e1',
                  background: 'rgba(148, 163, 184, 0.14)',
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                },
                '主控',
                { title: '已设为排除接单的主控账号' }
              )
            : null,
        ]
      );

      const reset5hText =
        eval5h.countdownText && eval5h.countdownText !== '--' ? ` ${eval5h.countdownText}` : '';
      const resetWeekText =
        evalWeek.countdownText && evalWeek.countdownText !== '--' ? ` ${evalWeek.countdownText}` : '';

      const metricsEl = h(
        'div',
        {
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'flex-end',
          gap: '6px',
          fontSize: '10.5px',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          minWidth: '0',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
        [
          h(
            'span',
            null,
            [
              h('span', { color: '#71717a', fontSize: '9.5px' }, '5h '),
              h(
                'span',
                {
                  color: getMutedQuotaTextColor(eval5h.remPct, Boolean(acc.error)),
                  fontWeight: '600',
                },
                formatCompactPct(eval5h.remPct, isLoading, Boolean(acc.error))
              ),
              reset5hText ? h('span', { color: '#71717a', fontSize: '9.5px' }, reset5hText) : null,
            ],
            {
              title: `5h 原始数据：${formatRawQuotaSummary(
                acc.fiveHourRaw,
                acc.fiveHourUsedPct,
                acc.fiveHourRemaining
              )}`,
            }
          ),
          h('span', { color: '#3f3f46' }, '|'),
          h(
            'span',
            null,
            [
              h('span', { color: '#71717a', fontSize: '9.5px' }, '周 '),
              h(
                'span',
                {
                  color: getMutedQuotaTextColor(evalWeek.remPct, Boolean(acc.error)),
                  fontWeight: '600',
                },
                formatCompactPct(evalWeek.remPct, isLoading, Boolean(acc.error))
              ),
              resetWeekText ? h('span', { color: '#71717a', fontSize: '9.5px' }, resetWeekText) : null,
            ],
            {
              title: `周原始数据：${formatRawQuotaSummary(
                acc.weeklyRaw,
                acc.weeklyUsedPct,
                acc.weeklyRemaining
              )}`,
            }
          ),
        ]
      );

      topBar.appendChild(accNameEl);
      topBar.appendChild(metricsEl);
      row.appendChild(topBar);

      const paceBarEl = buildWeeklyPacingBar(evalPace);
      if (paceBarEl) {
        row.appendChild(paceBarEl);
      }

      // 静默展示该账号下每个活跃 Tab（仅 6px 状态圆点 + 精简标题 + 右侧轻量指示）
      if (accTabs.length > 0) {
        const tabStrip = document.createElement('div');
        Object.assign(tabStrip.style, {
          display: 'flex',
          flexDirection: 'column',
          gap: '1.5px',
          width: '100%',
          marginTop: '1px',
        });

        accTabs.forEach((t, tabIdx) => {
          const slotLabel = t.isCurrentTab ? '本页' : `T${tabIdx + 1}`;
          const apText = t.autopilotCount > 0 ? ` · 续${t.autopilotCount}` : '';
          const dotColor = getStatusDotColor(t.status.group);
          const isSleeping = t.status.group === 'sleeping';
          const isRetainedClosed = t.status.group === 'retained_closed';
          const isMutedTab = isSleeping || isRetainedClosed;
          const isWarnStatus =
            t.status.group === 'stuck' || t.status.group === 'quota' || t.status.group === 'limit';
          const tabStatusLabel = t.isCurrentTab
            ? '本页'
            : isRetainedClosed
            ? t.status.lastKnownLabel && t.status.lastKnownLabel !== '运行中'
              ? `已关留存·${t.status.lastKnownLabel}`
              : '已关留存'
            : isSleeping
            ? t.status.lastKnownLabel && t.status.lastKnownLabel !== '运行中'
              ? `已节能·${t.status.lastKnownLabel}`
              : '已节能'
            : isWarnStatus
            ? t.status.shortLabel
            : '';

          const busMeta = getTabBusTaskMeta(t, lastBusDispatch, nowForTabs);
          const rightNodes = [];
          if (busMeta && busMeta.taskId) {
            rightNodes.push(createBusTaskBadge(busMeta, t.status.group === 'done'));
          }
          if (tabStatusLabel) {
            rightNodes.push(
              h(
                'span',
                {
                  fontSize: '10px',
                  color: isWarnStatus ? '#fcd34d' : isSleeping ? '#a5b4fc' : '#71717a',
                  flexShrink: '0',
                  whiteSpace: 'nowrap',
                },
                tabStatusLabel
              )
            );
          }

          if (isMutedTab && !t.isCurrentTab) {
            const dismissBtn = h(
              'button',
              {
                border: 'none',
                background: 'transparent',
                color: '#71717a',
                fontSize: '11px',
                lineHeight: '1',
                padding: '0 2px',
                cursor: 'pointer',
                flexShrink: '0',
              },
              '×',
              { type: 'button', title: '清除该留存标签页记录' }
            );
            dismissBtn.addEventListener('mouseenter', () => {
              dismissBtn.style.color = '#f87171';
            });
            dismissBtn.addEventListener('mouseleave', () => {
              dismissBtn.style.color = '#71717a';
            });
            dismissBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              dismissAccountTab(acc.index, t.tabId);
            });
            rightNodes.push(dismissBtn);
          }

          const actionHint = t.isCurrentTab
            ? ''
            : isRetainedClosed
            ? '（点击重新打开该对话）'
            : isSleeping
            ? '（浏览器节能中，点击尝试切换，若已关闭可点右侧 × 清除）'
            : '（点击直接切换到该 Tab）';

          const tabLine = h(
            'div',
            {
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              width: '100%',
              padding: '2px 2px',
              borderRadius: '4px',
              cursor: t.isCurrentTab ? 'default' : 'pointer',
              opacity: isRetainedClosed ? '0.78' : '1',
              transition: 'color 0.14s ease, background 0.14s ease',
              boxSizing: 'border-box',
            },
            [
              h('span', {
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                background: dotColor,
                flexShrink: '0',
              }),
              h(
                'span',
                {
                  flex: '1',
                  fontSize: '10.5px',
                  color: t.isCurrentTab ? '#e4e4e7' : isMutedTab ? '#8b92a1' : '#a1a1aa',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
                `${t.title || '对话'}${apText}`
              ),
              ...rightNodes,
            ],
            {
              title: `[账号 #${acc.index} · ${slotLabel}] ${t.status.label} | ${
                t.title || '对话'
              }${t.autopilotCount > 0 ? ` | 续跑 ${t.autopilotCount} 次` : ''}${actionHint}`,
            }
          );

          if (!t.isCurrentTab) {
            tabLine.addEventListener('mouseenter', () => {
              tabLine.style.background = 'rgba(255, 255, 255, 0.05)';
              if (tabLine.children[1]) tabLine.children[1].style.color = '#fafafa';
            });
            tabLine.addEventListener('mouseleave', () => {
              tabLine.style.background = 'transparent';
              if (tabLine.children[1]) {
                tabLine.children[1].style.color = isMutedTab ? '#8b92a1' : '#a1a1aa';
              }
            });
            tabLine.addEventListener('click', (e) => {
              e.stopPropagation();
              if (isRetainedClosed) {
                const fallbackUrl = getAppUrl(acc.index, acc.prefix);
                const targetUrl = sanitizeGeminiUrl(t.url, fallbackUrl);
                window.open(targetUrl, '_blank', 'noopener,noreferrer');
              } else {
                requestFocusTab(t.tabId);
              }
            });
          }

          // 支持单账号内拖拽对齐浏览器标签栏顺序
          if (accTabs.length > 1) {
            tabLine.draggable = true;
            tabLine.addEventListener('dragstart', (e) => {
              e.stopPropagation();
              try {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData(
                  'text/plain',
                  JSON.stringify({ accIdx: acc.index, tabId: t.tabId })
                );
              } catch {}
              tabLine.style.opacity = '0.5';
            });
            tabLine.addEventListener('dragend', () => {
              tabLine.style.opacity = '';
              tabLine.style.outline = '';
            });
            tabLine.addEventListener('dragover', (e) => {
              e.preventDefault();
              e.stopPropagation();
              tabLine.style.outline = '1px solid rgba(96, 165, 250, 0.7)';
            });
            tabLine.addEventListener('dragleave', () => {
              tabLine.style.outline = '';
            });
            tabLine.addEventListener('drop', (e) => {
              e.preventDefault();
              e.stopPropagation();
              tabLine.style.outline = '';
              try {
                const payload = JSON.parse(e.dataTransfer.getData('text/plain') || '{}');
                if (payload.accIdx === acc.index && payload.tabId && payload.tabId !== t.tabId) {
                  reorderAccountTab(acc.index, payload.tabId, t.tabId);
                }
              } catch {}
            });
          }
          tabStrip.appendChild(tabLine);
          if (busMeta && busMeta.taskId) {
            const busLine = h(
              'div',
              {
                fontSize: '9.5px',
                lineHeight: '1.35',
                color: t.status.group === 'done' ? '#86efac' : '#7dd3fc',
                paddingLeft: '12px',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
              `派单：${busMeta.taskId}${busMeta.title ? ` · ${busMeta.title}` : ''}`,
              { title: `自动派单：${busMeta.taskId}${busMeta.title ? ` · ${busMeta.title}` : ''}` }
            );
            tabStrip.appendChild(busLine);
          }
        });

        row.appendChild(tabStrip);
      }

      // 点击账号行后就地手风琴展开详情与操作按钮
      if (isSelected) {
        const inlineDetail = document.createElement('div');
        inlineDetail.setAttribute(UI_ATTR, `acc-detail-${acc.index}`);
        Object.assign(inlineDetail.style, {
          marginTop: '4px',
          paddingTop: '6px',
          borderTop: '1px solid rgba(255, 255, 255, 0.07)',
          boxSizing: 'border-box',
        });
        renderAccountDetailInto(inlineDetail, acc, true);
        row.appendChild(inlineDetail);
      }

      row.addEventListener('mouseenter', () => {
        if (!isCurrent) row.style.background = 'rgba(255, 255, 255, 0.045)';
        if (isDraggingUI || selectedDetailAccountIdx !== null) return;
        activeHoverAccountIdx = acc.index;
        renderTooltipForAccount(acc, row);
      });

      row.addEventListener('mouseleave', () => {
        row.style.background = baseCardBg;
        if (activeHoverAccountIdx === acc.index) {
          hideTooltip();
        }
      });

      accountsListEl.appendChild(row);
    }

    if (!uiLayoutState.collapsed && !isDraggingUI) {
      window.requestAnimationFrame(() => applyUIPosition(false));
    }
  }

  function bindTouchFriendlyDrag(handleEl, { onTap = null, snapOnEnd = false } = {}) {
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startTop = 0;
    let startLeft = 0;
    let moved = false;

    handleEl.style.touchAction = 'none';
    handleEl.style.userSelect = 'none';
    handleEl.style.webkitUserSelect = 'none';

    handleEl.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      if (!onTap && isMobileDrawerActive()) return;
      if (e.target && e.target !== handleEl && e.target.closest('button') && !onTap) return;

      pointerId = e.pointerId;
      moved = false;
      isDraggingUI = false;
      startX = e.clientX;
      startY = e.clientY;
      const rect = panelContainer.getBoundingClientRect();
      startTop = rect.top;
      startLeft = rect.left;
      hideTooltip();
      closeSortDropdownMenu();

      try {
        handleEl.setPointerCapture(pointerId);
      } catch {}
    });

    handleEl.addEventListener('pointermove', (e) => {
      if (pointerId === null || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!moved) {
        if (Math.hypot(dx, dy) < CONFIG.dragThresholdPx) return;
        moved = true;
        isDraggingUI = true;
        handleEl.style.cursor = 'grabbing';
      }

      e.preventDefault();
      const vp = getViewportSize();
      const rect = panelContainer.getBoundingClientRect();
      const margin = CONFIG.snapEdgeMarginPx;
      const nextTop = Math.max(margin, Math.min(vp.height - rect.height - margin, startTop + dy));
      const nextLeft = Math.max(margin, Math.min(vp.width - rect.width - margin, startLeft + dx));

      uiLayoutState.top = Math.round(nextTop);
      uiLayoutState.left = Math.round(nextLeft);
      panelContainer.style.top = `${uiLayoutState.top}px`;
      panelContainer.style.left = `${uiLayoutState.left}px`;
      panelContainer.style.right = 'auto';
    });

    const finishDrag = (e) => {
      if (pointerId === null || e.pointerId !== pointerId) return;
      try {
        handleEl.releasePointerCapture(pointerId);
      } catch {}
      pointerId = null;
      handleEl.style.cursor = onTap ? 'pointer' : 'grab';

      const wasMoved = moved;
      moved = false;
      isDraggingUI = false;

      if (!wasMoved) {
        if (typeof onTap === 'function') {
          try {
            e.preventDefault();
            e.stopPropagation();
          } catch {}
          onTap();
        }
        return;
      }

      const vp = getViewportSize();
      const rect = panelContainer.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      uiLayoutState.side = centerX < vp.width / 2 ? 'left' : 'right';

      if (snapOnEnd || uiLayoutState.collapsed) {
        panelContainer.style.transition = 'left 0.18s ease, top 0.18s ease';
        applyUIPosition(true);
        window.setTimeout(() => {
          if (panelContainer) panelContainer.style.transition = '';
        }, 200);
      } else {
        applyUIPosition(false);
      }
      saveUILayoutState();
    };

    handleEl.addEventListener('pointerup', finishDrag);
    handleEl.addEventListener('pointercancel', finishDrag);
  }

  function mountToggleUI() {
    if (!IS_TOP || !CONFIG.showFloatingToggle || !document.body) return;
    if (document.querySelector(`[${UI_ATTR}="container"]`)) return;

    uiLayoutState = loadUILayoutState();

    // 手机端侧边抽屉半透明遮罩（点击遮罩立即收起）
    const backdrop = document.createElement('div');
    backdrop.setAttribute(UI_ATTR, 'mobile-backdrop');
    Object.assign(backdrop.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483645',
      display: 'none',
      background: 'rgba(9, 9, 11, 0.56)',
      backdropFilter: 'blur(2px)',
      WebkitTapHighlightColor: 'transparent',
    });
    backdrop.addEventListener('click', (e) => {
      e.stopPropagation();
      setCollapsed(true);
    });
    document.body.appendChild(backdrop);
    mobileBackdropEl = backdrop;

    const container = document.createElement('div');
    container.setAttribute(UI_ATTR, 'container');
    Object.assign(container.style, {
      position: 'fixed',
      top: `${uiLayoutState.top}px`,
      left: '0px',
      zIndex: '2147483646',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      boxSizing: 'border-box',
    });

    // 桌面悬停 Tooltip
    const tip = document.createElement('div');
    tip.setAttribute(UI_ATTR, 'tooltip');
    Object.assign(tip.style, {
      position: 'fixed',
      zIndex: '2147483647',
      display: 'none',
      width: '240px',
      padding: '9px 11px',
      borderRadius: '10px',
      background: 'rgba(24, 24, 27, 0.96)',
      backdropFilter: 'blur(12px)',
      border: '1px solid rgba(255, 255, 255, 0.1)',
      boxShadow: '0 12px 30px rgba(0, 0, 0, 0.52)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      pointerEvents: 'none',
      boxSizing: 'border-box',
    });
    tooltipEl = tip;

    // 排序模式浮动下拉菜单（在面板之后挂载至 body，且 z-index 严格高于面板）
    const sortMenu = document.createElement('div');
    sortMenu.setAttribute(UI_ATTR, 'sort-menu');
    sortMenu.setAttribute('role', 'menu');
    Object.assign(sortMenu.style, {
      position: 'fixed',
      zIndex: '2147483647',
      display: 'none',
      flexDirection: 'column',
      gap: '2px',
      minWidth: '198px',
      maxWidth: '248px',
      padding: '4px',
      borderRadius: '9px',
      background: 'rgba(24, 24, 27, 0.98)',
      backdropFilter: 'blur(12px)',
      border: '1px solid rgba(255, 255, 255, 0.12)',
      boxShadow: '0 12px 30px rgba(0, 0, 0, 0.56)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      pointerEvents: 'auto',
      boxSizing: 'border-box',
    });
    sortMenuEl = sortMenu;

    // 1. 折叠态静默胶囊（整颗可拖、轻点展开）
    const pill = document.createElement('div');
    pill.setAttribute(UI_ATTR, 'collapsed-pill');
    pill.title = '按住拖动位置，轻点展开面板';
    Object.assign(pill.style, {
      display: uiLayoutState.collapsed ? 'flex' : 'none',
      alignItems: 'center',
      gap: '6px',
      padding: '5px 11px',
      minHeight: '28px',
      maxWidth: 'calc(100vw - 16px)',
      borderRadius: '999px',
      background: 'rgba(24, 24, 27, 0.94)',
      backdropFilter: 'blur(10px)',
      border: '1px solid rgba(255, 255, 255, 0.12)',
      boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
      cursor: 'pointer',
      boxSizing: 'border-box',
      WebkitTapHighlightColor: 'transparent',
    });

    // 2. 展开态静默面板（方案 D）
    const expanded = document.createElement('div');
    expanded.setAttribute(UI_ATTR, 'expanded-box');
    Object.assign(expanded.style, {
      position: 'relative',
      display: uiLayoutState.collapsed ? 'none' : 'flex',
      flexDirection: 'column',
      alignItems: 'stretch',
      gap: '8px',
      padding: '10px',
      borderRadius: '12px',
      background: 'rgba(24, 24, 27, 0.94)',
      backdropFilter: 'blur(12px)',
      border: '1px solid rgba(255, 255, 255, 0.09)',
      boxShadow: '0 14px 36px rgba(0, 0, 0, 0.52)',
      width: `${clampPanelWidth(uiLayoutState.width)}px`,
      maxHeight: 'calc(100dvh - 16px)',
      overflowY: 'auto',
      overscrollBehavior: 'contain',
      boxSizing: 'border-box',
      color: '#e4e4e7',
    });

    // 顶栏（极简拖拽标题 + 三个无底色 Ghost 图标/操作按钮）
    const headerBar = document.createElement('div');
    headerBar.setAttribute(UI_ATTR, 'header');
    Object.assign(headerBar.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '6px',
      minHeight: '24px',
      cursor: 'grab',
    });

    const brandWrap = document.createElement('div');
    Object.assign(brandWrap.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '5px',
      flex: '1',
      minWidth: '0',
      pointerEvents: 'none',
    });

    const gripEl = h('span', { color: '#52525b', fontSize: '11px', letterSpacing: '-1px' }, '⋮⋮');
    const dragTitle = document.createElement('span');
    dragTitle.setAttribute(UI_ATTR, 'drag-title');
    dragTitle.textContent = 'Gemini 助手';
    Object.assign(dragTitle.style, {
      color: '#fafafa',
      fontSize: '12px',
      fontWeight: '600',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    });
    brandWrap.appendChild(gripEl);
    brandWrap.appendChild(dragTitle);

    const versionBadgeBtn = document.createElement('button');
    versionBadgeBtn.type = 'button';
    versionBadgeBtn.setAttribute(UI_ATTR, 'version-badge-btn');
    versionBadgeBtn.textContent = `v${SCRIPT_VERSION}`;
    Object.assign(versionBadgeBtn.style, {
      height: '18px',
      padding: '0 5px',
      borderRadius: '4px',
      border: '1px solid rgba(255, 255, 255, 0.1)',
      background: 'rgba(255, 255, 255, 0.04)',
      color: '#a1a1aa',
      fontSize: '10px',
      fontWeight: '500',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      cursor: 'pointer',
      pointerEvents: 'auto',
      flexShrink: '0',
      lineHeight: '16px',
      transition: 'background 0.14s ease, color 0.14s ease',
      WebkitTapHighlightColor: 'transparent',
    });
    versionBadgeBtn.title = `当前版本 v${SCRIPT_VERSION}（通过油猴自动/手动检查更新）`;
    brandWrap.appendChild(versionBadgeBtn);

    const ghostBtnBase = {
      height: '24px',
      padding: '0 7px',
      borderRadius: '6px',
      border: 'none',
      background: 'transparent',
      color: '#a1a1aa',
      fontSize: '11px',
      fontWeight: '500',
      fontFamily: 'inherit',
      cursor: 'pointer',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: '0',
      whiteSpace: 'nowrap',
      transition: 'background 0.14s ease, color 0.14s ease',
      userSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
    };

    const newChatBtn = document.createElement('button');
    newChatBtn.type = 'button';
    newChatBtn.setAttribute(UI_ATTR, 'new-chat-btn');
    newChatBtn.textContent = '+ 新对话';
    newChatBtn.title = '为当前页面账号打开新对话页面 (/app)';
    Object.assign(newChatBtn.style, ghostBtnBase);
    bindGhostButtonHover(newChatBtn);
    newChatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openNewChatForAccount(getAccountIndex(), getAccountPrefix());
    });

    const pinCurrentBtn = document.createElement('button');
    pinCurrentBtn.type = 'button';
    pinCurrentBtn.setAttribute(UI_ATTR, 'pin-current-btn');
    pinCurrentBtn.title = '置顶当前会话（在顶部快捷区显示）';
    pinCurrentBtn.setAttribute('aria-label', '置顶当前会话');
    Object.assign(pinCurrentBtn.style, ghostBtnBase, {
      width: '24px',
      padding: '0',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
    });
    pinCurrentBtn.appendChild(createPinIcon(false));
    pinCurrentBtn.addEventListener('mouseenter', () => {
      if (pinCurrentBtn.disabled) return;
      pinCurrentBtn.style.background = 'rgba(251, 191, 36, 0.14)';
      pinCurrentBtn.style.color = '#fbbf24';
    });
    pinCurrentBtn.addEventListener('mouseleave', () => {
      const pinnedNow = pinCurrentBtn.getAttribute('data-pin-action') === 'unpin';
      pinCurrentBtn.style.background = pinnedNow ? 'rgba(251, 191, 36, 0.12)' : 'transparent';
      pinCurrentBtn.style.color = pinnedNow ? '#fbbf24' : '#a1a1aa';
    });
    pinCurrentBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!isChatPage()) return;
      const curUrl = normalizePinnedSessionUrl(location.href);
      if (!curUrl) return;
      togglePinSession({
        url: curUrl,
        title: getCleanTabTitle() || '对话',
        accountIndex: getAccountIndex(),
        prefix: getAccountPrefix(),
      });
    });

    const refreshAllBtn = document.createElement('button');
    refreshAllBtn.type = 'button';
    refreshAllBtn.setAttribute(UI_ATTR, 'refresh-all-btn');
    refreshAllBtn.textContent = '↻';
    refreshAllBtn.title = '立即刷新全部已打开账号额度';
    Object.assign(refreshAllBtn.style, ghostBtnBase, { width: '24px', padding: '0', fontSize: '12px' });
    bindGhostButtonHover(refreshAllBtn);
    refreshAllBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      refreshUsage(true, true);
    });

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.setAttribute(UI_ATTR, 'collapse-btn');
    collapseBtn.textContent = '—';
    collapseBtn.title = '折叠悬浮面板为贴边静默胶囊（所有页面同步）';
    Object.assign(collapseBtn.style, ghostBtnBase, { width: '24px', padding: '0', fontSize: '12px' });
    bindGhostButtonHover(collapseBtn);
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setCollapsed(true);
    });

    const headerActions = h('div', { display: 'flex', alignItems: 'center', gap: '2px' }, [
      newChatBtn,
      pinCurrentBtn,
      refreshAllBtn,
      collapseBtn,
    ]);
    headerBar.appendChild(brandWrap);
    headerBar.appendChild(headerActions);

    // 静默开关卡片（自动允许 + 自动续跑）
    const switchCard = document.createElement('div');
    switchCard.setAttribute(UI_ATTR, 'switch-card');
    Object.assign(switchCard.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      padding: '7px 9px',
      borderRadius: '8px',
      background: 'rgba(255, 255, 255, 0.03)',
      border: '1px solid rgba(255, 255, 255, 0.06)',
      boxSizing: 'border-box',
    });

    const buildSwitchRow = (attrName, labelText, tooltipText) => {
      const rowBtn = document.createElement('button');
      rowBtn.type = 'button';
      rowBtn.setAttribute(UI_ATTR, attrName);
      rowBtn.title = tooltipText;
      Object.assign(rowBtn.style, {
        width: '100%',
        padding: '1px 0',
        border: 'none',
        background: 'transparent',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        cursor: 'pointer',
        fontFamily: 'inherit',
        textAlign: 'left',
        WebkitTapHighlightColor: 'transparent',
      });
      const leftWrap = h('span', {
        display: 'flex',
        alignItems: 'baseline',
        gap: '6px',
        minWidth: '0',
        flex: '1',
      });
      const labelEl = h(
        'span',
        { fontSize: '11px', fontWeight: '500', color: '#d4d4d8', flexShrink: '0' },
        labelText
      );
      const metaEl = h(
        'span',
        {
          fontSize: '10px',
          color: '#71717a',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
        '--'
      );
      leftWrap.appendChild(labelEl);
      leftWrap.appendChild(metaEl);

      const swEl = createQuietSwitch();
      rowBtn.appendChild(leftWrap);
      rowBtn.appendChild(swEl);
      return { rowBtn, metaEl, swEl };
    };

    const autoRow = buildSwitchRow(
      'toggle',
      '自动允许',
      '点击切换当前标签页自动允许与定时刷新开关（快捷键：Alt + Shift + A）'
    );
    autoRow.rowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setEnabled(!enabled);
    });

    const apRow = buildSwitchRow(
      'autopilot',
      '自动续跑',
      '点击切换当前 Tab 的 Autopilot 哨兵自动续跑'
    );
    apRow.rowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (
        autopilotEnabled &&
        (autopilotStatus === 'limit_reached' || autopilotStatus === 'done')
      ) {
        resetAutopilotState('点击面板按钮解除熔断/重置');
      } else {
        setAutopilotEnabled(!autopilotEnabled);
      }
    });

    const presetRow = buildSwitchRow(
      'auto-preset',
      '默认 Neon·任务',
      '开启后在 /app 新对话页自动切换至任务模式与 Neon 模型（语言无关，全局持久化）'
    );
    presetRow.rowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setAutoPresetEnabled(!autoPresetEnabled);
    });

    verifyBannerHostEl = document.createElement('div');
    verifyBannerHostEl.setAttribute(UI_ATTR, 'verify-banner-host');
    verifyBannerHostEl.style.display = 'none';
    switchCard.appendChild(verifyBannerHostEl);
    switchCard.appendChild(autoRow.rowBtn);
    switchCard.appendChild(apRow.rowBtn);
    switchCard.appendChild(presetRow.rowBtn);
    refreshGoogleVerifyBannerUI();

    // 视图切换标签栏（按账号 / 按状态）
    const viewTabsBar = document.createElement('div');
    viewTabsBar.setAttribute(UI_ATTR, 'view-tabs-bar');
    viewTabsBar.setAttribute('role', 'tablist');
    Object.assign(viewTabsBar.style, {
      display: 'grid',
      gridTemplateColumns: '1fr 1fr',
      gap: '3px',
      padding: '3px',
      borderRadius: '8px',
      background: 'rgba(255, 255, 255, 0.035)',
      border: '1px solid rgba(255, 255, 255, 0.06)',
      boxSizing: 'border-box',
    });

    const buildViewTabBtn = (modeObj) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute(UI_ATTR, `view-tab-${modeObj.key}`);
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-view-mode', modeObj.key);
      btn.textContent = modeObj.label;
      btn.title = modeObj.title;
      Object.assign(btn.style, {
        height: '24px',
        padding: '0 8px',
        border: 'none',
        borderRadius: '6px',
        background: 'transparent',
        color: '#a1a1aa',
        fontSize: '11px',
        fontWeight: '500',
        fontFamily: 'inherit',
        cursor: 'pointer',
        transition: 'background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease',
        userSelect: 'none',
        WebkitTapHighlightColor: 'transparent',
      });
      btn.addEventListener('mouseenter', () => {
        if (panelViewMode !== modeObj.key) {
          btn.style.background = 'rgba(255, 255, 255, 0.05)';
          btn.style.color = '#e4e4e7';
        }
      });
      btn.addEventListener('mouseleave', () => {
        if (panelViewMode !== modeObj.key) {
          btn.style.background = 'transparent';
          btn.style.color = '#a1a1aa';
        }
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setPanelViewMode(modeObj.key);
      });
      return btn;
    };

    const viewTabAccountBtn = buildViewTabBtn(PANEL_VIEW_MODES[0]);
    const viewTabStatusBtn = buildViewTabBtn(PANEL_VIEW_MODES[1]);
    viewTabsBar.appendChild(viewTabAccountBtn);
    viewTabsBar.appendChild(viewTabStatusBtn);

    // 账号分区栏（左：纯文本计数；右：排序下拉菜单触发按钮）
    const sectionBar = document.createElement('div');
    Object.assign(sectionBar.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '6px',
      padding: '0 2px',
    });

    const accSectionHeader = document.createElement('div');
    accSectionHeader.setAttribute(UI_ATTR, 'accounts-header');
    Object.assign(accSectionHeader.style, {
      fontSize: '10.5px',
      fontWeight: '500',
      color: '#71717a',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    });

    const sortCycleBtn = document.createElement('button');
    sortCycleBtn.type = 'button';
    sortCycleBtn.setAttribute(UI_ATTR, 'sort-cycle-btn');
    sortCycleBtn.setAttribute('aria-haspopup', 'menu');
    sortCycleBtn.setAttribute('aria-expanded', 'false');
    Object.assign(sortCycleBtn.style, {
      border: 'none',
      background: 'transparent',
      color: '#a1a1aa',
      fontSize: '10.5px',
      fontWeight: '500',
      fontFamily: 'inherit',
      padding: '2px 5px',
      borderRadius: '5px',
      cursor: 'pointer',
      flexShrink: '0',
      transition: 'background 0.14s ease, color 0.14s ease',
      userSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
    });
    sortCycleBtn.addEventListener('mouseenter', () => {
      if (!sortMenuOpen) {
        sortCycleBtn.style.background = 'rgba(255, 255, 255, 0.06)';
        sortCycleBtn.style.color = '#fafafa';
      }
    });
    sortCycleBtn.addEventListener('mouseleave', () => {
      if (!sortMenuOpen) {
        sortCycleBtn.style.background = 'transparent';
        sortCycleBtn.style.color = '#a1a1aa';
      }
    });
    sortCycleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSortDropdownMenu();
    });

    const sortOrderBtn = document.createElement('button');
    sortOrderBtn.type = 'button';
    sortOrderBtn.setAttribute(UI_ATTR, 'sort-order-btn');
    Object.assign(sortOrderBtn.style, {
      border: 'none',
      background: 'transparent',
      color: '#a1a1aa',
      fontSize: '11px',
      fontWeight: '600',
      fontFamily: 'inherit',
      padding: '2px 5px',
      borderRadius: '5px',
      cursor: 'pointer',
      flexShrink: '0',
      lineHeight: '1',
      transition: 'background 0.14s ease, color 0.14s ease',
      userSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
    });
    sortOrderBtn.addEventListener('mouseenter', () => {
      sortOrderBtn.style.background = 'rgba(255, 255, 255, 0.08)';
      sortOrderBtn.style.color = '#fafafa';
    });
    sortOrderBtn.addEventListener('mouseleave', () => {
      sortOrderBtn.style.background = 'transparent';
      sortOrderBtn.style.color = '#a1a1aa';
    });
    sortOrderBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeSortDropdownMenu();
      toggleAccountSortOrder();
    });

    const sortControlsWrap = document.createElement('div');
    Object.assign(sortControlsWrap.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '2px',
      flexShrink: '0',
    });
    sortControlsWrap.appendChild(sortCycleBtn);
    sortControlsWrap.appendChild(sortOrderBtn);

    sectionBar.appendChild(accSectionHeader);
    sectionBar.appendChild(sortControlsWrap);

    const accList = document.createElement('div');
    accList.setAttribute(UI_ATTR, 'accounts-list');
    Object.assign(accList.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '5px',
    });
    // 事件委托处理就地展开详情中的账号操作按钮
    accList.addEventListener('click', (e) => {
      const target = e.target?.closest?.('button[data-acc-action]');
      if (!target) return;
      e.stopPropagation();
      const action = target.getAttribute('data-acc-action');
      const idx = parseInt(target.getAttribute('data-acc-idx'), 10);
      if (Number.isNaN(idx)) return;
      const acc = getSortedRegisteredAccounts().find((a) => a.index === idx);

      if (action === 'refresh') {
        fetchAccountUsage(idx, acc?.prefix || '', true);
      } else if (action === 'usage') {
        window.open(getUsageUrl(idx, acc?.prefix || ''), '_blank', 'noopener,noreferrer');
      } else if (action === 'open') {
        window.open(getAppUrl(idx, acc?.prefix || ''), '_blank', 'noopener,noreferrer');
      } else if (action === 'remove') {
        removeAccountFromRegistry(idx);
      }
    });

    expanded.appendChild(headerBar);
    expanded.appendChild(switchCard);
    expanded.appendChild(viewTabsBar);
    expanded.appendChild(sectionBar);
    expanded.appendChild(accList);

    container.appendChild(pill);
    container.appendChild(expanded);
    document.body.appendChild(container);
    document.body.appendChild(tip);
    document.body.appendChild(sortMenu);

    const bindEdgeResize = (handleEl, edgeSide) => {
      handleEl.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        if (isMobileDrawerActive() || uiLayoutState.collapsed) return;
        e.preventDefault();
        e.stopPropagation();
        const pid = e.pointerId;
        const startX = e.clientX;
        const rect = panelContainer.getBoundingClientRect();
        const startW = rect.width;
        const startLeft = rect.left;
        const startRight = rect.right;
        const vp = getViewportSize();
        const margin = CONFIG.snapEdgeMarginPx;
        isResizingUI = true;
        hideTooltip();
        closeSortDropdownMenu();

        try {
          handleEl.setPointerCapture(pid);
        } catch {}

        const onMove = (ev) => {
          if (ev.pointerId !== pid) return;
          const dx = ev.clientX - startX;
          const rawW = edgeSide === 'left' ? startW - dx : startW + dx;
          let nextW = clampPanelWidth(rawW, vp.width);
          let nextLeft = startLeft;

          if (edgeSide === 'left') {
            nextLeft = startRight - nextW;
            if (nextLeft < margin) {
              nextLeft = margin;
              nextW = clampPanelWidth(startRight - margin, vp.width);
            }
          } else if (startLeft + nextW > vp.width - margin) {
            nextW = clampPanelWidth(vp.width - margin - startLeft, vp.width);
          }

          uiLayoutState.width = Math.round(nextW);
          uiLayoutState.left = Math.round(nextLeft);
          expandedBoxEl.style.width = `${uiLayoutState.width}px`;
          panelContainer.style.left = `${uiLayoutState.left}px`;
        };

        const onEnd = (ev) => {
          if (ev.pointerId !== pid) return;
          try {
            handleEl.releasePointerCapture(pid);
          } catch {}
          isResizingUI = false;
          handleEl.removeEventListener('pointermove', onMove);
          handleEl.removeEventListener('pointerup', onEnd);
          handleEl.removeEventListener('pointercancel', onEnd);
          applyUIPosition(false);
          saveUILayoutState();
        };

        handleEl.addEventListener('pointermove', onMove);
        handleEl.addEventListener('pointerup', onEnd);
        handleEl.addEventListener('pointercancel', onEnd);
      });
    };

    const createResizeHandle = (edgeSide) => {
      const handle = document.createElement('div');
      handle.setAttribute(UI_ATTR, `resize-${edgeSide}`);
      handle.title = '左右拖拽调整面板宽度';
      Object.assign(handle.style, {
        position: 'absolute',
        top: '12px',
        bottom: '12px',
        width: '7px',
        [edgeSide]: '0px',
        cursor: 'ew-resize',
        zIndex: '2',
        touchAction: 'none',
      });
      bindEdgeResize(handle, edgeSide);
      return handle;
    };

    const resizeLeft = createResizeHandle('left');
    const resizeRight = createResizeHandle('right');
    expanded.appendChild(resizeLeft);
    expanded.appendChild(resizeRight);

    panelContainer = container;
    collapsedPillEl = pill;
    expandedBoxEl = expanded;
    headerBarEl = headerBar;
    dragTitleEl = dragTitle;
    newChatBtnEl = newChatBtn;
    pinCurrentBtnEl = pinCurrentBtn;
    refreshAllBtnEl = refreshAllBtn;
    collapseBtnEl = collapseBtn;
    resizeLeftHandleEl = resizeLeft;
    resizeRightHandleEl = resizeRight;
    toggleBtn = autoRow.rowBtn;
    toggleMetaEl = autoRow.metaEl;
    toggleSwitchEl = autoRow.swEl;
    autopilotBtn = apRow.rowBtn;
    autopilotMetaEl = apRow.metaEl;
    autopilotSwitchEl = apRow.swEl;
    autoPresetBtn = presetRow.rowBtn;
    autoPresetMetaEl = presetRow.metaEl;
    autoPresetSwitchEl = presetRow.swEl;
    versionBadgeBtnEl = versionBadgeBtn;
    viewTabsBarEl = viewTabsBar;
    viewTabAccountBtnEl = viewTabAccountBtn;
    viewTabStatusBtnEl = viewTabStatusBtn;
    accountsHeaderEl = accSectionHeader;
    sortCycleBtnEl = sortCycleBtn;
    sortOrderBtnEl = sortOrderBtn;
    accountsListEl = accList;

    // 防止手机端轻点折叠胶囊后，浏览器延迟派发的穿透 click 误点到展开面板顶部按钮
    pill.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    const blockGhostClickAfterExpand = (e) => {
      if (Date.now() - lastCollapseToggleAt < 450) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };
    expanded.addEventListener('click', blockGhostClickAfterExpand, true);
    expanded.addEventListener('mouseup', blockGhostClickAfterExpand, true);

    // 绑定拖拽：折叠胶囊可拖+轻点展开+松手贴边；展开顶栏可自由拖动
    bindTouchFriendlyDrag(pill, {
      onTap: () => setCollapsed(false),
      snapOnEnd: true,
    });
    bindTouchFriendlyDrag(headerBar, {
      onTap: null,
      snapOnEnd: false,
    });

    const handleViewportChange = () => {
      closeSortDropdownMenu();
      applyUIPosition(uiLayoutState.collapsed);
    };
    addManagedListener(window, 'resize', handleViewportChange);
    if (window.visualViewport) {
      addManagedListener(window.visualViewport, 'resize', handleViewportChange);
    }
    addManagedListener(expanded, 'scroll', () => {
      if (sortMenuOpen) closeSortDropdownMenu();
    });
    addManagedListener(
      document,
      'pointerdown',
      (e) => {
        if (!sortMenuOpen) return;
        const target = e.target;
        if (sortMenuEl?.contains?.(target) || sortCycleBtnEl?.contains?.(target)) return;
        closeSortDropdownMenu();
      },
      true
    );
    addManagedListener(document, 'keydown', (e) => {
      if (sortMenuOpen && e.key === 'Escape') {
        closeSortDropdownMenu();
      }
    });

    updateViewTabsUI();
    updateSortBarUI();
    updateUsageUI(true);
    updateToggleUI();
    updateAutopilotUI();
    updateAutoPresetUI();
    window.requestAnimationFrame(() => applyUIPosition(uiLayoutState.collapsed));
  }

  // ===== Agent Bus 本地调度网关（Leader 轮询 + 跨 Tab 派单 + 额度同步 + 故障转移） =====
  let activeAgentBusTask = null;
  let lastHandledBusDispatchId = '';
  let lastAgentBusSendAt = 0;
  let agentBusPollInFlight = false;
  let agentBusLastQuotaSyncAt = 0;
  let agentBusLastQuotaFingerprint = '';

  function readAgentBusJsonValue(key, fallback) {
    try {
      const raw = readGmStorageRaw(key) || localStorage.getItem(key);
      if (!raw) return fallback;
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      return fallback;
    }
  }

  function writeAgentBusJsonValue(key, obj) {
    try {
      const str = JSON.stringify(obj);
      writeGmStorageRaw(key, str);
      try {
        localStorage.setItem(key, str);
      } catch {}
    } catch {}
  }

  function loadAgentBusConfig() {
    return normalizeAgentBusConfigCore(readAgentBusJsonValue(CONFIG.agentBusConfigStorageKey, null));
  }

  function saveAgentBusConfig(nextPartial) {
    const prev = readAgentBusJsonValue(CONFIG.agentBusConfigStorageKey, {}) || {};
    const merged = { ...prev, ...nextPartial };
    writeAgentBusJsonValue(CONFIG.agentBusConfigStorageKey, merged);
    return normalizeAgentBusConfigCore(merged);
  }

  function gmFetchGitHub(method, url, token, extraHeaders = {}, bodyObj = null) {
    return new Promise((resolve) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        resolve({ status: 0, responseText: '', responseHeaders: '', error: 'no_gm_xhr' });
        return;
      }
      const headers = {
        Accept: 'application/vnd.github+json',
        ...extraHeaders,
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      if (bodyObj !== null) {
        headers['Content-Type'] = 'application/json';
      }
      try {
        GM_xmlhttpRequest({
          method,
          url,
          headers,
          data: bodyObj !== null ? JSON.stringify(bodyObj) : undefined,
          timeout: 20000,
          nocache: true,
          onload: (res) => resolve(res),
          onerror: (err) => resolve({ status: 0, responseText: '', responseHeaders: '', error: String(err) }),
          ontimeout: () => resolve({ status: 0, responseText: '', responseHeaders: '', error: 'timeout' }),
        });
      } catch (err) {
        resolve({ status: 0, responseText: '', responseHeaders: '', error: String(err) });
      }
    });
  }

  function triggerAgentBusFailoverIfActive(reason) {
    if (!activeAgentBusTask) return;
    const cfg = loadAgentBusConfig();
    if (!cfg.enabled) return;
    const currentIdx = getAccountIndex();
    const attempt = (Number(activeAgentBusTask.failoverAttempt) || 0) + 1;
    if (attempt > 3) {
      log(`Agent Bus 任务 ${activeAgentBusTask.taskId} 已达最大故障转移次数（3），停止重试`);
      activeAgentBusTask = null;
      return;
    }
    const excluded = Array.from(new Set([...(activeAgentBusTask.failedAccounts || []), currentIdx]));
    writeAgentBusJsonValue(CONFIG.agentBusFailoverStorageKey, {
      failoverId: `fo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      signal: activeAgentBusTask.signal,
      branch: activeAgentBusTask.branch,
      sha: activeAgentBusTask.sha,
      failedAccounts: excluded,
      attempt,
      reason,
      createdAt: Date.now(),
    });
    log(`Agent Bus 任务 ${activeAgentBusTask.taskId} 触发额度故障转移（#${currentIdx} -> 待其他满血账号接力）`);
    activeAgentBusTask = null;
  }

  function handleIncomingAgentBusDispatch(envelope) {
    if (!envelope || typeof envelope !== 'object') return;
    if (envelope.targetTabId !== TAB_ID) return;
    if (!envelope.dispatchId || envelope.dispatchId === lastHandledBusDispatchId) return;
    if ((!isChatPage() && !isNewChatPage()) || isGeminiGenerating() || refreshMode === 'quota_wait') return;

    lastHandledBusDispatchId = envelope.dispatchId;
    activeAgentBusTask = {
      taskId: envelope.taskId,
      title: String(envelope.title || envelope.signal?.title || ''),
      branch: envelope.branch,
      sha: envelope.sha,
      signal: envelope.signal || { action: 'task', task_id: envelope.taskId, title: envelope.title },
      failoverAttempt: envelope.failoverAttempt || 0,
      failedAccounts: envelope.failedAccounts || [],
      receivedAt: Date.now(),
    };
    upsertCurrentTabHeartbeat(false);
    updateUsageUI(true);

    log(`Agent Bus 接单成功：任务 ${envelope.taskId}（分配至当前账号 #${getAccountIndex()}）`);
    // 唤醒空白新对话接单时自动开启自动允许与自动续跑，确保任务全程无人值守完成
    if (!enabled) setEnabled(true);
    if (!autopilotEnabled) setAutopilotEnabled(true);
    lastAgentBusSendAt = Date.now();
    sendAutopilotContinueMessage(
      envelope.promptText,
      (ok, detail) => {
        if (ok) {
          log(`Agent Bus 任务 ${envelope.taskId} 已自动发送并唤醒执行`);
        } else if (detail === 'send_not_verified') {
          // 文本已写入输入框并触发过发送，后台页可能仅因渲染节流延迟确认；严禁跨账号故障转移导致重复派单
          log(
            `Agent Bus 任务 ${envelope.taskId} 已写入输入框但后台校验暂未确认（${detail}），留在本页等待自动续跑兜底，不触发跨账号重复派单`,
          );
        } else {
          log(`Agent Bus 任务 ${envelope.taskId} 自动发送失败（${detail}），触发故障转移`);
          triggerAgentBusFailoverIfActive(`send_failed:${detail}`);
        }
      },
      { bypassAutopilotGuard: true, allowNewChatPage: true, singleSubmit: true },
    );
  }

  function dispatchSignalToBestTab(cfg, branch, sha, signal, failedAccounts = [], failoverAttempt = 0) {
    const registry = readAccountRegistry();
    const preferredIdx =
      failoverAttempt > 0 ? null : resolvePreferredAccountIndexCore(branch, signal);
    const chosen = selectBestTargetTabCore(registry, {
      preferredAccountIndex: preferredIdx,
      excludeAccountIndices: failedAccounts,
      masterAccountIndex: cfg.masterAccountIndex,
      minRem5hPct: cfg.minRem5hPct,
      minRemWeekPct: cfg.minRemWeekPct,
      now: Date.now(),
    });

    if (!chosen) {
      log(`Agent Bus 暂无符合额度与空闲条件的账号可承接 ${branch} (${signal.task_id || 'unknown'})`);
      return false;
    }

    const promptText = buildBusPromptForTaskCore(
      signal,
      chosen.accountIndex,
      `${cfg.owner}/${cfg.repo}`,
      failoverAttempt,
    );
    const envelope = {
      dispatchId: `bus_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      branch,
      sha,
      targetAccountIndex: chosen.accountIndex,
      targetTabId: chosen.tabId,
      taskId: String(signal.task_id || `bus-${Date.now()}`),
      title: String(signal.title || ''),
      promptText,
      signal,
      failedAccounts,
      failoverAttempt,
      createdAt: Date.now(),
    };
    writeAgentBusJsonValue(CONFIG.agentBusDispatchStorageKey, envelope);
    log(
      `Agent Bus 已将任务 ${envelope.taskId} 路由至账号 #${chosen.accountIndex}（5h 剩 ${chosen.rem5hPct}% / 周剩 ${chosen.remWeekPct}%）`,
    );
    if (chosen.tabId === TAB_ID) {
      handleIncomingAgentBusDispatch(envelope);
    }
    return true;
  }

  async function syncQuotaSnapshotToAgentBus(force = false) {
    const cfg = loadAgentBusConfig();
    if (!cfg.enabled || !cfg.token) return false;
    const now = Date.now();
    if (!force && now - agentBusLastQuotaSyncAt < cfg.quotaSyncIntervalMs) return false;

    const registry = readAccountRegistry();
    const snapshot = buildQuotaSnapshotPayloadCore(registry, now, cfg.masterAccountIndex);
    const fp = computeQuotaSnapshotFingerprintCore(snapshot);
    if (!force && fp === agentBusLastQuotaFingerprint) {
      agentBusLastQuotaSyncAt = now;
      return false;
    }

    const apiBase = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/quota.json`;
    const getRes = await gmFetchGitHub('GET', `${apiBase}?ref=quota-status`, cfg.token);
    let existingSha = undefined;
    if (getRes.status === 200) {
      try {
        existingSha = JSON.parse(getRes.responseText)?.sha;
      } catch {}
    }

    const contentBase64 = encodeUtf8Base64Core(`${JSON.stringify(snapshot, null, 2)}
`);
    const putBody = {
      message: `chore(quota): sync ${snapshot.accounts.length} accounts snapshot`,
      content: contentBase64,
      branch: 'quota-status',
    };
    if (existingSha) putBody.sha = existingSha;

    const putRes = await gmFetchGitHub('PUT', apiBase, cfg.token, {}, putBody);
    if (putRes.status === 200 || putRes.status === 201) {
      agentBusLastQuotaSyncAt = now;
      agentBusLastQuotaFingerprint = fp;
      log(`Agent Bus 已同步 ${snapshot.accounts.length} 个账号实时额度到 quota-status 分支`);
      return true;
    }
    log(`Agent Bus 同步额度失败（HTTP ${putRes.status}）`);
    return false;
  }

  async function runAgentBusLeaderTick() {
    if (runtimeDisposed || agentBusPollInFlight) return;
    const cfg = loadAgentBusConfig();
    if (!cfg.enabled || !cfg.token) return;

    const now = Date.now();
    const lease = readAgentBusJsonValue(CONFIG.agentBusLeaseStorageKey, null);
    if (!shouldClaimLeaderLeaseCore(lease, TAB_ID, now, 35000)) return;
    writeAgentBusJsonValue(CONFIG.agentBusLeaseStorageKey, {
      tabId: TAB_ID,
      accountIndex: getAccountIndex(),
      updatedAt: now,
    });

    agentBusPollInFlight = true;
    try {
      // 优先处理其他标签页上报的额度故障转移请求
      const failoverReq = readAgentBusJsonValue(CONFIG.agentBusFailoverStorageKey, null);
      if (failoverReq && failoverReq.failoverId && now - (Number(failoverReq.createdAt) || 0) < 120000) {
        const state = readAgentBusJsonValue(CONFIG.agentBusStateStorageKey, { etag: '', shas: {}, handledFailovers: {} });
        if (!state.handledFailovers?.[failoverReq.failoverId]) {
          const ok = dispatchSignalToBestTab(
            cfg,
            failoverReq.branch,
            failoverReq.sha,
            failoverReq.signal,
            failoverReq.failedAccounts || [],
            failoverReq.attempt || 1,
          );
          if (ok) {
            state.handledFailovers = { ...(state.handledFailovers || {}), [failoverReq.failoverId]: now };
            writeAgentBusJsonValue(CONFIG.agentBusStateStorageKey, state);
          }
        }
      }

      // 单次 matching-refs 请求配合 ETag 监听全部 cmd-* 分支（304 零配额消耗）
      const state = readAgentBusJsonValue(CONFIG.agentBusStateStorageKey, {
        etag: '',
        shas: {},
        handledFailovers: {},
        pollSchemaVersion: 0,
      });
      const refUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/git/matching-refs/heads/cmd-`;
      // 升级到 v2 轮询状态前忽略旧版可能已污染的 ETag，确保积压未派发分支立即重试
      const usableEtag = Number(state.pollSchemaVersion) >= 2 ? state.etag : '';
      const headers = usableEtag ? { 'If-None-Match': usableEtag } : {};
      const res = await gmFetchGitHub('GET', refUrl, cfg.token, headers);

      if (res.status === 200) {
        const nextEtag = extractEtagFromHeadersCore(res.responseHeaders);
        const refs = JSON.parse(res.responseText || '[]');
        const nextShas = { ...(state.shas || {}) };
        let hasPendingUndispatched = false;
        let shasChanged = false;

        for (const item of Array.isArray(refs) ? refs : []) {
          const refName = String(item?.ref || '');
          const branch = refName.replace(/^refs\/heads\//, '');
          const sha = String(item?.object?.sha || '');
          if (!branch || !sha) continue;
          if (nextShas[branch] === sha) continue;

          // 首次见到该分支时也拉取一次内容：仅当 action === 'task' 且尚未处理过时派单
          const contentUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/task.json?ref=${encodeURIComponent(branch)}`;
          const contentRes = await gmFetchGitHub('GET', contentUrl, cfg.token);
          if (contentRes.status !== 200) {
            hasPendingUndispatched = true;
            continue;
          }

          const signal = parseGitHubContentsJsonCore(contentRes.responseText);
          if (!signal || typeof signal !== 'object') {
            hasPendingUndispatched = true;
            continue;
          }

          if (signal.action === 'task') {
            const dispatched = dispatchSignalToBestTab(cfg, branch, sha, signal);
            if (dispatched) {
              nextShas[branch] = sha;
              shasChanged = true;
            } else {
              hasPendingUndispatched = true;
            }
          } else {
            nextShas[branch] = sha;
            shasChanged = true;
          }
        }

        // 若存在尚未成功派发的分支，严禁写入新 ETag，避免后续轮询持续命中 304 导致漏单
        const resolvedEtag = hasPendingUndispatched ? '' : nextEtag || usableEtag || '';
        const stateDirty =
          shasChanged ||
          resolvedEtag !== (state.etag || '') ||
          Number(state.pollSchemaVersion) !== 2;

        if (stateDirty) {
          writeAgentBusJsonValue(CONFIG.agentBusStateStorageKey, {
            ...state,
            etag: resolvedEtag,
            shas: nextShas,
            pollSchemaVersion: 2,
          });
        }
      }

      await syncQuotaSnapshotToAgentBus(false);
    } catch (err) {
      log('Agent Bus Leader 轮询异常:', err);
    } finally {
      agentBusPollInFlight = false;
    }
  }

  function promptConfigureAgentBus() {
    const cur = loadAgentBusConfig();
    const repoInput = window.prompt(
      '请输入 Agent Bus 仓库（格式：owner/repo）：',
      `${cur.owner}/${cur.repo}`,
    );
    if (repoInput === null) return;
    const parts = repoInput.trim().split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      window.alert('仓库格式无效，应为 owner/repo');
      return;
    }
    const tokenInput = window.prompt(
      '请输入 GitHub Fine-grained PAT（仅存于本地 Tampermonkey 存储，留空则保留原值）：',
      '',
    );
    if (tokenInput === null) return;
    const masterInput = window.prompt(
      '可选：排除作为 Master 主账号的编号（例如输入 4 表示 #4 不接单，留空表示不排除）：',
      cur.masterAccountIndex !== null ? String(cur.masterAccountIndex) : '',
    );
    if (masterInput === null) return;
    const masterTrim = masterInput.trim();
    const masterIdx = masterTrim !== '' && /^\d+$/.test(masterTrim) ? Number(masterTrim) : null;

    const saved = saveAgentBusConfig({
      owner: parts[0].trim(),
      repo: parts[1].trim(),
      token: tokenInput.trim() || cur.token,
      masterAccountIndex: masterIdx,
      enabled: Boolean(tokenInput.trim() || cur.token),
    });
    log(
      `Agent Bus 配置已保存：${saved.owner}/${saved.repo}，状态：${saved.enabled ? 'ON' : 'OFF'}，排除主账号：${
        saved.masterAccountIndex !== null ? `#${saved.masterAccountIndex}` : '无'
      }`,
    );
    updateUsageUI(true);
    if (saved.enabled) {
      void runAgentBusLeaderTick();
    }
  }

  function toggleAgentBusEnabled() {
    const cur = loadAgentBusConfig();
    if (!cur.token) {
      promptConfigureAgentBus();
      return;
    }
    const next = saveAgentBusConfig({ enabled: !cur.enabled });
    log(next.enabled ? '已开启 Agent Bus 自动接单与额度同步' : '已关闭 Agent Bus 自动接单');
    updateUsageUI(true);
    if (next.enabled) {
      void runAgentBusLeaderTick();
    }
  }

  function pollPendingAgentBusDispatchForCurrentTab() {
    if (runtimeDisposed || !IS_TOP) return;
    const envObj = readAgentBusJsonValue(CONFIG.agentBusDispatchStorageKey, null);
    if (!envObj || typeof envObj !== 'object') return;
    const age = Date.now() - (Number(envObj.createdAt) || 0);
    if (age > 180000) return;
    if (envObj.targetTabId === TAB_ID && envObj.dispatchId !== lastHandledBusDispatchId) {
      handleIncomingAgentBusDispatch(envObj);
    }
  }

  function showAgentBusDiagnostics() {
    const cfg = loadAgentBusConfig();
    const lease = readAgentBusJsonValue(CONFIG.agentBusLeaseStorageKey, null);
    const state = readAgentBusJsonValue(CONFIG.agentBusStateStorageKey, null);
    const lastEnv = readAgentBusJsonValue(CONFIG.agentBusDispatchStorageKey, null);
    const isLeader = Boolean(lease && lease.tabId === TAB_ID);
    const lines = [
      `状态: ${cfg.enabled ? '已开启' : '未开启'} | 仓库: ${cfg.owner}/${cfg.repo}`,
      `当前账号: #${getAccountIndex()} | TabID: ${TAB_ID} | 新对话页: ${isNewChatPage() ? '是' : '否'}`,
      `Leader 租约: ${lease?.tabId || '无'}（账号 #${lease?.accountIndex ?? '-'}，本页${isLeader ? '是' : '非'}Leader）`,
      `排除主账号: ${cfg.masterAccountIndex !== null ? `#${cfg.masterAccountIndex}` : '无'}`,
      `已记录分支数: ${state?.shas ? Object.keys(state.shas).length : 0}`,
      `最近派单: ${lastEnv ? `${lastEnv.taskId} -> 账号 #${lastEnv.targetAccountIndex} (Tab ${lastEnv.targetTabId})` : '暂无'}`,
    ];
    window.alert(lines.join('\n'));
  }

  function startAgentBusLoop() {
    if (!IS_TOP) return;
    // 每个标签页每 5 秒兜底检查一次发给自己的派单信箱（防后台 Tab 漏接 GM 事件）
    managedSetInterval(() => {
      pollPendingAgentBusDispatchForCurrentTab();
    }, 5000);
    managedSetInterval(() => {
      const cfg = loadAgentBusConfig();
      if (cfg.enabled && cfg.token) {
        void runAgentBusLeaderTick();
      }
    }, 15000);
    // 启动 3 秒后立刻做一次首轮探活与收件检查
    managedSetTimeout(() => {
      pollPendingAgentBusDispatchForCurrentTab();
      const cfg = loadAgentBusConfig();
      if (cfg.enabled && cfg.token) {
        void runAgentBusLeaderTick();
      }
    }, 3000);
  }

  function registerShortcutsAndMenu() {
    if (IS_TOP && typeof GM_registerMenuCommand === 'function') {
      const handlers = {
        configAgentBus: () => promptConfigureAgentBus(),
        toggleAgentBus: () => toggleAgentBusEnabled(),
        clearOtherAccounts: () => clearOtherAccountsFromRegistry(),
        resetUiPos: () => {
          try {
            localStorage.removeItem(CONFIG.uiPosStorageKey);
          } catch {}
          uiLayoutState = {
            top: 58,
            left: null,
            side: 'right',
            collapsed: false,
            width: CONFIG.panelDefaultWidthPx,
          };
          setCollapsed(false, true);
          applyUIPosition(true);
        },
      };

      const alreadyRegistered = Boolean(globalThis.__GEMINI_AUTO_ALLOW_MENU_REGISTERED__);
      globalThis.__GEMINI_AUTO_ALLOW_MENU_HANDLERS__ = handlers;
      if (!alreadyRegistered) {
        globalThis.__GEMINI_AUTO_ALLOW_MENU_REGISTERED__ = true;
        const bindMenu = (label, key) => {
          GM_registerMenuCommand(label, () => {
            globalThis.__GEMINI_AUTO_ALLOW_MENU_HANDLERS__?.[key]?.();
          });
        };
        bindMenu('配置 Agent Bus（仓库 / 令牌 / 主账号）', 'configAgentBus');
        bindMenu('开启 / 关闭 Agent Bus 自动接单', 'toggleAgentBus');
        bindMenu('清空列表中的其他账号记录', 'clearOtherAccounts');
        bindMenu('重置悬浮栏位置', 'resetUiPos');
      }
    }

    addManagedListener(window, 'keydown', (e) => {
      if (e.altKey && e.shiftKey && e.code === 'KeyA') {
        e.preventDefault();
        setEnabled(!enabled);
      }
    });
  }

  let rafProbePending = false;
  let rafProbeScheduledAt = 0;
  let tabBackgroundedByRaf = false;
  let lastTabActivatedAt = 0;
  let lastTabUiSyncAt = 0;

  function handleTabActivated(source = 'visibilitychange') {
    const now = Date.now();
    // 面板与跨源状态读取使用 150ms 轻量防抖，快速切页立即可见最新状态
    if (now - lastTabUiSyncAt >= 150) {
      lastTabUiSyncAt = now;
      syncUILayoutFromStorage();
      upsertCurrentTabHeartbeat(false);
      void reconcileLiveTabsWithLocks(true);
      updateUsageUI(true);
    }

    if (now - lastTabActivatedAt < 1500) return;
    lastTabActivatedAt = now;

    if (!IS_TOP || !CONFIG.enableAutoRefresh || !enabled || !isChatPage()) return;
    if (refreshMode === 'quota_wait') return;

    if (refreshMode === 'stuck_watch') {
      nextRefreshAt = now + CONFIG.stuckRefreshIntervalMs;
      refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
      log(
        `激活当前 Tab（${source}），已重置 ${Math.round(
          CONFIG.stuckRefreshIntervalMs / 60000
        )} 分钟卡住恢复刷新倒计时`
      );
      updateToggleUI();
      return;
    }

    resetNormalRefresh(`激活当前 Tab（${source}）`);
  }

  function tickRafVisibilityProbe() {
    if (typeof window.requestAnimationFrame !== 'function') return;
    const now = Date.now();
    if (rafProbePending) {
      if (now - rafProbeScheduledAt >= CONFIG.rafBackgroundThresholdMs) {
        tabBackgroundedByRaf = true;
      }
      return;
    }

    rafProbePending = true;
    rafProbeScheduledAt = now;
    window.requestAnimationFrame(() => {
      const elapsed = Date.now() - rafProbeScheduledAt;
      const wasBackgrounded =
        tabBackgroundedByRaf || elapsed >= CONFIG.rafBackgroundThresholdMs;
      rafProbePending = false;
      tabBackgroundedByRaf = false;
      if (wasBackgrounded) {
        handleTabActivated('rAF');
      }
    });
  }

  let routeChangeListenersInstalled = false;

  function resetPageRuntimeState(reason = '页面切换', nextPath = getCurrentPathname()) {
    clearAllPendingClicks(reason);
    cancelPendingAutopilot(reason);
    clearStuckWatch(reason);
    resetAutoPresetRouteState(nextPath);
    autopilotCount = 0;
    autopilotLastFp = '';
    autopilotSameFpCount = 0;
    autopilotStatus = 'idle';
    autopilotReason = '';
    manuallyResetDoneSentinelKey = '';
    autopilotSendRetryCooldownUntil = 0;
    stuckComposerTextValue = '';
    stuckComposerTextFirstSeenAt = 0;
    lastObservedModelMsgSig = '';
    lastObservedModelMsgChangedAt = 0;
    refreshMode = 'normal';
    refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
    quotaHasExactTime = false;
    quotaResetLabel = '';
    lastStuckDebugKey = '';
    pendingStuckCandidate = null;
    nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;
    if (isNewChatPage(nextPath)) {
      activeAgentBusTask = null;
    }
    lastObservedPathname = String(nextPath || '');
    persistTabState();
    upsertCurrentTabHeartbeat(false);
    updateToggleUI();
    updateAutopilotUI();
    updateAutoPresetUI();
    updateCollapsedPillUI();
    updateUsageUI(true);
    log(`已重置页面运行与显示状态（${reason}）`);
  }

  function handleRouteChange(trigger = 'route') {
    if (!IS_TOP) return false;
    const nextPath = getCurrentPathname();
    const prevPath = lastObservedPathname;
    if (nextPath !== prevPath) {
      resetPageRuntimeState(`页面切换 ${prevPath || '/'} -> ${nextPath || '/'} (${trigger})`, nextPath);
      if ((isChatPage(nextPath) && enabled) || (isNewChatPage(nextPath) && autoPresetEnabled)) {
        scheduleScan();
      }
      return true;
    }

    // 防御兜底：处于新对话或非对话页时，若仍残留已完成/异常显示状态则立即清空
    if (
      !isChatPage(nextPath) &&
      (autopilotStatus !== 'idle' ||
        refreshMode !== 'normal' ||
        pendingClicks.size > 0 ||
        pendingDialogClicks.size > 0 ||
        pendingAutopilotTimer !== null)
    ) {
      resetPageRuntimeState(
        isNewChatPage(nextPath) ? '新对话页面状态重置' : '非对话页面状态重置',
        nextPath
      );
      return true;
    }
    return false;
  }

  function installRouteChangeListeners() {
    if (!IS_TOP || routeChangeListenersInstalled) return;
    routeChangeListenersInstalled = true;
    try {
      const hist = window.history;
      const origPushState = hist && typeof hist.pushState === 'function' ? hist.pushState : null;
      const origReplaceState =
        hist && typeof hist.replaceState === 'function' ? hist.replaceState : null;
      if (origPushState) {
        hist.pushState = function (...args) {
          const ret = origPushState.apply(this, args);
          if (!runtimeDisposed) handleRouteChange('pushState');
          return ret;
        };
      }
      if (origReplaceState) {
        hist.replaceState = function (...args) {
          const ret = origReplaceState.apply(this, args);
          if (!runtimeDisposed) handleRouteChange('replaceState');
          return ret;
        };
      }
      restoreHistoryMethods = () => {
        if (origPushState) hist.pushState = origPushState;
        if (origReplaceState) hist.replaceState = origReplaceState;
      };
    } catch {}
    addManagedListener(window, 'popstate', () => handleRouteChange('popstate'));
    addManagedListener(window, 'hashchange', () => handleRouteChange('hashchange'));
  }

  function startAutoRefreshLoop() {
    if (!IS_TOP || !CONFIG.enableAutoRefresh) return;

    tabActivatedListeners.add(handleTabActivated);
    tickRafVisibilityProbe();

    let wasChatPage = isChatPage();
    nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;

    managedSetInterval(() => {
      handleRouteChange('poll');
      tickRafVisibilityProbe();
      syncCurrentTabStatusIfChanged();
      void reconcileLiveTabsWithLocks(false);
      updateUsageUI(false);
      checkAutoResetRefresh();

      if (dragTitleEl) {
        const expected = 'Gemini 助手';
        if (dragTitleEl.textContent !== expected) {
          dragTitleEl.textContent = expected;
        }
      }

      const onChatPage = isChatPage();

      if (!enabled) {
        wasChatPage = onChatPage;
        refreshMode = 'normal';
        refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
        quotaHasExactTime = false;
        quotaResetLabel = '';
        lastStuckDebugKey = '';
        pendingStuckCandidate = null;
        nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;
        updateToggleUI();
        return;
      }

      if (!onChatPage) {
        if (wasChatPage) {
          const pageKind = isNewChatPage() ? '新对话页面' : '非对话页面';
          log(`检测到已进入${pageKind}（${window.location.pathname}），自动暂停定时刷新`);
        }
        wasChatPage = false;
        refreshMode = 'normal';
        refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
        quotaHasExactTime = false;
        quotaResetLabel = '';
        lastStuckDebugKey = '';
        pendingStuckCandidate = null;
        nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;
        updateToggleUI();
        return;
      }

      if (autopilotStatus === 'done') {
        refreshMode = 'normal';
        refreshQueuedByGlobal = false;
      refreshDeferredByVerify = false;
        quotaHasExactTime = false;
        quotaResetLabel = '';
        lastStuckDebugKey = '';
        pendingStuckCandidate = null;
        nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;
        updateToggleUI();
        return;
      }

      if (!wasChatPage) {
        wasChatPage = true;
        resetNormalRefresh(`已返回对话页面（${window.location.pathname}）`);
        scheduleScan();
        return;
      }

      const remaining = nextRefreshAt - Date.now();
      if (remaining <= 0) {
        if (refreshMode === 'quota_wait' && !quotaHasExactTime) {
          nextRefreshAt = Date.now() + CONFIG.quotaPollIntervalMs;
          scanAndClick();
          updateToggleUI();
          return;
        }

        const modeLabel =
          refreshMode === 'quota_wait'
            ? `额度恢复（${quotaResetLabel}）`
            : refreshMode === 'stuck_watch'
            ? '3分钟卡住恢复'
            : '10分钟常规';
        void tryExecuteCoordinatedReload(modeLabel);
        return;
      }

      updateToggleUI();
    }, 1000);
  }

  function startUsageAndRegistryLoop() {
    if (!IS_TOP) return;
    acquireTabAliveLock();
    upsertCurrentTabHeartbeat(false);
    void reconcileLiveTabsWithLocks(true);

    addManagedListener(window, 'pagehide', handlePageClosing);
    addManagedListener(window, 'pageshow', handlePageShow);
    addManagedListener(window, 'beforeunload', handlePageClosing);
    addManagedListener(document, 'freeze', () => upsertCurrentTabFrozen());
    addManagedListener(document, 'resume', () => upsertCurrentTabHeartbeat(false));

    managedSetInterval(() => {
      upsertCurrentTabHeartbeat(false);
    }, CONFIG.accountHeartbeatIntervalMs);

    refreshUsage(false, true);
    managedSetInterval(() => {
      refreshUsage(false, true);
    }, CONFIG.usageRefreshIntervalMs);
  }

  let lastSyncedGmRegistrySavedAt = 0;

  function syncCrossOriginStateFromGm(forceRender = false) {
    try {
      const gmRaw = readGmStorageRaw(CONFIG.multiAccountStorageKey);
      const gmSavedAt = extractRegistrySavedAtFast(gmRaw);
      if (forceRender) {
        crossTabSyncCoalescer.notify({
          source: 'poll',
          savedAt: gmSavedAt,
          force: true,
        });
        return;
      }
      if (gmSavedAt > lastSyncedGmRegistrySavedAt) {
        crossTabSyncCoalescer.notify({
          source: 'poll',
          savedAt: gmSavedAt,
          force: false,
        });
      }
    } catch {}
  }

  function registerGmValueChangeListeners() {
    if (typeof GM_addValueChangeListener !== 'function') return false;
    const watchedKeys = [
      CONFIG.multiAccountStorageKey,
      CONFIG.nonChatTabsStorageKey,
      CONFIG.pinnedSessionsStorageKey,
      CONFIG.sortModeStorageKey,
      CONFIG.sortOrderStorageKey,
      CONFIG.panelViewModeStorageKey,
      CONFIG.statusFilterStorageKey,
      CONFIG.uiPosStorageKey,
      CONFIG.agentBusDispatchStorageKey,
    ];
    let registeredAny = false;
    for (const key of watchedKeys) {
      if (!key) continue;
      try {
        const listenerId = GM_addValueChangeListener(key, (name, _oldValue, newValue, remote) => {
          if (runtimeDisposed || remote !== true) return;
          if (name === CONFIG.multiAccountStorageKey) {
            const rawStr = typeof newValue === 'string' ? newValue : '';
            const nextSavedAt = extractRegistrySavedAtFast(rawStr);
            crossTabSyncCoalescer.notify({
              source: 'gm',
              savedAt: nextSavedAt,
              force: nextSavedAt === 0,
            });
          } else if (name === CONFIG.sortModeStorageKey || name === CONFIG.sortOrderStorageKey) {
            accountSortMode = loadAccountSortMode();
            accountSortOrder = loadAccountSortOrder(accountSortMode);
            updateSortBarUI();
            if (sortMenuOpen) renderSortDropdownMenu();
            crossTabSyncCoalescer.notify({ source: 'gm', force: true });
          } else if (name === CONFIG.panelViewModeStorageKey) {
            panelViewMode = loadPanelViewMode();
            updateViewTabsUI();
            crossTabSyncCoalescer.notify({ source: 'gm', force: true });
          } else if (name === CONFIG.statusFilterStorageKey) {
            activeStatusFilter = loadStatusFilter();
            crossTabSyncCoalescer.notify({ source: 'gm', force: true });
          } else if (name === CONFIG.uiPosStorageKey) {
            syncUILayoutFromStorage();
          } else if (name === CONFIG.agentBusDispatchStorageKey) {
            try {
              const envObj = typeof newValue === 'string' ? JSON.parse(newValue) : newValue;
              handleIncomingAgentBusDispatch(envObj);
            } catch {}
          } else {
            crossTabSyncCoalescer.notify({ source: 'gm', force: true });
          }
        });
        if (typeof listenerId === 'number' || typeof listenerId === 'string') {
          gmValueChangeListenerIds.push(listenerId);
        }
        registeredAny = true;
      } catch {}
    }
    return registeredAny;
  }

  function init() {
    // 防御：若页面上存在旧版残留实例，先执行卸载再接管
    if (
      globalThis.__GEMINI_AUTO_ALLOW_ACTIVE_RUNTIME__ &&
      globalThis.__GEMINI_AUTO_ALLOW_ACTIVE_RUNTIME__.instanceId !== RUNTIME_INSTANCE_ID
    ) {
      try {
        globalThis.__GEMINI_AUTO_ALLOW_ACTIVE_RUNTIME__.dispose('被新实例接管');
      } catch {}
    }
    globalThis.__GEMINI_AUTO_ALLOW_ACTIVE_RUNTIME__ = {
      instanceId: RUNTIME_INSTANCE_ID,
      version: SCRIPT_VERSION,
      dispose: disposeCurrentRuntime,
    };

    const hasGmPushListener = registerGmValueChangeListeners();

    if (IS_GOOGLE_SORRY) {
      initGoogleSorryAutoRecovery();
      hydrateUsageStateFromRegistry();
      try {
        mountToggleUI();
      } catch (err) {
        console.error('[Gemini Auto Allow] /sorry 页挂载统一悬浮 UI 异常:', err);
      }
      try {
        registerShortcutsAndMenu();
      } catch {}
      upsertCurrentTabHeartbeat(false);
      refreshGoogleVerifyBannerUI();
      updateUsageUI(true);
      updateCollapsedPillUI();

      addManagedListener(window, 'pagehide', handlePageClosing);
      addManagedListener(window, 'beforeunload', handlePageClosing);
      addManagedListener(window, 'focus', () => syncCrossOriginStateFromGm(true));
      addManagedListener(document, 'visibilitychange', () => {
        if (!getRealTabHidden()) syncCrossOriginStateFromGm(true);
      });
      managedSetInterval(() => {
        upsertCurrentTabHeartbeat(false);
      }, 5000);
      managedSetInterval(() => {
        if (!getRealTabHidden()) {
          syncCrossOriginStateFromGm(false);
        }
      }, hasGmPushListener ? 12000 : 2500);
      return;
    }

    hydrateUsageStateFromRegistry();
    installRouteChangeListeners();
    const rootNode = document.body || document.documentElement;
    observeRoot(rootNode);
    discoverShadowRootsInSubtree(rootNode);
    try {
      mountToggleUI();
    } catch (err) {
      console.error('[Gemini Auto Allow] 挂载悬浮 UI 异常:', err);
    }
    try {
      registerShortcutsAndMenu();
    } catch (err) {
      console.error('[Gemini Auto Allow] 注册菜单/快捷键异常:', err);
    }
    startAutoRefreshLoop();
    startUsageAndRegistryLoop();
    startAgentBusLoop();
    announceCurrentVersion();

    // 跨源状态同步：优先由 GM_addValueChangeListener 事件驱动推送，兜底轮询在可用时降频至 12000ms
    addManagedListener(window, 'focus', () => syncCrossOriginStateFromGm(true));
    addManagedListener(document, 'visibilitychange', () => {
      if (!getRealTabHidden()) syncCrossOriginStateFromGm(true);
    });
    managedSetInterval(() => {
      if (!getRealTabHidden()) syncCrossOriginStateFromGm(false);
    }, hasGmPushListener ? 12000 : 3000);

    scheduleScan();
    managedSetInterval(() => {
      if (enabled || (autoPresetEnabled && isNewChatPage())) scanAndClick();
    }, CONFIG.fallbackIntervalMs);

    log(
      `已启动 v${SCRIPT_VERSION}（账号: #${getAccountIndex()}，TabID: ${TAB_ID}，状态: ${
        enabled ? 'ON' : 'OFF'
      }，常规刷新: ${CONFIG.normalRefreshIntervalMs / 60000}m，全局跨 Tab 限流: 每 ${
        CONFIG.globalRefreshCooldownMs / 60000
      }m 最多 1 个，Autopilot 续跑: ${
        autopilotEnabled ? `ON (${autopilotCount}/${CONFIG.autopilotMaxContinues})` : 'OFF'
      }）`
    );
  }

  if (typeof globalThis.__GEMINI_AUTO_ALLOW_TEST_HOOK__ === 'function') {
    globalThis.__GEMINI_AUTO_ALLOW_TEST_HOOK__({
      CONFIG,
      readAccountRegistry,
      writeAccountRegistry,
      pruneAccountRegistry,
      reconcileLiveTabsWithLocks,
      upsertCurrentTabHeartbeat,
      upsertCurrentTabFrozen,
      handlePageClosing,
      handlePageShow,
      sanitizeGeminiUrl,
      dismissAccountTab,
      normalizePinnedSessionUrl,
      loadPinnedSessions,
      savePinnedSessions,
      isSessionPinned,
      togglePinSession,
      unpinSession,
      buildPinnedEntries,
      getActiveTabsForAccount,
      summarizeAllTabs,
      classifyTabRecord,
      STATUS_VIEW_CATEGORIES,
      PANEL_VIEW_MODES,
      SORT_MODES,
      getStatusViewCategoryKey,
      groupTabsByStatusCategory,
      loadPanelViewMode,
      savePanelViewMode,
      setPanelViewMode,
      loadStatusFilter,
      saveStatusFilter,
      setStatusFilter,
      setAccountSortMode,
      setAccountSortOrder,
      toggleAccountSortOrder,
      openSortDropdownMenu,
      closeSortDropdownMenu,
      toggleSortDropdownMenu,
      mountToggleUI,
      updateUsageUI,
      getPanelViewState: () => ({
        panelViewMode,
        activeStatusFilter,
        accountSortMode,
        accountSortOrder,
        sortMenuOpen,
        collapsedStatusCategories: Array.from(collapsedStatusCategories),
      }),
      getSortedRegisteredAccounts,
      countRunningSessionsForAccount,
      computeSmartAccountScore,
      sortAccountsByMode,
      removeAccountFromRegistry,
      clearOtherAccountsFromRegistry,
      hasOtherNonClosedTabs,
      purgeRetainedClosedTabs,
      isNewChatPage,
      isChatPage,
      handleRouteChange,
      resetPageRuntimeState,
      hydrateUsageStateFromRegistry,
      buildCurrentTabSnapshot,
      getCleanTabTitle,
      observeRoot,
      scanAndClick,
      scanAutopilotSentinel,
      findLatestModelResponse,
      parseLastLineSentinel,
      resetAutopilotState,
      findBreakReminderDialog,
      ensureAutoPresetOnNewChat,
      findTaskModeToggleTarget,
      findModelPickerButton,
      findNeonOptionInMenu,
      setAutoPresetEnabled,
      resetAutoPresetRouteState,
      SCRIPT_VERSION,
      compareSemver,
      announceCurrentVersion,
      handleIncomingVersionAnnouncement,
      isTabSafeForVersionReload,
      attemptVersionSyncReload,
      getVersionSyncState: () => ({
        pendingVersionSyncTarget,
        hasTimer: versionSyncTimer !== null,
        sessionGuard: getVersionSyncSessionGuard(),
      }),
      disposeCurrentRuntime,
      isRuntimeDisposed: () => runtimeDisposed,
      getUsageState: () => ({ ...usageState }),
      getRuntimeState: () => ({
        enabled,
        autopilotEnabled,
        autopilotStatus,
        autopilotReason,
        autopilotCount,
        refreshMode,
        lastObservedPathname,
        clickCount,
        dismissedDialogCount,
        pendingClicksCount: pendingClicks.size,
        pendingDialogClicksCount: pendingDialogClicks.size,
        autoPresetEnabled,
        autoPresetTaskDone: autoPresetRouteState.taskDone,
        autoPresetModelDone: autoPresetRouteState.modelDone,
        autoPresetMenuOpenInFlight: autoPresetRouteState.menuOpenInFlight,
        runtimeDisposed,
      }),
      setRuntimeStateForTest: (patch = {}) => {
        if (typeof patch.enabled === 'boolean') enabled = patch.enabled;
        if (typeof patch.autopilotEnabled === 'boolean') autopilotEnabled = patch.autopilotEnabled;
        if (typeof patch.autopilotStatus === 'string') autopilotStatus = patch.autopilotStatus;
        if (typeof patch.autopilotReason === 'string') autopilotReason = patch.autopilotReason;
        if (typeof patch.autopilotCount === 'number') autopilotCount = patch.autopilotCount;
        if (typeof patch.refreshMode === 'string') refreshMode = patch.refreshMode;
        if (typeof patch.lastObservedPathname === 'string') {
          lastObservedPathname = patch.lastObservedPathname;
        }
        persistTabState();
      },
      getTabId: () => TAB_ID,
      setTabId: (id) => {
        TAB_ID = id;
      },
    });
    return;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
}
