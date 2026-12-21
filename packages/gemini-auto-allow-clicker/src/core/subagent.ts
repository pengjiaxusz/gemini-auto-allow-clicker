import type { ActiveSubagentIndicator, SubagentTextMatch } from '../types/domain';

// 原生子智能体运行指示器与界面中断挂起态检测模块（支持简繁中文、英文及带总数后缀变体）

export const THOUGHT_CONTAINER_SELECTOR =
  'model-thoughts, .model-thoughts, [data-test-id*="thought" i], .thoughts-container, spark-thinking-steps, .spark-thinking-container';

export const NATIVE_SUBAGENT_STATUS_ROW_SELECTOR = 'remy-subagents-status-row, .subagents-status-row';

export const THINKING_HEADER_SELECTOR =
  'spark-thinking-steps .thinking-header, .spark-thinking-container .thinking-header';

export const RESPONSE_MARKDOWN_SELECTOR = 'message-content .markdown, .model-response-text .markdown';

export const NATIVE_SUBAGENT_RUNNING_PATTERNS: readonly RegExp[] = [
  /^(\d+)\s*[个個]\s*(?:子智能[体體]|子智慧體|子代理程式|子代理|子任[务務])\s*(?:正在[运運]行|正在[执執]行|[运運]行中|[执執]行中)(?:\s*[（(]\s*(?:共|总计|總計)\s*\d+\s*[个個]?\s*[）)])?$/i,
  /^(?:子智能[体體]|子智慧體|子代理程式|子代理|子任[务務])\s*(?:正在[运運]行|正在[执執]行|[运運]行中|[执執]行中)(?:\s*[（(]\s*(?:共|总计|總計)\s*\d+\s*[个個]?\s*[）)])?$/i,
  /^(\d+)\s*(?:(?:of|\/)\s*\d+\s+)?sub[- ]?agents?\s+(?:(?:is|are)\s+)?running(?:\s*\(\s*(?:of\s+\d+|\d+\s+total|total\s+\d+)\s*\))?$/i,
  /^sub[- ]?agents?\s+(?:(?:is|are)\s+)?running(?:\s*\(\s*(?:of\s+\d+|\d+\s+total|total\s+\d+)\s*\))?$/i,
];

export const NATIVE_SUBAGENT_COMPLETED_PATTERNS: readonly RegExp[] = [
  /^(?:所有|全部|\d+\s*[个個])?\s*(?:子智能[体體]|子智慧體|子代理程式|子代理|子任[务務])\s*(?:均)?(?:已[完终終]成|已[结結]束)/i,
  /^(?:all\s+|\d+\s+)?sub[- ]?agents?\s+(?:have\s+)?(?:completed|finished|done)/i,
];

export const INTERRUPTED_PENDING_HEADER_PATTERNS: readonly RegExp[] = [
  /task\s+processing\s+was\s+interrupted\s+and\s+remains\s+pending/i,
  /processing\s+was\s+interrupted\s+and\s+remains\s+pending/i,
  /任[务務][处處]理(?:已|被)?中[断斷].*(?:待[处處]理|挂起|掛起|等待)/,
];

export interface SubagentRootLike {
  querySelectorAll?: (selector: string) => Iterable<Element> | ArrayLike<Element>;
}

export function normalizeSubagentIndicatorText(raw: unknown): string {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchNativeSubagentRunningText(raw: unknown): SubagentTextMatch | null {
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

export function matchNativeSubagentCompletedText(raw: unknown): boolean {
  const text = normalizeSubagentIndicatorText(raw);
  if (!text || text.length > 80) return false;
  return NATIVE_SUBAGENT_COMPLETED_PATTERNS.some((re) => re.test(text));
}

export function matchInterruptedPendingHeaderText(raw: unknown): boolean {
  const text = normalizeSubagentIndicatorText(raw);
  if (!text || text.length > 160) return false;
  return INTERRUPTED_PENDING_HEADER_PATTERNS.some((re) => re.test(text));
}

export function isThoughtElement(el: Element | null | undefined): boolean {
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(el.closest(THOUGHT_CONTAINER_SELECTOR));
}

export function isElementVisibleForResponse(el: Element | null | undefined): boolean {
  if (!el || !el.isConnected) return false;
  if ((el as HTMLElement).hidden) return false;
  if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) {
        return false;
      }
    } catch {
      // 忽略跨文档样式读取异常
    }
  }
  return true;
}

export function extractReadableNodeText(el: Element | null | undefined): string {
  if (!el) return '';
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.innerText === 'string') {
    const trimmedInner = htmlEl.innerText.trim();
    if (trimmedInner) return trimmedInner;
  }
  return String(el.textContent || '').trim();
}

// 在实时 DOM 节点上递归提取可读文本并跳过排除容器，避免离屏 cloneNode 导致 innerText 退化为无换行 textContent
export function extractReadableTextExcluding(
  el: Element | null | undefined,
  excludedSelector: string,
): string {
  if (!el || !isElementVisibleForResponse(el)) return '';
  if (excludedSelector && typeof el.matches === 'function' && el.matches(excludedSelector)) {
    return '';
  }
  const hasExcludedDescendant =
    Boolean(excludedSelector) &&
    (typeof el.querySelector === 'function'
      ? Boolean(el.querySelector(excludedSelector))
      : typeof el.querySelectorAll === 'function'
        ? el.querySelectorAll(excludedSelector).length > 0
        : false);
  if (!hasExcludedDescendant) {
    return extractReadableNodeText(el);
  }

  const parts: string[] = [];
  const rawChildren: ArrayLike<Node | Element> =
    el.childNodes && el.childNodes.length > 0 ? el.childNodes : el.children || [];
  for (let i = 0; i < rawChildren.length; i += 1) {
    const child = rawChildren[i];
    if (!child) continue;
    const nodeType = (child as Node).nodeType;
    if (nodeType === 3) {
      const text = String(child.textContent || '').trim();
      if (text) parts.push(text);
      continue;
    }
    if (
      nodeType === 1 ||
      typeof (child as Element).matches === 'function' ||
      typeof (child as Element).querySelectorAll === 'function'
    ) {
      const childText = extractReadableTextExcluding(child as Element, excludedSelector);
      if (childText) parts.push(childText);
    }
  }
  return parts.join('\n').trim();
}

function isVisibleModelTurnNode(el: Element | null | undefined, uiAttr: string): boolean {
  if (!el || !isElementVisibleForResponse(el)) return false;
  if (el.closest?.(`[${uiAttr}]`)) return false;
  if (el.closest?.('user-query, [data-message-author-role="user"]')) return false;
  if (isThoughtElement(el)) return false;
  return true;
}

export function getLatestVisibleModelTurnContainer(
  roots: Iterable<SubagentRootLike>,
  uiAttr: string,
): Element | null {
  const turnSelectors = [
    'model-response',
    '[data-test-id="model-response"]',
    '[data-message-author-role="model"]',
  ];
  for (const turnSel of turnSelectors) {
    let latest: Element | null = null;
    for (const root of roots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      const nodes = Array.from(root.querySelectorAll(turnSel));
      for (const el of nodes) {
        if (!isVisibleModelTurnNode(el, uiAttr)) continue;
        latest = el;
      }
    }
    if (latest) return latest;
  }
  return null;
}

export function getActiveUserTurnModelContainers(
  roots: Iterable<SubagentRootLike>,
  uiAttr: string,
): Element[] {
  // 同一非空用户轮次下，子智能体中途回传会插入空 user-query 与新的 model-response；
  // 收集最后一条非空用户消息之后的全部可见 model-response，避免漏检挂在前段回复上的指示器。
  const timelineSelector =
    'user-query, [data-message-author-role="user"], model-response, [data-test-id="model-response"], [data-message-author-role="model"]';
  const timeline: Array<{ kind: 'user' | 'model'; el: Element }> = [];
  let hasNonEmptyUserQuery = false;

  for (const root of roots) {
    if (!root || typeof root.querySelectorAll !== 'function') continue;
    const nodes = Array.from(root.querySelectorAll(timelineSelector));
    for (const el of nodes) {
      const tag = String(el.tagName || '').toLowerCase();
      const role = typeof el.getAttribute === 'function' ? el.getAttribute('data-message-author-role') : '';
      const isUser = tag === 'user-query' || role === 'user';
      if (isUser) {
        if (!isElementVisibleForResponse(el) || el.closest?.(`[${uiAttr}]`)) continue;
        const text = normalizeSubagentIndicatorText(extractReadableNodeText(el));
        if (text) {
          hasNonEmptyUserQuery = true;
          timeline.push({ kind: 'user', el });
        }
        continue;
      }
      if (!isVisibleModelTurnNode(el, uiAttr)) continue;
      timeline.push({ kind: 'model', el });
    }
  }

  if (hasNonEmptyUserQuery) {
    const activeTurns: Element[] = [];
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      if (timeline[i].kind === 'user') break;
      activeTurns.unshift(timeline[i].el);
    }
    if (activeTurns.length > 0) return activeTurns;
  }

  const latestTurn = getLatestVisibleModelTurnContainer(roots, uiAttr);
  return latestTurn ? [latestTurn] : [];
}

export function isIgnoredSubagentCandidate(
  el: Element | null | undefined,
  activeTurnSet: Set<Element> | null,
  uiAttr: string,
): boolean {
  if (!el || !isElementVisibleForResponse(el)) return true;
  if (el.closest?.(`[${uiAttr}]`)) return true;
  if (el.closest?.('user-query, [data-message-author-role="user"]')) return true;
  if (isThoughtElement(el)) return true;
  // 排除正文 markdown 段落，避免模型回复正文提及“1 个子智能体正在运行”时误报
  if (el.closest?.('.markdown')) return true;
  if (activeTurnSet && activeTurnSet.size > 0 && typeof el.closest === 'function') {
    const parentTurn = el.closest(
      'model-response, [data-test-id="model-response"], [data-message-author-role="model"]',
    );
    if (parentTurn && !activeTurnSet.has(parentTurn)) return true;
  }
  return false;
}

function hasNonEmptyTurnMarkdown(turn: Element, uiAttr: string): boolean {
  if (typeof turn.querySelectorAll !== 'function') return false;
  const markdownNodes = Array.from(turn.querySelectorAll(RESPONSE_MARKDOWN_SELECTOR));
  for (const el of markdownNodes) {
    if (!isElementVisibleForResponse(el)) continue;
    if (el.closest?.(`[${uiAttr}]`) || isThoughtElement(el)) continue;
    if (normalizeSubagentIndicatorText(extractReadableNodeText(el))) {
      return true;
    }
  }
  return false;
}

function inspectTurnSubagentStatusRows(
  turn: Element,
  uiAttr: string,
): { hasAnyRow: boolean; hasCompletedRow: boolean } {
  if (typeof turn.querySelectorAll !== 'function') {
    return { hasAnyRow: false, hasCompletedRow: false };
  }
  let hasAnyRow = false;
  let hasCompletedRow = false;
  const rows = Array.from(turn.querySelectorAll(NATIVE_SUBAGENT_STATUS_ROW_SELECTOR));
  for (const row of rows) {
    if (!isElementVisibleForResponse(row) || row.closest?.(`[${uiAttr}]`)) continue;
    hasAnyRow = true;
    if (matchNativeSubagentCompletedText(extractReadableNodeText(row))) {
      hasCompletedRow = true;
    }
  }
  return { hasAnyRow, hasCompletedRow };
}

export function detectInterruptedPendingTurn(
  latestTurn: Element | null | undefined,
  uiAttr: string,
): ActiveSubagentIndicator | null {
  if (!latestTurn || typeof latestTurn.querySelectorAll !== 'function') return null;

  // 若最新一轮已经产出非空正文或本条自带“所有子智能体均已完成”状态行，则不再视为中断挂起态
  if (hasNonEmptyTurnMarkdown(latestTurn, uiAttr)) return null;
  const rowState = inspectTurnSubagentStatusRows(latestTurn, uiAttr);
  if (rowState.hasCompletedRow) return null;

  const subagentCards = Array.from(latestTurn.querySelectorAll('.subagent-content')).filter(
    (el) => isElementVisibleForResponse(el) && !el.closest?.(`[${uiAttr}]`),
  );
  const subagentMainLines =
    subagentCards.length > 0
      ? []
      : Array.from(latestTurn.querySelectorAll('.subagent-main-line')).filter(
          (el) => isElementVisibleForResponse(el) && !el.closest?.(`[${uiAttr}]`),
        );
  const subagentCount = subagentCards.length || subagentMainLines.length;

  // 1. 主信号：思考步骤头部出现“Task processing was interrupted and remains pending.”
  // 注意：内部文本 span 带有 aria-hidden="true"，因此仅校验外层 .thinking-header 可见性并读取 textContent
  const headers = Array.from(latestTurn.querySelectorAll(THINKING_HEADER_SELECTOR));
  for (const header of headers) {
    if (!isElementVisibleForResponse(header) || header.closest?.(`[${uiAttr}]`)) continue;
    const headerText = normalizeSubagentIndicatorText(header.textContent);
    if (matchInterruptedPendingHeaderText(headerText)) {
      return {
        type: 'waiting_subagent',
        source: 'native',
        count: subagentCount > 0 ? subagentCount : null,
        reason:
          subagentCount > 0
            ? `界面中断待同步（${subagentCount} 个子智能体运行中）`
            : '界面中断待同步（后台任务挂起）',
        interruptedPending: true,
      };
    }
  }

  // 2. 兜底信号：容器仍挂 processing-state-visible、本条无子智能体状态行、且存在可见子智能体卡片
  // 无论 .subagent-drawer 是否已有过程日志，均视为后台任务仍挂起待同步
  const hasProcessingVisible =
    Array.from(latestTurn.querySelectorAll('.processing-state-visible')).length > 0;

  if (hasProcessingVisible && !rowState.hasAnyRow && subagentCount > 0) {
    return {
      type: 'waiting_subagent',
      source: 'native',
      count: subagentCount,
      reason: `界面中断待同步（${subagentCount} 个子智能体运行中）`,
      interruptedPending: true,
    };
  }

  return null;
}

export function detectActiveSubagentIndicator(
  roots: Iterable<SubagentRootLike>,
  uiAttr: string,
): ActiveSubagentIndicator | null {
  const rootList = Array.from(roots);

  // 1. 优先扫描 Gemini 原生实时子智能体状态行组件
  const nativeStatusRows: Element[] = [];
  for (const root of rootList) {
    if (!root || typeof root.querySelectorAll !== 'function') continue;
    const rows = Array.from(root.querySelectorAll(NATIVE_SUBAGENT_STATUS_ROW_SELECTOR));
    for (const el of rows) {
      if (isIgnoredSubagentCandidate(el, null, uiAttr)) continue;
      nativeStatusRows.push(el);
    }
  }
  for (let i = nativeStatusRows.length - 1; i >= 0; i -= 1) {
    const matched = matchNativeSubagentRunningText(extractReadableNodeText(nativeStatusRows[i]));
    if (matched) {
      return {
        type: 'waiting_subagent',
        source: 'native',
        count: matched.count,
        reason: matched.text,
      };
    }
  }

  const activeTurns = getActiveUserTurnModelContainers(rootList, uiAttr);
  const activeTurnSet = new Set(activeTurns);
  const candidates: Element[] = [];

  // 2. 扫描当前用户轮次内全部可见回复容器的非 markdown 状态节点
  for (const turn of activeTurns) {
    if (!turn || typeof turn.querySelectorAll !== 'function') continue;
    const nodes = Array.from(turn.querySelectorAll('span, div, p, button, [role="status"], [aria-live]'));
    for (const el of nodes) {
      if (isIgnoredSubagentCandidate(el, activeTurnSet, uiAttr)) continue;
      candidates.push(el);
    }
  }

  // 3. 兜底扫描 model-response 外层的原生状态栏
  const globalSelectors = '[class*="subagent" i], [data-test-id*="subagent" i], [role="status"], [aria-live]';
  for (const root of rootList) {
    if (!root || typeof root.querySelectorAll !== 'function') continue;
    const nodes = Array.from(root.querySelectorAll(globalSelectors));
    for (const el of nodes) {
      if (isIgnoredSubagentCandidate(el, activeTurnSet, uiAttr)) continue;
      candidates.push(el);
    }
  }

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const matched = matchNativeSubagentRunningText(extractReadableNodeText(candidates[i]));
    if (matched) {
      return {
        type: 'waiting_subagent',
        source: 'native',
        count: matched.count,
        reason: matched.text,
      };
    }
  }

  // 4. 兜底检测 Gemini 前端流中断挂起但后台仍在运行的特殊态（避免误判为本轮结束）
  if (activeTurns.length > 0) {
    const interruptedPending = detectInterruptedPendingTurn(activeTurns[activeTurns.length - 1], uiAttr);
    if (interruptedPending) {
      return interruptedPending;
    }
  }

  return null;
}
