import type { SentinelParseResult } from '../types/domain';

// Autopilot 哨兵解析与回合状态识别模块

export const SENTINEL_PATTERNS = {
  continue: [
    /^[\[【]\s*自动托管继续(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/,
    /^[\[【]\s*AUTOPILOT\s+CONTINUE(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/i,
    /^AUTOPILOT_CONTINUE(?:\s*[:：-]\s*(.+))?$/i,
  ],
  done: [
    /^[\[【]\s*自动托管完成(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/,
    /^[\[【]\s*AUTOPILOT\s+DONE(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/i,
    /^AUTOPILOT_DONE(?:\s*[:：-]\s*(.+))?$/i,
  ],
  turnDone: [
    /^[\[【]\s*已完成(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/,
    /^[\[【]\s*DONE(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/i,
  ],
  waitingSubagent: [
    /^[\[【]\s*等待子任务(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/,
    /^[\[【]\s*WAITING\s+SUBAGENT(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/i,
    /^[\[【]\s*WAITING_FOR_SUBAGENTS(?:\s*[:：-]\s*([^\r\n\]】]+))?\s*[\]】]$/i,
    /^WAITING_FOR_SUBAGENTS(?:\s*[:：-]\s*(.+))?$/i,
  ],
  needsUser: [
    /^[\[【]\s*待人工(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/,
    /^[\[【]\s*NEEDS\s+USER(?:[：:]\s*([^\r\n\]】]+))?\s*[\]】]$/i,
  ],
} as const;

export const UNFINISHED_HANDOFF_PATTERNS: readonly RegExp[] = [
  /下一轮(?:继续|再|将|会)/,
  /(?:接着|继续)(?:推进|处理|执行|排查|完成|修|做|查|看)/,
  /下一步(?:将|会|继续|去|准备)/,
  /接下来(?:将|会|继续|去|准备)/,
  /待(?:继续|后续|下轮|下一轮)/,
  /尚未(?:完成|结束|收尾)/,
  /还没(?:做完|完成|结束|收尾)/,
  /(?:in\s+the\s+next\s+(?:turn|step)|next\s+step\s+is|continuing\s+with|will\s+continue)/i,
];

export function cleanSentinelCandidateLine(line: string): string {
  return String(line || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/^[*_`>~]+/, '')
    .replace(/[*_`~]+$/, '')
    .trim();
}

export function parseLastLineSentinel(
  text: string,
  allowMissingFallback = false,
): SentinelParseResult | null {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => cleanSentinelCandidateLine(line))
    .filter(Boolean);
  if (lines.length === 0) return null;

  const inspectLines = lines.slice(-3).reverse();
  for (const candidate of inspectLines) {
    for (const re of SENTINEL_PATTERNS.done) {
      const m = candidate.match(re);
      if (m) return { type: 'done', rawLine: candidate, reason: (m[1] || '').trim() };
    }
    for (const re of SENTINEL_PATTERNS.continue) {
      const m = candidate.match(re);
      if (m) return { type: 'continue', rawLine: candidate, reason: (m[1] || '').trim() };
    }
    for (const re of SENTINEL_PATTERNS.waitingSubagent) {
      const m = candidate.match(re);
      if (m) return { type: 'waiting_subagent', rawLine: candidate, reason: (m[1] || '').trim() };
    }
    for (const re of SENTINEL_PATTERNS.needsUser) {
      const m = candidate.match(re);
      if (m) return { type: 'needs_user', rawLine: candidate, reason: (m[1] || '').trim() };
    }
    for (const re of SENTINEL_PATTERNS.turnDone) {
      const m = candidate.match(re);
      if (m) return { type: 'turn_done', rawLine: candidate, reason: (m[1] || '').trim() };
    }
  }

  if (allowMissingFallback) {
    const tailText = lines.slice(-6).join('\n');
    for (const re of UNFINISHED_HANDOFF_PATTERNS) {
      if (re.test(tailText)) {
        return {
          type: 'continue',
          rawLine: lines[lines.length - 1],
          reason: '检测到未完待续交接信号',
          fallback: true,
        };
      }
    }
  }

  return null;
}
