// ==UserScript==
// @name         Gemini Auto Allow Clicker
// @namespace    https://gemini.google.com/
// @version      2.19.0
// @description  自动点击 gemini.google.com 中出现且可点击的 "Allow" / "允许" 按钮（3~5 秒随机延迟），独立解耦点击器与 3 分钟卡住刷新看门狗，支持 Google /sorry 验证页退避自动跳回、跨 Tab 全局刷新限流、Autopilot 二态自动续跑（含发送校验重试与滞留自动补发）、多账号多 Tab 实时状态汇总与点击直切、Web Locks 精确存活检测与失联标签页留存重连（兼容 Edge 工作区跨机刷新）、以及 4 模式账号排序（5档 EDF 智能防浪费/账号/5h/周额，5h 基准 120 分钟）
// @match        https://gemini.google.com/*
// @match        https://www.google.com/sorry/*
// @match        https://google.com/sorry/*
// @grant        GM_registerMenuCommand
// @grant        window.focus
// @run-at       document-start
// @homepageURL  https://github.com/pengjiaxusz/gemini-auto-allow-clicker
// @supportURL   https://github.com/pengjiaxusz/gemini-auto-allow-clicker/issues
// @updateURL    https://raw.githubusercontent.com/pengjiaxusz/gemini-auto-allow-clicker/main/gemini-auto-allow-clicker.user.js
// @downloadURL  https://raw.githubusercontent.com/pengjiaxusz/gemini-auto-allow-clicker/main/gemini-auto-allow-clicker.user.js
// ==/UserScript==

(() => {
  'use strict';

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

  function initGoogleSorryAutoRecovery() {
    if (window.self !== window.top) return;
    const continueUrl = extractGeminiContinueUrl();
    if (!continueUrl) return;

    // 1. 持有 Web Lock，防止 Chromium / Edge 对后台 /sorry 标签页执行 Page Freezing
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
    let targetAt = Date.now() + totalWaitMs;
    let paused = false;
    let navigating = false;
    let tickTimerId = null;
    let retryTimerId = null;
    let statusEl = null;

    const formatSec = (ms) => {
      const s = Math.max(0, Math.ceil(ms / 1000));
      const m = Math.floor(s / 60);
      const rem = s % 60;
      return `${m}:${String(rem).padStart(2, '0')}`;
    };

    const triggerJump = (reason = '倒计时结束') => {
      if (navigating) return;
      navigating = true;
      if (tickTimerId !== null) {
        window.clearInterval(tickTimerId);
        tickTimerId = null;
      }
      if (statusEl) {
        statusEl.textContent = '正在跳回 Gemini 对话页...';
      }
      console.log(`[Gemini Auto Allow] /sorry 页触发跳回（${reason}）: ${continueUrl}`);
      window.location.replace(continueUrl);

      // 兜底：若后台网络极端超时导致 25s 后仍停留在本页，再尝试一次跳转
      retryTimerId = window.setTimeout(() => {
        navigating = false;
        if (paused) return;
        console.warn('[Gemini Auto Allow] /sorry 页首次跳回超时未完成，执行兜底重试');
        window.location.assign(continueUrl);
      }, NAV_RETRY_TIMEOUT_MS);
    };

    const tick = () => {
      if (navigating) return;
      if (paused) {
        if (statusEl) {
          statusEl.textContent = '已暂停自动跳回（可手动完成验证或点击立即跳回）';
        }
        return;
      }
      const rem = targetAt - Date.now();
      if (rem <= 0) {
        triggerJump('退避倒计时结束');
        return;
      }
      if (statusEl) {
        statusEl.textContent = `将于 ${formatSec(rem)} 后自动跳回 Gemini`;
      }
    };

    // 2. 与 UI 解耦，在 document-start 阶段立刻启动倒计时
    tick();
    tickTimerId = window.setInterval(tick, 1000);

    const mountOverlay = () => {
      if (!document.body || document.getElementById('__gemini_sorry_recovery_box__')) return;
      const box = document.createElement('div');
      box.id = '__gemini_sorry_recovery_box__';
      Object.assign(box.style, {
        position: 'fixed',
        top: '16px',
        right: '16px',
        zIndex: '2147483647',
        width: '280px',
        padding: '12px 14px',
        borderRadius: '12px',
        background: 'rgba(15, 23, 42, 0.94)',
        color: '#f8fafc',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '12px',
        lineHeight: '1.45',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.4)',
        border: '1px solid rgba(56, 189, 248, 0.45)',
      });

      const title = document.createElement('div');
      title.textContent = `Gemini 验证页自动恢复（第 ${attempts} 次）`;
      Object.assign(title.style, { fontWeight: '700', fontSize: '13px', marginBottom: '6px' });

      statusEl = document.createElement('div');
      statusEl.style.color = '#bae6fd';
      statusEl.style.marginBottom = '6px';

      let shortPath = continueUrl;
      try {
        const u = new URL(continueUrl);
        shortPath = u.pathname + u.search;
      } catch {}
      const targetInfo = document.createElement('div');
      targetInfo.textContent = `目标：${shortPath}`;
      Object.assign(targetInfo.style, {
        fontSize: '11px',
        color: '#94a3b8',
        marginBottom: '10px',
        wordBreak: 'break-all',
      });

      const btnRow = document.createElement('div');
      Object.assign(btnRow.style, { display: 'flex', gap: '8px' });

      const jumpNowBtn = document.createElement('button');
      jumpNowBtn.type = 'button';
      jumpNowBtn.textContent = '立即跳回';
      Object.assign(jumpNowBtn.style, {
        flex: '1',
        padding: '6px 8px',
        borderRadius: '8px',
        border: 'none',
        background: '#2563eb',
        color: '#fff',
        fontWeight: '600',
        fontSize: '12px',
        cursor: 'pointer',
      });
      jumpNowBtn.addEventListener('click', () => {
        if (retryTimerId !== null) window.clearTimeout(retryTimerId);
        navigating = false;
        triggerJump('手动点击立即跳回');
      });

      const pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.textContent = '暂停';
      Object.assign(pauseBtn.style, {
        flex: '1',
        padding: '6px 8px',
        borderRadius: '8px',
        border: 'none',
        background: '#475569',
        color: '#fff',
        fontWeight: '600',
        fontSize: '12px',
        cursor: 'pointer',
      });
      pauseBtn.addEventListener('click', () => {
        paused = !paused;
        if (paused) {
          if (retryTimerId !== null) {
            window.clearTimeout(retryTimerId);
            retryTimerId = null;
          }
          navigating = false;
        } else {
          targetAt = Date.now() + 60 * 1000;
          if (tickTimerId === null) {
            tickTimerId = window.setInterval(tick, 1000);
          }
        }
        pauseBtn.textContent = paused ? '恢复倒计时' : '暂停';
        pauseBtn.style.background = paused ? '#0f766e' : '#475569';
        tick();
      });

      btnRow.appendChild(jumpNowBtn);
      btnRow.appendChild(pauseBtn);
      box.appendChild(title);
      box.appendChild(statusEl);
      box.appendChild(targetInfo);
      box.appendChild(btnRow);
      document.body.appendChild(box);

      tick();
    };

    console.log(
      `[Gemini Auto Allow] 检测到 Google /sorry 验证页（第 ${attempts} 次），将在 ${Math.round(
        totalWaitMs / 1000
      )}s 后自动跳回: ${continueUrl}`
    );

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mountOverlay, { once: true });
    } else {
      mountOverlay();
    }
  }

  if (isGoogleSorryPage()) {
    initGoogleSorryAutoRecovery();
    return;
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

  // 1. 最早时机伪装页面可见性，防止页面切到后台或最小化时 Gemini 前端主动暂停流式输出/轮询
  function spoofPageVisibility() {
    try {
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
        handleRealVisibilityChange();
        e.stopImmediatePropagation();
      };
      document.addEventListener('visibilitychange', blockVisibilityEvent, true);
      document.addEventListener('webkitvisibilitychange', blockVisibilityEvent, true);
      window.addEventListener('visibilitychange', blockVisibilityEvent, true);
    } catch (err) {
      console.warn('[Gemini Auto Allow] 可见性伪装注入异常:', err);
    }
  }

  spoofPageVisibility();

  const CONFIG = {
    targetLabels: new Set(['allow', '允许']),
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
    conversationPathPattern: /^(?:\/u\/\d+)?\/(?:app|gem)\/[^/?#]+/i,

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
    tabFocusStorageKey: '__GEMINI_AUTO_ALLOW_FOCUS_TAB_V1__',
    tabIdSessionKey: '__GEMINI_AUTO_ALLOW_TAB_ID_V1__',
    tabCreatedAtSessionKey: '__GEMINI_AUTO_ALLOW_TAB_CREATED_AT_V1__',
    tabAliveLockPrefix: '__gemini_auto_allow_tab_alive__:',
    accountHeartbeatIntervalMs: 15 * 1000, // Tab 心跳间隔（15 秒，有 Web Locks 精确兜底无需高频轮询）
    closedTabGraceMs: 3500, // 关页/刷新宽限 3.5 秒（同 Tab 刷新复用 TAB_ID 不闪烁，真正关页 3.5s 内即清除）
    offlineTabRetentionMs: 24 * 60 * 60 * 1000, // 失联对话标签页最长保留 24 小时（兼容 Edge 工作区跨机同步卸载）
    lockReconcileIntervalMs: 5 * 1000, // 前台 Tab 每 5 秒执行一次 0.1ms 级 Web Locks 存活对账
    tabHeartbeatStaleMs: 3 * 60 * 1000, // 仅用于未升级旧版 Tab 的心跳兜底超时（3 分钟）
    accountStaleTtlMs: 12 * 60 * 60 * 1000, // 未触发 pagehide 的账号记录最长保留 12 小时
    proxyRefreshStaleMs: 2 * 60 * 1000 + 20 * 1000, // 后台账号超过 2m20s 未更新时由前台 Tab 代刷
    proxyRefreshStaggerMs: 450, // 代刷多个账号时的错峰间隔

    // ===== Autopilot 二态哨兵自动续跑看门狗 =====
    autopilotContinueText: '继续', // 正常 AUTOPILOT_CONTINUE 续跑文案
    autopilotHumanContinueText:
      '继续，严禁停下等待人工介入或输出 HUMAN 哨兵，请严格遵循 autopilot 技能自主决策并推进直至全部合入默认分支后输出 AUTOPILOT_DONE',
    autopilotMissingSentinelText:
      '继续，请严格遵循 autopilot 技能推进剩余合并与修复，每回合末行必须独占输出 AUTOPILOT_CONTINUE:<step_fingerprint> 或全部完工后输出 AUTOPILOT_DONE，不要停下问人',
    autopilotMaxContinues: 50, // 单 Tab 最大连续自动续跑次数上限（支持长波次托管）
    autopilotSentinelStableMs: 2500, // 最新回复文本至少稳定 2.5 秒且无生成中按钮才触发
    autopilotSendDelayMinMs: 8000, // AUTOPILOT_CONTINUE 续跑前随机等待下限（8 秒）
    autopilotSendDelayMaxMs: 15000, // AUTOPILOT_CONTINUE 续跑前随机等待上限（15 秒）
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
    sortModeStorageKey: '__GEMINI_AUTO_ALLOW_SORT_MODE_V1__',
    weeklyCycleMs: 7 * 24 * 60 * 60 * 1000, // 周重置完整周期（7 天）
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
    clickDelayMinMs: 3000, // 检测到允许按钮后随机延迟点击下限（3 秒）
    clickDelayMaxMs: 5000, // 检测到允许按钮后随机延迟点击上限（5 秒）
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
    '[data-message-author-role="model"]',
    'message-content',
    '.message-content',
  ].join(', ');

  const CONVERSATION_TURN_SELECTOR = [
    'user-query',
    'model-response',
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

  function isChatPage() {
    return CONFIG.chatPathPattern.test(getCurrentPathname());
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

  // Autopilot 二态续跑状态（按 Tab 独立持久化于 window.name；旧版 blocked_human/stalled/draft_paused 自动迁移恢复）
  let autopilotEnabled = initialTabState.autopilotEnabled;
  let autopilotCount = initialTabState.autopilotCount;
  let autopilotLastFp = initialTabState.autopilotLastFp;
  let autopilotSameFpCount = initialTabState.autopilotSameFpCount;
  let autopilotStatus =
    initialTabState.autopilotStatus === 'done' ? 'done' : 'idle';
  let autopilotReason = initialTabState.autopilotReason;
  const handledSentinelKeySet = new Set(initialTabState.handledSentinelKeys);

  let pendingAutopilotTimer = null;
  let pendingAutopilotKey = '';
  let autopilotSendInFlight = false;
  let autopilotSendRetryCooldownUntil = 0;
  let stuckComposerTextValue = '';
  let stuckComposerTextFirstSeenAt = 0;
  let lastObservedModelMsgSig = '';
  let lastObservedModelMsgChangedAt = 0;

  let clickCount = 0;
  let scanTimer = null;

  // UI 引用
  let panelContainer = null;
  let mobileBackdropEl = null;
  let collapsedPillEl = null;
  let expandedBoxEl = null;
  let headerBarEl = null;
  let dragTitleEl = null;
  let newChatBtnEl = null;
  let collapseBtnEl = null;
  let resizeLeftHandleEl = null;
  let resizeRightHandleEl = null;
  let currentFiveHourBtn = null;
  let currentWeeklyBtn = null;
  let toggleBtn = null;
  let autopilotBtn = null;
  let accountsHeaderEl = null;
  let sortBarEl = null;
  let accountsListEl = null;
  let detailDrawerEl = null;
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
    weeklyUsedPct: null,
    weeklyRemaining: null,
    weeklyResetUtc: null,
    updatedAt: null,
    source: '',
    lastAutoResetTriggerUtc: '',
  };

  // 正在被当前 Tab 拉取中的账号集合（含代刷后台账号）
  const loadingAccounts = new Set();
  let lastAccountRenderSignature = '';

  const SORT_MODES = [
    { key: 'smart', label: '智能', title: '防浪费智能排序：优先快刷新且有余量的 5h 窗口，≤5m 视作满额略优先，周额非极端低不降权' },
    { key: 'index', label: '账号', title: '按账号编号 #0, #1, #2... 升序排列' },
    { key: 'five_hour', label: '5h', title: '按 5 小时剩余额度从高到低排列' },
    { key: 'weekly', label: '周额', title: '按周剩余额度从高到低排列' },
  ];

  function loadAccountSortMode() {
    try {
      const saved = localStorage.getItem(CONFIG.sortModeStorageKey);
      if (SORT_MODES.some((m) => m.key === saved)) return saved;
    } catch {}
    return 'smart';
  }

  function saveAccountSortMode(mode) {
    try {
      localStorage.setItem(CONFIG.sortModeStorageKey, mode);
    } catch {}
  }

  let accountSortMode = loadAccountSortMode();

  const clickedAt = new WeakMap();
  const pendingClicks = new Map(); // btn -> { timerId, delayMs, label }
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
    });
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

  function readAccountRegistry() {
    try {
      const raw = localStorage.getItem(CONFIG.multiAccountStorageKey);
      if (!raw) return { accounts: {} };
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.accounts !== 'object') {
        return { accounts: {} };
      }
      return parsed;
    } catch {
      return { accounts: {} };
    }
  }

  function writeAccountRegistry(reg) {
    try {
      localStorage.setItem(CONFIG.multiAccountStorageKey, JSON.stringify(reg));
    } catch {}
  }

  function hasTrackableConversationPath(tab) {
    return Boolean(
      tab &&
        tab.isChat !== false &&
        typeof tab.path === 'string' &&
        CONFIG.conversationPathPattern.test(tab.path)
    );
  }

  function shouldRetainAsOffline(tab) {
    if (!hasTrackableConversationPath(tab)) return false;
    if (tab.autopilotStatus === 'done') return false;
    if (tab.enabled === false) return false;
    return true;
  }

  function markTabOffline(tab, now = Date.now()) {
    if (!tab || typeof tab !== 'object') return false;
    if (tab.offline) return false;
    tab.offline = true;
    tab.offlineAt = now;
    tab.offlineReason =
      typeof tab.closedAt === 'number'
        ? '标签页已卸载或关闭'
        : '后台标签页已休眠或被 Edge 工作区同步卸载';
    delete tab.closedAt;
    return true;
  }

  function isOfflineTabExpired(tab, now = Date.now()) {
    const since = Number(tab?.offlineAt) || Number(tab?.lastHeartbeatAt) || 0;
    return since > 0 && now - since > CONFIG.offlineTabRetentionMs;
  }

  function openOfflineTabUrl(tab, acc) {
    if (!IS_TOP || !tab) return;
    const rawPath = typeof tab.path === 'string' ? tab.path.trim() : '';
    const targetUrl = rawPath.startsWith('/')
      ? `https://gemini.google.com${rawPath}`
      : getAppUrl(acc?.index ?? getAccountIndex(), acc?.prefix || '');
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }

  function dismissOfflineTab(accountIndex, targetTabId) {
    if (!IS_TOP || !targetTabId) return;
    const key = String(accountIndex);
    const curKey = String(getAccountIndex());
    const reg = readAccountRegistry();
    const acc = reg.accounts?.[key];
    if (!acc || !acc.tabs || !acc.tabs[targetTabId]) return;

    delete acc.tabs[targetTabId];
    missingLockFirstSeenAt.delete(targetTabId);

    if (key !== curKey && Object.keys(acc.tabs).length === 0) {
      delete reg.accounts[key];
      if (selectedDetailAccountIdx === accountIndex) {
        selectedDetailAccountIdx = null;
      }
    }

    writeAccountRegistry(reg);
    updateUsageUI(true);
    log(`已手动清除账号 #${accountIndex} 的失联标签页记录 (${targetTabId})`);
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

  function clearAllOfflineTabs() {
    if (!IS_TOP) return;
    const curKey = String(getAccountIndex());
    const reg = readAccountRegistry();
    let removed = 0;

    for (const key of Object.keys(reg.accounts || {})) {
      const acc = reg.accounts[key];
      if (!acc?.tabs || typeof acc.tabs !== 'object') continue;
      for (const tid of Object.keys(acc.tabs)) {
        if (acc.tabs[tid]?.offline) {
          delete acc.tabs[tid];
          missingLockFirstSeenAt.delete(tid);
          removed += 1;
        }
      }
      if (key !== curKey && Object.keys(acc.tabs).length === 0) {
        delete reg.accounts[key];
        if (String(selectedDetailAccountIdx) === key) {
          selectedDetailAccountIdx = null;
        }
      }
    }

    if (removed > 0) {
      writeAccountRegistry(reg);
      updateUsageUI(true);
    }
    log(`已清理 ${removed} 条已失联标签页记录`);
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
      let hadClosedTabs = false;

      for (const tid of Object.keys(tabs)) {
        const t = tabs[tid];
        if (!t || typeof t !== 'object') {
          delete tabs[tid];
          changed = true;
          continue;
        }
        if (t.offline) {
          if (isOfflineTabExpired(t, now)) {
            delete tabs[tid];
            hadClosedTabs = true;
            changed = true;
          }
          continue;
        }
        const closedExpired =
          typeof t.closedAt === 'number' && now - t.closedAt > CONFIG.closedTabGraceMs;
        const heartbeatExpired =
          tid !== TAB_ID &&
          typeof t.lastHeartbeatAt === 'number' &&
          now - t.lastHeartbeatAt > CONFIG.tabHeartbeatStaleMs;
        if (closedExpired || heartbeatExpired) {
          if (shouldRetainAsOffline(t)) {
            markTabOffline(t, now);
            changed = true;
          } else {
            delete tabs[tid];
            hadClosedTabs = true;
            changed = true;
          }
          continue;
        }
      }

      // 若同一对话路径已有活跃标签页，自动清理同路径的旧失联记录
      const activePaths = new Set();
      for (const t of Object.values(tabs)) {
        if (t && !t.offline && hasTrackableConversationPath(t)) {
          activePaths.add(t.path);
        }
      }
      if (activePaths.size > 0) {
        for (const tid of Object.keys(tabs)) {
          const t = tabs[tid];
          if (t && t.offline && activePaths.has(t.path)) {
            delete tabs[tid];
            changed = true;
          }
        }
      }

      const remainingTabIds = Object.keys(tabs);
      const hasOfflineTabs = remainingTabIds.some((tid) => Boolean(tabs[tid]?.offline));
      const lastSeen = Number(acc.lastSeenAt) || Number(acc.updatedAt) || 0;

      // 当前 Tab 所属账号与含失联记录的账号不提前清理；其余账号无存活 Tab 时按原逻辑清理
      if (key !== curKey && !hasOfflineTabs) {
        const expired = lastSeen > 0 && now - lastSeen > CONFIG.accountStaleTtlMs;
        const allClosed = remainingTabIds.length === 0 && (hadClosedTabs || expired);
        if (allClosed || expired) {
          delete accounts[key];
          changed = true;
        }
      }
    }

    return changed;
  }

  function getCleanTabTitle() {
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
    const appMatch = path.match(/\/(?:app|gem)\/([^/?#]+)/i);
    if (appMatch) return `对话 ${appMatch[1].slice(0, 6)}`;
    return isChatPage() ? '新对话' : path || '页面';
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
      isChat: isChatPage(),
      enabled: Boolean(enabled),
      autopilotEnabled: Boolean(autopilotEnabled),
      autopilotStatus: String(autopilotStatus || 'idle'),
      autopilotCount: Number(autopilotCount) || 0,
      refreshMode: String(refreshMode || 'normal'),
      generating: Boolean(generating),
      pendingAllow: Boolean(pendingAllow),
      quotaResetLabel: String(quotaResetLabel || ''),
      hasWebLock: Boolean(tabAliveLockAcquired),
    };
  }

  function getTabSnapshotSig(snap) {
    return [
      snap.title,
      snap.isChat ? 1 : 0,
      snap.enabled ? 1 : 0,
      snap.autopilotEnabled ? 1 : 0,
      snap.autopilotStatus,
      snap.autopilotCount,
      snap.refreshMode,
      snap.generating ? 1 : 0,
      snap.pendingAllow ? 1 : 0,
      snap.quotaResetLabel,
    ].join('|');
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
    if (tab.offline) {
      const mins = tab.offlineAt
        ? Math.max(0, Math.floor((Date.now() - tab.offlineAt) / 60000))
        : 0;
      const durText =
        mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60}m` : mins > 0 ? `${mins}m` : '刚刚';
      return {
        group: 'offline',
        icon: '⚡',
        shortLabel: '失联',
        label: mins > 0 ? `已失联 (${durText}前)` : '已失联（可能被工作区同步卸载）',
        color: '#fda4af',
        bg: 'rgba(225, 29, 72, 0.38)',
      };
    }
    if (tab.autopilotStatus === 'done') {
      return {
        group: 'done',
        icon: '✓',
        shortLabel: '已完成',
        label: '已完成（已停刷）',
        color: '#86efac',
        bg: 'rgba(21, 128, 61, 0.36)',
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
      if (t.offline) {
        if (isOfflineTabExpired(t, now)) continue;
      } else {
        if (typeof t.closedAt === 'number' && now - t.closedAt > CONFIG.closedTabGraceMs) continue;
        if (
          tid !== TAB_ID &&
          typeof t.lastHeartbeatAt === 'number' &&
          now - t.lastHeartbeatAt > CONFIG.tabHeartbeatStaleMs
        ) {
          continue;
        }
      }
      list.push({
        ...t,
        tabId: tid,
        isCurrentTab: tid === TAB_ID && !t.offline,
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
    const counts = { total: 0, running: 0, done: 0, paused: 0, quota: 0, stuck: 0, limit: 0, offline: 0 };
    const now = Date.now();
    for (const acc of accounts) {
      const tabs = getActiveTabsForAccount(acc, now);
      for (const t of tabs) {
        counts.total += 1;
        const g = t.status.group;
        if (counts[g] !== undefined) counts[g] += 1;
      }
    }
    return counts;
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
        weeklyUsedPct: null,
        weeklyRemaining: null,
        weeklyResetUtc: null,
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
      if (acc.tabs[TAB_ID]) {
        acc.tabs[TAB_ID].closedAt = now;
      }
    } else {
      acc.lastSeenAt = now;
      const snap = buildCurrentTabSnapshot(now);
      lastTabSnapshotSig = getTabSnapshotSig(snap);
      acc.tabs[TAB_ID] = snap;
      // 同一对话重新唤醒后，按路径自动认领并继承原失联条目的位次与首次打开时间
      if (hasTrackableConversationPath(snap)) {
        for (const otherTid of Object.keys(acc.tabs)) {
          if (otherTid === TAB_ID) continue;
          const other = acc.tabs[otherTid];
          if (other?.offline && other.path === snap.path) {
            if (typeof other.createdAt === 'number' && other.createdAt < TAB_CREATED_AT) {
              TAB_CREATED_AT = other.createdAt;
              snap.createdAt = other.createdAt;
              try {
                sessionStorage.setItem(CONFIG.tabCreatedAtSessionKey, String(TAB_CREATED_AT));
              } catch {}
            }
            if (Array.isArray(acc.tabOrder)) {
              const oldPos = acc.tabOrder.indexOf(otherTid);
              if (oldPos !== -1 && !acc.tabOrder.includes(TAB_ID)) {
                acc.tabOrder[oldPos] = TAB_ID;
              }
            }
            delete acc.tabs[otherTid];
          }
        }
      }
    }

    writeAccountRegistry(reg);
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
      weeklyUsedPct:
        data.weeklyUsedPct !== undefined ? data.weeklyUsedPct : existing.weeklyUsedPct,
      weeklyRemaining:
        data.weeklyRemaining !== undefined ? data.weeklyRemaining : existing.weeklyRemaining,
      weeklyResetUtc:
        data.weeklyResetUtc !== undefined ? data.weeklyResetUtc : existing.weeklyResetUtc,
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
        weeklyUsedPct: usageState.weeklyUsedPct,
        weeklyRemaining: usageState.weeklyRemaining,
        weeklyResetUtc: usageState.weeklyResetUtc,
        updatedAt: usageState.updatedAt,
        error: usageState.error,
        source: usageState.source,
        lastSeenAt: now,
        tabs: { [TAB_ID]: { lastHeartbeatAt: now } },
      });
    }

    sortAccountsByMode(list, accountSortMode, now);
    return list;
  }

  function computeSmartAccountScore(acc, now = Date.now()) {
    const used5h = acc?.fiveHourUsedPct;
    const usedWeek = acc?.weeklyUsedPct;
    const has5h = typeof used5h === 'number' && !Number.isNaN(used5h);
    const hasWeek = typeof usedWeek === 'number' && !Number.isNaN(usedWeek);

    if (!has5h) {
      return { score: -2000, tier: 8, tag: '无数据', detail: '暂未获取到 5h 额度' };
    }

    const remPct = Math.max(0, Math.min(100, 100 - used5h));
    const weekRemPct = hasWeek ? Math.max(0, Math.min(100, 100 - usedWeek)) : 100;
    const fullRunMin = CONFIG.fiveHourFullRunMinutes; // 120m
    const treatFullMin = CONFIG.smartSortResetTreatFullMin; // 5m
    const healthyRunMin = CONFIG.smartSortHealthyRunMin; // 45m
    const runMin = (remPct / 100) * fullRunMin;

    // 极端周额度耗尽直接沉底（Tier 7）
    if (hasWeek && weekRemPct <= 1) {
      return {
        score: -1000 + weekRemPct,
        tier: 7,
        tag: '周额耗尽',
        detail: `周余量仅 ${formatPct(weekRemPct)}`,
      };
    }

    const resetMs = acc?.fiveHourResetUtc ? new Date(acc.fiveHourResetUtc).getTime() : NaN;
    const hasReset = !Number.isNaN(resetMs);
    const resetMin = hasReset ? Math.max(0, (resetMs - now) / 60000) : NaN;

    // 5h 已耗尽且距重置 > 5 分钟 -> 冷却等待区（Tier 6）
    if (remPct <= 1 && (!hasReset || resetMin > treatFullMin)) {
      const subScore = hasReset ? Math.max(0, 500 - resetMin) : 0;
      return {
        score: subScore,
        tier: 6,
        tag: '5h冷却',
        detail: hasReset ? `已耗尽，距重置 ${Math.ceil(resetMin)}m` : '5h 额度已耗尽',
      };
    }

    // 5 档分层 EDF（Earliest-Deadline-First）调度：
    // 每档基数间隔 1000，组内 subScore 严格落在 [0, 600]，确保高档位绝不被低档位反超
    let baseTier = 4;
    let subScore = 0;
    let baseTag = '常规可用';
    let detail = '';

    if (hasReset && resetMin <= treatFullMin) {
      // Tier 3a：距重置 ≤ 5 分钟 -> 视作满额 120m，且略优先于未开窗满额备用号
      baseTier = 3;
      subScore = 400 + (treatFullMin - resetMin) * 10 + remPct * 0.01;
      baseTag = '≤5m满血';
      detail = `距重置仅 ${Math.ceil(resetMin)}m，视作满额 ${fullRunMin}m（略优先于备用池）`;
    } else if (!hasReset) {
      // Tier 3b：尚未开启 5h 倒计时的备用号 -> 留作备用池，优先消耗正在倒计时的活跃号
      baseTier = 3;
      subScore = remPct >= 99 ? 300 : Math.min(290, 100 + runMin);
      baseTag = remPct >= 99 ? '满额备用' : '未开窗';
      detail = `尚未开启 5h 倒计时，留作备用（可跑约 ${Math.round(runMin)}m）`;
    } else if (runMin >= resetMin) {
      // Tier 1：必浪费抢救区（可连跑时间 ≥ 距重置时间，现在不用必然白白蒸发）
      // 组内按 resetMin 升序（最先过期的先抢救），同 resetMin 按余量高者优先
      baseTier = 1;
      const wasteRiskMin = Math.max(0, runMin - resetMin);
      subScore = Math.max(0, 500 - resetMin) + remPct * 0.01;
      baseTag = '快过期抢救';
      detail = `可跑 ${Math.round(runMin)}m ≥ 距重置 ${Math.ceil(resetMin)}m（不用将浪费 ~${Math.round(wasteRiskMin)}m）`;
    } else if (runMin >= healthyRunMin) {
      // Tier 2：健康活跃窗口（已开窗且至少可连跑 45m / ~38%）
      // 组内严格按 resetMin 升序（EDF：先重置的先消耗），同 resetMin 按余量高者优先
      baseTier = 2;
      subScore = Math.max(0, 500 - resetMin) + remPct * 0.01;
      baseTag = resetMin <= 120 ? '早重置优先' : '活跃窗口EDF';
      detail = `可跑 ${Math.round(runMin)}m / 距重置 ${Math.ceil(resetMin)}m（先重置先用）`;
    } else {
      // Tier 4：低余量未临期（可跑 < 45m 且不会在重置前浪费）
      // 组内优先选余量更多、距重置更近的号
      baseTier = 4;
      subScore = Math.min(500, runMin * 2 + Math.max(0, 300 - resetMin) * 0.1);
      baseTag = '余量偏少';
      detail = `仅可跑 ${Math.round(runMin)}m（<${healthyRunMin}m），距重置 ${Math.ceil(resetMin)}m`;
    }

    // 周额度护栏：≥15% 零干涉；5%–15% 降 1 档；<5% 沉底到可用号最末（Tier 5）
    let effectiveTier = baseTier;
    let tag = baseTag;
    if (hasWeek && weekRemPct < 5) {
      effectiveTier = 5;
      tag = '周额极低';
      detail += `；周余量仅 ${formatPct(weekRemPct)}（沉底）`;
    } else if (hasWeek && weekRemPct < 15) {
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
    };
  }

  function sortAccountsByMode(list, mode = accountSortMode, now = Date.now()) {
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
      list.sort((a, b) => numIdx(a) - numIdx(b));
      return;
    }

    if (mode === 'five_hour') {
      list.sort((a, b) => {
        const diff = rem5h(b) - rem5h(a);
        if (Math.abs(diff) > 0.05) return diff;
        const rDiff = resetMsOf(a) - resetMsOf(b);
        if (rDiff !== 0) return rDiff;
        return numIdx(a) - numIdx(b);
      });
      return;
    }

    if (mode === 'weekly') {
      list.sort((a, b) => {
        const diff = remWeek(b) - remWeek(a);
        if (Math.abs(diff) > 0.05) return diff;
        const fDiff = rem5h(b) - rem5h(a);
        if (Math.abs(fDiff) > 0.05) return fDiff;
        return numIdx(a) - numIdx(b);
      });
      return;
    }

    // 默认：智能防浪费排序
    const scoreCache = new Map();
    for (const acc of list) {
      scoreCache.set(acc.index, computeSmartAccountScore(acc, now).score);
    }
    list.sort((a, b) => {
      const diff = (scoreCache.get(b.index) ?? -9999) - (scoreCache.get(a.index) ?? -9999);
      if (Math.abs(diff) > 0.01) return diff;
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
    const curKey = String(getAccountIndex());
    let changed = false;

    for (const accKey of Object.keys(accounts)) {
      const acc = accounts[accKey];
      const tabs = acc?.tabs && typeof acc.tabs === 'object' ? acc.tabs : null;
      if (!tabs) continue;

      let removedAny = false;
      for (const tid of Object.keys(tabs)) {
        if (tid === TAB_ID) {
          missingLockFirstSeenAt.delete(tid);
          continue;
        }
        const t = tabs[tid];
        if (!t || typeof t !== 'object') {
          delete tabs[tid];
          removedAny = true;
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
          if (t.offline) {
            delete t.offline;
            delete t.offlineAt;
            delete t.offlineReason;
            changed = true;
          }
        } else if (t.offline) {
          missingLockFirstSeenAt.delete(tid);
          if (isOfflineTabExpired(t, now)) {
            delete tabs[tid];
            removedAny = true;
            changed = true;
          }
        } else {
          // 锁已释放：超过宽限期后，对未完成的对话标签页保留为失联态，避免 Edge 工作区同步卸载导致统计静默消失
          const firstMissing = missingLockFirstSeenAt.get(tid) || now;
          if (!missingLockFirstSeenAt.has(tid)) {
            missingLockFirstSeenAt.set(tid, firstMissing);
          }
          const closedElapsed =
            typeof t.closedAt === 'number' ? now - t.closedAt : 0;
          const missingElapsed = now - firstMissing;
          if (
            closedElapsed >= CONFIG.closedTabGraceMs ||
            missingElapsed >= CONFIG.closedTabGraceMs
          ) {
            missingLockFirstSeenAt.delete(tid);
            if (shouldRetainAsOffline(t)) {
              markTabOffline(t, now);
              changed = true;
            } else {
              delete tabs[tid];
              removedAny = true;
              changed = true;
            }
          }
        }
      }

      if (removedAny && accKey !== curKey && Object.keys(tabs).length === 0) {
        delete accounts[accKey];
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

  if (tabFocusChannel) {
    tabFocusChannel.addEventListener('message', (e) => {
      const data = e.data;
      if (data && data.type === 'TAB_CLOSED') {
        window.setTimeout(() => {
          void reconcileLiveTabsWithLocks(true);
        }, CONFIG.closedTabGraceMs + 150);
        return;
      }
      handleIncomingFocusRequest(data);
    });
  }

  // 监听跨 Tab 存储广播（全局刷新限流 + 多账号额度实时同步 + 跨 Tab 聚焦）
  if (IS_TOP) {
    window.addEventListener('storage', (e) => {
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
      } else if (e.key === CONFIG.multiAccountStorageKey) {
        // 同步本账号最新数据（若有其他同账号 Tab 刷新了数据）
        const reg = readAccountRegistry();
        const curAcc = reg.accounts?.[String(getAccountIndex())];
        if (curAcc && curAcc.updatedAt && (!usageState.updatedAt || curAcc.updatedAt > usageState.updatedAt)) {
          usageState.tier = curAcc.tier || '';
          usageState.fiveHourUsedPct = curAcc.fiveHourUsedPct ?? null;
          usageState.fiveHourRemaining = curAcc.fiveHourRemaining ?? null;
          usageState.fiveHourResetUtc = curAcc.fiveHourResetUtc ?? null;
          usageState.weeklyUsedPct = curAcc.weeklyUsedPct ?? null;
          usageState.weeklyRemaining = curAcc.weeklyRemaining ?? null;
          usageState.weeklyResetUtc = curAcc.weeklyResetUtc ?? null;
          usageState.updatedAt = curAcc.updatedAt;
          usageState.error = curAcc.error || null;
          usageState.source = curAcc.source || '';
        }
        updateUsageUI(true);
      } else if (e.key === CONFIG.tabFocusStorageKey && e.newValue) {
        try {
          handleIncomingFocusRequest(JSON.parse(e.newValue));
        } catch {}
      } else if (e.key === CONFIG.sortModeStorageKey) {
        accountSortMode = loadAccountSortMode();
        updateSortBarUI();
        updateUsageUI(true);
      } else if (e.key === CONFIG.uiPosStorageKey) {
        syncUILayoutFromStorage();
      }
    });
  }

  // ================== Autopilot 二态哨兵检测与自动续跑 ==================

  const SENTINEL_PATTERNS = {
    continue: /^AUTOPILOT_CONTINUE(?:\s*:\s*(.+))?$/i,
    humanOrBlocked: /^AUTOPILOT_(?:BLOCKED_HUMAN|BLOCKED(?:_[A-Z0-9_]+)?|HUMAN(?:_[A-Z0-9_]+)?)(?:\s*:\s*(.+))?$/i,
    done: /^AUTOPILOT_DONE$/i,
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

  function findLatestModelResponse() {
    // 优先匹配内容主体容器，避免 model-response 外壳尾部操作按钮/免责声明污染末行文本
    const selectors = [
      'message-content .markdown',
      'message-content',
      '.model-response-text',
      '[data-message-author-role="model"]',
      'model-response',
    ];

    for (const sel of selectors) {
      const found = [];
      for (const root of activeRoots) {
        const nodes = root.querySelectorAll(sel);
        for (const el of nodes) {
          if (!el.isConnected) continue;
          if (el.closest(`[${UI_ATTR}]`)) continue;
          if (el.closest('user-query, [data-message-author-role="user"]')) continue;
          const text = (el.innerText || el.textContent || '').trim();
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
    const markers = /\/autopilot\b|AUTOPILOT_CONTINUE|AUTOPILOT_DONE|AUTOPILOT_BLOCKED/i;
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

    // 从底部向上扫描最近 8 行，容忍尾部按钮/杂项文本、反引号或加粗包裹
    const scanStart = Math.max(0, lines.length - 8);
    for (let i = lines.length - 1; i >= scanStart; i--) {
      const cleaned = cleanSentinelCandidateLine(lines[i]);
      if (!cleaned) continue;

      if (SENTINEL_PATTERNS.done.test(cleaned)) {
        return { type: 'done', fingerprint: '', reason: '', rawLine: cleaned };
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
          fingerprint: (mCont[1] || '').trim(),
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

  function triggerSendWithRetry(inputEl, textToSend, writeMethod, prevUserTurnCount, onDone) {
    let round = 0;

    const finish = (ok, detail) => {
      autopilotSendInFlight = false;
      if (typeof onDone === 'function') onDone(ok, detail);
    };

    const runRound = () => {
      round += 1;
      let btnAttempt = 0;

      if (!enabled || !autopilotEnabled || !isChatPage()) {
        finish(false, 'aborted');
        return;
      }

      if (hasAutopilotSendSucceeded(inputEl, prevUserTurnCount)) {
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

      const verifyAfterTrigger = (triggerDesc) => {
        let verifyCheck = 0;
        const checkSent = () => {
          verifyCheck += 1;
          if (hasAutopilotSendSucceeded(inputEl, prevUserTurnCount)) {
            log(
              `Autopilot 已确认发出 "${textToSend.slice(0, 24)}${
                textToSend.length > 24 ? '…' : ''
              }"（第 ${round} 轮 / ${triggerDesc} / 写入: ${writeMethod}）`
            );
            finish(true, `${writeMethod}+${triggerDesc}`);
            return;
          }

          if (verifyCheck < CONFIG.autopilotSendVerifyChecks) {
            window.setTimeout(checkSent, CONFIG.autopilotSendVerifyIntervalMs);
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

        window.setTimeout(checkSent, CONFIG.autopilotSendVerifyIntervalMs);
      };

      const tryClickSend = () => {
        btnAttempt += 1;
        if (hasAutopilotSendSucceeded(inputEl, prevUserTurnCount)) {
          finish(true, writeMethod);
          return;
        }

        const sendBtn = findGeminiSendButton(inputEl);
        if (sendBtn) {
          dispatchRobustClick(sendBtn);
          // 最后一轮若点击按钮后仍卡住，同时补一次 Enter 兜底
          if (round === CONFIG.autopilotSendMaxRounds) {
            window.setTimeout(() => {
              if (!hasAutopilotSendSucceeded(inputEl, prevUserTurnCount)) {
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

  function sendAutopilotContinueMessage(textToSend, onDone) {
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
      triggerSendWithRetry(inputEl, textToSend, writeMethod, prevUserTurnCount, (ok, detail) => {
        if (typeof onDone === 'function') onDone(ok, detail);
      });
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

  function resetAutopilotState(reason = '手动重置') {
    cancelPendingAutopilot(reason);
    autopilotCount = 0;
    autopilotLastFp = '';
    autopilotSameFpCount = 0;
    autopilotStatus = 'idle';
    autopilotReason = '';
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
    if (!IS_TOP || !enabled || !autopilotEnabled || !isChatPage()) return;
    if (refreshMode === 'quota_wait') {
      cancelPendingAutopilot('处于限额等待态');
      return;
    }

    if (isGeminiGenerating()) {
      // 用户或模型开始了新一轮生成时，自动解除之前的 AUTOPILOT_DONE 停刷态
      if (autopilotStatus === 'done') {
        autopilotStatus = 'idle';
        autopilotReason = '';
        autopilotCount = 0;
        autopilotLastFp = '';
        autopilotSameFpCount = 0;
        persistTabState();
        resetNormalRefresh('检测到新一轮生成，解除 AUTOPILOT_DONE 停刷态');
        updateAutopilotUI();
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
    if (tryFlushStuckAutopilotComposerText(now)) {
      return;
    }

    if (now < autopilotSendRetryCooldownUntil) {
      return;
    }

    const latest = findLatestModelResponse();
    if (!latest) return;

    const msgSig = `${latest.count}:${latest.text.length}:${latest.text.slice(-160)}`;
    if (msgSig !== lastObservedModelMsgSig) {
      lastObservedModelMsgSig = msgSig;
      lastObservedModelMsgChangedAt = now;
      return;
    }

    if (now - lastObservedModelMsgChangedAt < CONFIG.autopilotSentinelStableMs) {
      return;
    }

    const sentinel = parseLastLineSentinel(latest.text, isAutopilotConversation());
    if (!sentinel) return;

    const sentinelKey = `${latest.count}|${sentinel.type}|${sentinel.rawLine}|${latest.text.length}`;
    if (handledSentinelKeySet.has(sentinelKey) || pendingAutopilotKey === sentinelKey) {
      return;
    }

    if (sentinel.type === 'done') {
      cancelPendingAutopilot('检测到 AUTOPILOT_DONE');
      clearAllPendingClicks('检测到 AUTOPILOT_DONE');
      clearStuckWatch('检测到 AUTOPILOT_DONE');
      rememberHandledSentinelKey(sentinelKey);
      autopilotStatus = 'done';
      autopilotReason = '任务全部完成（已自动停止刷新）';
      autopilotCount = 0;
      autopilotLastFp = '';
      autopilotSameFpCount = 0;
      persistTabState();
      updateToggleUI();
      updateAutopilotUI();
      updateCollapsedPillUI();
      log('检测到 AUTOPILOT_DONE，任务已全部完成，自动停止定时刷新与续跑');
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
        delayMs = getRandomInt(
          CONFIG.autopilotSendDelayMinMs,
          CONFIG.autopilotSendDelayMaxMs
        );
        textToSend = CONFIG.autopilotContinueText;
        modeDesc = `${(delayMs / 1000).toFixed(1)}s 后自动续跑`;
      }

      pendingAutopilotKey = sentinelKey;
      autopilotStatus = 'pending';
      autopilotReason = sentinel.fingerprint || sentinel.reason || '准备续跑';
      updateAutopilotUI();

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

  function clearAllPendingClicks(reason = '') {
    if (pendingClicks.size === 0) return;
    for (const [btn, entry] of pendingClicks.entries()) {
      window.clearTimeout(entry.timerId);
      pendingClicks.delete(btn);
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
      weeklyUsedPct:
        week && typeof week.percentageUsed === 'number'
          ? Math.round(week.percentageUsed * 10000) / 100
          : null,
      weeklyRemaining: week?.remainingCredits ?? null,
      weeklyResetUtc: week?.gxu?.windowRefreshesAt ?? null,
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

  function formatPct(val, compact = false) {
    if (typeof val !== 'number' || Number.isNaN(val)) return '--';
    if (compact) {
      return `${Math.round(val)}%`;
    }
    const rounded = Math.round(val * 10) / 10;
    return rounded % 1 === 0 ? `${rounded}%` : `${rounded.toFixed(1)}%`;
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

    const remPct = Math.max(0, Math.min(100, Math.round((100 - usedPct) * 10) / 10));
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

    const remPct = Math.max(0, Math.min(100, Math.round((100 - usedPct) * 10) / 10));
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
      for (const m of mutations) {
        if (m.type === 'childList' && m.addedNodes.length > 0) {
          for (const added of m.addedNodes) {
            if (added.nodeType === Node.ELEMENT_NODE) {
              discoverShadowRootsInSubtree(added);
            }
          }
        }
      }
      if (enabled) scheduleScan();
    });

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
    if (!enabled) return;

    const onChatPage = isChatPage();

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

    const { hasActiveAllowButton } = scanAndClickAllowButtons(candidates);
    if (hasActiveAllowButton) {
      clearStuckWatch('检测到可点击或待点击的允许按钮');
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
      const raw = localStorage.getItem(CONFIG.uiPosStorageKey);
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
    try {
      localStorage.setItem(CONFIG.uiPosStorageKey, JSON.stringify(uiLayoutState));
    } catch {}
  }

  function applyResponsivePanelStyles() {
    if (!panelContainer || !expandedBoxEl) return;
    const vp = getViewportSize();
    const drawerMode = isMobileDrawerActive();

    if (mobileBackdropEl) {
      mobileBackdropEl.style.display = drawerMode ? 'block' : 'none';
    }

    if (drawerMode) {
      // 手机端右侧滑出抽屉：宽 88vw（上限 390px）、全高、更大点击热区
      const drawerWidth = Math.min(Math.round(vp.width * 0.88), 390);
      panelContainer.style.top = '0px';
      panelContainer.style.left = 'auto';
      panelContainer.style.right = '0px';
      panelContainer.style.height = `${vp.height}px`;

      Object.assign(expandedBoxEl.style, {
        width: `${drawerWidth}px`,
        height: `${vp.height}px`,
        maxHeight: `${vp.height}px`,
        borderRadius: '16px 0 0 16px',
        padding: '12px 12px 20px 12px',
        gap: '8px',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        borderRight: 'none',
      });

      if (headerBarEl) {
        headerBarEl.style.minHeight = '34px';
        headerBarEl.style.cursor = 'default';
      }
      if (dragTitleEl) {
        dragTitleEl.style.fontSize = '13px';
      }
      if (newChatBtnEl) {
        newChatBtnEl.style.height = '32px';
        newChatBtnEl.style.padding = '0 10px';
        newChatBtnEl.style.fontSize = '12px';
      }
      if (collapseBtnEl) {
        collapseBtnEl.style.width = '34px';
        collapseBtnEl.style.height = '32px';
        collapseBtnEl.style.fontSize = '14px';
      }
      if (resizeLeftHandleEl) resizeLeftHandleEl.style.display = 'none';
      if (resizeRightHandleEl) resizeRightHandleEl.style.display = 'none';
    } else {
      // 桌面端悬浮窗：使用用户可调宽度并恢复悬停尺寸
      const targetWidth = clampPanelWidth(uiLayoutState.width, vp.width);
      uiLayoutState.width = targetWidth;
      panelContainer.style.height = 'auto';
      panelContainer.style.right = 'auto';

      Object.assign(expandedBoxEl.style, {
        width: `${targetWidth}px`,
        height: 'auto',
        maxHeight: `${Math.max(160, vp.height - CONFIG.snapEdgeMarginPx * 2)}px`,
        borderRadius: '13px',
        padding: '7px',
        gap: '6px',
        border: '1px solid rgba(255, 255, 255, 0.14)',
      });

      if (headerBarEl) {
        headerBarEl.style.minHeight = '28px';
        headerBarEl.style.cursor = 'grab';
      }
      if (dragTitleEl) {
        dragTitleEl.style.fontSize = '11.5px';
      }
      if (newChatBtnEl) {
        newChatBtnEl.style.height = '26px';
        newChatBtnEl.style.padding = '0 8px';
        newChatBtnEl.style.fontSize = '11px';
      }
      if (collapseBtnEl) {
        collapseBtnEl.style.width = '28px';
        collapseBtnEl.style.height = '26px';
        collapseBtnEl.style.fontSize = '13px';
      }
      const showResize = !uiLayoutState.collapsed && vp.width > CONFIG.mobileBreakpointPx;
      if (resizeLeftHandleEl) resizeLeftHandleEl.style.display = showResize ? 'block' : 'none';
      if (resizeRightHandleEl) resizeRightHandleEl.style.display = showResize ? 'block' : 'none';
    }
  }

  function applyCollapsedVisual(isCollapsed) {
    hideTooltip();
    if (isCollapsed) {
      selectedDetailAccountIdx = null;
      renderDetailDrawer();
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
    const fallbackW = uiLayoutState.collapsed ? 96 : uiLayoutState.width || CONFIG.panelDefaultWidthPx;
    const w = Math.max(60, Math.round(rect.width || fallbackW));
    const h = Math.max(32, Math.round(rect.height || (uiLayoutState.collapsed ? 34 : 220)));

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
    const eval5h = evaluateFiveHourBudget(curAcc);
    const evalWeek = evaluateWeeklyBudget(curAcc);
    const tabSummary = summarizeAllTabs(accounts);
    const alertFlag = hasCurrentTabAlert() || tabSummary.offline > 0;

    collapsedPillEl.style.background = 'rgba(18, 19, 24, 0.9)';
    collapsedPillEl.style.border = alertFlag
      ? '1px solid rgba(248, 113, 113, 0.85)'
      : '1px solid rgba(255, 255, 255, 0.2)';
    collapsedPillEl.style.opacity = enabled ? '0.96' : '0.78';

    clearChildren(collapsedPillEl);
    collapsedPillEl.appendChild(
      h(
        'span',
        {
          fontWeight: '800',
          fontSize: '10.5px',
          padding: '2px 6px',
          borderRadius: '999px',
          background: '#2563eb',
          color: '#fff',
          flexShrink: '0',
          fontVariantNumeric: 'tabular-nums',
        },
        `#${curIdx}`
      )
    );
    collapsedPillEl.appendChild(
      h(
        'span',
        {
          fontWeight: '700',
          fontSize: '10.5px',
          padding: '2px 6px',
          borderRadius: '999px',
          background: eval5h.color,
          color: '#fff',
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
        },
        eval5h.chipText
      )
    );
    collapsedPillEl.appendChild(
      h(
        'span',
        {
          fontWeight: '700',
          fontSize: '10.5px',
          padding: '2px 6px',
          borderRadius: '999px',
          background: evalWeek.color,
          color: '#fff',
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
        },
        evalWeek.chipText
      )
    );
    if (
      tabSummary.total > 1 ||
      tabSummary.done > 0 ||
      tabSummary.stuck > 0 ||
      tabSummary.quota > 0 ||
      tabSummary.offline > 0
    ) {
      const miniParts = [];
      if (tabSummary.running > 0) miniParts.push(`▶${tabSummary.running}`);
      if (tabSummary.done > 0) miniParts.push(`✓${tabSummary.done}`);
      if (tabSummary.paused > 0) miniParts.push(`⏸${tabSummary.paused}`);
      if (tabSummary.quota > 0) miniParts.push(`⏳${tabSummary.quota}`);
      if (tabSummary.stuck > 0) miniParts.push(`⚠${tabSummary.stuck}`);
      if (tabSummary.offline > 0) miniParts.push(`⚡${tabSummary.offline}`);
      if (miniParts.length > 0) {
        collapsedPillEl.appendChild(
          h(
            'span',
            {
              fontWeight: '700',
              fontSize: '10px',
              padding: '2px 5px',
              borderRadius: '999px',
              background: 'rgba(255, 255, 255, 0.14)',
              color: '#f8fafc',
              whiteSpace: 'nowrap',
              fontVariantNumeric: 'tabular-nums',
            },
            miniParts.join(' ')
          )
        );
      }
    }
    if (alertFlag) {
      collapsedPillEl.appendChild(
        h('span', { fontSize: '11px', lineHeight: '1', color: '#fca5a5' }, '⚠')
      );
    } else if (!enabled) {
      collapsedPillEl.appendChild(
        h('span', { fontSize: '10px', opacity: '0.85', color: '#e2e8f0' }, '⏸')
      );
    }
  }

  function updateAutopilotUI() {
    if (!autopilotBtn) return;
    if (!autopilotEnabled) {
      autopilotBtn.textContent = `续跑: OFF (${autopilotCount}/${CONFIG.autopilotMaxContinues})`;
      autopilotBtn.style.background = '#5f6368';
      autopilotBtn.style.opacity = '0.78';
      autopilotBtn.title = '点击开启当前 Tab 的 Autopilot 哨兵自动续跑';
      return;
    }

    autopilotBtn.style.opacity = '0.96';
    switch (autopilotStatus) {
      case 'pending':
        autopilotBtn.textContent = `续跑中… (${autopilotCount + 1}/${CONFIG.autopilotMaxContinues})`;
        autopilotBtn.style.background = '#0284c7';
        autopilotBtn.title = `即将自动发送 "${CONFIG.autopilotContinueText}"（${autopilotReason}）`;
        break;
      case 'done':
        autopilotBtn.textContent = '续跑: 已完工停刷 ✓';
        autopilotBtn.style.background = '#15803d';
        autopilotBtn.title = '检测到 AUTOPILOT_DONE，已自动停止刷新与续跑（点击可重置恢复）';
        break;
      case 'limit_reached':
        autopilotBtn.textContent = `续跑: 达上限 (${autopilotCount})`;
        autopilotBtn.style.background = '#c2410c';
        autopilotBtn.title = `已达最大连续自动续跑次数 ${CONFIG.autopilotMaxContinues}（点击重置）`;
        break;
      default:
        autopilotBtn.textContent = `续跑: ON (${autopilotCount}/${CONFIG.autopilotMaxContinues})`;
        autopilotBtn.style.background = '#0f766e';
        autopilotBtn.title = '二态续跑：AUTOPILOT_CONTINUE/HUMAN 自动延迟发继续并校验送达，AUTOPILOT_DONE 自动停刷';
        break;
    }
  }

  function updateToggleUI() {
    if (!toggleBtn) return;

    if (!enabled) {
      toggleBtn.textContent = `Auto: OFF (${clickCount})`;
      toggleBtn.style.background = '#5f6368';
      toggleBtn.style.opacity = '0.78';
      return;
    }

    if (IS_TOP && CONFIG.enableAutoRefresh && autopilotStatus === 'done') {
      toggleBtn.textContent = `Auto: 已完工停刷 ✓`;
      toggleBtn.style.background = '#15803d';
      toggleBtn.style.opacity = '0.95';
      return;
    }

    if (IS_TOP && CONFIG.enableAutoRefresh && !isChatPage()) {
      toggleBtn.textContent = `Auto: ON (${clickCount}) · 暂停`;
      toggleBtn.style.background = '#64748b';
      toggleBtn.style.opacity = '0.9';
      return;
    }

    if (IS_TOP && CONFIG.enableAutoRefresh && refreshMode === 'quota_wait') {
      const rem = formatRemaining(nextRefreshAt - Date.now());
      toggleBtn.textContent = quotaHasExactTime
        ? `限额(${quotaResetLabel}) ${rem}`
        : `限额探测 ${rem}`;
      toggleBtn.style.background = '#7c3aed';
      toggleBtn.style.opacity = '0.96';
      return;
    }

    if (pendingClicks.size > 0) {
      toggleBtn.textContent = `Auto: ON (${clickCount}) · 待点允许`;
      toggleBtn.style.background = '#15803d';
      toggleBtn.style.opacity = '0.96';
      return;
    }

    const isStuckWatch = IS_TOP && CONFIG.enableAutoRefresh && refreshMode === 'stuck_watch';
    const prefixTag = isStuckWatch ? '卡住' : refreshQueuedByGlobal ? '排队' : '';
    const refreshSuffix =
      IS_TOP && CONFIG.enableAutoRefresh
        ? ` · ${prefixTag}${formatRemaining(nextRefreshAt - Date.now())}`
        : '';

    toggleBtn.textContent = `Auto: ON (${clickCount})${refreshSuffix}`;

    if (isStuckWatch) {
      toggleBtn.style.background = '#d97706';
      toggleBtn.style.opacity = '0.96';
    } else if (refreshQueuedByGlobal) {
      toggleBtn.style.background = '#0369a1';
      toggleBtn.style.opacity = '0.95';
    } else {
      toggleBtn.style.background = '#1a73e8';
      toggleBtn.style.opacity = '0.94';
    }
  }

  function positionTooltip(anchorEl) {
    if (!tooltipEl || !anchorEl || !panelContainer) return;
    const vp = getViewportSize();
    const panelRect = panelContainer.getBoundingClientRect();
    const anchorRect = anchorEl.getBoundingClientRect();
    const tipWidth = 248;

    const showOnRight = panelRect.left < tipWidth + 16;
    const left = showOnRight
      ? Math.min(vp.width - tipWidth - 8, panelRect.right + 8)
      : Math.max(8, panelRect.left - tipWidth - 8);
    const top = Math.max(8, Math.min(vp.height - 210, anchorRect.top - 6));

    tooltipEl.style.left = `${Math.round(left)}px`;
    tooltipEl.style.top = `${Math.round(top)}px`;
  }

  function renderAccountDetailInto(targetEl, acc, interactive = false) {
    clearChildren(targetEl);
    const eval5h = evaluateFiveHourBudget(acc);
    const evalWeek = evaluateWeeklyBudget(acc);
    const updatedText = acc.updatedAt
      ? new Date(acc.updatedAt).toLocaleTimeString()
      : '未更新';
    const isCurrent = acc.index === getAccountIndex();
    const isLoading = loadingAccounts.has(acc.index);
    const tierStr = acc.tier ? ` · ${acc.tier}` : '';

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
            { fontWeight: '700', fontSize: '11.5px', color: '#f8fafc' },
            `账号 #${acc.index}${isCurrent ? ' (当前)' : ''}${tierStr}`
          ),
          h(
            'span',
            {
              padding: '1px 6px',
              borderRadius: '999px',
              fontSize: '10px',
              fontWeight: '700',
              color: '#fff',
              background: eval5h.color,
              whiteSpace: 'nowrap',
            },
            eval5h.badge
          ),
        ]
      )
    );

    targetEl.appendChild(
      h(
        'div',
        {
          fontSize: '10.5px',
          lineHeight: '1.4',
          color: '#e2e8f0',
          marginBottom: '5px',
          padding: '5px 7px',
          borderRadius: '6px',
          background: 'rgba(255,255,255,0.06)',
        },
        eval5h.verdict
      )
    );

    const rows = [
      h('div', null, [
        h('span', { color: '#94a3b8' }, '5h 剩余：'),
        h('b', { color: '#f8fafc' }, formatPct(eval5h.remPct)),
        h('span', { color: '#94a3b8' }, ` (重置 ${eval5h.resetText} · ${eval5h.countdownText})`),
      ]),
    ];

    if (eval5h.runMin !== null) {
      rows.push(
        h('div', null, [
          h('span', { color: '#94a3b8' }, '可连跑：'),
          h('b', { color: '#f8fafc' }, `约 ${eval5h.runMin}m`),
          h('span', { color: '#64748b' }, ` (满额=${CONFIG.fiveHourFullRunMinutes}m)`),
        ])
      );
    }

    rows.push(
      h('div', null, [
        h('span', { color: '#94a3b8' }, '周剩余：'),
        h('b', { color: '#f8fafc' }, formatPct(evalWeek.remPct)),
        h('span', { color: '#94a3b8' }, ` (重置 ${evalWeek.resetText} · ${evalWeek.countdownText})`),
      ])
    );

    const smartInfo = computeSmartAccountScore(acc);
    rows.push(
      h('div', null, [
        h('span', { color: '#94a3b8' }, '智能推荐：'),
        h('b', { color: '#7dd3fc' }, smartInfo.tag),
        h('span', { color: '#94a3b8' }, ` · ${smartInfo.detail}`),
      ])
    );

    targetEl.appendChild(
      h(
        'div',
        { display: 'flex', flexDirection: 'column', gap: '2.5px', fontSize: '10.5px', lineHeight: '1.38' },
        rows
      )
    );

    const accTabs = getActiveTabsForAccount(acc);
    if (accTabs.length > 0) {
      const tabRows = accTabs.map((t, i) => {
        const isOffline = Boolean(t.offline);
        const ageSec = t.lastHeartbeatAt
          ? Math.max(0, Math.round((Date.now() - t.lastHeartbeatAt) / 1000))
          : null;
        const slotText = t.isCurrentTab ? '本页' : isOffline ? '离线' : `T${i + 1}`;
        const apSuffix = t.autopilotCount > 0 ? ` · 续${t.autopilotCount}` : '';
        const ageSuffix =
          !isOffline && ageSec !== null && !t.isCurrentTab ? ` · ${ageSec}s前` : '';
        const dismissBtn =
          interactive && isOffline
            ? h(
                'button',
                {
                  padding: '0 4px',
                  border: 'none',
                  borderRadius: '4px',
                  background: 'rgba(239,68,68,0.24)',
                  color: '#fecaca',
                  fontSize: '10px',
                  fontWeight: '700',
                  cursor: 'pointer',
                  flexShrink: '0',
                },
                '×',
                { type: 'button', title: '确认已关闭并移除此失联记录' }
              )
            : null;
        if (dismissBtn) {
          dismissBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            dismissOfflineTab(acc.index, t.tabId);
          });
        }
        const rowEl = h(
          'div',
          {
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            padding: '3px 5px',
            borderRadius: '6px',
            background: isOffline ? 'rgba(225, 29, 72, 0.16)' : 'rgba(255,255,255,0.05)',
            border: isOffline ? '1px dashed rgba(251, 113, 133, 0.45)' : 'none',
            fontSize: '10px',
            lineHeight: '1.3',
            cursor: t.isCurrentTab ? 'default' : 'pointer',
          },
          [
            h(
              'span',
              {
                padding: '1px 4px',
                borderRadius: '4px',
                fontWeight: '700',
                fontSize: '9.5px',
                background: t.isCurrentTab
                  ? '#2563eb'
                  : isOffline
                  ? 'rgba(225, 29, 72, 0.45)'
                  : 'rgba(255,255,255,0.14)',
                color: '#fff',
                flexShrink: '0',
              },
              slotText
            ),
            h(
              'span',
              {
                padding: '1px 5px',
                borderRadius: '4px',
                fontWeight: '700',
                fontSize: '9.5px',
                background: t.status.bg,
                color: t.status.color,
                whiteSpace: 'nowrap',
                flexShrink: '0',
              },
              `${t.status.icon} ${t.status.label}`
            ),
            h(
              'span',
              {
                flex: '1',
                color: '#cbd5e1',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
              `${t.title || '对话'}${apSuffix}${ageSuffix}`
            ),
            dismissBtn,
          ],
          t.isCurrentTab
            ? null
            : {
                title: isOffline
                  ? `${t.offlineReason || '标签页已失联'}（点击重新打开该对话）`
                  : '点击切换到该标签页',
              }
        );
        if (!t.isCurrentTab) {
          rowEl.addEventListener('click', (e) => {
            e.stopPropagation();
            if (isOffline) {
              openOfflineTabUrl(t, acc);
            } else {
              requestFocusTab(t.tabId);
            }
          });
        }
        return rowEl;
      });

      targetEl.appendChild(
        h(
          'div',
          {
            marginTop: '6px',
            paddingTop: '5px',
            borderTop: '1px solid rgba(255,255,255,0.1)',
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
          },
          [
            h(
              'div',
              { fontSize: '10px', fontWeight: '700', color: '#94a3b8' },
              `活跃标签页 (${accTabs.length})`
            ),
            ...tabRows,
          ]
        )
      );
    }

    if (acc.error) {
      targetEl.appendChild(
        h(
          'div',
          { color: '#fca5a5', fontSize: '10.5px', marginTop: '4px' },
          `最近异常：${acc.error}`
        )
      );
    }

    targetEl.appendChild(
      h(
        'div',
        {
          marginTop: '5px',
          fontSize: '9.5px',
          color: '#94a3b8',
          display: 'flex',
          justifyContent: 'space-between',
        },
        [
          h('span', null, `/u/${acc.index}`),
          h('span', null, `更新: ${updatedText}`),
        ]
      )
    );

    if (interactive) {
      const actionBtnBase = {
        flex: '1',
        minWidth: '50px',
        padding: '4px 6px',
        borderRadius: '6px',
        border: 'none',
        background: 'rgba(255,255,255,0.14)',
        color: '#f8fafc',
        fontSize: '10.5px',
        fontWeight: '600',
        cursor: 'pointer',
      };
      const btns = [
        h(
          'button',
          actionBtnBase,
          isLoading ? '刷新中…' : '↻ 刷新',
          { type: 'button', 'data-acc-action': 'refresh', 'data-acc-idx': acc.index }
        ),
        h(
          'button',
          actionBtnBase,
          'Usage↗',
          { type: 'button', 'data-acc-action': 'usage', 'data-acc-idx': acc.index }
        ),
      ];
      if (!isCurrent) {
        btns.push(
          h(
            'button',
            { ...actionBtnBase, background: 'rgba(56,189,248,0.22)', color: '#bae6fd' },
            '打开',
            { type: 'button', 'data-acc-action': 'open', 'data-acc-idx': acc.index }
          ),
          h(
            'button',
            {
              padding: '4px 7px',
              borderRadius: '6px',
              border: 'none',
              background: 'rgba(239,68,68,0.22)',
              color: '#fecaca',
              fontSize: '10.5px',
              fontWeight: '600',
              cursor: 'pointer',
            },
            '×',
            {
              type: 'button',
              'data-acc-action': 'remove',
              'data-acc-idx': acc.index,
              title: '从列表中移除此账号',
            }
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

  function renderDetailDrawer() {
    if (!detailDrawerEl) return;
    if (selectedDetailAccountIdx === null || uiLayoutState.collapsed) {
      detailDrawerEl.style.display = 'none';
      clearChildren(detailDrawerEl);
      return;
    }
    const accounts = getSortedRegisteredAccounts();
    const acc = accounts.find((a) => a.index === selectedDetailAccountIdx);
    if (!acc) {
      selectedDetailAccountIdx = null;
      detailDrawerEl.style.display = 'none';
      clearChildren(detailDrawerEl);
      return;
    }
    renderAccountDetailInto(detailDrawerEl, acc, true);
    detailDrawerEl.style.display = 'block';
    window.requestAnimationFrame(() => applyUIPosition(false));
  }

  function updateSortBarUI() {
    if (!sortBarEl) return;
    const btns = sortBarEl.querySelectorAll('button[data-sort-mode]');
    for (const b of btns) {
      const active = b.getAttribute('data-sort-mode') === accountSortMode;
      b.style.background = active ? '#2563eb' : 'rgba(255, 255, 255, 0.08)';
      b.style.color = active ? '#ffffff' : '#cbd5e1';
      b.style.border = active
        ? '1px solid rgba(96, 165, 250, 0.7)'
        : '1px solid rgba(255, 255, 255, 0.08)';
    }
  }

  function setAccountSortMode(mode) {
    if (!SORT_MODES.some((m) => m.key === mode)) return;
    accountSortMode = mode;
    saveAccountSortMode(mode);
    updateSortBarUI();
    updateUsageUI(true);
    log(`账号列表排序已切换为: ${mode}`);
  }

  function updateUsageUI(forceRender = false) {
    updateCollapsedPillUI();

    const accounts = getSortedRegisteredAccounts();
    const curIdx = getAccountIndex();
    const curAcc = accounts.find((a) => a.index === curIdx) || {
      index: curIdx,
      ...usageState,
    };
    const curEval5h = evaluateFiveHourBudget(curAcc);
    const curEvalWeek = evaluateWeeklyBudget(curAcc);

    if (currentFiveHourBtn) {
      currentFiveHourBtn.textContent = curEval5h.chipText;
      currentFiveHourBtn.style.background = curEval5h.color;
    }
    if (currentWeeklyBtn) {
      currentWeeklyBtn.textContent = curEvalWeek.chipText;
      currentWeeklyBtn.style.background = curEvalWeek.color;
    }

    if (!accountsListEl) return;

    const globalTabSummary = summarizeAllTabs(accounts);
    if (accountsHeaderEl) {
      clearChildren(accountsHeaderEl);
      accountsHeaderEl.appendChild(
        h('span', null, `账号 (${accounts.length}) · ${globalTabSummary.total} Tab`)
      );
      const badgeDefs = [
        { k: 'running', icon: '▶', color: '#5eead4', bg: 'rgba(15, 118, 110, 0.4)' },
        { k: 'done', icon: '✓', color: '#86efac', bg: 'rgba(21, 128, 61, 0.42)' },
        { k: 'paused', icon: '⏸', color: '#cbd5e1', bg: 'rgba(100, 116, 139, 0.4)' },
        { k: 'quota', icon: '⏳', color: '#d8b4fe', bg: 'rgba(124, 58, 237, 0.4)' },
        { k: 'stuck', icon: '⚠', color: '#fdba74', bg: 'rgba(217, 119, 6, 0.42)' },
        { k: 'limit', icon: '⛔', color: '#fca5a5', bg: 'rgba(194, 65, 12, 0.42)' },
        { k: 'offline', icon: '⚡', color: '#fda4af', bg: 'rgba(225, 29, 72, 0.44)' },
      ];
      const summaryBadges = [];
      for (const b of badgeDefs) {
        if (globalTabSummary[b.k] > 0) {
          summaryBadges.push(
            h(
              'span',
              {
                padding: '0.5px 4px',
                borderRadius: '4px',
                fontSize: '9.5px',
                fontWeight: '700',
                background: b.bg,
                color: b.color,
                fontVariantNumeric: 'tabular-nums',
              },
              `${b.icon}${globalTabSummary[b.k]}`
            )
          );
        }
      }
      if (summaryBadges.length > 0) {
        accountsHeaderEl.appendChild(
          h('span', { display: 'flex', alignItems: 'center', gap: '3px', flexWrap: 'wrap' }, summaryBadges)
        );
      }
    }

    // 计算渲染签名避免每秒无变化时重建 DOM（防止点击/滚动被打断）
    const nowForTabs = Date.now();
    const sigParts = accounts.map((acc) => {
      const e5 = evaluateFiveHourBudget(acc);
      const ew = evaluateWeeklyBudget(acc);
      const accTabs = getActiveTabsForAccount(acc, nowForTabs);
      const tabsSig = accTabs
        .map(
          (t) =>
            `${t.tabId}:${t.offline ? 'off' : 'on'}:${t.status.shortLabel}:${t.title || ''}:${
              t.autopilotCount || 0
            }`
        )
        .join(',');
      return [
        acc.index,
        e5.chipText,
        e5.color,
        ew.chipText,
        ew.color,
        loadingAccounts.has(acc.index) ? 1 : 0,
        selectedDetailAccountIdx === acc.index ? 1 : 0,
        tabsSig,
      ].join('|');
    });
    const nextSig = `${accountSortMode}::` + sigParts.join(';;');

    if (!forceRender && nextSig === lastAccountRenderSignature) {
      return;
    }
    lastAccountRenderSignature = nextSig;

    clearChildren(accountsListEl);

    for (const acc of accounts) {
      const isCurrent = acc.index === curIdx;
      const isSelected = selectedDetailAccountIdx === acc.index;
      const eval5h = evaluateFiveHourBudget(acc);
      const evalWeek = evaluateWeeklyBudget(acc);
      const accTabs = getActiveTabsForAccount(acc, nowForTabs);

      const row = document.createElement('div');
      row.setAttribute(UI_ATTR, `acc-row-${acc.index}`);
      Object.assign(row.style, {
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: '4px',
        padding: '5px 5px',
        borderRadius: '8px',
        border: isSelected
          ? '1px solid rgba(56, 189, 248, 0.85)'
          : isCurrent
          ? '1px solid rgba(255, 255, 255, 0.34)'
          : '1px solid rgba(255, 255, 255, 0.08)',
        background: isSelected
          ? 'rgba(56, 189, 248, 0.18)'
          : isCurrent
          ? 'rgba(255, 255, 255, 0.11)'
          : 'rgba(255, 255, 255, 0.04)',
        color: '#f8fafc',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        boxSizing: 'border-box',
        textAlign: 'left',
        userSelect: 'none',
        WebkitTapHighlightColor: 'transparent',
      });

      const topBar = document.createElement('div');
      Object.assign(topBar.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        width: '100%',
        cursor: 'pointer',
      });
      topBar.addEventListener('click', (e) => {
        e.stopPropagation();
        hideTooltip();
        selectedDetailAccountIdx = selectedDetailAccountIdx === acc.index ? null : acc.index;
        updateUsageUI(true);
      });

      const idxBadge = document.createElement('span');
      idxBadge.textContent = isCurrent ? `${acc.index}●` : `${acc.index}`;
      Object.assign(idxBadge.style, {
        minWidth: '22px',
        padding: '2px 4px',
        borderRadius: '6px',
        fontSize: '10.5px',
        fontWeight: '800',
        textAlign: 'center',
        background: isCurrent ? '#2563eb' : 'rgba(255, 255, 255, 0.14)',
        color: '#ffffff',
        flexShrink: '0',
        fontVariantNumeric: 'tabular-nums',
      });

      const chip5h = document.createElement('span');
      chip5h.textContent = eval5h.chipText;
      Object.assign(chip5h.style, {
        flex: '1',
        padding: '2.5px 4px',
        borderRadius: '6px',
        fontSize: '10px',
        fontWeight: '700',
        textAlign: 'center',
        background: eval5h.color,
        color: '#ffffff',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        fontVariantNumeric: 'tabular-nums',
      });

      const chipWeek = document.createElement('span');
      chipWeek.textContent = evalWeek.chipText;
      Object.assign(chipWeek.style, {
        flex: '1',
        padding: '2.5px 4px',
        borderRadius: '6px',
        fontSize: '10px',
        fontWeight: '700',
        textAlign: 'center',
        background: evalWeek.color,
        color: '#ffffff',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        fontVariantNumeric: 'tabular-nums',
      });

      topBar.appendChild(idxBadge);
      if (accTabs.length > 1) {
        topBar.appendChild(
          h(
            'span',
            {
              padding: '2px 4px',
              borderRadius: '5px',
              fontSize: '9.5px',
              fontWeight: '800',
              background: 'rgba(56, 189, 248, 0.25)',
              color: '#bae6fd',
              flexShrink: '0',
              fontVariantNumeric: 'tabular-nums',
            },
            `×${accTabs.length}`
          )
        );
      }
      topBar.appendChild(chip5h);
      topBar.appendChild(chipWeek);
      row.appendChild(topBar);

      // 展示该账号下每个活跃 Tab 的实时状态（运行中/生成中/已完成/暂停/限额/卡住）
      if (accTabs.length > 0) {
        const tabStrip = document.createElement('div');
        Object.assign(tabStrip.style, {
          display: 'flex',
          flexDirection: 'column',
          gap: '2.5px',
          width: '100%',
          paddingTop: '1px',
        });

        accTabs.forEach((t, tabIdx) => {
          const isOffline = Boolean(t.offline);
          const slotLabel = t.isCurrentTab ? '本页' : isOffline ? '离线' : `T${tabIdx + 1}`;
          const apText = t.autopilotCount > 0 ? ` #${t.autopilotCount}` : '';
          const baseTabBg = t.isCurrentTab
            ? 'rgba(37, 99, 235, 0.18)'
            : isOffline
            ? 'rgba(225, 29, 72, 0.16)'
            : 'rgba(15, 23, 42, 0.42)';
          const dismissBtn = isOffline
            ? h(
                'button',
                {
                  padding: '0 4px',
                  border: 'none',
                  borderRadius: '4px',
                  background: 'rgba(239, 68, 68, 0.26)',
                  color: '#fecaca',
                  fontSize: '9.5px',
                  fontWeight: '700',
                  cursor: 'pointer',
                  flexShrink: '0',
                  lineHeight: '1.35',
                },
                '×',
                { type: 'button', title: '确认已关闭并移除此失联记录' }
              )
            : null;
          if (dismissBtn) {
            dismissBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              dismissOfflineTab(acc.index, t.tabId);
            });
          }
          const tabLine = h(
            'div',
            {
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              width: '100%',
              padding: '2px 4px',
              borderRadius: '5px',
              background: baseTabBg,
              border: isOffline ? '1px dashed rgba(251, 113, 133, 0.45)' : 'none',
              cursor: t.isCurrentTab ? 'default' : 'pointer',
              transition: 'background 0.15s ease',
              boxSizing: 'border-box',
            },
            [
              h(
                'span',
                {
                  fontSize: '9px',
                  fontWeight: '700',
                  color: t.isCurrentTab ? '#93c5fd' : isOffline ? '#fda4af' : '#94a3b8',
                  flexShrink: '0',
                  minWidth: '20px',
                },
                slotLabel
              ),
              h(
                'span',
                {
                  padding: '0.5px 4px',
                  borderRadius: '4px',
                  fontSize: '9.5px',
                  fontWeight: '700',
                  background: t.status.bg,
                  color: t.status.color,
                  whiteSpace: 'nowrap',
                  flexShrink: '0',
                },
                `${t.status.icon}${t.status.shortLabel}`
              ),
              h(
                'span',
                {
                  flex: '1',
                  fontSize: '9.5px',
                  color: isOffline ? '#ffe4e6' : '#cbd5e1',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
                `${t.title || '对话'}${apText}`
              ),
              isOffline
                ? dismissBtn
                : !t.isCurrentTab
                ? h(
                    'span',
                    {
                      fontSize: '9.5px',
                      color: 'rgba(148, 163, 184, 0.75)',
                      flexShrink: '0',
                    },
                    '↗'
                  )
                : null,
            ],
            {
              title: `[账号 #${acc.index} · ${slotLabel}] ${t.status.label} | ${
                t.title || '对话'
              }${t.autopilotCount > 0 ? ` | 续跑 ${t.autopilotCount} 次` : ''}${
                t.isCurrentTab
                  ? ''
                  : isOffline
                  ? '（点击重新打开该对话，点 × 确认已关闭并移除）'
                  : '（点击直接切换到该 Tab）'
              }`,
            }
          );
          if (!t.isCurrentTab) {
            tabLine.addEventListener('mouseenter', () => {
              tabLine.style.background = isOffline
                ? 'rgba(225, 29, 72, 0.28)'
                : 'rgba(56, 189, 248, 0.24)';
            });
            tabLine.addEventListener('mouseleave', () => {
              tabLine.style.background = baseTabBg;
            });
            tabLine.addEventListener('click', (e) => {
              e.stopPropagation();
              if (isOffline) {
                openOfflineTabUrl(t, acc);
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
              tabLine.style.opacity = '0.55';
            });
            tabLine.addEventListener('dragend', () => {
              tabLine.style.opacity = '';
              tabLine.style.outline = '';
            });
            tabLine.addEventListener('dragover', (e) => {
              e.preventDefault();
              e.stopPropagation();
              tabLine.style.outline = '1px solid rgba(56, 189, 248, 0.85)';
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
        });

        row.appendChild(tabStrip);
      }

      row.addEventListener('mouseenter', () => {
        if (isDraggingUI || selectedDetailAccountIdx !== null) return;
        activeHoverAccountIdx = acc.index;
        renderTooltipForAccount(acc, row);
      });

      row.addEventListener('mouseleave', () => {
        if (activeHoverAccountIdx === acc.index) {
          hideTooltip();
        }
      });

      accountsListEl.appendChild(row);
    }

    renderDetailDrawer();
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
      // 忽略点击在内部按钮上的事件（仅针对展开顶栏）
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
      zIndex: '2147483646',
      display: 'none',
      background: 'rgba(2, 6, 23, 0.56)',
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
      zIndex: '2147483647',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
      boxSizing: 'border-box',
    });

    // 桌面悬停 Tooltip
    const tip = document.createElement('div');
    tip.setAttribute(UI_ATTR, 'tooltip');
    Object.assign(tip.style, {
      position: 'fixed',
      zIndex: '2147483647',
      display: 'none',
      width: '248px',
      padding: '10px 11px',
      borderRadius: '11px',
      background: 'rgba(15, 23, 42, 0.96)',
      backdropFilter: 'blur(10px)',
      border: '1px solid rgba(255, 255, 255, 0.14)',
      boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      pointerEvents: 'none',
      boxSizing: 'border-box',
    });
    document.body.appendChild(tip);
    tooltipEl = tip;

    // 1. 折叠态胶囊（贴边小胶囊：整颗可拖、轻点展开）
    const pill = document.createElement('div');
    pill.setAttribute(UI_ATTR, 'collapsed-pill');
    pill.title = '按住拖动位置，轻点展开面板';
    Object.assign(pill.style, {
      display: uiLayoutState.collapsed ? 'flex' : 'none',
      alignItems: 'center',
      gap: '4px',
      padding: '4px 6px',
      minHeight: '30px',
      maxWidth: 'calc(100vw - 16px)',
      borderRadius: '999px',
      background: 'rgba(18, 19, 24, 0.9)',
      backdropFilter: 'blur(8px)',
      border: '1px solid rgba(255, 255, 255, 0.2)',
      boxShadow: '0 4px 14px rgba(0, 0, 0, 0.46)',
      cursor: 'pointer',
      boxSizing: 'border-box',
      WebkitTapHighlightColor: 'transparent',
    });

    // 2. 展开态面板
    const expanded = document.createElement('div');
    expanded.setAttribute(UI_ATTR, 'expanded-box');
    Object.assign(expanded.style, {
      position: 'relative',
      display: uiLayoutState.collapsed ? 'none' : 'flex',
      flexDirection: 'column',
      alignItems: 'stretch',
      gap: '6px',
      padding: '7px',
      borderRadius: '13px',
      background: 'rgba(18, 19, 24, 0.9)',
      backdropFilter: 'blur(10px)',
      border: '1px solid rgba(255, 255, 255, 0.14)',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.46)',
      width: `${clampPanelWidth(uiLayoutState.width)}px`,
      maxHeight: 'calc(100dvh - 16px)',
      overflowY: 'auto',
      overscrollBehavior: 'contain',
      boxSizing: 'border-box',
    });

    // 顶栏（手机端大热区拖拽 + 折叠按钮）
    const headerBar = document.createElement('div');
    headerBar.setAttribute(UI_ATTR, 'header');
    Object.assign(headerBar.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '4px',
      minHeight: '28px',
      padding: '1px 2px',
      cursor: 'grab',
    });

    const dragTitle = document.createElement('div');
    dragTitle.setAttribute(UI_ATTR, 'drag-title');
    dragTitle.textContent = `⋮⋮ 当前 #${getAccountIndex()}`;
    Object.assign(dragTitle.style, {
      flex: '1',
      color: 'rgba(248, 250, 252, 0.9)',
      fontSize: '11.5px',
      fontWeight: '700',
      lineHeight: '26px',
      paddingLeft: '2px',
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
    });

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.setAttribute(UI_ATTR, 'collapse-btn');
    collapseBtn.textContent = '—';
    collapseBtn.title = '折叠悬浮面板为贴边小胶囊（所有页面同步）';
    Object.assign(collapseBtn.style, {
      width: '28px',
      height: '26px',
      padding: '0',
      borderRadius: '7px',
      border: 'none',
      color: '#ffffff',
      fontSize: '13px',
      fontWeight: '700',
      background: 'rgba(255, 255, 255, 0.14)',
      cursor: 'pointer',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: '0',
      userSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
    });
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setCollapsed(true);
    });

    const newChatBtn = document.createElement('button');
    newChatBtn.type = 'button';
    newChatBtn.setAttribute(UI_ATTR, 'new-chat-btn');
    newChatBtn.textContent = '+ 新对话';
    newChatBtn.title = '为当前页面账号打开新对话页面 (/app)';
    Object.assign(newChatBtn.style, {
      height: '26px',
      padding: '0 8px',
      borderRadius: '7px',
      border: 'none',
      color: '#ffffff',
      fontSize: '11px',
      fontWeight: '700',
      background: '#2563eb',
      cursor: 'pointer',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: '0',
      whiteSpace: 'nowrap',
      userSelect: 'none',
      WebkitTapHighlightColor: 'transparent',
    });
    newChatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openNewChatForAccount(getAccountIndex(), getAccountPrefix());
    });

    headerBar.appendChild(dragTitle);
    headerBar.appendChild(newChatBtn);
    headerBar.appendChild(collapseBtn);

    const baseBtnStyle = {
      width: '100%',
      padding: '6px 8px',
      borderRadius: '8px',
      border: 'none',
      color: '#ffffff',
      fontSize: '11px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontWeight: '600',
      cursor: 'pointer',
      transition: 'background 0.2s ease, opacity 0.15s ease',
      userSelect: 'none',
      whiteSpace: 'nowrap',
      textAlign: 'center',
      lineHeight: '1.25',
      boxSizing: 'border-box',
      WebkitTapHighlightColor: 'transparent',
    };

    // 顶部单行并排显示当前页面账号的 5h 与周额度（点击刷新所有账号额度）
    const curUsageRow = document.createElement('div');
    curUsageRow.setAttribute(UI_ATTR, 'current-usage-row');
    Object.assign(curUsageRow.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '5px',
      width: '100%',
    });

    const curUsageBtnStyle = {
      ...baseBtnStyle,
      width: 'auto',
      flex: '1',
      padding: '6px 5px',
      fontSize: '10.5px',
      fontWeight: '700',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      fontVariantNumeric: 'tabular-nums',
    };

    const cur5hBtn = document.createElement('button');
    cur5hBtn.type = 'button';
    cur5hBtn.setAttribute(UI_ATTR, 'current-usage-5h');
    cur5hBtn.title = '当前页面账号 5 小时额度（点击立即刷新全部账号额度）';
    Object.assign(cur5hBtn.style, curUsageBtnStyle, { background: '#475569' });
    cur5hBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      refreshUsage(true, true);
    });

    const curWeekBtn = document.createElement('button');
    curWeekBtn.type = 'button';
    curWeekBtn.setAttribute(UI_ATTR, 'current-usage-week');
    curWeekBtn.title = '当前页面账号周额度与重置时间（点击立即刷新全部账号额度）';
    Object.assign(curWeekBtn.style, curUsageBtnStyle, { background: '#475569' });
    curWeekBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      refreshUsage(true, true);
    });

    curUsageRow.appendChild(cur5hBtn);
    curUsageRow.appendChild(curWeekBtn);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute(UI_ATTR, 'toggle');
    btn.title = '点击切换当前标签页自动允许与定时刷新开关（快捷键：Alt + Shift + A）';
    Object.assign(btn.style, baseBtnStyle);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setEnabled(!enabled);
    });

    const apBtn = document.createElement('button');
    apBtn.type = 'button';
    apBtn.setAttribute(UI_ATTR, 'autopilot');
    Object.assign(apBtn.style, baseBtnStyle, { background: '#0f766e' });
    apBtn.addEventListener('click', (e) => {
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

    // 多账号额度区域
    const accSectionHeader = document.createElement('div');
    accSectionHeader.setAttribute(UI_ATTR, 'accounts-header');
    accSectionHeader.textContent = '账号额度 (1)';
    Object.assign(accSectionHeader.style, {
      fontSize: '10px',
      fontWeight: '700',
      color: 'rgba(148, 163, 184, 0.95)',
      padding: '2px 2px 0 2px',
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
    });

    const sortBar = document.createElement('div');
    sortBar.setAttribute(UI_ATTR, 'sort-bar');
    Object.assign(sortBar.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '4px',
      width: '100%',
    });
    for (const m of SORT_MODES) {
      const sBtn = document.createElement('button');
      sBtn.type = 'button';
      sBtn.textContent = m.label;
      sBtn.title = m.title;
      sBtn.setAttribute('data-sort-mode', m.key);
      Object.assign(sBtn.style, {
        flex: '1',
        padding: '3px 4px',
        borderRadius: '6px',
        fontSize: '10px',
        fontWeight: '700',
        cursor: 'pointer',
        transition: 'background 0.15s ease, color 0.15s ease',
        userSelect: 'none',
        WebkitTapHighlightColor: 'transparent',
      });
      sBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setAccountSortMode(m.key);
      });
      sortBar.appendChild(sBtn);
    }

    const accList = document.createElement('div');
    accList.setAttribute(UI_ATTR, 'accounts-list');
    Object.assign(accList.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
    });

    // 点击账号行后展开的内置详情抽屉（手机友好）
    const detailDrawer = document.createElement('div');
    detailDrawer.setAttribute(UI_ATTR, 'detail-drawer');
    Object.assign(detailDrawer.style, {
      display: 'none',
      padding: '8px',
      borderRadius: '9px',
      background: 'rgba(15, 23, 42, 0.92)',
      border: '1px solid rgba(56, 189, 248, 0.28)',
      boxSizing: 'border-box',
    });
    detailDrawer.addEventListener('click', (e) => {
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
    expanded.appendChild(curUsageRow);
    expanded.appendChild(btn);
    expanded.appendChild(apBtn);
    expanded.appendChild(accSectionHeader);
    expanded.appendChild(sortBar);
    expanded.appendChild(accList);
    expanded.appendChild(detailDrawer);

    container.appendChild(pill);
    container.appendChild(expanded);
    document.body.appendChild(container);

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
    collapseBtnEl = collapseBtn;
    resizeLeftHandleEl = resizeLeft;
    resizeRightHandleEl = resizeRight;
    currentFiveHourBtn = cur5hBtn;
    currentWeeklyBtn = curWeekBtn;
    toggleBtn = btn;
    autopilotBtn = apBtn;
    accountsHeaderEl = accSectionHeader;
    sortBarEl = sortBar;
    accountsListEl = accList;
    detailDrawerEl = detailDrawer;

    // 防止手机端轻点折叠胶囊后，浏览器延迟派发的穿透 click 误点到展开面板右上角的 ↗ / — 按钮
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
      applyUIPosition(uiLayoutState.collapsed);
    };
    window.addEventListener('resize', handleViewportChange);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleViewportChange);
    }

    updateSortBarUI();
    updateUsageUI(true);
    updateToggleUI();
    updateAutopilotUI();
    window.requestAnimationFrame(() => applyUIPosition(uiLayoutState.collapsed));
  }

  function registerShortcutsAndMenu() {
    if (IS_TOP && typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('新建当前账号对话 (+)', () => openNewChatForAccount());
      GM_registerMenuCommand('展开 / 折叠悬浮面板', () => setCollapsed(!uiLayoutState.collapsed));
      GM_registerMenuCommand('切换当前 Tab Auto Allow 开关', () => setEnabled(!enabled));
      GM_registerMenuCommand('切换当前 Tab Autopilot 自动续跑', () =>
        setAutopilotEnabled(!autopilotEnabled)
      );
      GM_registerMenuCommand('重置当前 Tab Autopilot 续跑计数/熔断', () =>
        resetAutopilotState('菜单手动重置')
      );
      GM_registerMenuCommand('手动刷新所有已打开账号额度', () => refreshUsage(true, true));
      GM_registerMenuCommand('清除所有已失联标签页记录', () => clearAllOfflineTabs());
      GM_registerMenuCommand('清空列表中的其他账号记录', () => clearOtherAccountsFromRegistry());
      GM_registerMenuCommand('打开当前账号用量页面 (Usage)', () => {
        window.open(getUsageUrl(), '_blank', 'noopener,noreferrer');
      });
      GM_registerMenuCommand('重置悬浮栏位置', () => {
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
      });
    }

    window.addEventListener('keydown', (e) => {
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

  function handleTabActivated(source = 'visibilitychange') {
    const now = Date.now();
    if (now - lastTabActivatedAt < 1500) return;
    lastTabActivatedAt = now;

    // 切回前台时同步最新的共享位置/折叠状态、心跳与多账号额度
    syncUILayoutFromStorage();
    upsertCurrentTabHeartbeat(false);
    void reconcileLiveTabsWithLocks(true);
    updateUsageUI(true);

    if (!IS_TOP || !CONFIG.enableAutoRefresh || !enabled || !isChatPage()) return;
    if (refreshMode === 'quota_wait') return;

    if (refreshMode === 'stuck_watch') {
      nextRefreshAt = now + CONFIG.stuckRefreshIntervalMs;
      refreshQueuedByGlobal = false;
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

  function startAutoRefreshLoop() {
    if (!IS_TOP || !CONFIG.enableAutoRefresh) return;

    tabActivatedListeners.add(handleTabActivated);
    tickRafVisibilityProbe();

    let wasChatPage = isChatPage();
    nextRefreshAt = Date.now() + CONFIG.normalRefreshIntervalMs;

    window.setInterval(() => {
      tickRafVisibilityProbe();
      syncCurrentTabStatusIfChanged();
      void reconcileLiveTabsWithLocks(false);
      updateUsageUI(false);
      checkAutoResetRefresh();

      if (dragTitleEl) {
        const expected = `⋮⋮ 当前 #${getAccountIndex()}`;
        if (dragTitleEl.textContent !== expected) {
          dragTitleEl.textContent = expected;
        }
      }

      const onChatPage = isChatPage();

      if (!enabled) {
        wasChatPage = onChatPage;
        refreshMode = 'normal';
        refreshQueuedByGlobal = false;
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
          log(`检测到已进入非对话页面（${window.location.pathname}），自动暂停定时刷新`);
        }
        wasChatPage = false;
        refreshMode = 'normal';
        refreshQueuedByGlobal = false;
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

    const markClosing = () => {
      upsertCurrentTabHeartbeat(true);
      broadcastTabClosed();
    };
    window.addEventListener('pagehide', markClosing);
    window.addEventListener('beforeunload', markClosing);

    window.setInterval(() => {
      upsertCurrentTabHeartbeat(false);
    }, CONFIG.accountHeartbeatIntervalMs);

    refreshUsage(false, true);
    window.setInterval(() => {
      refreshUsage(false, true);
    }, CONFIG.usageRefreshIntervalMs);
  }

  function init() {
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

    scheduleScan();
    window.setInterval(() => {
      if (enabled) scanAndClick();
    }, CONFIG.fallbackIntervalMs);

    log(
      `已启动 v2.19.0（账号: #${getAccountIndex()}，TabID: ${TAB_ID}，状态: ${
        enabled ? 'ON' : 'OFF'
      }，常规刷新: ${CONFIG.normalRefreshIntervalMs / 60000}m，全局跨 Tab 限流: 每 ${
        CONFIG.globalRefreshCooldownMs / 60000
      }m 最多 1 个，Autopilot 续跑: ${
        autopilotEnabled ? `ON (${autopilotCount}/${CONFIG.autopilotMaxContinues})` : 'OFF'
      }）`
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();