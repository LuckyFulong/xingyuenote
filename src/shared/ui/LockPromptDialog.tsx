import { useEffect, useRef, useState } from 'react';
import { Dismiss24Regular, LockClosed24Regular } from '@fluentui/react-icons';
import { FluentIcon } from './FluentIcon';
import { useStore } from '../../store';
import './Dialogs.css';

export function LockPromptDialog() {
  const target = useStore((s) => s.lockPromptTarget);
  const openLockPrompt = useStore((s) => s.openLockPrompt);
  const setTargetLock = useStore((s) => s.setTargetLock);
  const clearTargetLock = useStore((s) => s.clearTargetLock);
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [hint, setHint] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const targetName = target
    ? (target.kind === 'section'
        ? sections.find((s) => s.id === target.id)?.name
        : pages.find((p) => p.id === target.id)?.title) ?? ''
    : '';

  const closePrompt = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    openLockPrompt(null);
  };

  useEffect(() => {
    if (!target) return;
    setPassword('');
    setConfirm('');
    setHint('');
    setError('');
    setSubmitting(false);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        openLockPrompt(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [target, openLockPrompt]);

  if (!target) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!password.trim()) {
      setError('请输入密码');
      return;
    }
    if (target.mode === 'clear') {
      try {
        const ok = await useStore.getState().unlockTarget(target.kind, target.id, password);
        if (!ok) {
          setError('密码不正确，无法移除保护');
          return;
        }
        clearTargetLock(target.kind, target.id);
      } catch (err) {
        setError(err instanceof Error ? err.message : '无法验证密码');
      }
      return;
    }
    if (password.length < 2) {
      setError('密码长度至少为 2 位');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setSubmitting(true);
    try {
      await setTargetLock(target.kind, target.id, password, hint);
    } catch (err) {
      setError(err instanceof Error ? err.message : '设置密码锁失败');
    } finally {
      setSubmitting(false);
    }
  };

  const isMobile = typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell'));

  return (
    <div className={`overlay${isMobile ? ' is-mobile-sheet-overlay' : ''}`} onMouseDown={closePrompt}>
      <div
        className={`settings-dialog lock-prompt-dialog${isMobile ? ' is-mobile-sheet' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lock-dialog-title"
        style={isMobile ? undefined : { width: 380, maxWidth: 'calc(100vw - 32px)' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {isMobile && <div className="mobile-sheet-grab" aria-hidden="true" />}
        <div className="dialog-head">
          <h2 id="lock-dialog-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FluentIcon icon={LockClosed24Regular} size={isMobile ? 18 : 16} />
            {target.mode === 'clear'
              ? `移除${target.kind === 'section' ? '分区' : '页面'}密码保护`
              : `设置${target.kind === 'section' ? '分区' : '页面'}密码锁`}
          </h2>
          <button type="button" className={isMobile ? 'mobile-link-picker-close' : 'icon-btn'} aria-label="关闭" onClick={closePrompt}>
            <FluentIcon icon={Dismiss24Regular} size={isMobile ? 18 : 16} />
          </button>
        </div>

        <form className="lock-prompt-form" onSubmit={(e) => void submit(e)}>
          <p className="setting-note" style={{ margin: 0, overflowWrap: 'anywhere' }}>
            目标{target.kind === 'section' ? '分区' : '页面'}：<strong style={{ overflowWrap: 'anywhere' }}>{targetName || '未命名'}</strong>
          </p>
          <p className="setting-note" style={{ margin: 0, fontSize: 12 }}>
            说明：已启用 AES-256-GCM 端到端加密（PBKDF2-SHA256 10万次派生），受保护内容在本地数据库、备份和云端同步中均以密文保存；请牢记密码，遗忘后无法恢复密文。
          </p>
          <label className="lock-field">
            <span>{target.mode === 'clear' ? '验证当前密码' : '设置密码'}</span>
            <input
              ref={inputRef}
              type="password"
              value={password}
              placeholder="输入密码…"
              onChange={(e) => { setPassword(e.target.value); setError(''); }}
            />
          </label>
          {target.mode !== 'clear' && (
            <>
              <label className="lock-field">
                <span>确认密码</span>
                <input
                  type="password"
                  value={confirm}
                  placeholder="再次输入密码…"
                  onChange={(e) => { setConfirm(e.target.value); setError(''); }}
                />
              </label>
              <label className="lock-field">
                <span>密码提示（可选）</span>
                <input
                  type="text"
                  value={hint}
                  placeholder="留空则不显示提示"
                  onChange={(e) => setHint(e.target.value)}
                />
              </label>
            </>
          )}
          {error && <div className="lock-error" role="alert">{error}</div>}
          <div className="lock-prompt-actions">
            <button type="button" className="btn ghost" disabled={submitting} onClick={closePrompt}>取消</button>
            <button type="submit" className="btn primary" disabled={submitting}>
              {submitting ? '处理中…' : target.mode === 'clear' ? '确认移除保护' : '启用密码锁'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
