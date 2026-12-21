import { describe, expect, it, vi } from 'vitest';
import { renderGoogleVerifyBanner } from '../src/ui/components/GoogleVerifyBanner';

describe('统一面板内 Preact 谷歌人机验证恢复条', () => {
  it('展示简短谷歌验证倒计时并响应立即跳回与暂停切换', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onJumpNow = vi.fn();
    const onTogglePause = vi.fn();

    renderGoogleVerifyBanner(host, {
      attempts: 2,
      paused: false,
      navigating: false,
      countdownText: '1:25',
      onJumpNow,
      onTogglePause,
    });

    expect(host.style.display).toBe('block');
    expect(host.textContent).toContain('谷歌验证');
    expect(host.textContent).toContain('1:25');
    expect(host.textContent).toContain('第 2 次');

    const buttons = host.querySelectorAll('button');
    expect(buttons.length).toBe(2);
    buttons[0].click();
    buttons[1].click();
    expect(onJumpNow).toHaveBeenCalledTimes(1);
    expect(onTogglePause).toHaveBeenCalledTimes(1);

    // 传入 null 时卸载并隐藏容器
    renderGoogleVerifyBanner(host, null);
    expect(host.style.display).toBe('none');
    host.remove();
  });
});
