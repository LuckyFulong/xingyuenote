import { Bookmark24Regular, CheckmarkCircle24Regular, Info24Regular, Warning24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';

export type CalloutKind = 'info' | 'tip' | 'warn' | 'important';

export const CALLOUT_COLORS: Record<CalloutKind, string> = {
  info: '#0f6cbd',
  tip: '#0e7a5c',
  warn: '#d97706',
  important: '#7a60db',
};

export function CalloutIcon({ kind, size = 15 }: { kind: CalloutKind; size?: number }) {
  const color = CALLOUT_COLORS[kind] ?? CALLOUT_COLORS.info;
  switch (kind) {
    case 'tip':
      return <FluentIcon icon={CheckmarkCircle24Regular} size={size} style={{ color, flex: 'none' }} />;
    case 'warn':
      return <FluentIcon icon={Warning24Regular} size={size} style={{ color, flex: 'none' }} />;
    case 'important':
      return <FluentIcon icon={Bookmark24Regular} size={size} style={{ color, flex: 'none' }} />;
    default:
      return <FluentIcon icon={Info24Regular} size={size} style={{ color, flex: 'none' }} />;
  }
}
