import { createPortal } from 'react-dom';
import type React from 'react';
import {
  ArrowEnterLeft24Regular,
  Checkmark24Regular,
  ChevronDown24Regular,
  ChevronRight24Regular,
  Copy24Regular,
  Delete24Regular,
  Dismiss24Regular,
  LinkDismiss24Regular,
} from '@fluentui/react-icons';
import { CALLOUT_VARIANTS, CODE_LANGUAGES, extractCodeBlockText, isVisuallyEmpty } from '../../editor';
import { getCodeLanguageMeta, normalizeCodeLang } from './codeHighlight';
type CalloutKind = 'info' | 'tip' | 'warn' | 'important';
import { filterSlashCommands } from '../../inputRules';
import { makeExternalLink } from '../../links';
import { AppSelect } from '../../shared/ui/AppSelect';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { CalloutIcon } from './CalloutIcon';
import type { OutlineFoldHandle } from './textBlockDomHelpers';

export interface EditLinkDialogState {
  anchor: HTMLAnchorElement;
  text: string;
  url: string;
  x: number;
  y: number;
  error: string;
}

export interface SlashMenuState {
  query: string;
  x: number;
  y: number;
  index: number;
  node: Text;
  start: number;
  end: number;
}

export interface ActiveCodeChromeState {
  el: HTMLPreElement;
  lang: string;
  lineNumbers: boolean;
  top: number;
  left: number;
  width: number;
}

export interface CodeBlockOverlayState {
  el: HTMLPreElement;
  lang: string;
  lineNumbers: boolean;
  top: number;
  left: number;
  width: number;
  height: number;
  lineHeights: number[];
}

export interface ActiveCalloutChromeState {
  el: HTMLDivElement;
  kind: CalloutKind;
  top: number;
  left: number;
  width: number;
}

export interface ActiveDividerChromeState {
  el: HTMLHRElement;
  top: number;
  left: number;
  width: number;
  color: string;
}

const DIVIDER_COLOR_PRESETS = [
  { label: '默认灰', value: '', swatch: '#cbd5e1' },
  { label: '晨雾青', value: '#0d9488', swatch: '#0d9488' },
  { label: '天空蓝', value: '#2563eb', swatch: '#2563eb' },
  { label: '珊瑚红', value: '#e11d48', swatch: '#e11d48' },
  { label: '琥珀橙', value: '#d97706', swatch: '#d97706' },
  { label: '丁香紫', value: '#7c3aed', swatch: '#7c3aed' },
  { label: '深炭灰', value: '#475569', swatch: '#475569' },
] as const;

function normalizeDividerColorHex(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (!v) return '';
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (rgb) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
    return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`;
  }
  return v;
}

export interface TextBlockOverlaysProps {
  blockId: string;
  mobile: boolean;
  readOnly?: boolean;
  editorRef: React.RefObject<HTMLDivElement>;
  lastWritten: React.MutableRefObject<string | null>;
  serialize: (host: HTMLElement) => string;
  updateBlock: (id: string, patch: { html: string }, options?: { history?: boolean }) => void;
  editLinkDialog: EditLinkDialogState | null;
  setEditLinkDialog: React.Dispatch<React.SetStateAction<EditLinkDialogState | null>>;
  unwrapAnchor: (anchor: HTMLAnchorElement) => void;
  slashMenu: SlashMenuState | null;
  setSlashMenu: React.Dispatch<React.SetStateAction<SlashMenuState | null>>;
  executeSlashCommand: (cmdId: string) => void;
  activeCode: ActiveCodeChromeState | null;
  setActiveCode: React.Dispatch<React.SetStateAction<ActiveCodeChromeState | null>>;
  codeOverlays: CodeBlockOverlayState[];
  syncCodeVisuals: () => void;
  copiedCode: boolean;
  setCopiedCode: React.Dispatch<React.SetStateAction<boolean>>;
  exitContainerToParagraph: (container: HTMLElement) => void;
  activeCallout: ActiveCalloutChromeState | null;
  setActiveCallout: React.Dispatch<React.SetStateAction<ActiveCalloutChromeState | null>>;
  calloutMenuOpen: boolean;
  setCalloutMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  unwrapCallout: (callout: HTMLElement) => void;
  activeDivider: ActiveDividerChromeState | null;
  setActiveDivider: React.Dispatch<React.SetStateAction<ActiveDividerChromeState | null>>;
  outlineFolds: OutlineFoldHandle[];
  syncOutlineFolding: () => void;
}

export function TextBlockOverlays({
  blockId,
  mobile,
  readOnly = false,
  editorRef,
  lastWritten,
  serialize,
  updateBlock,
  editLinkDialog,
  setEditLinkDialog,
  unwrapAnchor,
  slashMenu,
  setSlashMenu,
  executeSlashCommand,
  activeCode,
  setActiveCode,
  codeOverlays,
  syncCodeVisuals,
  copiedCode,
  setCopiedCode,
  exitContainerToParagraph,
  activeCallout,
  setActiveCallout,
  calloutMenuOpen,
  setCalloutMenuOpen,
  unwrapCallout,
  activeDivider,
  setActiveDivider,
  outlineFolds,
  syncOutlineFolding,
}: TextBlockOverlaysProps) {
  const isMobile = typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell'));
  return (
    <>
      {editLinkDialog && createPortal(
        <>
          <div
            className={`menu-scrim text-selection-menu-scrim${isMobile ? ' is-mobile-sheet-scrim' : ''}`}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={() => setEditLinkDialog(null)}
          />
          <form
            className={`inline-link-editor${isMobile ? ' is-mobile-sheet' : ''}`}
            role="dialog"
            aria-label="编辑链接"
            style={isMobile ? undefined : { left: editLinkDialog.x, top: editLinkDialog.y }}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                setEditLinkDialog(null);
              }
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const url = editLinkDialog.url.trim();
              const label = editLinkDialog.text.trim() || url;
              const built = makeExternalLink(url, label);
              if (!built) {
                setEditLinkDialog((cur) => (cur ? { ...cur, error: '请输入有效的网页或邮件链接' } : null));
                return;
              }
              const parsed = new DOMParser().parseFromString(built, 'text/html').body.querySelector('a');
              const safeHref = parsed?.getAttribute('href');
              const host = editorRef.current;
              const anchor = editLinkDialog.anchor;
              if (!safeHref || !host || !anchor.isConnected) {
                setEditLinkDialog(null);
                return;
              }
              useStore.getState().pushSnapshot('format');
              anchor.setAttribute('href', safeHref);
              anchor.setAttribute('target', '_blank');
              anchor.setAttribute('rel', 'noopener noreferrer');
              anchor.textContent = label;
              lastWritten.current = serialize(host);
              updateBlock(blockId, { html: lastWritten.current }, { history: false });
              const range = document.createRange();
              range.setStartAfter(anchor);
              range.collapse(true);
              const sel = window.getSelection();
              sel?.removeAllRanges();
              sel?.addRange(range);
              setEditLinkDialog(null);
            }}
          >
            <div className="inline-link-editor-head">
              <span>编辑链接</span>
              <button type="button" className="icon-btn xs" aria-label="关闭" onClick={() => setEditLinkDialog(null)}>
                <FluentIcon icon={Dismiss24Regular} size={13} />
              </button>
            </div>
            <label className="link-field">
              <span>显示文字</span>
              <input
                value={editLinkDialog.text}
                placeholder="留空则显示网址"
                onChange={(e) => setEditLinkDialog((cur) => (cur ? { ...cur, text: e.target.value, error: '' } : null))}
              />
            </label>
            <label className="link-field">
              <span>链接地址</span>
              <input
                autoFocus
                value={editLinkDialog.url}
                placeholder="https://example.com"
                onChange={(e) => setEditLinkDialog((cur) => (cur ? { ...cur, url: e.target.value, error: '' } : null))}
              />
            </label>
            {editLinkDialog.error && <div className="inline-link-editor-error" role="alert">{editLinkDialog.error}</div>}
            <div className="link-actions">
              <button type="submit" className="btn compact primary">保存</button>
              <button
                type="button"
                className="btn compact ghost"
                onClick={() => {
                  unwrapAnchor(editLinkDialog.anchor);
                  setEditLinkDialog(null);
                }}
              >
                <FluentIcon icon={LinkDismiss24Regular} size={13} /> 取消链接
              </button>
              <button type="button" className="btn compact ghost" onClick={() => setEditLinkDialog(null)}>
                取消
              </button>
            </div>
          </form>
        </>,
        document.body,
      )}

      {slashMenu && createPortal(
        <>
          <div
            className="menu-scrim text-selection-menu-scrim"
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={() => setSlashMenu(null)}
          />
          <div
            className="slash-menu"
            role="listbox"
            aria-label="快捷插入命令"
            style={{ left: slashMenu.x, top: slashMenu.y }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.preventDefault()}
          >
            {(() => {
              const items = filterSlashCommands(slashMenu.query, mobile);
              if (items.length === 0) {
                return <div className="slash-menu-empty">无匹配命令，按 Esc 取消</div>;
              }
              return items.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={idx === Math.min(slashMenu.index, items.length - 1)}
                  className={`slash-menu-item ${idx === Math.min(slashMenu.index, items.length - 1) ? 'is-active' : ''}`}
                  onMouseEnter={() => setSlashMenu((cur) => (cur ? { ...cur, index: idx } : null))}
                  onClick={() => executeSlashCommand(item.id)}
                >
                  <span className="slash-menu-label">{item.label}</span>
                  <span className="slash-menu-hint">{item.hint}</span>
                </button>
              ));
            })()}
          </div>
        </>,
        document.body,
      )}

      {codeOverlays.map((overlay, idx) => {
        if (!overlay.el.isConnected) return null;
        const meta = getCodeLanguageMeta(overlay.lang);
        const isPlain = normalizeCodeLang(overlay.lang) === 'plaintext';
        const isChromeOpen = Boolean(activeCode && activeCode.el === overlay.el);
        return (
          <div key={idx} className="code-block-overlay-layer" aria-hidden="true">
            {!isPlain && meta.short && (
              <span
                className={`code-block-idle-lang${isChromeOpen ? ' is-hidden' : ''}`}
                contentEditable={false}
                style={{
                  top: overlay.top - 7,
                  left: overlay.left,
                  width: overlay.width,
                }}
              >
                <span className="code-block-idle-lang-inner">
                  <span className="code-lang-dot" style={{ background: meta.dot }} />
                  <span>{meta.short}</span>
                </span>
              </span>
            )}
            {overlay.lineNumbers && overlay.lineHeights.length > 0 && (
              <div
                className="code-block-gutter"
                contentEditable={false}
                style={{
                  top: overlay.top + 1,
                  left: overlay.left + 1,
                  height: Math.max(0, overlay.height - 2),
                }}
              >
                {overlay.lineHeights.map((h, lineIdx) => (
                  <div
                    key={lineIdx}
                    className="code-block-gutter-num"
                    style={{ height: `${h}px` }}
                  >
                    {lineIdx + 1}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {activeCode && activeCode.el.isConnected && (() => {
        const activeMeta = getCodeLanguageMeta(activeCode.lang);
        return (
          <div
            className="code-block-chrome-anchor"
            contentEditable={false}
            style={{
              top: activeCode.top - 12,
              left: activeCode.left,
              width: Math.max(0, activeCode.width),
            }}
          >
            <div
              className="code-block-chrome"
              role="toolbar"
              aria-label="代码块操作"
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => {
                if (!(event.target as HTMLElement | null)?.closest('.app-select-trigger')) event.preventDefault();
              }}
            >
              {readOnly ? (
                <span className="code-lang-badge">
                  <span className="code-lang-dot" style={{ background: activeMeta.dot }} />
                  <span>{activeMeta.label}</span>
                </span>
              ) : (
                <span className="code-lang-select-wrap">
                  <span className="code-lang-dot" style={{ background: activeMeta.dot }} />
                  <AppSelect
                    preserveFocus
                    className="code-lang-select"
                    aria-label="代码块语言"
                    value={activeMeta.value}
                    onChange={(event) => {
                      const nextLang = event.target.value;
                      activeCode.el.setAttribute('data-lang', nextLang);
                      const host = editorRef.current;
                      if (host) {
                        useStore.getState().pushSnapshot('structure');
                        lastWritten.current = serialize(host);
                        updateBlock(blockId, { html: lastWritten.current }, { history: false });
                      }
                      setActiveCode((cur) => (cur ? { ...cur, lang: nextLang } : null));
                      syncCodeVisuals();
                    }}
                  >
                    {CODE_LANGUAGES.map((item) => (
                      <option key={item.value} value={item.value}>{item.label}</option>
                    ))}
                  </AppSelect>
                </span>
              )}
              <span className="code-chrome-sep" aria-hidden="true" />
              <div className="code-block-chrome-actions">
                <button
                  type="button"
                  className={`code-chrome-btn${activeCode.lineNumbers ? ' is-active' : ''}`}
                  title={activeCode.lineNumbers ? '隐藏行号' : '显示行号'}
                  aria-label={activeCode.lineNumbers ? '隐藏行号' : '显示行号'}
                  aria-pressed={activeCode.lineNumbers}
                  onClick={() => {
                    const nextLines = !activeCode.lineNumbers;
                    if (nextLines) activeCode.el.setAttribute('data-line-numbers', 'true');
                    else activeCode.el.removeAttribute('data-line-numbers');
                    const host = editorRef.current;
                    if (host) {
                      if (!readOnly) {
                        useStore.getState().pushSnapshot('structure');
                        lastWritten.current = serialize(host);
                        updateBlock(blockId, { html: lastWritten.current }, { history: false });
                      }
                    }
                    setActiveCode((cur) => (cur ? { ...cur, lineNumbers: nextLines } : null));
                    window.requestAnimationFrame(() => syncCodeVisuals());
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M10 6h10M10 12h10M10 18h10M4 6h1v4M4 10h2M4 14h2l-2 4h2" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={`code-chrome-btn${copiedCode ? ' is-copied' : ''}`}
                  title="复制代码"
                  aria-label="复制代码"
                  onClick={() => {
                    const codeText = extractCodeBlockText(activeCode.el);
                    void navigator.clipboard?.writeText(codeText).then(() => {
                      setCopiedCode(true);
                      window.setTimeout(() => setCopiedCode(false), 1400);
                    }).catch(() => {});
                  }}
                >
                  <FluentIcon icon={copiedCode ? Checkmark24Regular : Copy24Regular} size={12} />
                  <span>{copiedCode ? '已复制' : '复制'}</span>
                </button>
                {!readOnly && (
                  <>
                    <button
                      type="button"
                      className="code-chrome-btn"
                      title="在代码块下方继续输入 (Shift+Enter)"
                      aria-label="在代码块下方继续输入"
                      onClick={() => exitContainerToParagraph(activeCode.el)}
                    >
                      <FluentIcon icon={ArrowEnterLeft24Regular} size={12} />
                    </button>
                    <button
                      type="button"
                      className="code-chrome-btn is-danger"
                      title="删除代码块"
                      aria-label="删除代码块"
                      onClick={() => {
                        const host = editorRef.current;
                        const fallbackFocus = activeCode.el.nextElementSibling ?? activeCode.el.previousElementSibling;
                        useStore.getState().pushSnapshot('structure');
                        activeCode.el.remove();
                        setActiveCode(null);
                        if (host) {
                          if (isVisuallyEmpty(host.innerHTML)) {
                            host.innerHTML = '<p><br></p>';
                          }
                          lastWritten.current = serialize(host);
                          updateBlock(blockId, { html: lastWritten.current }, { history: false });
                          const target = (fallbackFocus && host.contains(fallbackFocus) ? fallbackFocus : host.firstElementChild) as HTMLElement | null;
                          if (target) {
                            const r = document.createRange();
                            r.selectNodeContents(target);
                            r.collapse(true);
                            const sel = window.getSelection();
                            sel?.removeAllRanges();
                            sel?.addRange(r);
                          }
                        }
                        window.requestAnimationFrame(() => syncCodeVisuals());
                      }}
                    >
                      <FluentIcon icon={Delete24Regular} size={12} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {!mobile && !readOnly && activeCallout && activeCallout.el.isConnected && (
        <div
          className="callout-chrome"
          contentEditable={false}
          style={{
            top: activeCallout.top + 1,
            left: activeCallout.left + Math.max(96, activeCallout.width - 8),
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className={`callout-chrome-btn is-kind-toggle ${calloutMenuOpen ? 'is-active' : ''}`}
            title="切换提示框类型"
            aria-label="切换提示框类型"
            aria-expanded={calloutMenuOpen}
            onClick={() => setCalloutMenuOpen((open) => !open)}
          >
            <CalloutIcon kind={activeCallout.kind} size={13} />
            <FluentIcon icon={ChevronDown24Regular} size={11} />
          </button>
          <button
            type="button"
            className="callout-chrome-btn is-unwrap"
            title="取消提示框（保留文字）"
            aria-label="取消提示框"
            onClick={() => unwrapCallout(activeCallout.el)}
          >
            取消框
          </button>
          {calloutMenuOpen && (
            <div className="callout-chrome-menu" role="menu" aria-label="选择提示框类型">
              {CALLOUT_VARIANTS.map((variant) => (
                <button
                  key={variant.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={activeCallout.kind === variant.value}
                  className={`callout-chrome-menu-item ${activeCallout.kind === variant.value ? 'is-active' : ''}`}
                  onClick={() => {
                    activeCallout.el.setAttribute('data-callout', variant.value);
                    const head = activeCallout.el.querySelector('.callout-head');
                    if (head) {
                      const text = head.textContent?.trim() ?? '';
                      const isDefault = !text || CALLOUT_VARIANTS.some((v) => text === v.label || text === `${v.icon} ${v.label}`);
                      if (isDefault) head.textContent = variant.label;
                    }
                    const host = editorRef.current;
                    if (host) {
                      useStore.getState().pushSnapshot('structure');
                      lastWritten.current = serialize(host);
                      updateBlock(blockId, { html: lastWritten.current }, { history: false });
                    }
                    setActiveCallout((cur) => (cur ? { ...cur, kind: variant.value } : null));
                    setCalloutMenuOpen(false);
                  }}
                >
                  <CalloutIcon kind={variant.value} size={13} />
                  <span>{variant.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {!mobile && !readOnly && activeDivider && activeDivider.el.isConnected && (() => {
        const currentHex = normalizeDividerColorHex(activeDivider.color);
        const applyColor = (nextColor: string) => {
          const el = activeDivider.el;
          if (!el.isConnected) return;
          if (nextColor) el.style.color = nextColor;
          else el.style.removeProperty('color');
          if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
          const host = editorRef.current;
          if (host) {
            lastWritten.current = serialize(host);
            updateBlock(blockId, { html: lastWritten.current });
          }
          setActiveDivider((cur) => (cur ? { ...cur, color: nextColor } : null));
        };
        return (
          <div
            className="divider-chrome"
            contentEditable={false}
            role="toolbar"
            aria-label="分隔线样式"
            style={{ top: activeDivider.top, left: activeDivider.left + activeDivider.width / 2 }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {DIVIDER_COLOR_PRESETS.map((preset) => {
              const isActive = preset.value === ''
                ? currentHex === ''
                : currentHex === preset.value.toLowerCase();
              return (
                <button
                  key={preset.label}
                  type="button"
                  className={`divider-color-dot${isActive ? ' is-active' : ''}`}
                  style={{ background: preset.swatch }}
                  title={preset.label}
                  aria-label={`分隔线颜色：${preset.label}`}
                  aria-pressed={isActive}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyColor(preset.value)}
                />
              );
            })}
            <label
              className="divider-color-custom"
              title="自定义分隔线颜色"
              aria-label="自定义分隔线颜色"
            >
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/.test(currentHex) ? currentHex : '#0d9488'}
                onChange={(e) => applyColor(e.target.value)}
              />
            </label>
            <span className="divider-chrome-sep" aria-hidden="true" />
            <button
              type="button"
              className="divider-chrome-del"
              title="删除分隔线"
              aria-label="删除分隔线"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const el = activeDivider.el;
                const host = editorRef.current;
                if (!el.isConnected || !host) return;
                useStore.getState().pushSnapshot('structure');
                el.remove();
                if (isVisuallyEmpty(host.innerHTML)) {
                  host.innerHTML = '<p><br></p>';
                }
                lastWritten.current = serialize(host);
                updateBlock(blockId, { html: lastWritten.current }, { history: false });
                setActiveDivider(null);
              }}
            >
              <FluentIcon icon={Delete24Regular} size={13} />
            </button>
          </div>
        );
      })()}

      {outlineFolds.length > 0 && (
        <div className="outline-fold-layer" contentEditable={false} aria-hidden={false}>
          {outlineFolds.map((item, idx) => (
            <button
              key={idx}
              type="button"
              className={`outline-fold-btn ${item.collapsed ? 'is-collapsed' : ''}`}
              style={{ top: item.top, left: item.left }}
              title={item.collapsed ? `展开已折叠的 ${item.childCount} 项` : `折叠下级 ${item.childCount} 项`}
              aria-label={item.collapsed ? '展开下级内容' : '折叠下级内容'}
              aria-expanded={!item.collapsed}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!item.el.isConnected) return;
                if (item.collapsed) item.el.removeAttribute('data-outline-collapsed');
                else item.el.setAttribute('data-outline-collapsed', 'true');
                const host = editorRef.current;
                if (host) {
                  lastWritten.current = serialize(host);
                  updateBlock(blockId, { html: lastWritten.current });
                }
                syncOutlineFolding();
              }}
            >
              <FluentIcon icon={item.collapsed ? ChevronRight24Regular : ChevronDown24Regular} size={13} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
