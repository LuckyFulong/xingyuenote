import { useRef, type ReactNode } from 'react';
import { Dismiss24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { useDialogFocusTrap } from './MobileDrawer';

export function MobileBottomSheet({
  open,
  onClose,
  ariaLabel,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  title?: string;
  children: ReactNode;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(open, sheetRef, onClose);
  if (!open) return null;

  return (
    <div className="mobile-sheet-backdrop" onClick={onClose}>
      <div
        ref={sheetRef}
        tabIndex={-1}
        className="mobile-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mobile-sheet-handle" />
        {title && (
          <div className="mobile-sheet-header">
            <div className="mobile-sheet-title">{title}</div>
            <button type="button" className="mobile-sheet-close" aria-label="关闭" onClick={onClose}>
              <FluentIcon icon={Dismiss24Regular} size={16} />
            </button>
          </div>
        )}
        {children}
        <button type="button" className="mobile-sheet-item mobile-sheet-cancel" onClick={onClose}>
          取消
        </button>
      </div>
    </div>
  );
}
