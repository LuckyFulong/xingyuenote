import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Dismiss24Regular } from '@fluentui/react-icons';
import {
  executeImportPlan,
  type ImportExecutionResult,
  type ImportPlan,
  type ImportProgress,
} from '../../documentImport';
import { useStore } from '../../store';
import { FluentIcon } from './FluentIcon';
import './Dialogs.css';

interface ImportPlanModalProps {
  plan: ImportPlan;
  onClose: () => void;
}

export function ImportPlanModal({ plan, onClose }: ImportPlanModalProps) {
  const notify = useStore((s) => s.notify);
  const [targetMode, setTargetMode] = useState<'new-notebook' | 'current-notebook'>('new-notebook');
  const [notebookName, setNotebookName] = useState(plan.sourceName);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [report, setReport] = useState<ImportExecutionResult | null>(null);

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setProgress({ current: 0, total: Math.max(1, plan.pageCount * 2), phase: '准备导入…' });
    try {
      const res = await executeImportPlan(plan, {
        mode: targetMode,
        notebookName: notebookName.trim() || plan.sourceName,
        onProgress: setProgress,
      });
      const summary = [
        `${res.sectionCount} 个分节`,
        `${res.pageCount} 篇笔记`,
        res.mediaCount > 0 ? `${res.mediaCount} 张图片` : '',
        res.attachmentCount > 0 ? `${res.attachmentCount} 个附件` : '',
        res.wikilinkCount > 0 ? `${res.wikilinkCount} 条双链` : '',
        res.canvasCount > 0 ? `${res.canvasCount} 个白板` : '',
      ].filter(Boolean).join('、');
      notify(`导入完成：${summary}`);
      if (res.warnings.length > 0) {
        setReport(res);
      } else {
        onClose();
      }
    } catch (error) {
      notify(`批量导入失败：${(error as Error).message}`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const pct = progress ? Math.min(100, Math.round((progress.current / Math.max(1, progress.total)) * 100)) : 0;

  return createPortal(
    <div
      className="overlay"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={() => { if (!busy) onClose(); }}
    >
      <div
        className="fluent-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="确认批量导入"
        style={{ width: 'min(480px, calc(100vw - 32px))' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="dialog-head">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <h2 style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              导入预览：{plan.sourceName}
            </h2>
            {plan.isObsidianVault && (
              <span
                style={{
                  flex: 'none',
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: 'var(--selection)',
                  color: 'var(--accent-ink)',
                }}
              >
                Obsidian 仓库
              </span>
            )}
          </div>
          <button type="button" className="icon-btn xs" aria-label="关闭" disabled={busy} onClick={onClose}>
            <FluentIcon icon={Dismiss24Regular} size={15} />
          </button>
        </div>
        <div className="dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {report ? (
            <>
              <p className="setting-note" style={{ margin: 0, lineHeight: 1.6 }}>
                导入完成：<strong>{report.sectionCount}</strong> 个分节、<strong>{report.pageCount}</strong> 篇笔记
                {report.mediaCount > 0 ? `、${report.mediaCount} 张图片` : ''}
                {report.attachmentCount > 0 ? `、${report.attachmentCount} 个附件` : ''}
                {report.wikilinkCount > 0 ? `、重建 ${report.wikilinkCount} 条双链` : ''}
                {report.canvasCount > 0 ? `、${report.canvasCount} 个白板` : ''}。
              </p>
              <div style={{ maxHeight: 180, overflowY: 'auto', padding: 10, borderRadius: 8, border: '1px solid var(--stroke)', background: 'var(--paper)', fontSize: 12, lineHeight: 1.55 }}>
                <div style={{ fontWeight: 600, marginBottom: 4, color: 'var(--text-secondary)' }}>
                  需要注意的项目（{report.warnings.length}）
                </div>
                {report.warnings.map((w, i) => (
                  <div key={i} style={{ color: 'var(--text-secondary)' }}>· {w}</div>
                ))}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
                <button type="button" className="btn primary" onClick={onClose}>完成</button>
              </div>
            </>
          ) : (
            <>
              <p className="setting-note" style={{ margin: 0, lineHeight: 1.6 }}>
                识别到 <strong>{plan.sections.length}</strong> 个分节、<strong>{plan.pageCount}</strong> 篇笔记
                {plan.mediaCount > 0 ? `、${plan.mediaCount} 张图片` : ''}
                {plan.attachmentCount > 0 ? `、${plan.attachmentCount} 个附件` : ''}
                {plan.canvasCount > 0 ? `、${plan.canvasCount} 个白板` : ''}
                {plan.skippedCount > 0 ? `（自动忽略 ${plan.skippedCount} 个非文档文件）` : ''}。
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 500 }}>导入目标</span>
                <div className="segmented">
                  <button
                    type="button"
                    className={targetMode === 'new-notebook' ? 'is-on' : ''}
                    disabled={busy}
                    onClick={() => setTargetMode('new-notebook')}
                  >
                    新建独立笔记本（推荐）
                  </button>
                  <button
                    type="button"
                    className={targetMode === 'current-notebook' ? 'is-on' : ''}
                    disabled={busy}
                    onClick={() => setTargetMode('current-notebook')}
                  >
                    合并到当前笔记本
                  </button>
                </div>
              </div>
              {targetMode === 'new-notebook' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>新笔记本名称</span>
                  <input
                    type="text"
                    value={notebookName}
                    disabled={busy}
                    onChange={(e) => setNotebookName(e.target.value)}
                    placeholder="输入新笔记本名称"
                    style={{
                      height: 32,
                      padding: '0 10px',
                      borderRadius: 6,
                      border: '1px solid var(--stroke-strong)',
                      background: 'var(--paper)',
                      color: 'var(--text)',
                      fontSize: 13,
                    }}
                  />
                </label>
              )}
              {progress && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} role="status" aria-live="polite">
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-secondary)', gap: 8 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {progress.phase}{progress.detail ? `：${progress.detail}` : ''}
                    </span>
                    <span style={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{pct}%</span>
                  </div>
                  <div style={{ height: 6, borderRadius: 999, background: 'var(--stroke)', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${pct}%`, background: 'var(--accent)', transition: 'width 140ms ease' }} />
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="btn" disabled={busy} onClick={onClose}>
                  取消
                </button>
                <button type="button" className="btn primary" disabled={busy} onClick={() => { void handleConfirm(); }}>
                  {busy ? '正在导入…' : '确认开始导入'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
