import type { ReactNode } from 'react';

export function IconButton({
  active,
  title,
  ariaLabel,
  onClick,
  onDoubleClick,
  disabled,
  compact,
  children,
}: {
  active?: boolean;
  title: string;
  ariaLabel?: string;
  onClick: () => void;
  onDoubleClick?: () => void;
  disabled?: boolean;
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`ribbon-btn${compact ? ' toolbar-icon-button' : ''}${active ? ' is-active' : ''}`}
      title={title}
      aria-label={ariaLabel ?? title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      {children}
    </button>
  );
}

export function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ribbon-group">
      <div className="ribbon-group-body">{children}</div>
      <div className="ribbon-group-label">{label}</div>
    </div>
  );
}
