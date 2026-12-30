import { useEffect } from 'react';
import { imageBlobFromClipboard, type CopiedImageMeta } from '../../assets';
import { blockToText } from '../../blocks';
import { clipboardHasRichContent, insertTableHtmlAtCaret, isVisuallyEmpty, sanitizeHtml, sanitizePastedHtml } from '../../editor';
import { stripClipboardHtmlHeader } from '../../pasteSource';
import { insertInlineAttachmentIntoEditable } from '../../inlineAttachment';
import { insertInlineImageDesktop } from '../../inlineImageInsert';
import { isAudioAttachment } from '../../features/audio/audioRecorder';
import { canvasPointer } from '../../linkInsertion';
import { isPageLocked } from '../../security';
import { useStore } from '../../store';
import { clipboardHtmlForBlock } from '../../store/helpers';

function findActiveEditable(targetEl: Element | null, activeEl: Element | null): HTMLElement | null {
  const fromTarget = targetEl?.closest<HTMLElement>('.block-editable, .cell-editable');
  if (fromTarget && fromTarget.isConnected) return fromTarget;
  if (activeEl instanceof HTMLElement && activeEl.isContentEditable) {
    const host = activeEl.closest<HTMLElement>('.block-editable, .cell-editable') ?? activeEl;
    if (host.isConnected) return host;
  }
  return null;
}

/**
 * Reliably insert HTML into a rich editable host (`.block-editable` / `.cell-editable`),
 * verifying DOM mutation when `execCommand('insertHTML')` silently fails in WebView2,
 * collapsing the caret after the inserted nodes for consecutive pastes, and triggering
 * `mynote:hydrate-images` so `<img data-asset-id>` elements immediately acquire live URLs.
 */
function insertHtmlIntoEditable(host: HTMLElement, rawHtml: string): boolean {
  if (!host.isConnected || !rawHtml) return false;
  const clean = sanitizeHtml(rawHtml);
  if (!clean) return false;
  if (document.activeElement !== host) host.focus({ preventScroll: true });

  const selection = window.getSelection();
  let range: Range | null = null;
  if (selection && selection.rangeCount > 0) {
    const candidate = selection.getRangeAt(0);
    if (host.contains(candidate.startContainer) && host.contains(candidate.endContainer)) {
      range = candidate;
    }
  }
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(host);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  const beforeImgCount = host.querySelectorAll('img').length;
  const beforeHtml = host.innerHTML;
  const expectImg = /<img\b/i.test(clean);
  const execOk = document.execCommand('insertHTML', false, clean);
  const afterImgCount = host.querySelectorAll('img').length;
  const domChanged = host.innerHTML !== beforeHtml;
  const imgInserted = !expectImg || afterImgCount > beforeImgCount;

  if (!execOk || !domChanged || !imgInserted) {
    const template = document.createElement('template');
    template.innerHTML = clean;
    const nodes = Array.from(template.content.childNodes);
    if (nodes.length === 0) return false;
    const lastInserted = nodes[nodes.length - 1];
    const frag = document.createDocumentFragment();
    nodes.forEach((n) => frag.appendChild(n));

    const liveSel = window.getSelection();
    const liveRange = liveSel && liveSel.rangeCount > 0 && host.contains(liveSel.getRangeAt(0).startContainer)
      ? liveSel.getRangeAt(0)
      : null;
    if (liveRange) {
      liveRange.deleteContents();
      liveRange.insertNode(frag);
    } else {
      const last = host.lastElementChild;
      if (host.children.length === 1 && last && isVisuallyEmpty(last.innerHTML)) {
        last.innerHTML = '';
        last.appendChild(frag);
      } else {
        const p = document.createElement('p');
        p.appendChild(frag);
        host.appendChild(p);
      }
    }
    if (lastInserted && lastInserted.isConnected && liveSel) {
      const after = document.createRange();
      after.setStartAfter(lastInserted);
      after.collapse(true);
      liveSel.removeAllRanges();
      liveSel.addRange(after);
    }
  }

  host.dispatchEvent(new CustomEvent('mynote:hydrate-images', { bubbles: true }));
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function pasteImageHtmlToCanvas(pageId: string, outerHtml: string): boolean {
  const clean = sanitizeHtml(outerHtml);
  if (!clean || !/<img\b/i.test(clean)) return false;
  const widthMatch = /width\s*[:=]\s*["']?(\d{2,4})/i.exec(clean);
  const parsedWidth = widthMatch ? Number.parseInt(widthMatch[1], 10) : 420;
  const blockWidth = Number.isFinite(parsedWidth) ? Math.max(320, Math.min(720, parsedWidth + 32)) : 420;
  const state = useStore.getState();
  const pageBlocks = state.blocks.filter((b) => b.pageId === pageId);
  let targetX = canvasPointer.x;
  let targetY = canvasPointer.y;
  let guard = 0;
  while (guard < 24 && pageBlocks.some((b) => Math.abs(b.x - targetX) < 8 && Math.abs(b.y - targetY) < 8)) {
    targetX += 28;
    targetY += 28;
    guard += 1;
  }
  const blockId = state.addTextBlock(pageId, targetX, targetY, `<p>${clean}</p>`, { focus: false, width: blockWidth });
  if (!blockId) return false;
  state.notify('图片已粘贴到画布');
  return true;
}

/**
 * Handles native copy/cut/paste events and internal clipboard fallback for blocks,
 * tables, and copied image assets on the desktop workspace.
 */
export function useDesktopClipboard() {
  useEffect(() => {
    const onNativeCopy = (event: ClipboardEvent) => {
      useStore.getState().setClipboardSource('text');
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const el = node instanceof Element ? node : node.parentElement;
      if (!el?.closest('.block-editable, .cell-editable')) return;
      const container = document.createElement('div');
      container.appendChild(range.cloneContents());
      event.clipboardData?.setData('text/html', container.innerHTML);
      event.clipboardData?.setData('text/plain', selection.toString());
      event.preventDefault();
    };

    const onNativeCut = (event: ClipboardEvent) => {
      const state = useStore.getState();
      const target = event.target instanceof Element ? event.target : null;
      if (state.readMode && !target?.closest('.find-bar, .search-panel, .titlebar-search')) {
        event.preventDefault();
        return;
      }
      if (target?.closest('[contenteditable="true"], input, textarea')) {
        useStore.getState().setClipboardSource('text');
      }
    };

    let pasteFallbackTimer: number | null = null;
    const clearPasteFallback = () => {
      if (pasteFallbackTimer !== null) {
        window.clearTimeout(pasteFallbackTimer);
        pasteFallbackTimer = null;
      }
    };

    const runInternalPasteFallback = (targetEl: Element | null, activeEl: Element | null) => {
      const state = useStore.getState();
      if (state.readMode || state.demoMode) return false;
      if (targetEl?.closest('input, textarea, select') || activeEl?.closest('input, textarea, select')) return false;
      if (state.clipboardSource === 'table' && state.clipboardTable && !state.clipboardTableSynced) {
        if (targetEl?.closest('.block-editable')) {
          insertTableHtmlAtCaret(state.clipboardTable);
          return true;
        }
        if (!targetEl?.closest('[contenteditable="true"], input, textarea') && state.currentPageId) {
          state.addTextBlock(state.currentPageId, canvasPointer.x, canvasPointer.y, sanitizeHtml(state.clipboardTable));
          return true;
        }
      }
      const editableHost = findActiveEditable(targetEl, activeEl);
      if (state.clipboardSource === 'image' && state.clipboardImage) {
        if (editableHost) {
          return insertHtmlIntoEditable(editableHost, state.clipboardImage);
        }
        if (!targetEl?.closest('[contenteditable="true"], input, textarea, select') && state.currentPageId) {
          return pasteImageHtmlToCanvas(state.currentPageId, state.clipboardImage);
        }
      }
      if (state.clipboard.length > 0 && state.clipboardSource === 'blocks') {
        if (editableHost) {
          const blocksHtml = state.clipboard.map(clipboardHtmlForBlock).join('');
          return insertHtmlIntoEditable(editableHost, blocksHtml);
        }
        state.pasteClipboard(canvasPointer);
        return true;
      }
      return false;
    };

    const normalizeClipText = (value: string) => value.replace(/\r\n/g, '\n').trim();
    const onNativePaste = (event: ClipboardEvent) => {
      clearPasteFallback();
      const state = useStore.getState();
      if (state.demoMode || state.readMode || state.trashOpen || state.settingsOpen) return;
      const curPage = state.pages.find((p) => p.id === state.currentPageId);
      const curSection = curPage ? state.sections.find((s) => s.id === curPage.sectionId) : undefined;
      if (isPageLocked(curPage, curSection, state.unlockedIds)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select')) return;

      const types = event.clipboardData?.types.length ?? 0;
      const files = Array.from(event.clipboardData?.files ?? []);
      const html = event.clipboardData?.getData('text/html') ?? '';
      const plain = event.clipboardData?.getData('text/plain') ?? '';
      const editableHost = findActiveEditable(target, document.activeElement);
      const inEditable = Boolean(
        editableHost
        || target?.closest('[contenteditable="true"], input, textarea, select')
        || (document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable),
      );

      const marker = /<!--mynote-blocks:([A-Za-z0-9+/=]+)-->/i.exec(html);
      if (marker) {
        try {
          const bytes = Uint8Array.from(atob(marker[1]), (char) => char.charCodeAt(0));
          const payload = JSON.parse(new TextDecoder().decode(bytes));
          event.preventDefault();
          event.stopPropagation();
          if (editableHost && Array.isArray(payload) && payload.length > 0) {
            insertHtmlIntoEditable(editableHost, payload.map(clipboardHtmlForBlock).join(''));
          } else {
            useStore.getState().pasteBlocks(payload, canvasPointer);
          }
          useStore.getState().setClipboardSource('blocks');
          return;
        } catch {
          /* Not a mynote payload: fall through to the normal paste path. */
        }
      }

      // Chromium / WebView2's `navigator.clipboard.write` strips HTML comments like
      // `<!--mynote-blocks:...-->`. Match against the in-memory copied blocks so
      // pasting blocks with images + text preserves both images and block layout.
      if (state.clipboardSource === 'blocks' && state.clipboard.length > 0 && files.length === 0) {
        const expectedText = normalizeClipText(state.clipboard.map(blockToText).join('\n\n'));
        const actualText = normalizeClipText(plain);
        const copiedHasImages = state.clipboard.some(
          (b) => b.type === 'image' || /<img\b/i.test(b.html ?? ''),
        );
        const htmlMatchesInternal = /data-asset-id=/i.test(html) || (copiedHasImages && /<img\b/i.test(html));
        const textMatches = expectedText.length > 0
          ? actualText === expectedText
          : (actualText.length === 0 && (htmlMatchesInternal || !html.trim()));
        if (textMatches) {
          event.preventDefault();
          event.stopPropagation();
          if (editableHost) {
            insertHtmlIntoEditable(editableHost, state.clipboard.map(clipboardHtmlForBlock).join(''));
          } else {
            state.pasteClipboard(canvasPointer);
          }
          return;
        }
      }

      const hasRemoteTableMarker = html.includes('<!--mynote-table-->');
      const matchesCopiedTable = state.clipboardSource === 'table' && Boolean(state.clipboardTable) && (
        hasRemoteTableMarker
        || (Boolean(state.clipboardTableText) && normalizeClipText(plain) === normalizeClipText(state.clipboardTableText ?? '') && (!html || /<table\b/i.test(html)))
      );
      if (hasRemoteTableMarker || matchesCopiedTable) {
        const tableHtml = hasRemoteTableMarker && !state.clipboardTableSynced
          ? sanitizeHtml(html)
          : (hasRemoteTableMarker && html ? sanitizeHtml(html) : (state.clipboardTable || sanitizeHtml(html)));
        if (target?.closest('.block-editable')) {
          if (insertTableHtmlAtCaret(tableHtml)) {
            event.preventDefault();
            event.stopPropagation();
            state.setClipboardSource('table');
            return;
          }
        } else if (!target?.closest('[contenteditable="true"], input, textarea') && state.currentPageId) {
          event.preventDefault();
          event.stopPropagation();
          state.addTextBlock(state.currentPageId, canvasPointer.x, canvasPointer.y, sanitizeHtml(tableHtml));
          state.setClipboardSource('table');
          return;
        }
      }

      if (types === 0 && files.length === 0) {
        if (runInternalPasteFallback(target, document.activeElement)) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      const onlyImageFiles = files.length > 0 && !plain && !html && files.every((f) => f.type.startsWith('image/'));
      const copiedMeta = (window as unknown as { __mynoteCopiedImageMeta?: CopiedImageMeta }).__mynoteCopiedImageMeta;
      if (
        onlyImageFiles
        && state.clipboardSource === 'image'
        && state.clipboardImage
        && files.length === 1
        && copiedMeta?.size === files[0].size
      ) {
        if (editableHost) {
          event.preventDefault();
          event.stopPropagation();
          insertHtmlIntoEditable(editableHost, state.clipboardImage);
          return;
        }
        if (!inEditable && state.currentPageId) {
          event.preventDefault();
          event.stopPropagation();
          pasteImageHtmlToCanvas(state.currentPageId, state.clipboardImage);
          return;
        }
      }

      const imageFile = imageBlobFromClipboard(event.clipboardData ?? null);
      if (imageFile && !inEditable && state.currentPageId) {
        const hasRich = clipboardHasRichContent(event.clipboardData ?? null);
        const sanitizedEmpty = !plain.trim() && isVisuallyEmpty(sanitizePastedHtml(stripClipboardHtmlHeader(html)));
        if (!hasRich || sanitizedEmpty) {
          event.preventDefault();
          event.stopPropagation();
          void insertInlineImageDesktop(state.currentPageId, canvasPointer.x, canvasPointer.y, imageFile, { forceNewBlock: true });
          return;
        }
      }

      const nonImageFiles = files.filter((f) => !f.type.startsWith('image/'));
      if (nonImageFiles.length > 0 && state.currentPageId) {
        const inRichInput = Boolean(target?.closest('input, textarea, select'));
        if (!inRichInput) {
          event.preventDefault();
          event.stopPropagation();
          const editableHost = findActiveEditable(target, document.activeElement);
          void (async () => {
            let offset = 0;
            for (const file of nonImageFiles) {
              if (editableHost && !isAudioAttachment(file.name, file.type)) {
                await insertInlineAttachmentIntoEditable(editableHost, file, { pageId: state.currentPageId! });
              } else {
                await state.addAttachmentBlock(
                  state.currentPageId!,
                  canvasPointer.x,
                  canvasPointer.y + offset,
                  file,
                  file.name || 'attachment',
                  file.type || 'application/octet-stream',
                );
                offset += 88;
              }
            }
            if (nonImageFiles.length > 1) {
              state.notify(`已粘贴 ${nonImageFiles.length} 个附件`);
            }
          })();
          return;
        }
      }

      state.setClipboardSource('text');
    };

    document.addEventListener('copy', onNativeCopy);
    document.addEventListener('cut', onNativeCut);
    document.addEventListener('paste', onNativePaste, true);
    const onFallbackPaste = (event: CustomEvent<{ target: Element | null; active: Element | null }>) => {
      runInternalPasteFallback(event.detail.target, event.detail.active);
    };
    window.addEventListener('mynote:internal-paste-fallback', onFallbackPaste as EventListener);
    return () => {
      clearPasteFallback();
      document.removeEventListener('copy', onNativeCopy);
      document.removeEventListener('cut', onNativeCut);
      document.removeEventListener('paste', onNativePaste, true);
      window.removeEventListener('mynote:internal-paste-fallback', onFallbackPaste as EventListener);
    };
  }, []);
}
