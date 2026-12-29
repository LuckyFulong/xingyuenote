import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardPaste24Regular, Dismiss24Regular, DocumentAdd24Regular, DocumentText24Regular } from '@fluentui/react-icons';
import { FluentIcon } from './FluentIcon';
import { ensureMathConverter } from '../../equation';
import { extractTitleAndHtmlFromMarkdown, markdownToHtml } from '../../markdownImport';
import { useStore } from '../../store';
import './PasteMarkdownModal.css';

export function PasteMarkdownModal({ onClose }: { onClose: () => void }) {
  const [draft, setDraft] = useState('');
  const [mathReady, setMathReady] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!draft.includes('$')) return;
    let cancelled = false;
    void ensureMathConverter()
      .then(() => { if (!cancelled) setMathReady((n) => n + 1); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [draft]);

  const previewHtml = useMemo(() => (draft.trim() ? markdownToHtml(draft) : ''), [draft, mathReady]);

  const handleReadClipboard = async () => {
    try {
      const text = await navigator.clipboard?.readText?.();
      if (!text?.trim()) {
        useStore.getState().notify('剪贴板为空，请先复制 Markdown 文本');
        return;
      }
      setDraft(text);
    } catch {
      useStore.getState().notify('无法读取剪贴板，请直接按 Ctrl+V 粘贴到左侧');
    }
  };

  const handleInsertToCurrentPage = async () => {
    if (!draft.trim()) {
      useStore.getState().notify('请先粘贴或输入 Markdown 文本');
      return;
    }
    const state = useStore.getState();
    if (!state.currentPageId) {
      state.notify('请先选择一个页面');
      return;
    }
    if (draft.includes('$')) {
      await ensureMathConverter().catch(() => {});
    }
    const html = markdownToHtml(draft);
    const pageBlocks = state.blocks.filter((b) => b.pageId === state.currentPageId);
    const y = pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 180)), 40) + 24;
    state.addTextBlock(state.currentPageId, 48, y, html || '<p><br></p>', { focus: false });
    state.notify('已插入转换后的 Markdown 内容到当前页');
    onClose();
  };

  const handleCreateNewPage = async () => {
    if (!draft.trim()) {
      useStore.getState().notify('请先粘贴或输入 Markdown 文本');
      return;
    }
    if (draft.includes('$')) {
      await ensureMathConverter().catch(() => {});
    }
    const state = useStore.getState();
    const { title, html } = extractTitleAndHtmlFromMarkdown(draft);
    const resolvedTitle = title || `Markdown 导入 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    const pageId = state.createPage(undefined, resolvedTitle);
    if (pageId) {
      state.addTextBlock(pageId, 48, 36, html || '<p><br></p>', { focus: false });
      state.notify(`已新建页面「${resolvedTitle}」`);
    }
    onClose();
  };

  return createPortal(
    <div
      className="overlay paste-md-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="paste-md-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="paste-md-dialog">
        <div className="paste-md-head">
          <div className="paste-md-head-title">
            <FluentIcon icon={DocumentText24Regular} size={18} />
            <h3 id="paste-md-title">粘贴 / 转换 Markdown 文本</h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭弹窗"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <FluentIcon icon={Dismiss24Regular} size={16} />
          </button>
        </div>
        <div className="paste-md-body">
          <div className="paste-md-pane">
            <div className="paste-md-pane-head">
              <span>Markdown 源码</span>
              <button type="button" className="paste-md-link-btn" onClick={() => void handleReadClipboard()}>
                <FluentIcon icon={ClipboardPaste24Regular} size={13} />
                <span>从剪贴板读取</span>
              </button>
            </div>
            <textarea
              ref={textareaRef}
              className="paste-md-textarea"
              placeholder={'在这里粘贴或输入 Markdown 文本…\n\n支持标题、松散嵌套列表、表格、代码块、加粗、高亮与链接。'}
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </div>
          <div className="paste-md-pane">
            <div className="paste-md-pane-head">
              <span>实时排版预览</span>
              <span className="paste-md-pane-hint">自动保留有序列表序号</span>
            </div>
            <div className="paste-md-preview prose">
              {previewHtml ? (
                <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
              ) : (
                <div className="paste-md-empty">在左侧粘贴 Markdown 后，这里将实时显示排版效果。</div>
              )}
            </div>
          </div>
        </div>
        <div className="paste-md-foot">
          <span className="paste-md-tip">提示：平时直接 Ctrl+V 粘贴纯文本 Markdown 也会自动识别转换。</span>
          <div className="paste-md-actions">
            <button type="button" className="btn ghost" onClick={onClose}>取消</button>
            <button type="button" className="btn" onClick={handleCreateNewPage} disabled={!draft.trim()}>
              <FluentIcon icon={DocumentAdd24Regular} size={15} />
              新建为独立页面
            </button>
            <button type="button" className="btn primary" onClick={handleInsertToCurrentPage} disabled={!draft.trim()}>
              插入到当前页
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
