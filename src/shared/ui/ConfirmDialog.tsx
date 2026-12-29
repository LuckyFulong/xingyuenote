import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Dismiss24Regular } from '@fluentui/react-icons';
import { FluentIcon } from './FluentIcon';

interface DialogRequest {
  kind: 'confirm' | 'prompt';
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  defaultValue?: string;
  placeholder?: string;
  resolve: (value: boolean | string | null) => void;
}

const nativeConfirm = typeof window !== 'undefined' ? window.confirm : null;
const nativePrompt = typeof window !== 'undefined' ? window.prompt : null;

let listener: ((req: DialogRequest | null) => void) | null = null;
let pendingReq: DialogRequest | null = null;

function openRequest(req: DialogRequest) {
  if (pendingReq) {
    pendingReq.resolve(pendingReq.kind === 'confirm' ? false : null);
  }
  pendingReq = req;
  listener?.(req);
}

export function confirmDialog(
  input: string | { title?: string; message: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean },
): Promise<boolean> {
  const opts = typeof input === 'string' ? { message: input } : input;
  // Preserve compatibility with tests that monkey-patch window.confirm.
  if (typeof window !== 'undefined' && nativeConfirm && window.confirm !== nativeConfirm) {
    return Promise.resolve(Boolean(window.confirm(opts.message)));
  }
  return new Promise<boolean>((resolve) => {
    openRequest({
      kind: 'confirm',
      title: opts.title ?? '请确认操作',
      message: opts.message,
      confirmLabel: opts.confirmLabel ?? '确定',
      cancelLabel: opts.cancelLabel ?? '取消',
      danger: opts.danger ?? true,
      resolve: (v) => resolve(Boolean(v)),
    });
  });
}

export function promptDialog(opts: {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
}): Promise<string | null> {
  if (typeof window !== 'undefined' && nativePrompt && window.prompt !== nativePrompt) {
    return Promise.resolve(window.prompt(opts.title, opts.defaultValue));
  }
  return new Promise<string | null>((resolve) => {
    openRequest({
      kind: 'prompt',
      title: opts.title,
      message: opts.message,
      defaultValue: opts.defaultValue ?? '',
      placeholder: opts.placeholder ?? '',
      confirmLabel: opts.confirmLabel ?? '确定',
      cancelLabel: '取消',
      resolve: (v) => resolve(typeof v === 'string' ? v : null),
    });
  });
}

export function ConfirmDialog() {
  const [req, setReq] = useState<DialogRequest | null>(pendingReq);
  const [inputVal, setInputVal] = useState('');
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    listener = (next) => {
      setReq(next);
      setInputVal(next?.defaultValue ?? '');
    };
    return () => {
      if (listener) listener = null;
    };
  }, []);

  useEffect(() => {
    if (!req) return;
    if (req.kind === 'prompt') inputRef.current?.focus();
    else confirmBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const cur = pendingReq;
        pendingReq = null;
        setReq(null);
        cur?.resolve(cur.kind === 'confirm' ? false : null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [req]);

  if (!req) return null;

  const finish = (value: boolean | string | null) => {
    const cur = pendingReq;
    pendingReq = null;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setReq(null);
    cur?.resolve(value);
  };

  return createPortal(
    <div className="overlay" style={{ zIndex: 1400 }} onMouseDown={() => finish(req.kind === 'confirm' ? false : null)}>
      <form
        className="fluent-dialog confirm-dialog"
        role={req.kind === 'confirm' ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby="app-confirm-title"
        style={{ width: 'min(400px, calc(100vw - 32px))' }}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          finish(req.kind === 'confirm' ? true : inputVal);
        }}
      >
        <div className="dialog-head">
          <h2 id="app-confirm-title">{req.title}</h2>
          <button
            type="button"
            className="icon-btn xs"
            aria-label="关闭"
            onClick={() => finish(req.kind === 'confirm' ? false : null)}
          >
            <FluentIcon icon={Dismiss24Regular} size={15} />
          </button>
        </div>
        <div className="dialog-body" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {req.message && <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-secondary)' }}>{req.message}</p>}
          {req.kind === 'prompt' && (
            <input
              ref={inputRef}
              className="lock-input mobile-dialog-input"
              value={inputVal}
              placeholder={req.placeholder}
              onChange={(e) => setInputVal(e.target.value)}
            />
          )}
          <div className="button-row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn"
              onClick={() => finish(req.kind === 'confirm' ? false : null)}
            >
              {req.cancelLabel}
            </button>
            <button
              ref={confirmBtnRef}
              type="submit"
              className={`btn ${req.danger ? 'danger' : 'primary'}`}
            >
              {req.confirmLabel}
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
