import { describe, expect, it } from 'vitest';
import { compareSemver } from '../src/core/semver';
import {
  extractGeminiContinueUrl,
  isChatPath,
  isNewChatPath,
  normalizePinnedSessionUrl,
  sanitizeGeminiUrl,
} from '../src/core/url';

describe('版本比较与 URL 校验（TypeScript 模块）', () => {
  it('compareSemver 正确处理多位数与前缀', () => {
    expect(compareSemver('3.0.0', '2.31.2')).toBe(1);
    expect(compareSemver('v2.10.0', '2.9.9')).toBe(1);
    expect(compareSemver('3.0.0', '3.0.0')).toBe(0);
    expect(compareSemver('2.31.2', '3.0.0')).toBe(-1);
  });

  it('路由与 URL 校验拒绝非 gemini.google.com 域名', () => {
    expect(isNewChatPath('/app')).toBe(true);
    expect(isNewChatPath('/u/3/app/')).toBe(true);
    expect(isChatPath('/u/3/app/abc123')).toBe(true);
    expect(isChatPath('/u/3/app')).toBe(false);

    expect(sanitizeGeminiUrl('https://gemini.google.com/u/1/app/abc', 'fallback')).toBe(
      'https://gemini.google.com/u/1/app/abc',
    );
    expect(sanitizeGeminiUrl('https://evil.example.com/app', 'fallback')).toBe('fallback');
    expect(sanitizeGeminiUrl('javascript:alert(1)', 'fallback')).toBe('fallback');

    expect(normalizePinnedSessionUrl('https://gemini.google.com/u/1/app/abc/?hl=zh')).toBe(
      'https://gemini.google.com/u/1/app/abc',
    );
    expect(
      extractGeminiContinueUrl('?continue=https%3A%2F%2Fgemini.google.com%2Fu%2F2%2Fapp%2Fxyz'),
    ).toBe('https://gemini.google.com/u/2/app/xyz');
    expect(extractGeminiContinueUrl('?continue=https%3A%2F%2Fevil.com%2Fx')).toBe(
      'https://gemini.google.com/app',
    );
  });
});
