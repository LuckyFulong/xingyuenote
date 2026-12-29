import type React from 'react';
import {
  ArrowMaximizeVertical20Regular,
  ArrowMinimizeVertical20Regular,
  CheckboxChecked20Regular,
  Highlight20Regular,
  PaintBucket20Regular,
  TableCellsMerge20Regular,
  TableCellsSplit20Regular,
  TableDeleteColumn20Regular,
  TableDeleteRow20Regular,
  TextBulletListLtr20Regular,
  TextNumberListLtr20Regular,
  type FluentIcon,
} from '@fluentui/react-icons';
import './ToolbarIcons.css';

function FontColorGlyph() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-fui-icon=""
      className="toolbar-icon"
      style={{ width: 20, height: 20 }}
      viewBox="0 0 20 20"
      fill="none"
    >
      <path d="M5.6 12.8 10 3.6l4.4 9.2" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7 10h6" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

/** Word / OneNote classic 45-degree wide Format Painter brush (20x20 pixel-aligned). */
export function FormatPainterIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-fui-icon=""
      className="toolbar-icon toolbar-icon--painter"
      style={{ width: 20, height: 20 }}
      viewBox="0 0 20 20"
      fill="none"
    >
      <path
        d="m11.6 3.1 5.3 5.3-2.6 2.6-5.3-5.3 2.6-2.6Z"
        className="toolbar-painter-bristles"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <path
        d="m13.5 5 1.5 1.5M12.1 6.4l1.5 1.5"
        className="toolbar-painter-bristle-lines"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      <path
        d="m9 5.7 5.3 5.3-1.7 1.7a1.5 1.5 0 0 1-2.12 0L8.8 11l-3.6 4.7a1.35 1.35 0 0 1-2.06.12 1.35 1.35 0 0 1 .12-2.06L8 10.2 7.3 9.5a1.5 1.5 0 0 1 0-2.12L9 5.7Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Folded-corner note page + accent-colored chain link for internal page links (20x20). */
export function PageLinkIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-fui-icon=""
      className="toolbar-icon toolbar-icon--page-link"
      style={{ width: 20, height: 20 }}
      viewBox="0 0 20 20"
      fill="none"
    >
      <path
        d="M6 2a2 2 0 0 0-2 2v8.5h1.2V4a.8.8 0 0 1 .8-.8h4v3.3c0 .83.67 1.5 1.5 1.5h3.3v8a.8.8 0 0 1-.8.8h-2.9v1.2H14a2 2 0 0 0 2-2V7.41c0-.4-.16-.78-.44-1.06l-3.91-3.91A1.5 1.5 0 0 0 10.59 2H6zm8.6 5H11.5a.3.3 0 0 1-.3-.3V3.4L14.6 7z"
        fill="currentColor"
      />
      <path
        d="M4.2 14.3a2.2 2.2 0 0 0 0 4.4h1M8.2 14.3h1a2.2 2.2 0 0 1 0 4.4h-1M5.2 16.5h3"
        className="toolbar-page-link-chain"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ClearFormatIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-fui-icon=""
      className="toolbar-icon toolbar-icon--clear"
      style={{ width: 20, height: 20 }}
      viewBox="0 0 20 20"
      fill="none"
    >
      <path d="M2.6 13.5 6.4 4.2l3.8 9.3" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 10.6h4.8" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
      <path
        d="m11 12.4 3.4-3.4a1.3 1.3 0 0 1 1.8 0l1.3 1.3a1.3 1.3 0 0 1 0 1.8l-2.6 2.6h-2.8l-1.1-1.1a1.1 1.1 0 0 1 0-1.2Z"
        className="toolbar-clear-eraser"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Duotone-highlight insert row/column icons (Office 365 / Fluent style). */
export function InsertRowAboveIcon({ className = '', style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" className={className || 'toolbar-icon'} style={style ?? { width: 20, height: 20 }} viewBox="0 0 24 24" fill="none">
      <rect className="toolbar-icon-hl" x="3.5" y="4" width="17" height="5" rx="1.2" strokeWidth="1.55" />
      <rect x="3.5" y="11.5" width="17" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.55" />
      <path d="M9.5 11.5V20M15 11.5V20M3.5 15.8h17" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

export function InsertRowBelowIcon({ className = '', style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" className={className || 'toolbar-icon'} style={style ?? { width: 20, height: 20 }} viewBox="0 0 24 24" fill="none">
      <rect x="3.5" y="4" width="17" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.55" />
      <path d="M9.5 4v8.5M15 4v8.5M3.5 8.2h17" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      <rect className="toolbar-icon-hl" x="3.5" y="15" width="17" height="5" rx="1.2" strokeWidth="1.55" />
    </svg>
  );
}

export function InsertColumnLeftIcon({ className = '', style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" className={className || 'toolbar-icon'} style={style ?? { width: 20, height: 20 }} viewBox="0 0 24 24" fill="none">
      <rect className="toolbar-icon-hl" x="4" y="3.5" width="5" height="17" rx="1.2" strokeWidth="1.55" />
      <rect x="11.5" y="3.5" width="8.5" height="17" rx="1.2" stroke="currentColor" strokeWidth="1.55" />
      <path d="M11.5 9.5H20M11.5 15H20M15.8 3.5v17" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

export function InsertColumnRightIcon({ className = '', style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" className={className || 'toolbar-icon'} style={style ?? { width: 20, height: 20 }} viewBox="0 0 24 24" fill="none">
      <rect x="4" y="3.5" width="8.5" height="17" rx="1.2" stroke="currentColor" strokeWidth="1.55" />
      <path d="M4 9.5h8.5M4 15h8.5M8.2 3.5v17" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      <rect className="toolbar-icon-hl" x="15" y="3.5" width="5" height="17" rx="1.2" strokeWidth="1.55" />
    </svg>
  );
}

type IconComponent = FluentIcon | ((props: { className?: string; style?: React.CSSProperties }) => React.ReactElement);

export function ToolbarIcon({ icon: Icon, className = '', size = 20 }: { icon: IconComponent; className?: string; size?: number }) {
  return (
    <Icon
      aria-hidden="true"
      focusable="false"
      className={className ? `toolbar-icon ${className}` : 'toolbar-icon'}
      style={{ width: size, height: size }}
    />
  );
}

export function ColorToolbarIcon({
  kind, color, barClass = '',
}: {
  kind: 'text' | 'highlight' | 'fill';
  color?: string;
  barClass?: string;
}) {
  return (
    <span aria-hidden="true" className={`toolbar-color-icon toolbar-color-icon--${kind}`}>
      {kind === 'text'
        ? <FontColorGlyph />
        : <ToolbarIcon icon={kind === 'highlight' ? Highlight20Regular : PaintBucket20Regular} size={18} />}
      <span className={`toolbar-color-bar ${barClass}`} style={color ? { background: color } : undefined} />
    </span>
  );
}

export function TableMergeIcon() {
  return <ToolbarIcon icon={TableCellsMerge20Regular} />;
}

export function TableSplitIcon() {
  return <ToolbarIcon icon={TableCellsSplit20Regular} />;
}

export const TodoListIcon = CheckboxChecked20Regular;
export const BulletListIcon = TextBulletListLtr20Regular;
export const OrderedListIcon = TextNumberListLtr20Regular;

export const DeleteRowIcon = TableDeleteRow20Regular;
export const DeleteColumnIcon = TableDeleteColumn20Regular;
export const IncreaseRowHeightIcon = ArrowMaximizeVertical20Regular;
export const DecreaseRowHeightIcon = ArrowMinimizeVertical20Regular;

/** High-contrast vertical Insert Space icon (Variant A: top/bottom boundaries + dashed rail + dual arrow). */
export function InsertSpaceIcon({ size = 20, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-fui-icon=""
      className={className ? `toolbar-icon ${className}` : 'toolbar-icon'}
      style={{ width: size, height: size }}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3.5 3.5h13" />
      <path d="M3.5 16.5h13" />
      <path d="M4.5 10h2.5M13 10h2.5" strokeDasharray="1.5 2" opacity="0.65" />
      <path d="M10 6v8" />
      <path d="M7.5 8L10 5.5 12.5 8" />
      <path d="M7.5 12l2.5 2.5 2.5-2.5" />
    </svg>
  );
}

/** High-contrast vertical Collapse Space icon (top/bottom inward arrows compressing to center rail). */
export function CollapseSpaceIcon({ size = 20, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-fui-icon=""
      className={className ? `toolbar-icon ${className}` : 'toolbar-icon'}
      style={{ width: size, height: size }}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3.5 10h13" strokeDasharray="2 1.8" />
      <path d="M10 2.5v5" />
      <path d="M7.5 5.3L10 7.8l2.5-2.5" />
      <path d="M10 17.5v-5" />
      <path d="M7.5 14.7L10 12.2l2.5 2.5" />
    </svg>
  );
}

/** Crisp 18x18 duotone alignment & distribution icons for the multi-select floating toolbar. */
export function AlignLeftCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M3.5 3v14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="6.5" y="4.5" width="9.5" height="4" rx="1.2" fill="currentColor" opacity="0.88" />
      <rect x="6.5" y="11.5" width="6.5" height="4" rx="1.2" fill="currentColor" opacity="0.52" />
    </svg>
  );
}

export function AlignCenterHCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M10 2.5v15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="4" y="4.5" width="12" height="4" rx="1.2" fill="currentColor" opacity="0.88" />
      <rect x="6" y="11.5" width="8" height="4" rx="1.2" fill="currentColor" opacity="0.52" />
    </svg>
  );
}

export function AlignRightCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M16.5 3v14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="4" y="4.5" width="9.5" height="4" rx="1.2" fill="currentColor" opacity="0.88" />
      <rect x="7" y="11.5" width="6.5" height="4" rx="1.2" fill="currentColor" opacity="0.52" />
    </svg>
  );
}

export function AlignTopCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M3 3.5h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="4.5" y="6.5" width="4" height="9.5" rx="1.2" fill="currentColor" opacity="0.88" />
      <rect x="11.5" y="6.5" width="4" height="6.5" rx="1.2" fill="currentColor" opacity="0.52" />
    </svg>
  );
}

export function AlignMiddleVCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M2.5 10h15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="4.5" y="4" width="4" height="12" rx="1.2" fill="currentColor" opacity="0.88" />
      <rect x="11.5" y="6" width="4" height="8" rx="1.2" fill="currentColor" opacity="0.52" />
    </svg>
  );
}

export function AlignBottomCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M3 16.5h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="4.5" y="4" width="4" height="9.5" rx="1.2" fill="currentColor" opacity="0.88" />
      <rect x="11.5" y="7" width="4" height="6.5" rx="1.2" fill="currentColor" opacity="0.52" />
    </svg>
  );
}

export function DistributeHCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M3 3.5v13M17 3.5v13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="7.5" y="5" width="5" height="10" rx="1.2" fill="currentColor" opacity="0.82" />
    </svg>
  );
}

export function DistributeVCrispIcon() {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d="M3.5 3h13M3.5 17h13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="5" y="7.5" width="10" height="5" rx="1.2" fill="currentColor" opacity="0.82" />
    </svg>
  );
}

/** Word-style table cell vertical alignment icons (Scheme A: crisp horizontal text lines). */
export function CellAlignTopIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M3.5 3.5h13" opacity="0.45" />
      <path d="M4.5 6.5h11M6.5 9.5h7" />
    </svg>
  );
}

export function CellAlignMiddleIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M4.5 8h11M6.5 11.5h7" />
    </svg>
  );
}

export function CellAlignBottomIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" data-fui-icon="" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M4.5 10.5h11M6.5 13.5h7" />
      <path d="M3.5 16.5h13" opacity="0.45" />
    </svg>
  );
}
