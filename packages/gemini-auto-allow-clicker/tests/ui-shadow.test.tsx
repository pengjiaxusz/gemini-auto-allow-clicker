import { describe, expect, it } from 'vitest';
import { createShadowPreactMount } from '../src/ui/shadowHost';
import { StatusBadge } from '../src/ui/StatusBadge';

describe('Preact + Shadow DOM 悬浮 UI 隔离挂载', () => {
  it('能够在 ShadowRoot 内正确渲染状态徽章并彻底卸载', () => {
    const mount = createShadowPreactMount('data-gemini-auto-allow-ui', '.gaac-badge { color: #fff; }', document.body);
    mount.update(<StatusBadge label="等子任务" color="#facc15" count={2} />);

    expect(mount.host.getAttribute('data-gemini-auto-allow-ui')).toBe('shadow-host');
    expect(mount.shadow.querySelector('style')?.textContent).toContain('.gaac-badge');
    expect(mount.shadow.textContent).toContain('等子任务');
    expect(mount.shadow.textContent).toContain('2');

    mount.unmount();
    expect(document.body.contains(mount.host)).toBe(false);
  });
});
