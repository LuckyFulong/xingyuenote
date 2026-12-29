import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Dismiss24Regular } from '@fluentui/react-icons';
import { FluentIcon } from './FluentIcon';

export interface ImageCaptionDialogProps {
  open: boolean;
  initialValue: string;
  onSave: (value: string) => void;
  onClose: () => void;
}

export function ImageCaptionDialog({
  open,
  initialValue,
  onSave,
  onClose,
}: ImageCaptionDialogProps) {
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (open) setValue(initialValue);
  }, [open, initialValue]);

  if (!open) return null;

  const commit = () => {
    onSave(value);
    onClose();
  };

  return createPortal(
    <div
      className="overlay"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="ocr-dialog caption-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="编辑图片备注"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog-head">
          <h2>编辑图片备注</h2>
          <button
            type="button"
            className="icon-btn"
            title="关闭"
            aria-label="关闭"
            onClick={onClose}
          >
            <FluentIcon icon={Dismiss24Regular} size={16} />
          </button>
        </div>
        <div className="dialog-body">
          <p className="setting-note" style={{ marginTop: 0, marginBottom: 10 }}>
            为图片添加简短说明或关键词，支持全文搜索与画廊检索（留空保存可清除备注）。
          </p>
          <input
            type="text"
            className="caption-dialog-input"
            aria-label="图片备注"
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commit();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              }
            }}
            placeholder="例如：实验装置示意图 / 关键结论截图…"
          />
        </div>
        <div className="ocr-dialog-foot" style={{ justifyContent: 'flex-end' }}>
          <div className="ocr-dialog-foot-group">
            <button type="button" className="btn compact" onClick={onClose}>
              取消
            </button>
            <button type="button" className="btn compact primary" onClick={commit}>
              保存
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
