import { render } from 'preact';

// 统一悬浮面板内的谷歌人机验证恢复条（取代旧版独立蓝色弹窗）

export interface GoogleVerifyBannerProps {
  attempts: number;
  paused: boolean;
  navigating: boolean;
  countdownText: string;
  onJumpNow: () => void;
  onTogglePause: () => void;
}

export function GoogleVerifyBanner({
  attempts,
  paused,
  navigating,
  countdownText,
  onJumpNow,
  onTogglePause,
}: GoogleVerifyBannerProps) {
  const statusLabel = navigating
    ? '正在跳回 Gemini...'
    : paused
    ? `谷歌验证 · 已暂停（第 ${attempts} 次）`
    : `谷歌验证 · ${countdownText} 后跳回（第 ${attempts} 次）`;

  return (
    <div
      data-gaac-verify-banner="1"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px 10px',
        borderRadius: '9px',
        background: 'rgba(251, 146, 60, 0.14)',
        border: '1px solid rgba(251, 146, 60, 0.38)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          fontSize: '11.5px',
          fontWeight: '600',
          color: '#fed7aa',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: '7px',
            height: '7px',
            borderRadius: '999px',
            background: '#fb923c',
            flexShrink: '0',
          }}
        />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {statusLabel}
        </span>
      </div>
      <div style={{ display: 'flex', gap: '6px' }}>
        <button
          type="button"
          onClick={onJumpNow}
          style={{
            flex: '1',
            padding: '4px 8px',
            borderRadius: '7px',
            border: '1px solid rgba(56, 189, 248, 0.45)',
            background: 'rgba(37, 99, 235, 0.85)',
            color: '#fff',
            fontSize: '11px',
            fontWeight: '600',
            cursor: 'pointer',
          }}
        >
          立即跳回
        </button>
        <button
          type="button"
          onClick={onTogglePause}
          style={{
            flex: '1',
            padding: '4px 8px',
            borderRadius: '7px',
            border: '1px solid rgba(255, 255, 255, 0.16)',
            background: paused ? 'rgba(15, 118, 110, 0.85)' : 'rgba(255, 255, 255, 0.08)',
            color: '#f8fafc',
            fontSize: '11px',
            fontWeight: '600',
            cursor: 'pointer',
          }}
        >
          {paused ? '恢复倒计时' : '暂停跳回'}
        </button>
      </div>
    </div>
  );
}

export function renderGoogleVerifyBanner(container: HTMLElement, props: GoogleVerifyBannerProps | null): void {
  if (!props) {
    render(null, container);
    container.style.display = 'none';
    return;
  }
  container.style.display = 'block';
  render(<GoogleVerifyBanner {...props} />, container);
}
