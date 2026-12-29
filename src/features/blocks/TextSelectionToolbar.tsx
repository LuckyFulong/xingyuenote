import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown24Regular,
  Code24Regular,
  Link24Regular,
  LinkDismiss24Regular,
  MoreHorizontal24Regular,
  TextBold24Regular,
  TextItalic24Regular,
  TextQuote24Regular,
  TextStrikethrough24Regular,
  TextSubscript24Regular,
  TextSuperscript24Regular,
  TextUnderline24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { FontSizeMenu } from '../../shared/ui/FontSizeMenu';
import {
  applyInlineStyle,
  captureFormatPaintStyle,
  clearInlineTextColor,
  exec,
  FONT_OPTIONS,
  formatBlock,
  HIGHLIGHTS,
  normalizeListNesting,
  queryCmdState,
  SWATCHES,
  toggleBlockquote,
  toggleInlineCode,
} from '../../editor';
import { makeExternalLink } from '../../links';
import { markdownToHtml } from '../../markdownImport';
import { SEMANTIC_TAGS, semanticTagHtml, toggleSemanticTagAtSelection, type SemanticTag } from '../../semanticTags';
import { clearSelectionFormatting } from '../../tableCellFormatting';
import { readTextFormat, type TextFormatState } from '../../textFormatting';
import { useStore } from '../../store';
import { Popover } from '../../shared/ui/Popover';
import {
  BulletListIcon,
  ClearFormatIcon,
  ColorToolbarIcon,
  FormatPainterIcon,
  OrderedListIcon,
  TodoListIcon,
  ToolbarIcon,
} from '../../shared/ui/ToolbarIcons';

type SubMenu = null | 'style' | 'font' | 'size' | 'color' | 'highlight' | 'link' | 'more';

const STYLE_CHOICES = [
  { tag: 'p', label: '正文' },
  { tag: 'h1', label: '标题 1' },
  { tag: 'h2', label: '标题 2' },
  { tag: 'h3', label: '标题 3' },
] as const;

const TAG_DOT_COLORS: Record<SemanticTag, string> = {
  important: '#f59e0b',
  issue: '#ef4444',
  definition: '#3b82f6',
};

interface CmdFlags {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  sup: boolean;
  sub: boolean;
  code: boolean;
  ul: boolean;
  ol: boolean;
  quote: boolean;
}

const EMPTY_FLAGS: CmdFlags = {
  bold: false, italic: false, underline: false, strike: false,
  sup: false, sub: false, code: false, ul: false, ol: false, quote: false,
};

function readFlags(el: Element | null): CmdFlags {
  return {
    bold: queryCmdState('bold'),
    italic: queryCmdState('italic'),
    underline: queryCmdState('underline'),
    strike: queryCmdState('strikeThrough'),
    sup: queryCmdState('superscript'),
    sub: queryCmdState('subscript'),
    code: Boolean(el?.closest('code') && !el?.closest('pre')),
    ul: queryCmdState('insertUnorderedList'),
    ol: queryCmdState('insertOrderedList'),
    quote: Boolean(el?.closest('blockquote')),
  };
}

function resolveBlockLabel(styleTag: string, flags: CmdFlags): string {
  if (flags.quote || styleTag === 'blockquote') return '引用';
  if (flags.ul) return '列表';
  if (flags.ol) return '编号';
  return STYLE_CHOICES.find((o) => o.tag === styleTag)?.label ?? '正文';
}

export function TextSelectionToolbar({
  editorRef,
  tableSelected,
  imageSelected,
}: {
  editorRef: React.RefObject<HTMLDivElement>;
  tableSelected: boolean;
  imageSelected: boolean;
  onCopyParagraphLink?: (range: Range) => void;
}) {
  const highlightColor = useStore((s) => s.highlightColor);
  const setHighlightColor = useStore((s) => s.setHighlightColor);
  const formatPainter = useStore((s) => s.formatPainter);
  const setFormatPainter = useStore((s) => s.setFormatPainter);
  const clearFormatPainter = useStore((s) => s.clearFormatPainter);
  const modalBlocking = useStore((s) => Boolean(s.readMode || s.demoMode || s.settingsOpen || s.trashOpen || s.lockPromptTarget || s.lightbox || s.galleryOpen));

  const [visible, setVisible] = useState(false);
  const [anchorRect, setAnchorRect] = useState<{ top: number; bottom: number; left: number; width: number } | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const [openMenu, setOpenMenu] = useState<SubMenu>(null);
  const [flags, setFlags] = useState<CmdFlags>(EMPTY_FLAGS);
  const [format, setFormat] = useState<TextFormatState | null>(null);
  const [styleTag, setStyleTag] = useState('p');
  const [linkDraft, setLinkDraft] = useState({ url: '', text: '' });

  const toolbarRef = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const draggingRef = useRef(false);
  const openMenuRef = useRef<SubMenu>(null);
  openMenuRef.current = openMenu;

  const styleBtnRef = useRef<HTMLButtonElement>(null);
  const fontBtnRef = useRef<HTMLButtonElement>(null);
  const sizeBtnRef = useRef<HTMLButtonElement>(null);
  const colorBtnRef = useRef<HTMLButtonElement>(null);
  const highlightBtnRef = useRef<HTMLButtonElement>(null);
  const linkBtnRef = useRef<HTMLButtonElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  const closeMenu = useCallback(() => {
    setOpenMenu(null);
  }, []);

  const hideToolbar = useCallback(() => {
    setVisible(false);
    setOpenMenu(null);
    setAnchorRect(null);
    setPosition(null);
    savedRange.current = null;
  }, []);

  const syncFromSelection = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || tableSelected || imageSelected) {
      if (!openMenuRef.current) hideToolbar();
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      if (!openMenuRef.current) hideToolbar();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
      if (!openMenuRef.current) hideToolbar();
      return;
    }
    if (!sel.toString().trim()) {
      if (!openMenuRef.current) hideToolbar();
      return;
    }
    const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    if (startEl?.closest('pre.code-block')) {
      if (!openMenuRef.current) hideToolbar();
      return;
    }
    const endEl = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
    const startCell = startEl?.closest('td, th') ?? null;
    const endCell = endEl?.closest('td, th') ?? null;
    if (startCell !== endCell) {
      if (!openMenuRef.current) hideToolbar();
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return;

    savedRange.current = range.cloneRange();
    setFlags(readFlags(startEl));
    setFormat(readTextFormat(startEl));
    const tag = startEl?.closest('blockquote')
      ? 'blockquote'
      : (startEl?.closest('h1,h2,h3,p')?.tagName.toLowerCase() ?? 'p');
    setStyleTag(tag);
    setAnchorRect({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width });
    setVisible(true);
  }, [editorRef, tableSelected, imageSelected, hideToolbar]);

  useEffect(() => {
    if (tableSelected || imageSelected || modalBlocking) hideToolbar();
  }, [tableSelected, imageSelected, modalBlocking, hideToolbar]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.text-selection-toolbar, .popover, .context-menu')) return;
      if (event.button === 2 && editorRef.current?.contains(target ?? null)) return;
      if (editorRef.current?.contains(target ?? null)) {
        draggingRef.current = true;
        setVisible(false);
        closeMenu();
      } else {
        hideToolbar();
      }
    };
    const onPointerUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      window.setTimeout(syncFromSelection, 10);
    };
    const onSelectionChange = () => {
      if (draggingRef.current || openMenuRef.current) return;
      syncFromSelection();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && visible && !openMenuRef.current) {
        hideToolbar();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [editorRef, visible, syncFromSelection, hideToolbar, closeMenu]);

  useLayoutEffect(() => {
    if (!visible || !anchorRect || !toolbarRef.current) return;
    const place = () => {
      const bar = toolbarRef.current;
      if (!bar) return;
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const vh = document.documentElement.clientHeight || window.innerHeight;
      const margin = 8;
      const box = bar.getBoundingClientRect();
      const centerLeft = anchorRect.left + anchorRect.width / 2 - box.width / 2;
      const left = Math.max(margin, Math.min(centerLeft, vw - box.width - margin));
      const aboveTop = anchorRect.top - box.height - 10;
      const belowTop = anchorRect.bottom + 10;
      const top = aboveTop >= margin ? aboveTop : Math.min(belowTop, vh - box.height - margin);
      setPosition((cur) => (cur && cur.top === top && cur.left === left ? cur : { top, left }));
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    const observer = new ResizeObserver(place);
    observer.observe(toolbarRef.current);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [visible, anchorRect]);

  const withSavedRange = (fn: () => void) => {
    const editor = editorRef.current;
    const range = savedRange.current;
    const sel = window.getSelection();
    if (!editor || !range || !sel) return;
    editor.focus({ preventScroll: true });
    sel.removeAllRanges();
    sel.addRange(range);
    fn();
    if (sel.rangeCount > 0) {
      const nextRange = sel.getRangeAt(0);
      if (editor.contains(nextRange.startContainer)) {
        savedRange.current = nextRange.cloneRange();
        const el = nextRange.startContainer instanceof Element
          ? nextRange.startContainer
          : nextRange.startContainer.parentElement;
        setFlags(readFlags(el));
        setFormat(readTextFormat(el));
        const blockTag = el?.closest('blockquote')
          ? 'blockquote'
          : (el?.closest('h1,h2,h3,p')?.tagName.toLowerCase() ?? 'p');
        setStyleTag(blockTag);
        const rect = nextRange.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          setAnchorRect({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width });
        }
      }
    }
    if (sel.isCollapsed) hideToolbar();
  };

  const insertMarkerBeforeSelection = (html: string) => {
    const editor = editorRef.current;
    const sel = window.getSelection();
    if (!editor || !sel?.rangeCount) return;
    const range = sel.getRangeAt(0);
    const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const cell = startEl?.closest<HTMLElement>('td, th') ?? null;
    const rawPara = startEl?.closest<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, blockquote');
    const paragraph = rawPara && (!cell || cell.contains(rawPara)) ? rawPara : null;
    const template = document.createElement('template');
    template.innerHTML = html;
    if (paragraph && paragraph !== editor && editor.contains(paragraph)) {
      paragraph.insertBefore(template.content, paragraph.firstChild);
    } else {
      const collapsed = range.cloneRange();
      collapsed.collapse(true);
      collapsed.insertNode(template.content);
    }
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const toggleList = (kind: 'ul' | 'ol') => {
    withSavedRange(() => {
      const editor = editorRef.current;
      if (!editor) return;
      exec(kind === 'ol' ? 'insertOrderedList' : 'insertUnorderedList');
      if (normalizeListNesting(editor)) editor.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  const toggleMenu = (menu: SubMenu) => {
    setOpenMenu((cur) => (cur === menu ? null : menu));
  };

  if (!visible || !anchorRect || modalBlocking) return null;

  const blockLabel = resolveBlockLabel(styleTag, flags);

  return createPortal(
    <div
      ref={toolbarRef}
      className="table-toolbar inline-table-toolbar text-selection-toolbar is-compact-row"
      role="toolbar"
      aria-label="文本快捷工具栏"
      style={{
        position: 'fixed',
        top: position?.top ?? anchorRect.top,
        left: position?.left ?? anchorRect.left,
        visibility: position ? 'visible' : 'hidden',
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
        window.dispatchEvent(new CustomEvent('mynote:dismiss-context-menus'));
      }}
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
      }}
    >
      <div className="tst-single-row">
        {/* 1. Block type dropdown */}
        <button
          ref={styleBtnRef}
          type="button"
          className="table-toolbar-value-button tst-block-btn"
          title="转换段落或列表类型"
          aria-label="段落样式"
          aria-expanded={openMenu === 'style'}
          onClick={() => toggleMenu('style')}
        >
          <span>{blockLabel}</span>
          <FluentIcon icon={ChevronDown24Regular} size={11} />
        </button>
        {openMenu === 'style' && (
          <Popover anchorRef={styleBtnRef} onClose={closeMenu} width={164} ariaLabel="段落与列表类型">
            <div className="style-popover tst-menu-list">
              {STYLE_CHOICES.map((opt) => (
                <button
                  key={opt.tag}
                  type="button"
                  className={`popover-item style-item ${!flags.ul && !flags.ol && !flags.quote && styleTag === opt.tag ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { withSavedRange(() => formatBlock(opt.tag)); closeMenu(); }}
                >
                  <span className={`style-preview style-${opt.tag}`}>{opt.label}</span>
                </button>
              ))}
              <div className="menu-sep" />
              <button
                type="button"
                className={`popover-item ${flags.ul ? 'is-selected' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { toggleList('ul'); closeMenu(); }}
              >
                <ToolbarIcon icon={BulletListIcon} size={15} />
                <span>项目符号列表</span>
              </button>
              <button
                type="button"
                className={`popover-item ${flags.ol ? 'is-selected' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { toggleList('ol'); closeMenu(); }}
              >
                <ToolbarIcon icon={OrderedListIcon} size={15} />
                <span>编号列表</span>
              </button>
              <button
                type="button"
                className="popover-item"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { withSavedRange(() => insertMarkerBeforeSelection('<span class="todo" data-checked="false"></span>&#8203;')); closeMenu(); }}
              >
                <ToolbarIcon icon={TodoListIcon} size={15} />
                <span>待办事项</span>
              </button>
              <button
                type="button"
                className={`popover-item ${flags.quote ? 'is-selected' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { withSavedRange(() => toggleBlockquote()); closeMenu(); }}
              >
                <ToolbarIcon icon={TextQuote24Regular} size={15} />
                <span>引用</span>
              </button>
            </div>
          </Popover>
        )}

        <span className="tst-sep" aria-hidden="true" />

        {/* 2. Promoted Font & Font Size dropdowns */}
        <button
          ref={fontBtnRef}
          type="button"
          className="table-toolbar-value-button tst-font-btn"
          title="字体"
          aria-label="字体"
          aria-expanded={openMenu === 'font'}
          onClick={() => toggleMenu('font')}
        >
          <span>{format?.fontFamily ?? '字体'}</span>
          <FluentIcon icon={ChevronDown24Regular} size={11} />
        </button>
        {openMenu === 'font' && (
          <Popover anchorRef={fontBtnRef} onClose={closeMenu} width={156} ariaLabel="选择字体">
            <div className="tst-more-menu">
              {FONT_OPTIONS.map((font) => {
                const selected = format?.fontFamily === font.label;
                return (
                  <button
                    key={font.label}
                    type="button"
                    className={`tst-more-row ${selected ? 'is-accent' : ''}`}
                    style={font.value ? { fontFamily: font.value } : undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      withSavedRange(() => applyInlineStyle({ 'font-family': font.value || 'inherit' }));
                      closeMenu();
                    }}
                  >
                    <span>{font.label}</span>
                    {selected && <span className="tst-row-meta">✓</span>}
                  </button>
                );
              })}
            </div>
          </Popover>
        )}

        <button
          ref={sizeBtnRef}
          type="button"
          className="table-toolbar-value-button tst-size-btn"
          title="字号"
          aria-label="字号"
          aria-expanded={openMenu === 'size'}
          onClick={() => toggleMenu('size')}
        >
          <span>{format?.fontSize ?? '字号'}</span>
          <FluentIcon icon={ChevronDown24Regular} size={11} />
        </button>
        {openMenu === 'size' && (
          <Popover anchorRef={sizeBtnRef} onClose={closeMenu} width={144} ariaLabel="选择字号">
            <FontSizeMenu
              className="table-size-popover"
              currentSize={format?.fontSize}
              onSelect={(size) => {
                withSavedRange(() => applyInlineStyle({ 'font-size': `${size}px` }));
                closeMenu();
              }}
            />
          </Popover>
        )}

        <span className="tst-sep" aria-hidden="true" />

        {/* 3. Core inline styles (5 keys) */}
        <button type="button" className="toolbar-icon-button tst-icon-btn" title="加粗 (Ctrl+B)" aria-label="加粗" aria-pressed={flags.bold} onClick={() => withSavedRange(() => exec('bold'))}><ToolbarIcon icon={TextBold24Regular} /></button>
        <button type="button" className="toolbar-icon-button tst-icon-btn" title="斜体 (Ctrl+I)" aria-label="斜体" aria-pressed={flags.italic} onClick={() => withSavedRange(() => exec('italic'))}><ToolbarIcon icon={TextItalic24Regular} /></button>
        <button type="button" className="toolbar-icon-button tst-icon-btn" title="下划线 (Ctrl+U)" aria-label="下划线" aria-pressed={flags.underline} onClick={() => withSavedRange(() => exec('underline'))}><ToolbarIcon icon={TextUnderline24Regular} /></button>
        <button type="button" className="toolbar-icon-button tst-icon-btn" title="删除线" aria-label="删除线" aria-pressed={flags.strike} onClick={() => withSavedRange(() => exec('strikeThrough'))}><ToolbarIcon icon={TextStrikethrough24Regular} /></button>
        <button type="button" className="toolbar-icon-button tst-icon-btn" title="行内代码" aria-label="行内代码" aria-pressed={flags.code} onClick={() => withSavedRange(() => toggleInlineCode())}><ToolbarIcon icon={Code24Regular} /></button>

        <span className="tst-sep" aria-hidden="true" />

        {/* 3. Split dual color buttons (2 separate keys) */}
        <button
          ref={colorBtnRef}
          type="button"
          className="toolbar-icon-button tst-icon-btn"
          title="字体颜色"
          aria-label="字体颜色"
          aria-expanded={openMenu === 'color'}
          onClick={() => toggleMenu('color')}
        >
          <ColorToolbarIcon
            kind="text"
            barClass="text-color-bar"
            color={format?.isAutoColor ? 'var(--text)' : format?.color ?? 'var(--text)'}
          />
        </button>
        {openMenu === 'color' && (
          <Popover anchorRef={colorBtnRef} onClose={closeMenu} width={210} ariaLabel="字体颜色">
            <div className="swatch-popover table-text-color-swatches">
              <button
                type="button"
                className={`auto-color-option ${format?.isAutoColor ? 'is-selected' : ''}`}
                title="自动字体颜色（随浅色/深色主题自动适应）"
                aria-label="字体颜色：自动（跟随主题）"
                aria-pressed={Boolean(format?.isAutoColor)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  withSavedRange(() => clearInlineTextColor());
                  closeMenu();
                }}
              >
                <span className="auto-color-chip" aria-hidden="true" />
                <span>自动（跟随主题）</span>
              </button>
              {SWATCHES.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={`swatch ${!format?.isAutoColor && format?.color.toLowerCase() === color.toLowerCase() ? 'is-current' : ''}`}
                  style={{ background: color }}
                  title={color}
                  aria-label={`字体颜色 ${color}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    withSavedRange(() => {
                      document.execCommand('styleWithCSS', false, 'true');
                      document.execCommand('foreColor', false, color);
                    });
                    closeMenu();
                  }}
                />
              ))}
              <label className="custom-color-option">
                <span>自定义颜色</span>
                <input
                  aria-label="自定义字体颜色"
                  type="color"
                  value={format?.color ?? '#242424'}
                  onChange={(e) => {
                    const val = e.target.value;
                    withSavedRange(() => {
                      document.execCommand('styleWithCSS', false, 'true');
                      document.execCommand('foreColor', false, val);
                    });
                    closeMenu();
                  }}
                />
              </label>
            </div>
          </Popover>
        )}

        <button
          ref={highlightBtnRef}
          type="button"
          className="toolbar-icon-button tst-icon-btn"
          title="荧光笔高亮"
          aria-label="荧光笔高亮"
          aria-expanded={openMenu === 'highlight'}
          onClick={() => toggleMenu('highlight')}
        >
          <ColorToolbarIcon kind="highlight" color={highlightColor} />
        </button>
        {openMenu === 'highlight' && (
          <Popover anchorRef={highlightBtnRef} onClose={closeMenu} width={210} ariaLabel="荧光笔高亮">
            <div className="swatch-popover">
              {HIGHLIGHTS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={`swatch ${color !== 'transparent' && color.toLowerCase() === highlightColor.toLowerCase() ? 'is-current' : ''}`}
                  style={{
                    background: color === 'transparent'
                      ? 'repeating-conic-gradient(#ccc 0% 25%, #fff 0% 50%) 50% / 8px 8px'
                      : color,
                  }}
                  title={color === 'transparent' ? '无高亮' : color}
                  aria-label={color === 'transparent' ? '清除高亮' : `高亮 ${color}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    withSavedRange(() => applyInlineStyle({ 'background-color': color === 'transparent' ? '' : color }, false));
                    if (color !== 'transparent') setHighlightColor(color);
                    closeMenu();
                  }}
                />
              ))}
            </div>
          </Popover>
        )}

        <span className="tst-sep" aria-hidden="true" />

        {/* 4. Link */}
        <button
          ref={linkBtnRef}
          type="button"
          className="toolbar-icon-button tst-icon-btn"
          title="插入外部链接"
          aria-label="插入外部链接"
          aria-expanded={openMenu === 'link'}
          onClick={() => {
            const selectedText = savedRange.current?.toString().trim() ?? '';
            setLinkDraft({ url: '', text: selectedText });
            toggleMenu('link');
          }}
        >
          <ToolbarIcon icon={Link24Regular} />
        </button>
        {openMenu === 'link' && (
          <Popover anchorRef={linkBtnRef} onClose={closeMenu} ariaLabel="插入外部链接">
            <div className="link-popover">
              <label className="link-field">
                <span>地址</span>
                <input
                  autoFocus
                  value={linkDraft.url}
                  placeholder="https://example.com"
                  onChange={(e) => setLinkDraft((d) => ({ ...d, url: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const html = makeExternalLink(linkDraft.url.trim(), linkDraft.text.trim() || linkDraft.url.trim());
                      if (html) { withSavedRange(() => exec('insertHTML', html)); closeMenu(); }
                      else useStore.getState().notify('请输入有效的网页或邮件链接');
                    }
                    if (e.key === 'Escape') closeMenu();
                  }}
                />
              </label>
              <label className="link-field">
                <span>文字</span>
                <input
                  value={linkDraft.text}
                  placeholder="留空则显示网址"
                  onChange={(e) => setLinkDraft((d) => ({ ...d, text: e.target.value }))}
                />
              </label>
              <div className="link-actions">
                <button
                  type="button"
                  className="btn compact"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const html = makeExternalLink(linkDraft.url.trim(), linkDraft.text.trim() || linkDraft.url.trim());
                    if (html) { withSavedRange(() => exec('insertHTML', html)); closeMenu(); }
                    else useStore.getState().notify('请输入有效的网页或邮件链接');
                  }}
                >
                  插入
                </button>
                <button
                  type="button"
                  className="btn compact ghost"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { withSavedRange(() => exec('unlink')); closeMenu(); }}
                >
                  <FluentIcon icon={LinkDismiss24Regular} size={13} /> 移除
                </button>
              </div>
            </div>
          </Popover>
        )}

        {/* 5. More overflow menu */}
        <button
          ref={moreBtnRef}
          type="button"
          className={`toolbar-icon-button tst-icon-btn ${openMenu === 'more' ? 'is-active' : ''}`}
          title="更多格式与操作"
          aria-label="更多操作"
          aria-expanded={openMenu === 'more'}
          onClick={() => toggleMenu('more')}
        >
          <ToolbarIcon icon={MoreHorizontal24Regular} />
        </button>
        {openMenu === 'more' && (
          <Popover anchorRef={moreBtnRef} onClose={closeMenu} width={196} ariaLabel="更多文本操作">
            <div className="tst-more-menu">
              <div className="tst-more-icon-strip" role="group" aria-label="快捷格式">
                <button
                  type="button"
                  className={`tst-more-icon-btn ${flags.sup ? 'is-active' : ''}`}
                  title="上标"
                  aria-label="上标"
                  aria-pressed={flags.sup}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { withSavedRange(() => exec('superscript')); closeMenu(); }}
                >
                  <ToolbarIcon icon={TextSuperscript24Regular} size={16} />
                </button>
                <button
                  type="button"
                  className={`tst-more-icon-btn ${flags.sub ? 'is-active' : ''}`}
                  title="下标"
                  aria-label="下标"
                  aria-pressed={flags.sub}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { withSavedRange(() => exec('subscript')); closeMenu(); }}
                >
                  <ToolbarIcon icon={TextSubscript24Regular} size={16} />
                </button>
                <button
                  type="button"
                  className={`tst-more-icon-btn ${formatPainter ? 'is-active' : ''}`}
                  title={formatPainter ? '退出格式刷' : '格式刷'}
                  aria-label={formatPainter ? '退出格式刷' : '格式刷'}
                  aria-pressed={Boolean(formatPainter)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (formatPainter) { clearFormatPainter(); closeMenu(); return; }
                    withSavedRange(() => {
                      const style = captureFormatPaintStyle();
                      if (style) {
                        setFormatPainter({ style, locked: false });
                        useStore.getState().notify('已复制格式，请拖动选中目标文字');
                      }
                    });
                    closeMenu();
                  }}
                >
                  <FormatPainterIcon />
                </button>
                <button
                  type="button"
                  className="tst-more-icon-btn"
                  title="清除格式"
                  aria-label="清除格式"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { withSavedRange(() => clearSelectionFormatting()); closeMenu(); }}
                >
                  <ClearFormatIcon />
                </button>
              </div>
              <div className="tst-more-sep" />
              <div className="tst-tag-strip" role="group" aria-label="语义标记">
                {(Object.keys(SEMANTIC_TAGS) as SemanticTag[]).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="tst-tag-btn"
                    title={`标记为「${SEMANTIC_TAGS[tag].label}」`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      withSavedRange(() => toggleSemanticTagAtSelection(tag, () => insertMarkerBeforeSelection(semanticTagHtml(tag))));
                      closeMenu();
                    }}
                  >
                    <span className="tst-tag-dot" style={{ background: TAG_DOT_COLORS[tag] }} />
                    <span>{SEMANTIC_TAGS[tag].label}</span>
                  </button>
                ))}
              </div>
              <div className="tst-more-sep" />
              <button
                type="button"
                className="tst-more-row is-accent"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const selectedText = savedRange.current?.toString() ?? '';
                  if (!selectedText.trim()) return;
                  withSavedRange(() => exec('insertHTML', markdownToHtml(selectedText)));
                  useStore.getState().notify('已将选中文本按 Markdown 排版');
                  closeMenu();
                }}
              >
                <span>按 Markdown 排版</span>
              </button>
            </div>
          </Popover>
        )}
      </div>
    </div>,
    document.body,
  );
}
