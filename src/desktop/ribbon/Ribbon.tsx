import { useEffect, useRef, useState } from 'react';
import { ChevronLeft16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { ensureWebFontsForValue } from '../../harmonyFont';
import { useStore } from '../../store';
import { insertAttachmentSmart } from '../../inlineAttachment';
import { insertInlineImageDesktop } from '../../inlineImageInsert';
import type { TableFillState } from '../../features/blocks/CellFillPalette';
import { DEFAULT_TABLE_STYLE_STATE, readInlineTableStyle, readTableDataStyle, type TableStyleState } from '../../tableStyles';
import { clearSelectionFormatting } from '../../tableCellFormatting';
import {
  applyInlineStyle,
  buildInlineTableHtml,
  changeIndentSelection,
  clearInlineTextColor,
  currentEditorRange,
  editorForRange,
  exec,
  FONT_OPTIONS,
  formatBlock,
  normalizeListNesting,
  queryCmdState,
} from '../../editor';
import { makeExternalLink } from '../../links';
import { canvasPointer, captureLinkTarget, insertLinkAtTarget, type LinkInsertionTarget } from '../../linkInsertion';
import { pickFile } from '../../utils';
import type { EquationAlignment } from '../../equation';
import type { InkStroke } from '../../types';
import { readTextFormat, type TextFormatState } from '../../textFormatting';
import { listMarkerStyle, listsInSelection, type ListKind } from '../../listFormatting';
import { isPageLocked } from '../../security';
import {
  INITIAL_STATE,
  readCmdState,
  STYLE_OPTIONS,
  type CaretContext,
  type CmdState,
  type RibbonPanel,
  type Tab,
} from './ribbonConstants';
import { RibbonHomeTab } from './RibbonHomeTab';
import { RibbonInsertTab } from './RibbonInsertTab';
import { RibbonDrawTab } from './RibbonDrawTab';
import { RibbonViewTab } from './RibbonViewTab';
import { RibbonTableTab } from './RibbonTableTab';
import { RibbonEquationTab } from './RibbonEquationTab';

const EMPTY_OVERLAY_STROKES: InkStroke[] = [];

export function Ribbon({
  docked,
  onToggleDock,
}: {
  docked?: boolean;
  onToggleDock?: () => void;
} = {}) {
  const [tab, setTab] = useState<Tab>('home');
  const ribbonBodyRef = useRef<HTMLDivElement>(null);
  const [ribbonScroll, setRibbonScroll] = useState({ left: false, right: false });
  const [cmd, setCmd] = useState<CmdState>(INITIAL_STATE);
  const [textFormat, setTextFormat] = useState<TextFormatState | null>(null);
  const highlightColor = useStore((s) => s.highlightColor);
  const setHighlightColor = useStore((s) => s.setHighlightColor);
  const [currentStyleTag, setCurrentStyleTag] = useState('p');
  const [listStyle, setListStyle] = useState('');
  const [panel, setPanel] = useState<RibbonPanel>(null);
  const anchorCallout = useRef<HTMLButtonElement>(null);
  const formatPainter = useStore((s) => s.formatPainter);
  const setFormatPainter = useStore((s) => s.setFormatPainter);
  const clearFormatPainter = useStore((s) => s.clearFormatPainter);
  const outlineOpen = useStore((s) => s.outlineOpen);
  const toggleOutline = useStore((s) => s.toggleOutline);
  const tagSummaryOpen = useStore((s) => s.tagSummaryOpen);
  const toggleTagSummary = useStore((s) => s.toggleTagSummary);
  const hasAnyLock = useStore((s) => s.sections.some((sec) => sec.lockHash) || s.pages.some((p) => p.lockHash));
  const unlockedCount = useStore((s) => s.unlockedIds.length);
  const lockAllProtected = useStore((s) => s.lockAllProtected);
  const [tablePick, setTablePick] = useState({ rows: 0, cols: 0 });
  const [linkDraft, setLinkDraft] = useState({ url: '', text: '' });
  const [caret, setCaret] = useState<CaretContext>({ inTable: false, inText: false });
  const savedRange = useRef<Range | null>(null);
  const linkTarget = useRef<LinkInsertionTarget | null>(null);
  const anchorStyle = useRef<HTMLButtonElement>(null);
  const anchorSize = useRef<HTMLButtonElement>(null);
  const anchorColor = useRef<HTMLButtonElement>(null);
  const anchorHighlight = useRef<HTMLButtonElement>(null);
  const anchorFill = useRef<HTMLButtonElement>(null);
  const anchorLink = useRef<HTMLButtonElement>(null);
  const anchorFont = useRef<HTMLButtonElement>(null);
  const anchorBullet = useRef<HTMLButtonElement>(null);
  const anchorNumber = useRef<HTMLButtonElement>(null);
  const anchorTable = useRef<HTMLButtonElement>(null);
  const anchorTemplates = useRef<HTMLButtonElement>(null);

  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const paper = useStore((s) => s.paper);
  const setPaper = useStore((s) => s.setPaper);
  const zoom = useStore((s) => s.zoom);
  const setZoom = useStore((s) => s.setZoom);
  const outlineNumbering = useStore((s) => s.outlineNumbering);
  const setOutlineNumbering = useStore((s) => s.setOutlineNumbering);
  const drawMode = useStore((s) => s.drawMode);
  const setDrawMode = useStore((s) => s.setDrawMode);
  const insertSpaceMode = useStore((s) => s.insertSpaceMode);
  const spaceAdjustMode = useStore((s) => s.spaceAdjustMode);
  const setInsertSpaceMode = useStore((s) => s.setInsertSpaceMode);
  const drawTool = useStore((s) => s.drawTool);
  const setDrawTool = useStore((s) => s.setDrawTool);
  const drawColor = useStore((s) => s.drawColor);
  const setDrawColor = useStore((s) => s.setDrawColor);
  const drawWidth = useStore((s) => s.drawWidth);
  const setDrawWidth = useStore((s) => s.setDrawWidth);
  const updatePageOverlayStrokes = useStore((s) => s.updatePageOverlayStrokes);
  const currentOverlayStrokes = useStore((s) => s.pages.find((p) => p.id === s.currentPageId)?.overlayStrokes ?? EMPTY_OVERLAY_STROKES);

  const currentPageId = useStore((s) => s.currentPageId);
  const focusBlockId = useStore((s) => s.focusBlockId);
  const selectedTableBlock = useStore((s) => {
    if (s.selection.length !== 1) return null;
    const block = s.blocks.find((b) => b.id === s.selection[0]);
    return block?.type === 'table' ? block : null;
  });
  /** The ribbon grows a 表格 tab while a table block is the picked one. */
  const tableSelected = Boolean(selectedTableBlock);
  const tableBorderSize = selectedTableBlock ? selectedTableBlock.table?.border?.size ?? 1 : null;
  const [activeInlineTableId, setActiveInlineTableId] = useState<string | null>(null);
  const [tableFill, setTableFill] = useState<TableFillState | null>(null);
  const [tableSelection, setTableSelection] = useState<{ canMerge: boolean; canSplit: boolean; selectedCount?: number; inlineTableId?: string | null } | null>(null);
  const [tableBlockActive, setTableBlockActive] = useState<{ blockId: string; selectedCount: number } | null>(null);
  const [tableStyleState, setTableStyleState] = useState<TableStyleState>(DEFAULT_TABLE_STYLE_STATE);
  const [equationActive, setEquationActive] = useState(false);
  const [equationSize, setEquationSize] = useState(18);
  const [equationAlign, setEquationAlign] = useState<EquationAlignment>('inline');
  const tabBeforeEquation = useRef<Tab>('home');
  const tabBeforeTable = useRef<Tab>('home');

  useEffect(() => {
    // The equation editor lives inside a block; switching pages unmounts it.
    setEquationActive(false);
    setTab((current) => {
      if (current !== 'equation') return current;
      return tabBeforeEquation.current === 'equation' ? 'home' : tabBeforeEquation.current;
    });
  }, [currentPageId]);

  useEffect(() => {
    const onContext = (event: Event) => {
      const detail = (event as CustomEvent<{ active: boolean; size: number; align?: EquationAlignment }>).detail;
      setEquationActive(detail.active);
      if (detail.active) {
        setEquationSize(detail.size);
        setEquationAlign(detail.align ?? 'inline');
        setTab((current) => {
          if (current !== 'equation') tabBeforeEquation.current = current;
          return 'equation';
        });
      } else {
        setTab((current) => current === 'equation'
          ? (tabBeforeEquation.current === 'equation' ? 'home' : tabBeforeEquation.current)
          : current);
      }
    };
    window.addEventListener('mynote:equation-context', onContext);
    return () => window.removeEventListener('mynote:equation-context', onContext);
  }, []);

  const equationCommand = (detail: { latex?: string; size?: number; align?: EquationAlignment }) => {
    window.dispatchEvent(new CustomEvent('mynote:equation-command', { detail }));
  };

  const resolvedInlineTableId = activeInlineTableId ?? tableSelection?.inlineTableId ?? null;
  const tableContextActive = tableSelected || caret.inTable || Boolean(tableSelection?.inlineTableId);
  const tableTargetId = selectedTableBlock ? selectedTableBlock.id : (tableBlockActive?.blockId ?? resolvedInlineTableId);
  const multiCellTableTarget = Boolean(
    selectedTableBlock
    || (resolvedInlineTableId && (tableSelection?.selectedCount ?? 0) > 1)
    || (resolvedInlineTableId && currentEditorRange()?.collapsed !== false && tableSelection)
    || (tableBlockActive && (tableBlockActive.selectedCount > 1 || currentEditorRange()?.collapsed !== false)),
  );
  const caretNode = savedRange.current?.startContainer;
  const caretCell = (caretNode instanceof Element ? caretNode : caretNode?.parentElement)?.closest<HTMLTableCellElement>('td, th');
  const fillColor = tableFill && tableFill.targetId === tableTargetId
    ? tableFill.color
    : (selectedTableBlock ? selectedTableBlock.table?.cellBg?.['0:0'] : caretCell?.style.backgroundColor) || 'transparent';
  const sendTableAction = (action: string) =>
    window.dispatchEvent(
      new CustomEvent('mynote:table-action', {
        detail: {
          action,
          ...(selectedTableBlock || (tableBlockActive && !resolvedInlineTableId)
            ? { blockId: selectedTableBlock ? selectedTableBlock.id : tableBlockActive?.blockId }
            : { inlineTableId: tableTargetId }),
        },
      }),
    );

  // The table tab disappears with the selection, so fall back to 开始.
  useEffect(() => {
    if (!tableContextActive && tab === 'table') {
      setTab(tabBeforeTable.current === 'table' ? 'home' : tabBeforeTable.current);
    }
    if (!tableContextActive || tab !== 'table') {
      setPanel((current) => (current === 'fill' || current === 'border' || current === 'tableStyle') ? null : current);
    }
  }, [tableContextActive, tab]);

  useEffect(() => {
    const onTableStyle = (event: Event) => {
      const detail = (event as CustomEvent<TableStyleState | null>).detail;
      if (detail) setTableStyleState(detail);
    };
    window.addEventListener('mynote:table-style-state', onTableStyle);
    return () => window.removeEventListener('mynote:table-style-state', onTableStyle);
  }, []);

  useEffect(() => {
    if (selectedTableBlock?.table) {
      setTableStyleState(readTableDataStyle(selectedTableBlock.table));
    }
  }, [
    selectedTableBlock?.id,
    selectedTableBlock?.table?.header,
    selectedTableBlock?.table?.stylePreset,
    selectedTableBlock?.table?.bandedRows,
    selectedTableBlock?.table?.firstCol,
  ]);

  useEffect(() => {
    const onTableFill = (event: Event) => {
      const detail = (event as CustomEvent<TableFillState>).detail;
      setTableFill((current) => detail.color !== null ? detail : current?.targetId === detail.targetId ? null : current);
    };
    window.addEventListener('mynote:table-fill-state', onTableFill);
    return () => window.removeEventListener('mynote:table-fill-state', onTableFill);
  }, []);

  useEffect(() => {
    const onTableSelection = (event: Event) => {
      setTableSelection((event as CustomEvent<{ canMerge: boolean; canSplit: boolean; selectedCount?: number; inlineTableId?: string | null } | null>).detail);
    };
    const onTableBlockActive = (event: Event) => {
      setTableBlockActive((event as CustomEvent<{ blockId: string; selectedCount: number } | null>).detail);
    };
    window.addEventListener('mynote:table-selection-state', onTableSelection);
    window.addEventListener('mynote:table-block-active', onTableBlockActive);
    return () => {
      window.removeEventListener('mynote:table-selection-state', onTableSelection);
      window.removeEventListener('mynote:table-block-active', onTableBlockActive);
    };
  }, []);

  useEffect(() => {
    if (!tableContextActive) setTableSelection(null);
  }, [tableContextActive]);

  const addTextBlock = useStore((s) => s.addTextBlock);
  // unified inline image insertion; standalone addImageBlock removed on desktop
  const createPage = useStore((s) => s.createPage);
  const notify = useStore((s) => s.notify);
  const openLinkPicker = useStore((s) => s.openLinkPicker);

  const railOpen = useStore((s) => s.railOpen);
  const pagePanelOpen = useStore((s) => s.pagePanelOpen);
  const toggleRail = useStore((s) => s.toggleRail);
  const togglePagePanel = useStore((s) => s.togglePagePanel);

  const canUndo = useStore((s) => s.undoStack.length > 0);
  const canRedo = useStore((s) => s.redoStack.length > 0);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const demoMode = useStore((s) => s.demoMode);

  useEffect(() => {
    const onSelectionChange = () => {
      const range = currentEditorRange();
      const node = range?.startContainer;
      const el = node instanceof Element ? node : node?.parentElement;
      if (el && range) {
        savedRange.current = range.cloneRange();
        setCmd(readCmdState(range));
        const list = el.closest<HTMLElement>('ol, ul');
        setListStyle(list ? listMarkerStyle(list) : '');
        setTextFormat(readTextFormat(el));
        const blockTag = el.closest('blockquote')
          ? 'blockquote'
          : (el.closest('h1,h2,h3,h4,h5,h6,p')?.tagName.toLowerCase() ?? 'p');
        setCurrentStyleTag(STYLE_OPTIONS.some((option) => option.tag === blockTag) ? blockTag : 'p');
        const cell = el.closest('td, th');
        const inlineTable = cell?.closest<HTMLTableElement>('table.inline-table');
        setActiveInlineTableId(inlineTable?.dataset.inlineTableId ?? null);
        if (inlineTable) setTableStyleState(readInlineTableStyle(inlineTable));
        setCaret({
          inTable: Boolean(cell),
          inText: Boolean(el.closest('.block-editable')),
        });
      } else {
        const activeEl = document.activeElement;
        if (!activeEl?.closest?.('.ribbon, .popover, .text-selection-toolbar')) {
          savedRange.current = null;
        }
        setTextFormat(null);
        setCurrentStyleTag('p');
        setCmd(INITIAL_STATE);
        setListStyle('');
        setCaret({ inTable: false, inText: false });
        setActiveInlineTableId(null);
      }
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, []);

  useEffect(() => {
    const onTableFormat = (event: Event) => {
      const format = (event as CustomEvent<TextFormatState | null>).detail;
      setTextFormat(format);
      setCmd((current) => ({
        ...current,
        bold: format?.bold ?? false,
        italic: format?.italic ?? false,
        underline: format?.underline ?? false,
        strike: format?.strike ?? false,
        sup: format?.sup ?? false,
        sub: format?.sub ?? false,
      }));
    };
    window.addEventListener('mynote:table-format-state', onTableFormat);
    return () => window.removeEventListener('mynote:table-format-state', onTableFormat);
  }, []);

  const withSelection = (fn: () => void) => {
    const s = useStore.getState();
    if (s.trashOpen || s.demoMode) return false;
    const curPage = s.pages.find((p) => p.id === s.currentPageId);
    const curSection = curPage ? s.sections.find((sec) => sec.id === curPage.sectionId) : undefined;
    if (isPageLocked(curPage, curSection, s.unlockedIds)) return false;
    const sel = document.getSelection();
    const live = currentEditorRange();
    const range = live ?? savedRange.current;
    const host = range && editorForRange(range);
    if (!sel || !range || !host) return false;
    if (!live || document.activeElement !== host) {
      host.focus({ preventScroll: true });
      sel.removeAllRanges();
      sel.addRange(range);
    }
    fn();
    setCmd(readCmdState());
    return true;
  };

  /**
   * Insert a marker without consuming the selected text. `insertHTML` replaces
   * the selection, which used to delete the words the user had highlighted.
   */
  const insertMarkupPreservingSelection = (html: string) => {
    const selection = document.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (range.collapsed) {
      document.execCommand('insertHTML', false, html);
      return;
    }
    const anchorEl = range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
    const host = anchorEl?.closest<HTMLElement>('.block-editable, .cell-editable');
    if (!host) return;
    const template = document.createElement('template');
    template.innerHTML = html;
    const paragraph = anchorEl?.closest<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, blockquote');
    if (paragraph && paragraph !== host && host.contains(paragraph)) {
      paragraph.insertBefore(template.content, paragraph.firstChild);
    } else {
      const collapsed = range.cloneRange();
      collapsed.collapse(true);
      collapsed.insertNode(template.content);
    }
    host.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /** After lifting a list out of <p>, the caret may sit on the editor root. */
  const settleListSelection = (editor: HTMLElement) => {
    const selection = document.getSelection();
    const anchor = selection?.anchorNode;
    const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement;
    if (anchorEl?.closest('ol, ul')) return;
    const firstItem = editor.querySelector('ol > li, ul > li');
    if (!firstItem) return;
    const range = document.createRange();
    range.selectNodeContents(firstItem);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  };

  /** Paragraph/list indentation, without turning the paragraph into a quote. */
  const changeIndent = (delta: number) => {
    changeIndentSelection(delta);
  };

  const alignContent = (align: 'left' | 'center' | 'right') => {
    const event = new CustomEvent('mynote:align-inline-image', { detail: { align }, cancelable: true });
    if (!window.dispatchEvent(event)) return;
    if ((multiCellTableTarget || tableSelected) && tableTargetId) {
      const tableAction = { left: 'alignLeft', center: 'alignCenter', right: 'alignRight' }[align];
      sendTableAction(tableAction);
      setCmd((current) => ({
        ...current,
        alignLeft: align === 'left',
        alignCenter: align === 'center',
        alignRight: align === 'right',
      }));
      return;
    }
    const command = { left: 'justifyLeft', center: 'justifyCenter', right: 'justifyRight' }[align];
    withSelection(() => exec(command));
  };

  const applyListFormat = (kind: ListKind, style?: string) => {
    withSelection(() => {
      const selection = document.getSelection();
      if (!selection?.rangeCount) return;
      const anchor = selection.anchorNode;
      const el = anchor instanceof Element ? anchor : anchor?.parentElement;
      const editor = el?.closest<HTMLElement>('.block-editable, .cell-editable');
      if (!editor || !editor.contains(selection.focusNode)) return;
      const command = kind === 'ol' ? 'insertOrderedList' : 'insertUnorderedList';
      if (!style) {
        if (queryCmdState(command)) exec(command);
        if (normalizeListNesting(editor)) {
          editor.dispatchEvent(new Event('input', { bubbles: true }));
          settleListSelection(editor);
        }
        setListStyle('');
        return;
      }
      // execCommand toggles an existing list off; only run it to create/convert a list.
      if (!queryCmdState(command)) exec(command);
      if (selection.rangeCount) {
        let changed = false;
        for (const list of listsInSelection(editor, selection.getRangeAt(0))) {
          if (list.tagName.toLowerCase() !== kind || list.style.listStyleType === style) continue;
          list.style.listStyleType = style;
          changed = true;
        }
        if (changed) editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (normalizeListNesting(editor)) {
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        settleListSelection(editor);
      }
      setListStyle(style);
    });
    setPanel(null);
  };

  const applyInlineTextCmd = (command: 'bold' | 'italic' | 'underline' | 'strikeThrough' | 'superscript' | 'subscript') => {
    if (multiCellTableTarget && tableTargetId) {
      sendTableAction(command);
      return;
    }
    withSelection(() => exec(command));
  };

  const applyHighlight = (color: string) => {
    if (multiCellTableTarget && tableTargetId) {
      sendTableAction(`highlight:${color}`);
      if (color !== 'transparent') setHighlightColor(color);
      setPanel(null);
      return;
    }
    if (color === 'transparent') {
      // Remove the paint instead of writing "background-color: transparent".
      withSelection(() => applyInlineStyle({ 'background-color': '' }, false));
    } else {
      withSelection(() => applyInlineStyle({ 'background-color': color }, false));
      setHighlightColor(color);
    }
    setPanel(null);
  };

  const applyColor = (color: string) => {
    if ((caret.inTable || multiCellTableTarget) && tableTargetId) sendTableAction(`textColor:${color}`);
    else if (color === 'auto') {
      withSelection(() => clearInlineTextColor());
    } else {
      withSelection(() => {
        document.execCommand('styleWithCSS', false, 'true');
        document.execCommand('foreColor', false, color);
      });
    }
    setTextFormat((current) => current
      ? (color === 'auto'
        ? { ...current, isAutoColor: true, mixedColor: false }
        : { ...current, color, isAutoColor: false, mixedColor: false })
      : current);
    setPanel(null);
  };

  const applySize = (size: number) => {
    if ((caret.inTable || multiCellTableTarget) && tableTargetId && (multiCellTableTarget || currentEditorRange()?.collapsed !== false)) {
      sendTableAction(`fontSize:${size}`);
    } else withSelection(() => applyInlineStyle({ 'font-size': `${size}px` }));
    setTextFormat((current) => current ? { ...current, fontSize: `${size}px`, mixedFontSize: false } : current);
    setPanel(null);
  };

  const applyFont = (fontFamily: string) => {
    ensureWebFontsForValue(fontFamily);
    const value = fontFamily || 'inherit';
    if ((caret.inTable || multiCellTableTarget) && tableTargetId) sendTableAction(`fontFamily:${value}`);
    else withSelection(() => applyInlineStyle({ 'font-family': value }));
    const selected = FONT_OPTIONS.find((font) => font.value === fontFamily)?.label ?? '默认字体';
    setTextFormat((current) => current ? { ...current, fontFamily: selected, mixedFontFamily: false } : current);
    setPanel(null);
  };

  const clearFormatting = () => {
    if (multiCellTableTarget && tableTargetId) {
      sendTableAction('clearFormat');
      return;
    }
    withSelection(() => clearSelectionFormatting());
  };

  const applyStyle = (tag: string) => {
    withSelection(() => formatBlock(tag));
    setCurrentStyleTag(tag);
    setPanel(null);
  };

  const openLinkPanel = () => {
    linkTarget.current = captureLinkTarget();
    const selected = linkTarget.current.range?.toString().trim() ?? '';
    setLinkDraft({ url: '', text: selected });
    setPanel('link');
  };

  const commitLink = () => {
    const url = linkDraft.url.trim();
    if (!url) {
      notify('请填写链接地址');
      return;
    }
    const html = makeExternalLink(url, linkDraft.text.trim() || url);
    if (!html) {
      notify('请输入有效的网页或邮件链接');
      return;
    }
    if (!linkTarget.current || !insertLinkAtTarget(linkTarget.current, html)) {
      notify('请先选择一个页面');
      return;
    }
    setPanel(null);
  };

  const syncRibbonScroll = () => {
    const el = ribbonBodyRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setRibbonScroll((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  };

  useEffect(() => {
    const el = ribbonBodyRef.current;
    if (!el) return;
    const frame = window.requestAnimationFrame(syncRibbonScroll);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncRibbonScroll);
    observer?.observe(el);
    window.addEventListener('resize', syncRibbonScroll);
    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', syncRibbonScroll);
    };
  }, [tab, tableContextActive, equationActive]);

  const scrollRibbonBy = (delta: number) => {
    const el = ribbonBodyRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientWidth * 0.55));
    el.scrollBy({ left: delta * step, behavior: 'smooth' });
  };

  const canEditCurrentPage = () => {
    const s = useStore.getState();
    if (s.trashOpen) { notify('请先关闭最近删除视图后再编辑页面'); return false; }
    if (s.demoMode) { notify('只读演示模式下无法编辑'); return false; }
    if (!s.currentPageId) { notify('请先选择一个页面'); return false; }
    const page = s.pages.find((p) => p.id === s.currentPageId);
    const section = page ? s.sections.find((sec) => sec.id === page.sectionId) : undefined;
    if (isPageLocked(page, section, s.unlockedIds)) { notify('请先解锁当前页面'); return false; }
    return true;
  };

  const startInternalLink = () => {
    if (!canEditCurrentPage()) return;
    openLinkPicker(true);
  };

  const rememberCanvasAnchor = () => {
    const state = useStore.getState();
    const activeBlock = (state.focusBlockId && state.blocks.find((b) => b.id === state.focusBlockId))
      ?? state.blocks.find((b) => state.selection.includes(b.id) && b.type === 'text');
    if (activeBlock) {
      canvasPointer.x = activeBlock.x;
      canvasPointer.y = activeBlock.y;
    }
  };

  const insertTable = () => {
    if (!canEditCurrentPage()) return;
    rememberCanvasAnchor();
    setTablePick({ rows: 0, cols: 0 });
    setPanel('tableSize');
  };

  const runInTextEditorOrCreate = (fn: () => void) => {
    if (!canEditCurrentPage()) return;
    const range = currentEditorRange() ?? savedRange.current;
    const rangeHost = range && editorForRange(range);
    if (range && rangeHost) {
      const selection = window.getSelection();
      rangeHost.focus({ preventScroll: true });
      selection?.removeAllRanges();
      selection?.addRange(range);
      fn();
      setCmd(readCmdState());
      return;
    }
    const selection = window.getSelection();
    const node = selection?.anchorNode ?? null;
    const host = node instanceof Element ? node : node?.parentElement ?? null;
    if (host?.closest('.block-editable')) {
      fn();
      setCmd(readCmdState());
      return;
    }
    const focused = focusBlockId
      ? document.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(focusBlockId)}"] .block-editable`)
      : null;
    const stateNow = useStore.getState();
    const selectedText = stateNow.blocks.find((block) => stateNow.selection.includes(block.id) && block.type === 'text');
    const target = focused ?? (selectedText
      ? document.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(selectedText.id)}"] .block-editable`)
      : null);
    if (target) {
      target.focus();
      const nextRange = document.createRange();
      nextRange.selectNodeContents(target);
      nextRange.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(nextRange);
      fn();
      setCmd(readCmdState());
      return;
    }
    const pageId = useStore.getState().currentPageId;
    if (!pageId) return;
    const id = addTextBlock(pageId, canvasPointer.x, canvasPointer.y);
    const tryRun = (remaining: number) => {
      const editable = document.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"] .block-editable`);
      if (!editable) {
        if (remaining > 0) window.requestAnimationFrame(() => tryRun(remaining - 1));
        return;
      }
      editable.focus();
      const nextRange = document.createRange();
      nextRange.selectNodeContents(editable);
      nextRange.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(nextRange);
      fn();
      setCmd(readCmdState());
    };
    window.requestAnimationFrame(() => tryRun(10));
  };

  const insertTableAt = (rows: number, cols: number) => {
    runInTextEditorOrCreate(() => insertInlineTable(rows, cols));
  };

  /** A small table that lives inside the current text box. */
  const insertInlineTable = (rows = 3, cols = 3) => {
    document.execCommand(
      'insertHTML',
      false,
      buildInlineTableHtml(rows, cols),
    );
    const selection = window.getSelection();
    const node = selection?.anchorNode ?? null;
    const host = node instanceof Element ? node.closest('.block-editable') : node?.parentElement?.closest('.block-editable');
    host?.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const insertTextBox = () => {
    if (!canEditCurrentPage()) return;
    addTextBlock(currentPageId!, canvasPointer.x, canvasPointer.y);
  };

  const insertImage = async () => {
    if (!canEditCurrentPage()) return;
    const file = await pickFile('image/*');
    if (!file) return;
    await insertInlineImageDesktop(currentPageId!, canvasPointer.x, canvasPointer.y, file);
  };

  const insertAttachment = async () => {
    if (!canEditCurrentPage()) return;
    const rangeSnap = savedRange.current?.startContainer.isConnected ? savedRange.current.cloneRange() : null;
    const rangeHost = rangeSnap
      ? ((rangeSnap.startContainer.nodeType === Node.ELEMENT_NODE
        ? (rangeSnap.startContainer as Element)
        : rangeSnap.startContainer.parentElement)?.closest<HTMLElement>('.cell-editable, .block-editable') ?? null)
      : null;
    const file = await pickFile('*/*');
    if (!file) return;
    if (file.type.startsWith('image/')) {
      await insertInlineImageDesktop(currentPageId!, canvasPointer.x, canvasPointer.y, file);
    } else {
      await insertAttachmentSmart(currentPageId!, canvasPointer.x, canvasPointer.y, file, {
        targetEditable: rangeHost,
        range: rangeSnap,
      });
    }
  };

  return (
    <div className="ribbon">
      <div className="ribbon-tabs-row">
        <div className="ribbon-tabs">
          {(
            [
              ['home', '开始'],
              ['insert', '插入'],
              ['draw', '绘图'],
              ['view', '视图'],
              ...(tableContextActive ? ([['table', '表格']] as [Tab, string][]) : []),
              ...(equationActive ? ([['equation', '公式']] as [Tab, string][]) : []),
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              className={`ribbon-tab ${tab === id ? 'is-active' : ''}`}
              onClick={() => {
                if (id === 'table' && savedRange.current?.startContainer.isConnected) {
                  const selection = window.getSelection();
                  selection?.removeAllRanges();
                  selection?.addRange(savedRange.current);
                }
                if (id === 'table' && tab !== 'table') tabBeforeTable.current = tab;
                if (id === 'equation' && tab !== 'equation') tabBeforeEquation.current = tab;
                setDrawMode(id === 'draw');
                setPanel(null);
                setTab(id);
              }}
              onMouseDown={(e) => e.preventDefault()}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="ribbon-body-wrap">
        {ribbonScroll.left && (
          <button
            type="button"
            className="ribbon-scroll-btn is-left"
            title="向左查看更多工具"
            aria-label="向左滚动工具栏"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => scrollRibbonBy(-1)}
          >
            <FluentIcon icon={ChevronLeft16Regular} size={16} />
          </button>
        )}
        <div
          ref={ribbonBodyRef}
          className="ribbon-body"
          onScroll={syncRibbonScroll}
          onWheel={(event) => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.currentTarget.scrollWidth > event.currentTarget.clientWidth) {
              event.currentTarget.scrollLeft += event.deltaY;
            }
          }}
        >
          {tab === 'home' && (
            <RibbonHomeTab
              cmd={cmd}
              textFormat={textFormat}
              highlightColor={highlightColor}
              currentStyleTag={currentStyleTag}
              listStyle={listStyle}
              panel={panel}
              setPanel={setPanel}
              canUndo={canUndo}
              canRedo={canRedo}
              undo={undo}
              redo={redo}
              tagSummaryOpen={tagSummaryOpen}
              toggleTagSummary={toggleTagSummary}
              formatPainter={formatPainter}
              setFormatPainter={setFormatPainter}
              clearFormatPainter={clearFormatPainter}
              linkDraft={linkDraft}
              setLinkDraft={setLinkDraft}
              anchorStyle={anchorStyle}
              anchorFont={anchorFont}
              anchorSize={anchorSize}
              anchorColor={anchorColor}
              anchorHighlight={anchorHighlight}
              anchorBullet={anchorBullet}
              anchorNumber={anchorNumber}
              anchorLink={anchorLink}
              withSelection={withSelection}
              notify={notify}
              applyStyle={applyStyle}
              applyFont={applyFont}
              applySize={applySize}
              applyInlineTextCmd={applyInlineTextCmd}
              applyColor={applyColor}
              applyHighlight={applyHighlight}
              insertMarkupPreservingSelection={insertMarkupPreservingSelection}
              applyListFormat={applyListFormat}
              changeIndent={changeIndent}
              alignContent={alignContent}
              openLinkPanel={openLinkPanel}
              commitLink={commitLink}
              startInternalLink={startInternalLink}
              clearFormatting={clearFormatting}
            />
          )}

          {tab === 'insert' && (
            <RibbonInsertTab
              cmd={cmd}
              panel={panel}
              setPanel={setPanel}
              anchorTable={anchorTable}
              anchorCallout={anchorCallout}
              anchorTemplates={anchorTemplates}
              tablePick={tablePick}
              setTablePick={setTablePick}
              currentPageId={currentPageId}
              demoMode={demoMode}
              insertTable={insertTable}
              insertTableAt={insertTableAt}
              insertImage={insertImage}
              insertAttachment={insertAttachment}
              runInTextEditorOrCreate={runInTextEditorOrCreate}
              rememberCanvasAnchor={rememberCanvasAnchor}
              setCurrentStyleTag={setCurrentStyleTag}
              createPage={createPage}
              startInternalLink={startInternalLink}
              insertSpaceMode={insertSpaceMode}
              spaceAdjustMode={spaceAdjustMode}
              setInsertSpaceMode={setInsertSpaceMode}
            />
          )}

          {tab === 'equation' && equationActive && (
            <RibbonEquationTab
              equationAlign={equationAlign}
              setEquationAlign={setEquationAlign}
              equationSize={equationSize}
              setEquationSize={setEquationSize}
              equationCommand={equationCommand}
            />
          )}

          {tab === 'table' && (
            <RibbonTableTab
              panel={panel}
              setPanel={setPanel}
              anchorFill={anchorFill}
              fillColor={fillColor}
              tableSelection={tableSelection}
              tableBorderSize={tableBorderSize}
              tableStyleState={tableStyleState}
              sendTableAction={sendTableAction}
            />
          )}

          {tab === 'draw' && (
            <RibbonDrawTab
              panel={panel}
              setPanel={setPanel}
              drawMode={drawMode}
              setDrawMode={setDrawMode}
              insertSpaceMode={insertSpaceMode}
              spaceAdjustMode={spaceAdjustMode}
              setInsertSpaceMode={setInsertSpaceMode}
              drawTool={drawTool}
              setDrawTool={setDrawTool}
              drawColor={drawColor}
              setDrawColor={setDrawColor}
              drawWidth={drawWidth}
              setDrawWidth={setDrawWidth}
              currentPageId={currentPageId}
              currentOverlayStrokes={currentOverlayStrokes}
              updatePageOverlayStrokes={updatePageOverlayStrokes}
            />
          )}

          {tab === 'view' && (
            <RibbonViewTab
              panel={panel}
              setPanel={setPanel}
              railOpen={railOpen}
              toggleRail={toggleRail}
              pagePanelOpen={pagePanelOpen}
              togglePagePanel={togglePagePanel}
              paper={paper}
              setPaper={setPaper}
              outlineNumbering={outlineNumbering}
              setOutlineNumbering={setOutlineNumbering}
              outlineOpen={outlineOpen}
              toggleOutline={toggleOutline}
              hasAnyLock={hasAnyLock}
              unlockedCount={unlockedCount}
              lockAllProtected={lockAllProtected}
              zoom={zoom}
              setZoom={setZoom}
              docked={docked}
              onToggleDock={onToggleDock}
            />
          )}
        </div>
        {ribbonScroll.right && (
          <button
            type="button"
            className="ribbon-scroll-btn is-right"
            title="向右查看更多工具"
            aria-label="向右滚动工具栏"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => scrollRibbonBy(1)}
          >
            <FluentIcon icon={ChevronRight16Regular} size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
