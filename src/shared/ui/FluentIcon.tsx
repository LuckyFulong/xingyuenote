import { useEffect } from 'react';
import type { FluentIcon as FluentIconComponent } from '@fluentui/react-icons';
import './FluentIcon.css';

export type FluentBadgeTone =
  | 'accent'
  | 'azure'
  | 'emerald'
  | 'amber'
  | 'coral'
  | 'violet'
  | 'teal'
  | 'slate'
  | 'danger';

export interface FluentIconProps {
  icon: FluentIconComponent;
  filledIcon?: FluentIconComponent;
  active?: boolean;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export function FluentIcon({
  icon: RegularIcon,
  filledIcon: FilledIcon,
  active = false,
  size = 18,
  className = '',
  style,
}: FluentIconProps) {
  const Resolved = active && FilledIcon ? FilledIcon : RegularIcon;
  return (
    <Resolved
      aria-hidden="true"
      focusable="false"
      className={className ? `fluent-glyph ${className}` : 'fluent-glyph'}
      style={{ width: size, height: size, ...style }}
    />
  );
}

export function ListTodoIcon({
  size = 20,
  className = '',
  style,
}: {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `fluent-glyph lucide-list-todo ${className}` : 'fluent-glyph lucide-list-todo'}
      style={{ width: size, height: size, ...style }}
    >
      <path d="M13 5h8" />
      <path d="M13 12h8" />
      <path d="M13 19h8" />
      <path d="m3 17 2 2 4-4" />
      <rect x="3" y="4" width="6" height="6" rx="1" />
    </svg>
  );
}

export interface FluentBadgeIconProps {
  regular: FluentIconComponent;
  filled?: FluentIconComponent;
  tone?: FluentBadgeTone;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  variant?: 'soft' | 'solid';
  active?: boolean;
  className?: string;
}

const BADGE_GLYPH_PX: Record<NonNullable<FluentBadgeIconProps['size']>, number> = {
  xs: 15,
  sm: 17,
  md: 19,
  lg: 22,
};

export function FluentBadgeIcon({
  regular: RegularIcon,
  filled: FilledIcon,
  tone = 'accent',
  size = 'md',
  variant = 'soft',
  active = false,
  className = '',
}: FluentBadgeIconProps) {
  const glyphPx = BADGE_GLYPH_PX[size];
  const glyphStyle = { width: glyphPx, height: glyphPx };

  return (
    <span
      aria-hidden="true"
      data-tone={tone}
      data-size={size}
      data-variant={variant}
      className={`fluent-badge-icon${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
    >
      {variant === 'soft' && FilledIcon && (
        <FilledIcon className="fluent-badge-layer fluent-badge-layer--fill" style={glyphStyle} aria-hidden="true" focusable="false" />
      )}
      <RegularIcon
        className="fluent-badge-layer fluent-badge-layer--stroke"
        style={glyphStyle}
        aria-hidden="true"
        focusable="false"
      />
    </span>
  );
}

const TONE_GRADIENTS: ReadonlyArray<{ id: string; start: string; end: string }> = [
  { id: 'fui-grad-azure', start: '#0f6cbd', end: '#3898ff' },
  { id: 'fui-grad-emerald', start: '#0c7053', end: '#20b68a' },
  { id: 'fui-grad-amber', start: '#a66000', end: '#e8981c' },
  { id: 'fui-grad-coral', start: '#c23f33', end: '#f07163' },
  { id: 'fui-grad-violet', start: '#6348c4', end: '#9780f5' },
  { id: 'fui-grad-teal', start: '#08727d', end: '#1da9b8' },
  { id: 'fui-grad-slate', start: '#425063', end: '#6c7c93' },
  { id: 'fui-grad-danger', start: '#b8251a', end: '#e55447' },
];

export function FluentGradientDefs() {
  useEffect(() => {
    document.documentElement.dataset.fuiGradients = '1';
    return () => {
      delete document.documentElement.dataset.fuiGradients;
    };
  }, []);

  return (
    <svg className="fluent-gradient-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        {TONE_GRADIENTS.map(({ id, start, end }) => (
          <linearGradient key={id} id={id} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={start} />
            <stop offset="100%" stopColor={end} />
          </linearGradient>
        ))}
      </defs>
    </svg>
  );
}
