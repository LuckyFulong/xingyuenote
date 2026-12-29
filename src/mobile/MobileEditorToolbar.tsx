import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  Add24Filled,
  Add24Regular,
  Attach24Regular,
  Camera24Regular,
  Checkmark24Regular,
  ChevronDown24Regular,
  Clock24Regular,
  Code24Regular,
  Dismiss24Regular,
  Highlight24Filled,
  Highlight24Regular,
  Image24Filled,
  Image24Regular,
  Lightbulb24Regular,
  LineHorizontal124Regular,
  Link24Regular,
  Mic24Regular,
  Pen24Regular,
  Table24Regular,
  TextAlignCenter24Regular,
  TextAlignJustify24Regular,
  TextAlignLeft24Regular,
  TextAlignRight24Regular,
  TextBold24Filled,
  TextBold24Regular,
  TextBulletListLtr24Filled,
  TextBulletListLtr24Regular,
  TextFont24Filled,
  TextFont24Regular,
  TextIndentDecreaseLtr24Regular,
  TextIndentIncreaseLtr24Regular,
  TextItalic24Filled,
  TextItalic24Regular,
  TextNumberListLtr24Filled,
  TextNumberListLtr24Regular,
  TextQuote24Regular,
  TextStrikethrough24Filled,
  TextStrikethrough24Regular,
  TextUnderline24Filled,
  TextUnderline24Regular,
} from '@fluentui/react-icons';
import { FluentIcon, ListTodoIcon } from '../shared/ui/FluentIcon';
import { normalizeCustomFontSize } from '../shared/ui/FontSizeMenu';
import {
  applyInlineStyle,
  BLOCK_INDENT_STEP,
  CALLOUT_VARIANTS,
  changeIndentSelection,
  exec,
  FONT_SIZES,
  insertCalloutBox,
  insertCodeBlock,
  insertHorizontalRule,
  queryCmdState,
  toggleBlockquote,
} from '../editor';
import { audioRecorder } from '../features/audio/audioRecorder';
import { insertTimestampAtCaret } from '../inputRules';
import { buildLinkTargetFromRange, setPendingLinkTarget } from '../linkInsertion';
import { isCapacitorRuntime } from '../platform';
import { useStore } from '../store';
import { captureFlowInsertion, type FlowInsertionAnchor } from './mobileFlow';
import {
  captureStyleSelection,
  flowAnchorFromStyleSelection,
  IME_TARGET,
  MOBILE_TEXT_EDITOR,
  resolveStyleRange,
  restoreStyleSelectionFocus,
  runStyleCommand,
  scrollStyleSelectionIntoView,
  setStyleBlockTag,
  usableStyleSelection,
  type StyleSelection,
} from './mobileStyleSelection';
import './MobileEditorToolbar.css';

type ToolbarMenu = null | 'style' | 'image' | 'more' | 'callout';

const CALLOUT_ACCENTS: Record<'info' | 'tip' | 'warn' | 'important', string> = {
  info: '#2563EB',
  tip: '#16A34A',
  warn: '#D97706',
  important: '#DC2626',
};

const TEXT_COLORS = [
  { hex: '#1F2937', name: '墨黑' },
  { hex: '#64748B', name: '石板灰' },
  { hex: '#2563EB', name: '晴空蓝' },
  { hex: '#0D9488', name: '翡翠青' },
  { hex: '#16A34A', name: '森野绿' },
  { hex: '#EA580C', name: '落日橙' },
  { hex: '#E11D48', name: '珊瑚红' },
  { hex: '#7C3AED', name: '星辰紫' },
] as const;
const FORMAT_STATES = ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList'] as const;

function formatState(selection: StyleSelection | null) {
  if (!selection) {
    return { tag: 'p', size: 16, color: '', states: FORMAT_STATES.map(() => false) };
  }
  const liveSelection = window.getSelection();
  const liveRange = liveSelection?.rangeCount ? liveSelection.getRangeAt(0) : null;
  const liveNode = liveRange?.startContainer;
  const node = liveNode && selection.host.contains(liveNode) ? liveNode : selection.start.node;
  let el: Element | null = node instanceof Element ? node : node?.parentElement ?? null;
  // A selection starting at the editable host boundary (e.g. Select All) has no
  // inline parent; inspect the first selected child block for the real heading state.
  if (el === selection.host && liveRange) {
    const index = Math.min(liveRange.startOffset, Math.max(0, selection.host.childNodes.length - 1));
    const child = selection.host.childNodes[index];
    if (child) el = child instanceof Element ? child : child.parentElement;
  }
  const tag = el?.closest('h1, h2, h3, h4')?.tagName.toLowerCase() ?? 'p';
  const computed = el ? getComputedStyle(el) : null;
  const size = computed && Number.parseFloat(computed.fontSize);
  const color = computed?.color || '';
  return {
    tag,
    size: size || 16,
    color,
    states: FORMAT_STATES.map((command) => Boolean(queryCmdState(command))),
  };
}

function viewportHeight() {
  const viewport = window.visualViewport;
  // Multiplying by scale keeps ordinary pinch zoom from looking like an IME.
  return viewport ? Math.min(window.innerHeight, viewport.height * viewport.scale) : window.innerHeight;
}

function PanelHeader({ title, label, close }: { title: string; label: string; close: () => void }) {
  return (
    <div className="mobile-panel-head">
      <span>{title}</span>
      <button type="button" className="mobile-panel-close" data-mobile-menu-close aria-label={label} onClick={close}>
        <FluentIcon icon={Dismiss24Regular} size={18} />
      </button>
    </div>
  );
}

interface MobileEditorToolbarProps {
  pageId: string;
  disabled: boolean;
  /** Controls right-edge spring-bounce visibility (read-only vs edit mode). */
  isOpen?: boolean;
  /** Standalone tables own their cell editing commands. */
  textToolsDisabled?: boolean;
  onInsertTodo: (selection?: StyleSelection | null) => void;
  onInsertInk: (anchor?: FlowInsertionAnchor) => void;
  onInsertTable: (anchor?: FlowInsertionAnchor) => void;
  onPickImageGallery: (selection?: StyleSelection | null) => void;
  onTakePhoto: (selection?: StyleSelection | null) => void;
  onPickAttachment: (anchor?: FlowInsertionAnchor) => void;
  onOpenLinkPicker: () => void;
  onEnsureEditableFocus: () => void;
}

export function MobileEditorToolbar({
  pageId,
  disabled,
  isOpen = true,
  textToolsDisabled = false,
  onInsertTodo,
  onInsertInk,
  onInsertTable,
  onPickImageGallery,
  onTakePhoto,
  onPickAttachment,
  onOpenLinkPicker,
  onEnsureEditableFocus,
}: MobileEditorToolbarProps) {
  const [menu, setMenu] = useState<ToolbarMenu>(null);
  const [styleReady, setStyleReady] = useState(false);
  const [styleAvailable, setStyleAvailable] = useState(false);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [sizePickerOpen, setSizePickerOpen] = useState(false);
  const [customSizeInput, setCustomSizeInput] = useState('16');
  const [{ tag: activeBlockTag, size: fontSize, color: activeColor, states }, setStyleState] = useState(() => formatState(null));
  const zoneRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const recentSelection = useRef<StyleSelection | null>(null);
  const pendingSelection = useRef<StyleSelection | null>(null);
  const menuSelection = useRef<StyleSelection | null>(null);
  const styleSelection = useRef<StyleSelection | null>(null);
  const viewportRest = useRef({ height: 0, width: 0 });
  const styleOpeningHeight = useRef(0);
  const focusPanelOnOpen = useRef(false);
  const restoreTriggerOnClose = useRef(false);
  const shell = () => zoneRef.current?.closest('.mobile-app-shell') ?? null;

  const rememberBeforeToolbar = () => {
    const active = document.activeElement;
    const host = active instanceof HTMLElement && active.matches(MOBILE_TEXT_EDITOR) ? active : undefined;
    pendingSelection.current = captureStyleSelection(pageId, shell(), host);
  };

  const resolveCurrentSelection = (): StyleSelection | null => {
    const scope = shell();
    const active = document.activeElement;
    const host = active instanceof HTMLElement && active.matches(MOBILE_TEXT_EDITOR) ? active : undefined;
    const inputOtherThanBody = active instanceof HTMLElement && active.matches(IME_TARGET) && !host;
    const saved = inputOtherThanBody
      ? null
      : (host && captureStyleSelection(pageId, scope, host))
        ?? pendingSelection.current
        ?? captureStyleSelection(pageId, scope)
        ?? recentSelection.current;
    pendingSelection.current = null;
    return usableStyleSelection(saved, pageId, scope) ? saved : null;
  };

  const closeMenu = () => {
    const restoreTrigger = Boolean(document.activeElement?.closest('[data-mobile-toolbar-panel]') && focusPanelOnOpen.current);
    const wasStyleMenu = menu === 'style';
    if (wasStyleMenu && restoreTrigger) {
      restoreTriggerOnClose.current = true;
    } else if (!wasStyleMenu && Boolean(document.activeElement?.closest('[data-mobile-toolbar-panel]') || focusPanelOnOpen.current)) {
      triggerRef.current?.focus({ preventScroll: true });
    } else if (wasStyleMenu && document.activeElement instanceof HTMLElement) {
      // Keep the IME closed when the user dismisses the style panel; tap正文 to resume typing.
      document.activeElement.blur();
    }
    focusPanelOnOpen.current = false;
    setColorPickerOpen(false);
    setSizePickerOpen(false);
    setStyleReady(false);
    setMenu(null);
  };

  const toggleMenu = (next: Exclude<ToolbarMenu, null>, event: MouseEvent<HTMLButtonElement>) => {
    if (next === 'style' && textToolsDisabled) return;
    triggerRef.current = event.currentTarget;
    if (menu === next) {
      closeMenu();
      return;
    }
    if (next === 'style') {
      const scope = shell();
      const active = document.activeElement;
      const host = active instanceof HTMLElement && active.matches(MOBILE_TEXT_EDITOR) ? active : undefined;
      // Selection may disappear on touch focusout even before click. Use the
      // pointerdown capture for that trusted tap; never pick another paragraph.
      const inputOtherThanBody = active instanceof HTMLElement && active.matches(IME_TARGET) && !host;
      const saved = inputOtherThanBody ? null : (host && captureStyleSelection(pageId, scope, host))
        ?? pendingSelection.current ?? captureStyleSelection(pageId, scope) ?? recentSelection.current;
      pendingSelection.current = null;
      const valid = usableStyleSelection(saved, pageId, scope) ? saved : null;
      styleSelection.current = valid;
      setStyleAvailable(Boolean(valid));
      setStyleState(formatState(valid));
      focusPanelOnOpen.current = event.detail === 0 && active === event.currentTarget;
      const rest = viewportRest.current;
      styleOpeningHeight.current = viewportHeight();
      const contracted = rest.width === window.innerWidth && rest.height - styleOpeningHeight.current > 40;
      const openedWithIme = contracted || Boolean(active?.matches(IME_TARGET)
        && (window.matchMedia('(pointer: coarse)').matches || isCapacitorRuntime()));
      if (active instanceof HTMLElement && active.matches(IME_TARGET)) active.blur();
      setColorPickerOpen(false);
      setSizePickerOpen(false);
      setStyleReady(!openedWithIme);
      setMenu(next);
      return;
    }
    menuSelection.current = resolveCurrentSelection();
    setColorPickerOpen(false);
    setSizePickerOpen(false);
    setMenu(next);
    // Move keyboard focus into the panel, but keep the editor caret for a tap.
    if (event.detail === 0 && document.activeElement === event.currentTarget) {
      requestAnimationFrame(() => zoneRef.current?.querySelector<HTMLElement>('[data-mobile-menu-close]')?.focus({ preventScroll: true }));
    }
  };

  useEffect(() => {
    if (!menu || disabled) return;
    const dismissOutside = (event: Event) => {
      const zone = zoneRef.current;
      if (!zone) return;
      // Toggled buttons swap their SVG icon (outline -> filled) during click; React can
      // replace the original event.target before bubbling reaches document. The composed
      // path still contains the toolbar, so keep the style panel open for inside taps.
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (path.includes(zone) || (event.target instanceof Node && zone.contains(event.target))) return;
      // An intentional text tap gets native hit-testing, without moving the
      // tapped content mid-gesture while its keyboard is about to open.
      focusPanelOnOpen.current = false;
      setColorPickerOpen(false);
      setSizePickerOpen(false);
      setStyleReady(false);
      setMenu(null);
    };
    const event = menu === 'style' && styleReady ? 'click' : 'pointerdown';
    document.addEventListener(event, dismissOutside);
    return () => document.removeEventListener(event, dismissOutside);
  }, [menu, disabled, styleReady]);

  useEffect(() => {
    if (textToolsDisabled) setMenu((current) => current === 'style' ? null : current);
  }, [textToolsDisabled]);

  useEffect(() => {
    const syncSelection = () => {
      if (menu === 'style') return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !active.matches(MOBILE_TEXT_EDITOR)) return;
      const saved = captureStyleSelection(pageId, shell());
      if (saved?.host === active) recentSelection.current = saved;
    };
    document.addEventListener('selectionchange', syncSelection);
    return () => document.removeEventListener('selectionchange', syncSelection);
  }, [menu, pageId]);

  useLayoutEffect(() => {
    if (!restoreTriggerOnClose.current || menu === 'style') return;
    restoreTriggerOnClose.current = false;
    triggerRef.current?.focus({ preventScroll: true });
  }, [menu]);

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const syncRest = () => {
      const rest = viewportRest.current;
      const width = window.innerWidth;
      const height = viewportHeight();
      if (rest.width !== width || height > rest.height) viewportRest.current = { width, height };
    };
    syncRest();
    window.addEventListener('resize', syncRest);
    viewport?.addEventListener('resize', syncRest);
    return () => {
      window.removeEventListener('resize', syncRest);
      viewport?.removeEventListener('resize', syncRest);
    };
  }, []);

  useLayoutEffect(() => {
    if (menu !== 'style' || styleReady || disabled || textToolsDisabled) return;
    // Chrome's visual viewport shrinks; Android WebView can resize the
    // layout viewport instead. Wait for the remembered full height in both.
    let frame = 0;
    const start = performance.now();
    let readyFrames = 0;
    let stableHeight = styleOpeningHeight.current;
    let stableSince = start;
    const waitForIme = () => {
      const now = performance.now();
      const height = viewportHeight();
      if (Math.abs(height - stableHeight) > 2) {
        stableHeight = height;
        stableSince = now;
      }
      const rest = viewportRest.current;
      const full = rest.width !== window.innerWidth || rest.height - height <= 24;
      // Chrome's top/bottom controls can reappear when IME dismisses; its
      // recovered viewport is then slightly shorter than the old maximum.
      const recoveredWithBrowserBars = height - styleOpeningHeight.current > 80
        && rest.height - height <= 108 && now - stableSince > 110;
      readyFrames = (full || recoveredWithBrowserBars) && now - start >= 115 ? readyFrames + 1 : 0;
      if (readyFrames >= 3) setStyleReady(true);
      else frame = requestAnimationFrame(waitForIme);
    };
    frame = requestAnimationFrame(waitForIme);
    return () => cancelAnimationFrame(frame);
  }, [disabled, menu, styleReady, textToolsDisabled]);

  useLayoutEffect(() => {
    if (menu === 'style' && styleReady) {
      if (focusPanelOnOpen.current) {
        zoneRef.current?.querySelector<HTMLElement>('[data-mobile-menu-close]')?.focus({ preventScroll: true });
      }
      // After layout reserves space for the style panel, keep the active line visible above it.
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          scrollStyleSelectionIntoView(styleSelection.current, pageId, shell());
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }
  }, [menu, styleReady, pageId]);

  if (disabled) return null;

  const [isBold, isItalic, isUnderline, isStrike, isUl, isOl] = states;

  const keepFocus = (e: React.PointerEvent | React.MouseEvent) => {
    e.preventDefault();
  };

  const takeMenuSelection = (): StyleSelection | null => {
    const scope = shell();
    const saved = usableStyleSelection(menuSelection.current, pageId, scope)
      ? menuSelection.current
      : resolveCurrentSelection();
    menuSelection.current = null;
    return saved;
  };

  const takeFlowAnchor = (): FlowInsertionAnchor | undefined => {
    const scope = shell();
    const saved = takeMenuSelection();
    return flowAnchorFromStyleSelection(saved, pageId, scope)
      ?? captureFlowInsertion(scope instanceof HTMLElement ? scope : null);
  };

  const runWithEditor = (fn: () => void) => {
    if (textToolsDisabled) return;
    const scope = shell();
    const saved = takeMenuSelection();
    if (!restoreStyleSelectionFocus(saved, pageId, scope)) {
      onEnsureEditableFocus();
    }
    fn();
    const after = captureStyleSelection(pageId, scope);
    if (after) recentSelection.current = after;
  };

  const runFormat = (fn: (host: HTMLElement) => boolean | void, preservePosition = false) => {
    if (menu !== 'style' || !styleReady || textToolsDisabled) return;
    const scope = shell();
    const saved = styleSelection.current;
    if (!usableStyleSelection(saved, pageId, scope)) {
      setStyleAvailable(false);
      return;
    }
    const next = runStyleCommand(saved, scope, fn, preservePosition, (selection) => setStyleState(formatState(selection)));
    if (next) recentSelection.current = next;
    styleSelection.current = next;
    setStyleAvailable(Boolean(next));
  };

  const applyFontSize = (size: number | null) => {
    runFormat(() => applyInlineStyle(size === null ? { 'font-size': '' } : { 'font-size': `${size}px` }));
    setSizePickerOpen(false);
  };

  return (
    <div
      ref={zoneRef}
      className={`mobile-toolbar-zone ${isOpen ? 'is-open' : 'is-closed'}`}
      aria-hidden={!isOpen}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || !menu) return;
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
      }}
    >
      {menu === 'style' && !styleReady && (
        <button type="button" data-mobile-menu-close className="mobile-style-pending-close" tabIndex={-1} onClick={closeMenu}>关闭样式面板</button>
      )}
      {menu === 'style' && styleReady && !textToolsDisabled && (
        <div
          className="mobile-style-panel mobile-bottom-style-panel"
          id="mobile-toolbar-style"
          data-mobile-toolbar-panel
          role="dialog"
          aria-label="文本样式面板"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <PanelHeader title="文本样式" label="关闭样式面板" close={closeMenu} />
          {!styleAvailable && <p className="mobile-style-empty-hint">请先点按正文，将光标放在要设置样式的段落中。</p>}
          <fieldset
            className="mobile-style-controls"
            aria-label="段落和文字样式"
            disabled={!styleAvailable}
            onPointerDown={(event) => {
              const target = event.target instanceof Element ? event.target : null;
              if (colorPickerOpen && !target?.closest('.mobile-color-popover, .mobile-color-trigger')) {
                setColorPickerOpen(false);
              }
              if (sizePickerOpen && !target?.closest('.mobile-size-popover, .mobile-size-trigger')) {
                setSizePickerOpen(false);
              }
            }}
          >
          <div className="mobile-style-headings">
            {(
              [
                ['h1', 'H1'],
                ['h2', 'H2'],
                ['h3', 'H3'],
                ['h4', 'H4'],
                ['p', '正文'],
              ] as const
            ).map(([tag, label]) => (
              <button
                key={tag}
                type="button"
                className={`mobile-style-pill ${activeBlockTag === tag ? 'is-active' : ''}`}
                aria-pressed={activeBlockTag === tag}
                onMouseDown={keepFocus}
                onClick={() => {
                  runFormat((host) => setStyleBlockTag(host, tag), true);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mobile-style-grid mobile-style-row2">
            <button
              type="button"
              className={`mobile-style-cell ${isBold ? 'is-active' : ''}`}
              aria-label="加粗"
              aria-pressed={isBold}
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('bold'))}
            >
              <FluentIcon icon={TextBold24Regular} filledIcon={TextBold24Filled} active={isBold} size={18} />
            </button>
            <button
              type="button"
              className={`mobile-style-cell ${isItalic ? 'is-active' : ''}`}
              aria-label="斜体"
              aria-pressed={isItalic}
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('italic'))}
            >
              <FluentIcon icon={TextItalic24Regular} filledIcon={TextItalic24Filled} active={isItalic} size={18} />
            </button>
            <button
              type="button"
              className={`mobile-style-cell ${isUnderline ? 'is-active' : ''}`}
              aria-label="下划线"
              aria-pressed={isUnderline}
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('underline'))}
            >
              <FluentIcon icon={TextUnderline24Regular} filledIcon={TextUnderline24Filled} active={isUnderline} size={18} />
            </button>
            <button
              type="button"
              className={`mobile-style-cell ${isStrike ? 'is-active' : ''}`}
              aria-label="删除线"
              aria-pressed={isStrike}
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('strikeThrough'))}
            >
              <FluentIcon icon={TextStrikethrough24Regular} filledIcon={TextStrikethrough24Filled} active={isStrike} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="荧光笔高亮"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => applyInlineStyle({ 'background-color': '#ffe16b' }))}
            >
              <FluentIcon icon={Highlight24Regular} filledIcon={Highlight24Filled} size={18} />
            </button>
            <div className="mobile-color-anchor">
              <button
                type="button"
                className={`mobile-style-cell mobile-color-trigger ${colorPickerOpen ? 'is-active' : ''}`}
                aria-label="文字颜色"
                aria-expanded={colorPickerOpen}
                onMouseDown={keepFocus}
                onClick={() => {
                  setSizePickerOpen(false);
                  setColorPickerOpen((open) => !open);
                }}
              >
                <span className="mobile-color-ring" aria-hidden="true">
                  <span
                    className="mobile-color-dot-icon"
                    style={{ backgroundColor: activeColor || '#1F2937' }}
                  />
                </span>
              </button>
              {colorPickerOpen && (
                <div
                  className="mobile-color-popover"
                  role="dialog"
                  aria-label="选择文字颜色"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={keepFocus}
                >
                  <div className="mobile-color-popover-head">
                    <span>文字颜色</span>
                    <button
                      type="button"
                      className="mobile-color-reset"
                      aria-label="恢复默认文字颜色"
                      onMouseDown={keepFocus}
                      onClick={() => {
                        runFormat(() => applyInlineStyle({ color: '' }));
                        setColorPickerOpen(false);
                      }}
                    >
                      默认
                    </button>
                  </div>
                  <div className="mobile-color-popover-grid">
                    {TEXT_COLORS.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        className="mobile-color-swatch"
                        aria-label={`文字颜色 ${c.name}`}
                        onMouseDown={keepFocus}
                        onClick={() => {
                          runFormat(() => applyInlineStyle({ color: c.hex }));
                          setColorPickerOpen(false);
                        }}
                      >
                        <span style={{ backgroundColor: c.hex }} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="mobile-style-grid">
            <div className="mobile-size-anchor">
              <button
                type="button"
                className={`mobile-style-cell mobile-size-btn mobile-size-trigger ${sizePickerOpen ? 'is-active' : ''}`}
                aria-label="选择字号"
                aria-expanded={sizePickerOpen}
                onMouseDown={keepFocus}
                onClick={() => {
                  setColorPickerOpen(false);
                  setSizePickerOpen((open) => {
                    const nextOpen = !open;
                    if (nextOpen) setCustomSizeInput(String(Math.round(fontSize * 10) / 10));
                    return nextOpen;
                  });
                }}
              >
                <span>{Math.round(fontSize * 10) / 10}px</span><FluentIcon icon={ChevronDown24Regular} size={13} />
              </button>
              {sizePickerOpen && (
                <div
                  className="mobile-size-popover"
                  role="dialog"
                  aria-label="选择字号"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className="mobile-color-popover-head">
                    <span>字号</span>
                    <button
                      type="button"
                      className="mobile-color-reset"
                      aria-label="恢复默认字号"
                      onMouseDown={keepFocus}
                      onClick={() => applyFontSize(null)}
                    >
                      默认
                    </button>
                  </div>
                  <form
                    className="mobile-size-input-row"
                    onSubmit={(event: FormEvent) => {
                      event.preventDefault();
                      const next = normalizeCustomFontSize(customSizeInput);
                      if (next !== null) applyFontSize(next);
                    }}
                  >
                    <input
                      type="text"
                      inputMode="decimal"
                      className="mobile-size-input"
                      value={customSizeInput}
                      placeholder="输入字号"
                      aria-label="自定义字号"
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => {
                        const next = event.target.value;
                        if (/^\d*\.?\d*$/.test(next)) setCustomSizeInput(next);
                      }}
                    />
                    <button
                      type="submit"
                      className="mobile-size-apply"
                      aria-label="应用自定义字号"
                      disabled={normalizeCustomFontSize(customSizeInput) === null}
                    >
                      <FluentIcon icon={Checkmark24Regular} size={16} />
                    </button>
                  </form>
                  <div className="mobile-size-popover-list" role="listbox" aria-label="字号列表">
                    {[...new Set([...FONT_SIZES, Math.round(fontSize * 10) / 10])]
                      .sort((a, b) => a - b)
                      .map((size) => {
                        const active = Math.abs(fontSize - size) < 0.05;
                        return (
                          <button
                            key={size}
                            type="button"
                            role="option"
                            aria-selected={active}
                            className={`mobile-size-option ${active ? 'is-active' : ''}`}
                            aria-label={`字号 ${size}px`}
                            onMouseDown={keepFocus}
                            onClick={() => applyFontSize(size)}
                          >
                            <span>{size}px</span>
                            {active && <FluentIcon icon={Checkmark24Regular} size={16} />}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              className={`mobile-style-cell ${isUl ? 'is-active' : ''}`}
              aria-label="无序列表"
              aria-pressed={isUl}
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('insertUnorderedList'))}
            >
              <FluentIcon icon={TextBulletListLtr24Regular} filledIcon={TextBulletListLtr24Filled} active={isUl} size={18} />
            </button>
            <button
              type="button"
              className={`mobile-style-cell ${isOl ? 'is-active' : ''}`}
              aria-label="有序列表"
              aria-pressed={isOl}
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('insertOrderedList'))}
            >
              <FluentIcon icon={TextNumberListLtr24Regular} filledIcon={TextNumberListLtr24Filled} active={isOl} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="左对齐"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('justifyLeft'))}
            >
              <FluentIcon icon={TextAlignLeft24Regular} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="居中对齐"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('justifyCenter'))}
            >
              <FluentIcon icon={TextAlignCenter24Regular} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="右对齐"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('justifyRight'))}
            >
              <FluentIcon icon={TextAlignRight24Regular} size={18} />
            </button>
          </div>

          <div className="mobile-style-grid">
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="两端对齐"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => exec('justifyFull'))}
            >
              <FluentIcon icon={TextAlignJustify24Regular} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="减少缩进"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => changeIndentSelection(-BLOCK_INDENT_STEP))}
            >
              <FluentIcon icon={TextIndentDecreaseLtr24Regular} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="增加缩进"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => changeIndentSelection(BLOCK_INDENT_STEP))}
            >
              <FluentIcon icon={TextIndentIncreaseLtr24Regular} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="分隔线"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => insertHorizontalRule())}
            >
              <FluentIcon icon={LineHorizontal124Regular} size={18} />
            </button>
            <button
              type="button"
              className="mobile-style-cell"
              aria-label="引用块"
              onMouseDown={keepFocus}
              onClick={() => runFormat(() => toggleBlockquote(), true)}
            >
              <FluentIcon icon={TextQuote24Regular} size={18} />
            </button>
          </div>
          </fieldset>
        </div>
      )}

      {menu === 'image' && (
        <div className="mobile-popup-menu" id="mobile-toolbar-image" data-mobile-toolbar-panel role="dialog" aria-label="插入图片选项">
          <PanelHeader title="插入图片" label="关闭插入图片选项" close={closeMenu} />
          <button
            type="button"
            className="mobile-popup-item"
            onMouseDown={keepFocus}
            onClick={() => {
              const saved = takeMenuSelection();
              setMenu(null);
              onPickImageGallery(saved);
            }}
          >
            <FluentIcon icon={Image24Regular} size={18} />
            <span>图库</span>
          </button>
          <button
            type="button"
            className="mobile-popup-item"
            onMouseDown={keepFocus}
            onClick={() => {
              const saved = takeMenuSelection();
              setMenu(null);
              onTakePhoto(saved);
            }}
          >
            <FluentIcon icon={Camera24Regular} size={18} />
            <span>拍照</span>
          </button>
          <button
            type="button"
            className="mobile-popup-item"
            onMouseDown={keepFocus}
            onClick={() => {
              const anchor = takeFlowAnchor();
              setMenu(null);
              onPickAttachment(anchor);
            }}
          >
            <FluentIcon icon={Attach24Regular} size={18} />
            <span>导入文件附件</span>
          </button>
        </div>
      )}

      {menu === 'more' && (
        <div className="mobile-popup-menu mobile-popup-grid-menu" id="mobile-toolbar-more" data-mobile-toolbar-panel role="dialog" aria-label="更多插入选项">
          <PanelHeader title="插入" label="关闭更多插入选项" close={closeMenu} />
          <div className="mobile-popup-grid">
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="手写涂鸦"
              onMouseDown={keepFocus}
              onClick={() => {
                const anchor = takeFlowAnchor();
                setMenu(null);
                onInsertInk(anchor);
              }}
            >
              <FluentIcon icon={Pen24Regular} size={22} />
              <span>手写</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="插入表格"
              onMouseDown={keepFocus}
              onClick={() => {
                const anchor = takeFlowAnchor();
                setMenu(null);
                onInsertTable(anchor);
              }}
            >
              <FluentIcon icon={Table24Regular} size={22} />
              <span>表格</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="插入代码块"
              disabled={textToolsDisabled}
              onMouseDown={keepFocus}
              onClick={() => {
                setMenu(null);
                runWithEditor(() => insertCodeBlock('plaintext'));
              }}
            >
              <FluentIcon icon={Code24Regular} size={22} />
              <span>代码块</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="选择提示框样式"
              disabled={textToolsDisabled}
              onMouseDown={keepFocus}
              onClick={() => {
                setMenu('callout');
              }}
            >
              <FluentIcon icon={Lightbulb24Regular} size={22} />
              <span>提示框</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="超链接或双链"
              disabled={textToolsDisabled}
              onMouseDown={keepFocus}
              onClick={() => {
                const scope = shell();
                const saved = takeMenuSelection();
                const range = resolveStyleRange(saved, pageId, scope);
                setPendingLinkTarget(saved && range ? buildLinkTargetFromRange(pageId, saved.blockId, range) : null);
                setMenu(null);
                onOpenLinkPicker();
              }}
            >
              <FluentIcon icon={Link24Regular} size={22} />
              <span>超链接</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="插入分隔线"
              disabled={textToolsDisabled}
              onMouseDown={keepFocus}
              onClick={() => {
                setMenu(null);
                runWithEditor(() => insertHorizontalRule());
              }}
            >
              <FluentIcon icon={LineHorizontal124Regular} size={22} />
              <span>分隔线</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="插入日期时间"
              disabled={textToolsDisabled}
              onMouseDown={keepFocus}
              onClick={() => {
                setMenu(null);
                runWithEditor(() => insertTimestampAtCaret('datetime'));
              }}
            >
              <FluentIcon icon={Clock24Regular} size={22} />
              <span>时间</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="导入附件"
              onMouseDown={keepFocus}
              onClick={() => {
                const anchor = takeFlowAnchor();
                setMenu(null);
                onPickAttachment(anchor);
              }}
            >
              <FluentIcon icon={Attach24Regular} size={22} />
              <span>附件</span>
            </button>
            <button
              type="button"
              className="mobile-popup-grid-item"
              aria-label="录音笔记"
              onMouseDown={keepFocus}
              onClick={() => {
                const anchor = takeFlowAnchor();
                setMenu(null);
                const state = useStore.getState();
                if (state.demoMode) {
                  state.notify('演示模式下无法录制语音笔记');
                  return;
                }
                if (state.readMode) {
                  state.notify('只读模式下无法插入录音');
                  return;
                }
                const targetPageId = state.currentPageId;
                if (!targetPageId) {
                  state.notify('请先选择一个页面');
                  return;
                }
                void audioRecorder.start(targetPageId, null, anchor).catch((err) => {
                  state.notify(err instanceof Error ? err.message : '无法启动录音');
                });
              }}
            >
              <FluentIcon icon={Mic24Regular} size={22} />
              <span>录音</span>
            </button>
          </div>
        </div>
      )}

      {menu === 'callout' && (
        <div className="mobile-popup-menu mobile-popup-grid-menu" id="mobile-toolbar-callout" data-mobile-toolbar-panel role="dialog" aria-label="选择提示框样式">
          <PanelHeader title="选择提示框样式" label="关闭提示框样式" close={closeMenu} />
          <div className="mobile-callout-grid">
            {CALLOUT_VARIANTS.map((variant) => (
              <button
                key={variant.value}
                type="button"
                className="mobile-callout-choice"
                data-callout={variant.value}
                disabled={textToolsDisabled}
                onMouseDown={keepFocus}
                onClick={() => {
                  setMenu(null);
                  runWithEditor(() => insertCalloutBox(variant.value));
                }}
              >
                <span className="mobile-callout-choice-dot" style={{ background: CALLOUT_ACCENTS[variant.value] }} aria-hidden="true" />
                <span className="mobile-callout-choice-icon" aria-hidden="true">{variant.icon}</span>
                <span className="mobile-callout-choice-label">{variant.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mobile-editor-dock" role="toolbar" aria-label="移动端编辑工具栏" hidden={menu === 'style' && styleReady}>
        <div className="mobile-dock-capsule">
          <button
            type="button"
            className={`mobile-bar-btn ${menu === 'style' ? 'is-active' : ''}`}
            aria-label="文本样式"
            disabled={textToolsDisabled}
            aria-expanded={!textToolsDisabled && menu === 'style'}
            aria-controls={!textToolsDisabled && menu === 'style' && styleReady ? 'mobile-toolbar-style' : undefined}
            onPointerDown={rememberBeforeToolbar}
            onMouseDown={keepFocus}
            onClick={(event) => toggleMenu('style', event)}
          >
            <FluentIcon icon={TextFont24Regular} filledIcon={TextFont24Filled} active={menu === 'style'} size={20} />
          </button>
          <button
            type="button"
            className="mobile-bar-btn"
            aria-label="待办"
            disabled={textToolsDisabled}
            onPointerDown={rememberBeforeToolbar}
            onMouseDown={keepFocus}
            onClick={() => {
              const saved = resolveCurrentSelection();
              setMenu(null);
              onInsertTodo(saved);
            }}
          >
            <ListTodoIcon size={20} />
          </button>
          <button
            type="button"
            className={`mobile-bar-btn ${menu === 'image' ? 'is-active' : ''}`}
            aria-label="图片或拍照"
            aria-expanded={menu === 'image'}
            aria-controls={menu === 'image' ? 'mobile-toolbar-image' : undefined}
            onPointerDown={rememberBeforeToolbar}
            onMouseDown={keepFocus}
            onClick={(event) => toggleMenu('image', event)}
          >
            <FluentIcon icon={Image24Regular} filledIcon={Image24Filled} active={menu === 'image'} size={20} />
          </button>
          <button
            type="button"
            className={`mobile-bar-btn ${menu === 'more' ? 'is-active' : ''}`}
            aria-label="更多插入"
            aria-expanded={menu === 'more'}
            aria-controls={menu === 'more' ? 'mobile-toolbar-more' : undefined}
            onPointerDown={rememberBeforeToolbar}
            onMouseDown={keepFocus}
            onClick={(event) => toggleMenu('more', event)}
          >
            <FluentIcon icon={Add24Regular} filledIcon={Add24Filled} active={menu === 'more'} size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}
