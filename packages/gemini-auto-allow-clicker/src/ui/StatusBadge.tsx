// Preact 状态徽章组件，用于 Shadow DOM 悬浮状态提示与组件化演进

export interface StatusBadgeProps {
  label: string;
  color: string;
  count?: number | null;
}

export function StatusBadge({ label, color, count }: StatusBadgeProps) {
  return (
    <span class="gaac-badge" style={{ '--gaac-dot-color': color } as Record<string, string>}>
      <span class="gaac-badge-dot" aria-hidden="true" />
      <span class="gaac-badge-label">{label}</span>
      {typeof count === 'number' && count > 0 ? <span class="gaac-badge-count">{count}</span> : null}
    </span>
  );
}
