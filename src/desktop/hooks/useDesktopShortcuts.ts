import { useEffect } from 'react';
import { copyImageAssetToClipboard } from '../../assets';
import { applyInlineStyle, escapeHtml, insertPlainTextAtCaret, isVisuallyEmpty } from '../../editor';
import { markdownToHtml } from '../../markdownImport';
import { canvasPointer } from '../../linkInsertion';
import { isTauriRuntime, tauriInvoke } from '../../platform';
import { isPageLocked } from '../../security';
import { useStore } from '../../store';
import { isShortcutActive, loadShortcutEnabledMap, loadShortcuts } from '../../features/settings/shortcutsConfig';
import { getUiPreferences, toggleFocusWritingMode } from '../../features/settings/uiPreferences';

interface DesktopShortcutsOptions {
  isNarrow: boolean;
  mobileNavigationOpen: boolean;
  setMobileNavigationOpen: (open: boolean) => void;
  todosOpen: boolean;
}

/**
 * Registers desktop-wide keyboard shortcuts (search, find, undo/redo, block
 * selection/copy/paste/nudge/delete, formatting hotkeys, and Escape dismissal).
 */
export function useDesktopShortcuts({
  isNarrow,
  mobileNavigationOpen,
  setMobileNavigationOpen,
  todosOpen,
}: DesktopShortcutsOptions) {
  useEffect(() => {
    let fallbackTimer: number | null = null;
    const cancelFallback = () => {
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
    };
    const onAnyPaste = () => cancelFallback();
    document.addEventListener('paste', onAnyPaste, true);
    let customShortcuts = loadShortcuts();
    let shortcutEnabled = loadShortcutEnabledMap();
    const reloadShortcuts = () => {
      customShortcuts = loadShortcuts();
      shortcutEnabled = loadShortcutEnabledMap();
    };
    window.addEventListener('xingyuenote:shortcuts-changed', reloadShortcuts);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (useStore.getState().replacing) { event.preventDefault(); return; }
      const mod = event.ctrlKey || event.metaKey;
      const state = useStore.getState();
      if (state.demoMode) {
        if (event.key === 'Escape') {
          if (state.searchOpen) state.toggleSearch(false);
          else if (state.settingsOpen) state.toggleSettings(false);
          else if (state.trashOpen) state.toggleTrash(false);
        }
        return;
      }
      const curPage = state.pages.find((p) => p.id === state.currentPageId);
      const curSection = curPage ? state.sections.find((s) => s.id === curPage.sectionId) : undefined;
      const pageLocked = isPageLocked(curPage, curSection, state.unlockedIds);
      const matchesToggleSidebar = isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleSidebar')
        || (
          shortcutEnabled.toggleSidebar
          && customShortcuts.toggleSidebar.toLowerCase() === 'ctrl+\\'
          && mod
          && !event.shiftKey
          && !event.altKey
          && event.code === 'Backslash'
        );
      const runToggleSidebar = () => {
        const isSidebarLayout = getUiPreferences().navigationLayout === 'sidebar';
        if (isNarrow) {
          if (!mobileNavigationOpen) {
            state.ensureNarrowDrawerPanels(isSidebarLayout);
            setMobileNavigationOpen(true);
          } else {
            setMobileNavigationOpen(false);
          }
        } else {
          state.toggleSidebarSmart(isSidebarLayout);
        }
      };
      const realModalOpen = Boolean(
        state.lightbox || state.linkPicker || state.settingsOpen ||
        state.lockPromptTarget ||
        document.querySelector('[role="dialog"][aria-modal="true"]'),
      );
      const modalOpen = realModalOpen || state.trashOpen;
      if (modalOpen) {
        if (state.trashOpen && !realModalOpen && !getUiPreferences().focusWritingMode && matchesToggleSidebar) {
          const t = event.target instanceof HTMLElement ? event.target : null;
          const a = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          const inMenu = Boolean(
            t?.closest('[role="menu"], .context-menu, .popover, .slash-menu')
            || a?.closest('[role="menu"], .context-menu, .popover, .slash-menu'),
          );
          if (!inMenu) {
            event.preventDefault();
            runToggleSidebar();
            return;
          }
        }
        if (state.settingsOpen && isShortcutActive(event, customShortcuts, shortcutEnabled, 'openSettings')) {
          event.preventDefault();
          state.toggleSettings(false);
          return;
        }
        if ((event.ctrlKey || event.metaKey) && ['p', 'k', 'f'].includes(event.key.toLowerCase())) {
          event.preventDefault();
          return;
        }
        if (event.key !== 'Escape') return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const isTextField = (el: HTMLElement | null) =>
        Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable));
      const inFormControl = Boolean(
        target?.closest('input, textarea, select')
        || activeEl?.closest('input, textarea, select'),
      );
      const inOverlayWidget = Boolean(
        target?.closest('[role="menu"], .context-menu, .find-bar, .popover, .inline-edit-input, .search-panel, .slash-menu')
        || activeEl?.closest('[role="menu"], .context-menu, .find-bar, .popover, .inline-edit-input, .search-panel, .slash-menu'),
      );
      const inBlockEditable = Boolean(
        target?.closest('.block-editable, .cell-editable')
        || activeEl?.closest('.block-editable, .cell-editable'),
      );
      const inField = isTextField(target) || isTextField(activeEl);
      const blockShortcutsBlocked = inFormControl || inOverlayWidget || (inField && !inBlockEditable);

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'insertEquation')) {
        if (inFormControl || inOverlayWidget || state.readMode) return;
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('mynote:equation'));
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'findInPage')) {
        event.preventDefault();
        state.toggleFind(true);
        return;
      }

      if (
        isShortcutActive(event, customShortcuts, shortcutEnabled, 'globalSearch')
        || (shortcutEnabled.globalSearch && mod && !event.shiftKey && (event.key === 'p' || event.key === 'P'))
      ) {
        event.preventDefault();
        state.toggleSearch(true, 'all');
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'quickNote')) {
        if (inOverlayWidget) return;
        event.preventDefault();
        if (isTauriRuntime()) {
          void tauriInvoke('open_quick_capture_window').catch(() => { state.openQuickNote(); });
        } else {
          state.openQuickNote();
        }
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'newPage')) {
        if (inFormControl || inOverlayWidget || state.readMode) return;
        event.preventDefault();
        const pageId = state.createPage(state.currentSectionId ?? undefined);
        if (pageId) state.notify('已新建页面');
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'syncNow')) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('xingyuenote:sync-now'));
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'openSettings')) {
        if (inOverlayWidget) return;
        event.preventDefault();
        state.toggleSettings(!state.settingsOpen);
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleTodos')) {
        if (inFormControl || inOverlayWidget) return;
        event.preventDefault();
        state.toggleTodos();
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleTags')) {
        if (inFormControl || inOverlayWidget) return;
        event.preventDefault();
        state.toggleTagSummary();
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleGraph')) {
        if (inFormControl || inOverlayWidget) return;
        event.preventDefault();
        state.toggleGraph();
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleAi')) {
        if (inFormControl || inOverlayWidget) return;
        event.preventDefault();
        state.toggleAiPanel();
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleFocusWriting')) {
        if (inFormControl || inOverlayWidget) return;
        event.preventDefault();
        const next = toggleFocusWritingMode();
        state.notify(next ? '已进入专注写作模式（按 Esc 退出）' : '已退出专注写作模式');
        return;
      }

      if (matchesToggleSidebar) {
        if (getUiPreferences().focusWritingMode || inOverlayWidget) return;
        event.preventDefault();
        runToggleSidebar();
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleDock')) {
        if (inFormControl || inOverlayWidget) return;
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('xingyuenote:toggle-dock'));
        return;
      }

      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          state.navigateBack();
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          state.navigateForward();
          return;
        }
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'toggleReadMode')) {
        if (inFormControl || inOverlayWidget) return;
        event.preventDefault();
        state.toggleReadMode();
        state.notify(useStore.getState().readMode ? '已进入只读阅读模式（按 Esc 退出）' : '已退出阅读模式');
        return;
      }

      if (event.key === 'Escape' && state.readMode && !inFormControl && !inOverlayWidget) {
        event.preventDefault();
        state.toggleReadMode(false);
        state.notify('已退出阅读模式');
        return;
      }

      if (inFormControl || inOverlayWidget) {
        if (event.key === 'Escape' && state.findOpen && (target?.closest('.find-bar') || activeEl?.closest('.find-bar'))) {
          event.preventDefault();
          state.toggleFind(false);
        }
        return;
      }

      if (state.readMode) return;

      if (mod && !event.shiftKey && !inField && (event.key === 'z' || event.key === 'Z')) {
        event.preventDefault();
        state.undo();
        return;
      }

      if (mod && (event.key === 'z' || event.key === 'Z') && inBlockEditable) {
        event.preventDefault();
        if (event.shiftKey) state.redo();
        else state.undo();
        return;
      }

      if (mod && !event.shiftKey && !inField && (event.key === 'y' || event.key === 'Y')) {
        event.preventDefault();
        state.redo();
        return;
      }

      if (mod && !event.shiftKey && inBlockEditable && (event.key === 'y' || event.key === 'Y')) {
        event.preventDefault();
        state.redo();
        return;
      }

      if (mod && event.shiftKey && !inField && (event.key === 'z' || event.key === 'Z')) {
        event.preventDefault();
        state.redo();
        return;
      }

      const selAnchor = window.getSelection()?.anchorNode ?? null;
      const selAnchorEl = selAnchor instanceof Element ? selAnchor : selAnchor?.parentElement ?? null;
      const inCodeBlock = Boolean(selAnchorEl?.closest('pre.code-block'));

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'insertLink')) {
        if (inCodeBlock) { event.preventDefault(); return; }
        event.preventDefault();
        state.openLinkPicker(true);
        return;
      }

      if (isShortcutActive(event, customShortcuts, shortcutEnabled, 'highlight')) {
        if (inCodeBlock) { event.preventDefault(); return; }
        event.preventDefault();
        applyInlineStyle({ 'background-color': state.highlightColor }, false);
        return;
      }

      if (mod && event.shiftKey && (event.key === '=' || event.key === '+')) {
        if (inCodeBlock) { event.preventDefault(); return; }
        event.preventDefault();
        document.execCommand('superscript');
        return;
      }

      if (mod && event.shiftKey && (event.key === '.' || event.key === '>')) {
        if (inCodeBlock) { event.preventDefault(); return; }
        event.preventDefault();
        document.execCommand('subscript');
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const focusedBlockId = active?.closest('[data-block-id]')?.getAttribute('data-block-id');
      const editing = inField;

      const isPlainInput = Boolean(
        inFormControl
        || active?.classList.contains('page-title-input'),
      );
      if (mod && !event.shiftKey && !event.altKey && (event.key === 'a' || event.key === 'A') && !isPlainInput && !state.trashOpen && !pageLocked) {
        const editable = (target?.closest<HTMLElement>('.block-editable, .cell-editable'))
          ?? active?.closest<HTMLElement>('.block-editable, .cell-editable')
          ?? null;
        if (editable?.classList.contains('cell-editable')) return;
        const shouldSelectAllBlocks = (() => {
          if (!editable) return true;
          if (editable.classList.contains('block-editable') && isVisuallyEmpty(editable.innerHTML)) {
            return true;
          }
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0 && !sel.isCollapsed && editable.contains(sel.anchorNode) && editable.contains(sel.focusNode)) {
            const range = sel.getRangeAt(0);
            const probe = document.createRange();
            probe.selectNodeContents(editable);
            if (range.compareBoundaryPoints(Range.START_TO_START, probe) <= 0
              && range.compareBoundaryPoints(Range.END_TO_END, probe) >= 0) {
              return true;
            }
            const allText = (editable.textContent ?? '').replace(/\u200b/g, '').trim();
            const selText = sel.toString().replace(/\u200b/g, '').trim();
            if (allText.length > 0 && selText === allText) return true;
          }
          return false;
        })();

        if (shouldSelectAllBlocks && state.currentPageId) {
          event.preventDefault();
          const emptyCaretId = editable?.classList.contains('block-editable') && isVisuallyEmpty(editable.innerHTML)
            ? (editable.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null)
            : null;
          if (emptyCaretId) state.discardBlock(emptyCaretId);
          const ids = state.blocks
            .filter((b) => b.pageId === state.currentPageId && b.id !== emptyCaretId)
            .map((b) => b.id);
          window.getSelection()?.removeAllRanges();
          editable?.blur();
          state.selectMany(ids);
          if (ids.length > 0) state.notify(`已选中本页全部 ${ids.length} 个内容块`);
          return;
        }
      }

      if (pageLocked) {
        if (event.key === 'Escape') {
          if (state.searchOpen) state.toggleSearch(false);
          else if (state.tagSummaryOpen) state.toggleTagSummary(false);
          else if (state.todosOpen) state.toggleTodos(false);
        }
        return;
      }

      const editingPickedBox =
        inBlockEditable && Boolean(focusedBlockId) && state.selection.includes(focusedBlockId ?? '');
      const liveSel = window.getSelection();
      const hasRichInBlockSelection = Boolean(
        liveSel
        && !liveSel.isCollapsed
        && liveSel.rangeCount > 0
        && (() => {
          if ((liveSel.toString().trim()).length > 0) return true;
          const range = liveSel.getRangeAt(0);
          const frag = range.cloneContents();
          return Boolean(frag.querySelector('img, table, hr, .inline-equation, .todo, .semantic-tag'));
        })(),
      );
      const blocksAreTheTarget =
        !blockShortcutsBlocked && state.selection.length > 0 && !(editingPickedBox && hasRichInBlockSelection);

      if (mod && !event.shiftKey && (event.key === 'd' || event.key === 'D')) {
        if (!blockShortcutsBlocked && state.selection.length > 0) {
          event.preventDefault();
          state.duplicateSelection();
        }
        return;
      }

      if (mod && !event.shiftKey && (event.key === 'c' || event.key === 'C')) {
        if (blocksAreTheTarget) {
          event.preventDefault();
          state.copySelection();
          const picked = state.blocks.filter((block) => state.selection.includes(block.id));
          if (picked.length === 1 && picked[0].type === 'image' && picked[0].image?.assetId) {
            void copyImageAssetToClipboard(picked[0].image.assetId).catch(() => {
              /* Clipboard permission denied; the internal copy still works. */
            });
          }
        }
        return;
      }

      if (mod && !event.shiftKey && (event.key === 'x' || event.key === 'X')) {
        if (blocksAreTheTarget) {
          event.preventDefault();
          state.cutSelection();
        }
        return;
      }

      if (mod && event.shiftKey && (event.key === 'm' || event.key === 'M')) {
        if (isPlainInput) return;
        event.preventDefault();
        const readClipboard = navigator.clipboard?.readText?.();
        if (!readClipboard) {
          state.notify('当前浏览器不支持读取纯文本剪贴板');
          return;
        }
        void readClipboard.then((text) => {
          if (!text?.trim()) {
            state.notify('剪贴板为空，请先复制 Markdown 文本');
            return;
          }
          const mdHtml = markdownToHtml(text);
          const host = (target?.closest<HTMLElement>('.block-editable')) ?? (activeEl?.closest<HTMLElement>('.block-editable')) ?? null;
          if (host) {
            host.focus({ preventScroll: true });
            document.execCommand('insertHTML', false, mdHtml);
            host.dispatchEvent(new Event('input', { bubbles: true }));
          } else if (state.currentPageId) {
            state.addTextBlock(state.currentPageId, canvasPointer.x, canvasPointer.y, mdHtml || '<p><br></p>');
          }
          state.notify('已粘贴并转换为 Markdown 富文本');
        }).catch(() => state.notify('无法读取剪贴板，请允许剪贴板权限'));
        return;
      }

      if (mod && event.shiftKey && (event.key === 'v' || event.key === 'V')) {
        if (isPlainInput) return;
        event.preventDefault();
        const readClipboard = navigator.clipboard?.readText?.();
        if (!readClipboard) {
          state.notify('当前浏览器不支持读取纯文本剪贴板');
          return;
        }
        void readClipboard.then((text) => {
          if (!text) return;
          if (!insertPlainTextAtCaret(text)) {
            if (!state.currentPageId) return;
            state.addTextBlock(
              state.currentPageId,
              canvasPointer.x,
              canvasPointer.y,
              `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`,
            );
          }
        }).catch(() => state.notify('无法读取剪贴板，请允许剪贴板权限'));
        return;
      }

      if (mod && !event.shiftKey && (event.key === 'v' || event.key === 'V')) {
        if (isPlainInput) return;
        if (state.clipboardSource !== 'text') {
          cancelFallback();
          fallbackTimer = window.setTimeout(() => {
            fallbackTimer = null;
            window.dispatchEvent(new CustomEvent('mynote:internal-paste-fallback', {
              detail: { target, active: activeEl },
            }));
          }, 0);
        }
        return;
      }

      if (!mod && !blockShortcutsBlocked && (event.key === 'Delete' || event.key === 'Backspace') && state.selection.length) {
        const onlyBoxBeingEdited =
          state.selection.length === 1 && editing && focusedBlockId === state.selection[0];
        if (!onlyBoxBeingEdited) {
          event.preventDefault();
          state.deleteSelection();
          return;
        }
      }

      if (
        !editing &&
        !blockShortcutsBlocked &&
        state.selection.length > 0 &&
        (event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown')
      ) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        state.nudgeSelection(dx, dy);
        return;
      }

      if (event.key === 'Escape') {
        if (state.insertSpaceMode) {
          event.preventDefault();
          state.setInsertSpaceMode(false);
        } else if (state.formatPainter) {
          event.preventDefault();
          state.clearFormatPainter();
        } else if (isNarrow && mobileNavigationOpen) {
          event.preventDefault();
          setMobileNavigationOpen(false);
        } else if (state.lightbox) {
          event.preventDefault();
          state.closeLightbox();
        } else if (state.findOpen) {
          event.preventDefault();
          state.toggleFind(false);
        } else if (state.linkPicker) {
          event.preventDefault();
          state.openLinkPicker(false);
        } else if (state.searchOpen) {
          event.preventDefault();
          state.toggleSearch(false);
        } else if (state.lockPromptTarget) {
          event.preventDefault();
          state.openLockPrompt(null);
        } else if (state.tagSummaryOpen) {
          event.preventDefault();
          state.toggleTagSummary(false);
        } else if (state.todosOpen) {
          event.preventDefault();
          state.toggleTodos(false);
        } else if (state.trashOpen) {
          event.preventDefault();
          state.toggleTrash(false);
        } else if (state.settingsOpen) {
          event.preventDefault();
          state.toggleSettings(false);
        } else if (state.historyPageId) {
          event.preventDefault();
          state.closeHistoryPage();
        } else if (state.selection.length) {
          event.preventDefault();
          state.clearSelection();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelFallback();
      document.removeEventListener('paste', onAnyPaste, true);
      window.removeEventListener('xingyuenote:shortcuts-changed', reloadShortcuts);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isNarrow, mobileNavigationOpen, setMobileNavigationOpen, todosOpen]);
}
