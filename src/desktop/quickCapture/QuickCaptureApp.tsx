import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Add24Regular,
  CheckboxChecked20Regular,
  Dismiss24Regular,
  Flash24Regular,
  History24Regular,
  Open24Regular,
  Pin24Filled,
  Pin24Regular,
  TextBold20Regular,
  TextClearFormatting20Regular,
  TextHeader220Regular,
  TextItalic20Regular,
  TextBulletListLtr20Regular,
  TextNumberListLtr20Regular,
  TextUnderline20Regular,
} from '@fluentui/react-icons';
import { escapeHtml, sanitizeHtml, sanitizePastedHtml } from '../../editor';
import { looksLikeMarkdown, markdownToHtml } from '../../markdownImport';
import { listenTauriEvent, tauriInvoke } from '../../platform';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import './QuickCaptureApp.css';

export interface QuickCaptureNoteSummary {
  id: string;
  title: string;
  content: string;
  html?: string;
  createdAt: number;
  updatedAt: number;
}

export interface QuickCaptureListPayload {
  notes: QuickCaptureNoteSummary[];
  theme?: 'light' | 'dark';
  ackDraftId?: string;
  savedPageId?: string;
}

export interface QuickCaptureSavePayload {
  clientDraftId: string;
  pageId: string | null;
  title: string;
  content: string;
  html?: string;
  createdAt: number;
}

const DRAWER_WIDTH = 248;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatTimestampTitle(ts: number, includeSeconds = false): string {
  const d = new Date(ts);
  const base = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return includeSeconds ? `${base}:${pad2(d.getSeconds())}` : base;
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `今天 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function makeDraftId(): string {
  return `qcd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function plainToHtml(text: string): string {
  const normalized = (text || '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';
  return normalized
    .split('\n')
    .map((line) => (line ? `<p>${escapeHtml(line)}</p>` : '<p><br></p>'))
    .join('');
}

function isEditorEmpty(el: HTMLDivElement | null): boolean {
  if (!el) return true;
  if (el.querySelector('img, table, hr, .todo')) return false;
  return !(el.textContent || '').replace(/\u200b/g, '').trim();
}

export function QuickCaptureApp() {
  const [title, setTitle] = useState('');
  const [pinned, setPinned] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerQuery, setDrawerQuery] = useState('');
  const [notes, setNotes] = useState<QuickCaptureNoteSummary[]>([]);
  const [editingExisting, setEditingExisting] = useState(false);
  const [editorBlank, setEditorBlank] = useState(true);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; inEditor: boolean } | null>(null);
  const [sessionCreatedAt, setSessionCreatedAt] = useState(() => Date.now());
  const [activePageId, setActivePageId] = useState<string | null>(null);

  const draftIdRef = useRef<string>(makeDraftId());
  const pageIdRef = useRef<string | null>(null);
  const createdAtRef = useRef<number>(sessionCreatedAt);
  const autoTitleUsedRef = useRef<string>('');
  const titleRef = useRef(title);
  const contentRef = useRef('');
  const htmlRef = useRef('');
  const notesRef = useRef(notes);
  const drawerOpenRef = useRef(drawerOpen);
  const saveTimerRef = useRef<number | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);

  titleRef.current = title;
  notesRef.current = notes;
  drawerOpenRef.current = drawerOpen;

  const computeUniqueAutoTitle = useCallback((ts: number, currentId: string | null) => {
    const base = formatTimestampTitle(ts, false);
    const exists = notesRef.current.some((n) => n.id !== currentId && n.title === base);
    return exists ? formatTimestampTitle(ts, true) : base;
  }, []);

  const autoTitleTooltip = useMemo(() => {
    const preview = computeUniqueAutoTitle(sessionCreatedAt, activePageId);
    return `留空将自动命名：${preview}`;
  }, [computeUniqueAutoTitle, sessionCreatedAt, activePageId, notes]);

  const syncRefsFromDom = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const blank = isEditorEmpty(el);
    setEditorBlank(blank);
    contentRef.current = blank ? '' : (el.innerText || '').trimEnd();
    htmlRef.current = blank ? '<p><br></p>' : sanitizeHtml(el.innerHTML);
  }, []);

  const setEditorHtml = useCallback((rawHtml: string) => {
    const el = editorRef.current;
    if (!el) return;
    const clean = rawHtml ? sanitizeHtml(rawHtml) : '';
    el.innerHTML = clean;
    const blank = isEditorEmpty(el);
    setEditorBlank(blank);
    contentRef.current = blank ? '' : (el.innerText || '').trimEnd();
    htmlRef.current = blank ? '<p><br></p>' : clean;
  }, []);

  const flushSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const rawTitle = titleRef.current.trim();
    const rawContent = contentRef.current;
    const rawHtml = htmlRef.current;
    const hasHtmlContent = Boolean(rawHtml && rawHtml !== '<p><br></p>' && rawHtml.trim());
    if (!rawTitle && !rawContent.trim() && !hasHtmlContent) {
      return false;
    }
    let resolvedTitle = rawTitle;
    if (!resolvedTitle) {
      if (!autoTitleUsedRef.current) {
        autoTitleUsedRef.current = computeUniqueAutoTitle(createdAtRef.current, pageIdRef.current);
      }
      resolvedTitle = autoTitleUsedRef.current;
    }
    const payload: QuickCaptureSavePayload = {
      clientDraftId: draftIdRef.current,
      pageId: pageIdRef.current,
      title: resolvedTitle,
      content: rawContent,
      html: rawHtml || '<p><br></p>',
      createdAt: createdAtRef.current,
    };
    void tauriInvoke('quick_capture_relay_save', { payload }).catch(() => {});
    return true;
  }, [computeUniqueAutoTitle]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      flushSave();
    }, 400);
  }, [flushSave]);

  const applyDrawerOpen = useCallback((nextOpen: boolean) => {
    if (nextOpen === drawerOpenRef.current) return;
    drawerOpenRef.current = nextOpen;
    setDrawerOpen(nextOpen);
    const curW = Math.max(400, Math.round(window.innerWidth));
    const curH = Math.max(320, Math.round(window.innerHeight));
    const nextW = nextOpen ? Math.max(curW + DRAWER_WIDTH, 788) : Math.max(400, curW - DRAWER_WIDTH);
    void tauriInvoke('resize_quick_capture_window', {
      width: nextW,
      height: curH,
    }).catch(() => {});
    if (nextOpen) {
      void tauriInvoke('quick_capture_request_list').catch(() => {});
    }
  }, []);

  const focusEditor = useCallback(() => {
    window.setTimeout(() => {
      editorRef.current?.focus();
    }, 30);
  }, []);

  const startFreshSession = useCallback((collapseDrawer: boolean) => {
    const now = Date.now();
    draftIdRef.current = makeDraftId();
    pageIdRef.current = null;
    createdAtRef.current = now;
    autoTitleUsedRef.current = '';
    setActivePageId(null);
    setSessionCreatedAt(now);
    setEditingExisting(false);
    setTitle('');
    titleRef.current = '';
    setEditorHtml('');
    if (collapseDrawer) {
      applyDrawerOpen(false);
    }
    focusEditor();
  }, [applyDrawerOpen, focusEditor, setEditorHtml]);

  const closeWindow = useCallback(() => {
    flushSave();
    applyDrawerOpen(false);
    void tauriInvoke('hide_quick_capture_window').catch(() => {});
  }, [flushSave, applyDrawerOpen]);

  const handleNextNote = useCallback(() => {
    flushSave();
    startFreshSession(false);
  }, [flushSave, startFreshSession]);

  const handleOpenExisting = useCallback((note: QuickCaptureNoteSummary) => {
    flushSave();
    draftIdRef.current = makeDraftId();
    pageIdRef.current = note.id;
    createdAtRef.current = note.createdAt;
    autoTitleUsedRef.current = note.title;
    setActivePageId(note.id);
    setSessionCreatedAt(note.createdAt);
    setEditingExisting(true);
    setTitle(note.title);
    titleRef.current = note.title;
    setEditorHtml(note.html || plainToHtml(note.content));
    focusEditor();
  }, [flushSave, focusEditor, setEditorHtml]);

  const handleOpenInMain = useCallback((pageId: string) => {
    flushSave();
    applyDrawerOpen(false);
    void tauriInvoke('quick_capture_open_in_main', { pageId }).catch(() => {});
  }, [flushSave, applyDrawerOpen]);

  const togglePin = useCallback(() => {
    setPinned((prev) => {
      const next = !prev;
      void tauriInvoke('set_quick_capture_pinned', { pinned: next }).catch(() => {});
      return next;
    });
  }, []);

  const runFormat = useCallback((command: string, value?: string) => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    if (command === 'toggleHeading') {
      const cur = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
      document.execCommand('formatBlock', false, cur === 'h2' ? 'p' : 'h2');
    } else if (command === 'insertTodo') {
      document.execCommand(
        'insertHTML',
        false,
        '<span class="todo" contenteditable="false" data-checked="false" role="checkbox" aria-checked="false"></span>&nbsp;',
      );
    } else {
      document.execCommand(command, false, value);
    }
    syncRefsFromDom();
    scheduleSave();
  }, [scheduleSave, syncRefsFromDom]);

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLDivElement>) => {
    const el = editorRef.current;
    if (!el) return;
    const htmlData = event.clipboardData.getData('text/html');
    const textData = event.clipboardData.getData('text/plain');
    if (htmlData) {
      event.preventDefault();
      const cleaned = sanitizePastedHtml(htmlData);
      document.execCommand('insertHTML', false, cleaned);
      syncRefsFromDom();
      scheduleSave();
      return;
    }
    if (textData && looksLikeMarkdown(textData)) {
      event.preventDefault();
      document.execCommand('insertHTML', false, sanitizeHtml(markdownToHtml(textData)));
      syncRefsFromDom();
      scheduleSave();
    }
  }, [scheduleSave, syncRefsFromDom]);

  const handleEditorClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.classList.contains('todo')) {
      event.preventDefault();
      const next = target.getAttribute('data-checked') === 'true' ? 'false' : 'true';
      target.setAttribute('data-checked', next);
      target.setAttribute('aria-checked', next);
      syncRefsFromDom();
      scheduleSave();
    }
  }, [scheduleSave, syncRefsFromDom]);

  useEffect(() => {
    void tauriInvoke('quick_capture_request_list').catch(() => {});
    focusEditor();

    let disposed = false;
    let unlistenOpen: (() => void) | null = null;
    let unlistenList: (() => void) | null = null;

    void (async () => {
      unlistenOpen = await listenTauriEvent('quick-capture-open', () => {
        if (disposed) return;
        flushSave();
        startFreshSession(true);
        void tauriInvoke('quick_capture_request_list').catch(() => {});
      });
      unlistenList = await listenTauriEvent<QuickCaptureListPayload>('quick-capture-list', (payload) => {
        if (disposed || !payload) return;
        if (payload.theme === 'dark' || payload.theme === 'light') {
          document.documentElement.setAttribute('data-theme', payload.theme);
        }
        if (Array.isArray(payload.notes)) {
          setNotes(payload.notes);
        }
        if (payload.ackDraftId && payload.savedPageId && payload.ackDraftId === draftIdRef.current) {
          pageIdRef.current = payload.savedPageId;
          setActivePageId(payload.savedPageId);
        }
      });
    })();

    return () => {
      disposed = true;
      unlistenOpen?.();
      unlistenList?.();
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [flushSave, focusEditor, startFreshSession]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key === 'Enter') {
        event.preventDefault();
        handleNextNote();
      } else if (mod && (event.key === 'h' || event.key === 'H')) {
        event.preventDefault();
        applyDrawerOpen(!drawerOpenRef.current);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        if (drawerOpenRef.current) {
          applyDrawerOpen(false);
        } else {
          closeWindow();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyDrawerOpen, closeWindow, handleNextNote]);

  const filteredNotes = useMemo(() => {
    const q = drawerQuery.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q),
    );
  }, [notes, drawerQuery]);

  return (
    <div
      className="qc-shell"
      onContextMenu={(event) => {
        event.preventDefault();
        const target = event.target as HTMLElement | null;
        const editable = Boolean(target?.closest('.qc-editor, .qc-title-input, .qc-drawer-search'));
        if (!editable) {
          setCtxMenu(null);
          return;
        }
        setCtxMenu({ x: event.clientX, y: event.clientY, inEditor: Boolean(target?.closest('.qc-editor')) });
      }}
    >
      <div className="qc-main">
        <header className="qc-header" data-tauri-drag-region>
          <div className="qc-header-left" data-tauri-drag-region>
            <span className={`qc-brand-label${editingExisting ? ' is-editing' : ''}`} data-tauri-drag-region>
              <span className="qc-brand-icon">
                <FluentIcon icon={Flash24Regular} size={13} />
              </span>
              <span>{editingExisting ? '编辑中' : '快速笔记'}</span>
            </span>
          </div>

          <div className="qc-header-actions">
            <button
              type="button"
              className="qc-icon-btn"
              title="新建 (Ctrl+Enter)"
              aria-label="新建"
              onClick={handleNextNote}
            >
              <FluentIcon icon={Add24Regular} size={16} />
            </button>
            <button
              type="button"
              className={`qc-icon-btn${drawerOpen ? ' is-active' : ''}`}
              title="最近记录 (Ctrl+H)"
              aria-label="最近记录"
              onClick={() => applyDrawerOpen(!drawerOpen)}
            >
              <FluentIcon icon={History24Regular} size={16} />
            </button>
            <button
              type="button"
              className={`qc-icon-btn${pinned ? ' is-active' : ''}`}
              title={pinned ? '取消置顶' : '置顶窗口'}
              aria-label={pinned ? '取消置顶' : '置顶窗口'}
              onClick={togglePin}
            >
              <FluentIcon icon={pinned ? Pin24Filled : Pin24Regular} size={15} />
            </button>
            <button
              type="button"
              className="qc-icon-btn"
              title="关闭 (Esc)"
              aria-label="关闭"
              onClick={closeWindow}
            >
              <FluentIcon icon={Dismiss24Regular} size={15} />
            </button>
          </div>
        </header>

        <div className="qc-body">
          <input
            type="text"
            className="qc-title-input"
            value={title}
            placeholder="标题"
            title={autoTitleTooltip}
            autoComplete="off"
            onChange={(e) => {
              setTitle(e.target.value);
              titleRef.current = e.target.value;
              scheduleSave();
            }}
          />
          <div
            ref={editorRef}
            className={`qc-editor prose${editorBlank ? ' is-empty' : ''}`}
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label="快速笔记正文"
            data-placeholder="写点什么…（支持粘贴富文本 / Markdown）"
            onInput={() => {
              syncRefsFromDom();
              scheduleSave();
            }}
            onPaste={handlePaste}
            onClick={handleEditorClick}
          />
        </div>

        <footer className="qc-format-bar" aria-label="快捷格式">
          <button type="button" className="qc-fmt-btn" title="加粗 (Ctrl+B)" aria-label="加粗" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('bold')}>
            <FluentIcon icon={TextBold20Regular} size={15} />
          </button>
          <button type="button" className="qc-fmt-btn" title="斜体 (Ctrl+I)" aria-label="斜体" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('italic')}>
            <FluentIcon icon={TextItalic20Regular} size={15} />
          </button>
          <button type="button" className="qc-fmt-btn" title="下划线 (Ctrl+U)" aria-label="下划线" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('underline')}>
            <FluentIcon icon={TextUnderline20Regular} size={15} />
          </button>
          <span className="qc-fmt-sep" />
          <button type="button" className="qc-fmt-btn" title="切换小标题" aria-label="标题" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('toggleHeading')}>
            <FluentIcon icon={TextHeader220Regular} size={15} />
          </button>
          <button type="button" className="qc-fmt-btn" title="无序列表" aria-label="无序列表" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertUnorderedList')}>
            <FluentIcon icon={TextBulletListLtr20Regular} size={15} />
          </button>
          <button type="button" className="qc-fmt-btn" title="有序列表" aria-label="有序列表" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertOrderedList')}>
            <FluentIcon icon={TextNumberListLtr20Regular} size={15} />
          </button>
          <button type="button" className="qc-fmt-btn" title="插入待办框" aria-label="待办" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertTodo')}>
            <FluentIcon icon={CheckboxChecked20Regular} size={15} />
          </button>
          <span className="qc-fmt-sep" />
          <button type="button" className="qc-fmt-btn" title="清除格式" aria-label="清除格式" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('removeFormat')}>
            <FluentIcon icon={TextClearFormatting20Regular} size={15} />
          </button>
        </footer>
      </div>

      {drawerOpen && (
        <aside className="qc-drawer">
          <div className="qc-drawer-head">
            <div className="qc-drawer-title-wrap">
              <span className="qc-drawer-title">快速笔记</span>
              <span className="qc-drawer-count">{notes.length}</span>
            </div>
            <button
              type="button"
              className="qc-drawer-new-btn"
              onClick={handleNextNote}
            >
              <FluentIcon icon={Add24Regular} size={12} />
              <span>新建</span>
            </button>
          </div>

          <div className="qc-drawer-search-wrap">
            <input
              type="text"
              className="qc-drawer-search"
              placeholder="搜索本区笔记…"
              value={drawerQuery}
              onChange={(e) => setDrawerQuery(e.target.value)}
            />
          </div>

          <div className="qc-drawer-list">
            {filteredNotes.length === 0 ? (
              <div className="qc-drawer-empty">
                {notes.length === 0 ? '暂无快速笔记' : '没有匹配的笔记'}
              </div>
            ) : (
              filteredNotes.map((note) => {
                const isActive = note.id === activePageId;
                return (
                  <div
                    key={note.id}
                    role="button"
                    tabIndex={0}
                    className={`qc-note-card${isActive ? ' is-active' : ''}`}
                    onClick={() => handleOpenExisting(note)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleOpenExisting(note);
                      }
                    }}
                  >
                    <div className="qc-note-card-head">
                      <span className="qc-note-card-title">{note.title}</span>
                      <button
                        type="button"
                        className="qc-note-open-main"
                        title="在主窗口中打开"
                        aria-label="在主窗口中打开"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenInMain(note.id);
                        }}
                      >
                        <FluentIcon icon={Open24Regular} size={12} />
                      </button>
                    </div>
                    <p className="qc-note-card-excerpt">{note.content || '（无正文）'}</p>
                    <div className="qc-note-card-time">{formatRelativeTime(note.updatedAt)}</div>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}
      {ctxMenu && (
        <ContextMenu x={ctxMenu.x} y={ctxMenu.y} label="编辑菜单" onClose={() => setCtxMenu(null)}>
          <button
            type="button"
            className="menu-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              document.execCommand('cut');
              if (ctxMenu.inEditor) { syncRefsFromDom(); scheduleSave(); }
              setCtxMenu(null);
            }}
          >
            剪切
          </button>
          <button
            type="button"
            className="menu-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              document.execCommand('copy');
              setCtxMenu(null);
            }}
          >
            复制
          </button>
          <button
            type="button"
            className="menu-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setCtxMenu(null);
              void navigator.clipboard.readText().then((text) => {
                if (!text) return;
                if (ctxMenu.inEditor) {
                  editorRef.current?.focus();
                  document.execCommand('insertText', false, text);
                  syncRefsFromDom();
                  scheduleSave();
                } else {
                  document.execCommand('insertText', false, text);
                }
              }).catch(() => {});
            }}
          >
            粘贴
          </button>
          <button
            type="button"
            className="menu-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (ctxMenu.inEditor) editorRef.current?.focus();
              document.execCommand('selectAll');
              setCtxMenu(null);
            }}
          >
            全选
          </button>
        </ContextMenu>
      )}
    </div>
  );
}
