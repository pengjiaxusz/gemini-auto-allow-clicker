// Gemini 路由判断与安全 URL 规范化工具

export function isNewChatPath(pathname: string): boolean {
  return /^\/(?:u\/\d+\/)?app\/?$/i.test(pathname);
}

export function isChatPath(pathname: string): boolean {
  return /^\/(?:u\/\d+\/)?app\/[^/?#]+/i.test(pathname);
}

export function sanitizeGeminiUrl(rawUrl: unknown, fallbackUrl = ''): string {
  const candidate = String(rawUrl || '').trim();
  if (!candidate) return fallbackUrl;
  try {
    const parsed = new URL(candidate, 'https://gemini.google.com');
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return fallbackUrl;
    if (parsed.hostname !== 'gemini.google.com') return fallbackUrl;
    return parsed.href;
  } catch {
    return fallbackUrl;
  }
}

export function normalizePinnedSessionUrl(rawUrl: unknown, fallbackUrl = ''): string {
  const safe = sanitizeGeminiUrl(rawUrl, fallbackUrl);
  if (!safe) return '';
  try {
    const parsed = new URL(safe);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

export function extractGeminiContinueUrl(searchStr: string): string {
  try {
    const params = new URLSearchParams(searchStr);
    const raw = params.get('continue') || '';
    if (!raw) return 'https://gemini.google.com/app';
    const parsed = new URL(raw);
    if (parsed.hostname === 'gemini.google.com') return parsed.href;
  } catch {
    // 忽略异常查询参数并回退默认地址
  }
  return 'https://gemini.google.com/app';
}
