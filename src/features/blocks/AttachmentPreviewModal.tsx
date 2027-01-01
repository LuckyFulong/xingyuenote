import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownload24Regular,
  Checkmark24Regular,
  Copy24Regular,
  Dismiss24Regular,
  Open24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';

export interface AttachmentPreviewModalProps {
  name: string;
  mode: 'text' | 'pdf';
  text?: string;
  url?: string;
  nativeShell: boolean;
  onOpenNative: () => void;
  onDownload: () => void;
  onClose: () => void;
}

function fallbackCopyText(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  ta.style.opacity = '0';
  ta.style.userSelect = 'text';
  document.body.appendChild(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    ta.remove();
  }
  return ok;
}

export function AttachmentPreviewModal({
  name,
  mode,
  text,
  url,
  nativeShell,
  onOpenNative,
  onDownload,
  onClose,
}: AttachmentPreviewModalProps) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (
        mode === 'text'
        && (e.ctrlKey || e.metaKey)
        && !e.shiftKey
        && !e.altKey
        && e.key.toLowerCase() === 'a'
        && preRef.current
      ) {
        e.preventDefault();
        e.stopPropagation();
        const range = document.createRange();
        range.selectNodeContents(preRef.current);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [mode, onClose]);

  const markCopied = () => {
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1500);
  };

  const handleCopy = () => {
    const value = text ?? '';
    const write = navigator.clipboard?.writeText?.(value);
    if (write) {
      void write.then(markCopied).catch(() => {
        if (fallbackCopyText(value)) markCopied();
      });
    } else if (fallbackCopyText(value)) {
      markCopied();
    }
  };

  return createPortal(
    <div
      className="overlay"
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div
        className="attachment-preview-dialog fluent-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`预览：${name}`}
      >
        <div className="dialog-head">
          <h2>{name}</h2>
          <div style={{ display: 'inline-flex', gap: 6 }}>
            {mode === 'text' && (
              <button type="button" className="btn compact" onClick={handleCopy}>
                <FluentIcon icon={copied ? Checkmark24Regular : Copy24Regular} size={14} /> {copied ? '已复制' : '复制'}
              </button>
            )}
            {nativeShell && (
              <button type="button" className="btn compact" onClick={onOpenNative}>
                <FluentIcon icon={Open24Regular} size={14} /> 用系统应用打开
              </button>
            )}
            <button type="button" className="btn compact" onClick={onDownload}>
              <FluentIcon icon={ArrowDownload24Regular} size={14} /> 下载
            </button>
            <button type="button" className="icon-btn" aria-label="关闭预览" onClick={onClose}>
              <FluentIcon icon={Dismiss24Regular} size={16} />
            </button>
          </div>
        </div>
        <div className="attachment-preview-body">
          {mode === 'pdf' && url ? (
            <iframe
              className="attachment-pdf-frame"
              src={url}
              title={name}
            />
          ) : (
            <pre ref={preRef} className="attachment-text-pre" tabIndex={0}>{text ?? ''}</pre>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
