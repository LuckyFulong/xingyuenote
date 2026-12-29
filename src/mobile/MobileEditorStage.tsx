import { useState, type default as React } from 'react';
import {
  ArrowRedo24Regular,
  ArrowUndo24Regular,
  Checkmark24Regular,
  ChevronDown24Regular,
  ChevronLeft24Regular,
  Edit24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  MoreHorizontal24Regular,
  Search24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { TextBlock } from '../features/blocks/TextBlock';
import { TableBlock } from '../features/blocks/TableBlock';
import { ImageBlock } from '../features/blocks/ImageBlock';
import { AttachmentBlock } from '../features/blocks/AttachmentBlock';
import { renderInkStrokeElement } from '../features/blocks/InkBlock';
import { VoiceRecorderBar } from '../features/audio/VoiceRecorderBar';
import { formatEditorDate } from './mobileFormat';
import { MobileConnectorsPreviewCard } from './MobileConnectorsPreviewCard';
import { MobileEditorToolbar } from './MobileEditorToolbar';
import { MobileInNoteSearchBar } from './MobileSearch';
import type { FlowInsertionAnchor } from './mobileFlow';
import type { StyleSelection } from './mobileStyleSelection';
import type { Block, InkStroke, Page, Section } from '../types';
import {
  editableTitleValue,
  OBJECT_LABELS,
  type FlipMetrics,
  type MobileObjectKind,
  type MobileScreen,
} from './mobileAppHelpers';

export interface MobileEditorStageProps {
  editorStageRef: React.RefObject<HTMLDivElement>;
  editorScrollRef: React.RefObject<HTMLDivElement>;
  titleInputRef: React.RefObject<HTMLInputElement>;
  imageTapAtRef: React.MutableRefObject<number>;
  titleComposingRef: React.MutableRefObject<boolean>;
  galleryInputRef: React.RefObject<HTMLInputElement>;
  cameraInputRef: React.RefObject<HTMLInputElement>;
  attachmentInputRef: React.RefObject<HTMLInputElement>;
  screen: MobileScreen;
  editorClosing: { x: string; y: string; flip: FlipMetrics | null } | null;
  openFlip: FlipMetrics | null;
  zoomOrigin: { x: string; y: string } | null;
  currentPage: Page | null | undefined;
  currentPageSection: Section | undefined;
  currentPageLocked: boolean;
  sectionLocked: boolean;
  currentLockHint: string | undefined;
  demoMode: boolean;
  setScreen: (screen: MobileScreen) => void;
  isEditingFocus: boolean;
  setIsEditingFocus: (focused: boolean) => void;
  standaloneTableFocused: boolean;
  setStandaloneTableFocused: (focused: boolean) => void;
  selectedObjectId: string | null;
  setSelectedObjectId: (id: string | null) => void;
  setBlockMenuId: (id: string | null) => void;
  titleDraft: string;
  setTitleDraft: (v: string) => void;
  commitTitleDraft: () => void;
  closeToList: (titleOverride?: string) => void;
  undoCount: number;
  redoCount: number;
  undo: () => void;
  redo: () => void;
  inNoteSearchOpen: boolean;
  setInNoteSearchOpen: (open: boolean) => void;
  inNoteSearchQuery: string;
  setInNoteSearchQuery: (q: string) => void;
  inNoteSearchMatchCount: number;
  inNoteSearchMatchIndex: number;
  setInNoteSearchMatchIndex: React.Dispatch<React.SetStateAction<number>>;
  inNoteSearchAutoFocus: boolean;
  setInNoteSearchAutoFocus: (autoFocus: boolean) => void;
  handleDoneEditing: () => void;
  setEditorSheetOpen: (open: boolean) => void;
  characterCount: number | null;
  setMoveTargetIds: (ids: string[]) => void;
  lockTarget: (id: string) => void;
  unlockTarget: (kind: 'page' | 'section', id: string, password: string) => Promise<boolean>;
  unlockPassword: string;
  setUnlockPassword: (v: string) => void;
  unlockError: string;
  setUnlockError: (v: string) => void;
  currentOverlayPreview: { viewBox: string; strokes: InkStroke[] } | null;
  pageBlocks: Block[];
  handleDeleteBlock: (id: string) => void;
  openInkMode: (blockId?: string, anchor?: FlowInsertionAnchor) => void;
  continueWriting: (afterBlockId?: string) => void;
  handleInsertTodo: (selection?: StyleSelection | null) => void;
  insertMobileTable: (anchor?: FlowInsertionAnchor) => void;
  onPickImageGallery: (selection?: StyleSelection | null) => void;
  onTakePhoto: (selection?: StyleSelection | null) => void;
  onPickAttachment: (anchor?: FlowInsertionAnchor) => void;
  openLinkPicker: (open: boolean) => void;
  ensureEditableFocus: () => void;
}

export function MobileEditorStage({
  editorStageRef,
  editorScrollRef,
  titleInputRef,
  imageTapAtRef,
  titleComposingRef,
  galleryInputRef,
  cameraInputRef,
  attachmentInputRef,
  screen,
  editorClosing,
  openFlip,
  zoomOrigin,
  currentPage,
  currentPageSection,
  currentPageLocked,
  sectionLocked,
  currentLockHint,
  demoMode,
  setScreen,
  isEditingFocus,
  setIsEditingFocus,
  standaloneTableFocused,
  setStandaloneTableFocused,
  selectedObjectId,
  setSelectedObjectId,
  setBlockMenuId,
  titleDraft,
  setTitleDraft,
  commitTitleDraft,
  closeToList,
  undoCount,
  redoCount,
  undo,
  redo,
  inNoteSearchOpen,
  setInNoteSearchOpen,
  inNoteSearchQuery,
  setInNoteSearchQuery,
  inNoteSearchMatchCount,
  inNoteSearchMatchIndex,
  setInNoteSearchMatchIndex,
  inNoteSearchAutoFocus,
  setInNoteSearchAutoFocus,
  handleDoneEditing,
  setEditorSheetOpen,
  characterCount,
  setMoveTargetIds,
  lockTarget,
  unlockTarget,
  unlockPassword,
  setUnlockPassword,
  unlockError,
  setUnlockError,
  currentOverlayPreview,
  pageBlocks,
  handleDeleteBlock,
  openInkMode,
  continueWriting,
  handleInsertTodo,
  insertMobileTable,
  onPickImageGallery,
  onTakePhoto,
  onPickAttachment,
  openLinkPicker,
  ensureEditableFocus,
}: MobileEditorStageProps) {
  const [unlockSubmitting, setUnlockSubmitting] = useState(false);

  if (!(screen === 'editor' || editorClosing)) return null;

  if (!currentPage) {
    if (screen !== 'editor') return null;
    return (
      <div className="mobile-locked-panel" style={{ margin: 20 }}>
        <p>暂无选中页面</p>
        <button type="button" className="btn primary" onClick={() => setScreen('list')}>
          返回笔记列表
        </button>
      </div>
    );
  }

  return (
    <div
      ref={editorStageRef}
      className={`mobile-editor-stage${inNoteSearchOpen ? ' has-innote-search' : ''}${editorClosing ? ' is-closing' : ''}${
        (editorClosing?.flip ?? openFlip) ? ' has-card-flip' : (editorClosing || zoomOrigin) ? ' has-origin-zoom' : ''
      }`}
      data-read-only={!isEditingFocus && !currentPageLocked && !demoMode ? 'true' : undefined}
      aria-hidden={Boolean(editorClosing)}
      style={{
        transformOrigin: editorClosing
          ? (editorClosing.flip ? `${editorClosing.flip.cx} ${editorClosing.flip.cy}` : `${editorClosing.x} ${editorClosing.y}`)
          : (openFlip ? `${openFlip.cx} ${openFlip.cy}` : zoomOrigin ? `${zoomOrigin.x} ${zoomOrigin.y}` : undefined),
        ...((editorClosing?.flip ?? openFlip) ? { '--card-scale': (editorClosing?.flip ?? openFlip)!.scale } as React.CSSProperties : {}),
      }}
    >
      <header className="mobile-editor-header" data-editing={isEditingFocus ? 'true' : undefined}>
        <button
          type="button"
          className="mobile-circle-btn"
          aria-label="返回列表"
          onClick={() => {
            commitTitleDraft();
            const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            active?.blur();
            window.getSelection()?.removeAllRanges();
            closeToList(titleDraft || currentPage.title);
          }}
        >
          <FluentIcon icon={ChevronLeft24Regular} size={21} />
        </button>

        <div className="mobile-editor-header-right">
          {isEditingFocus && (undoCount > 0 || redoCount > 0) && (
            <div className="mobile-undo-pill">
              <button
                type="button"
                className="mobile-pill-icon-btn"
                aria-label="撤销"
                disabled={undoCount === 0 || currentPageLocked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => undo()}
              >
                <FluentIcon icon={ArrowUndo24Regular} size={18} />
              </button>
              <button
                type="button"
                className="mobile-pill-icon-btn"
                aria-label="重做"
                disabled={redoCount === 0 || currentPageLocked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => redo()}
              >
                <FluentIcon icon={ArrowRedo24Regular} size={18} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="mobile-circle-btn"
            aria-label="在本笔记中搜索"
            onClick={() => {
              setInNoteSearchAutoFocus(true);
              setInNoteSearchOpen(true);
            }}
          >
            <FluentIcon icon={Search24Regular} size={19} />
          </button>

          {isEditingFocus ? (
            <button
              type="button"
              className="mobile-done-btn"
              aria-label="完成编辑"
              onClick={handleDoneEditing}
            >
              <FluentIcon icon={Checkmark24Regular} size={19} />
            </button>
          ) : (
            <button
              type="button"
              className="mobile-circle-btn"
              aria-label="页面更多操作"
              onClick={() => setEditorSheetOpen(true)}
            >
              <FluentIcon icon={MoreHorizontal24Regular} size={20} />
            </button>
          )}
        </div>
      </header>

      <MobileInNoteSearchBar
        open={inNoteSearchOpen}
        query={inNoteSearchQuery}
        matchCount={inNoteSearchMatchCount}
        matchIndex={inNoteSearchMatchIndex}
        autoFocus={inNoteSearchAutoFocus}
        onChangeQuery={(next) => {
          setInNoteSearchQuery(next);
          setInNoteSearchMatchIndex(0);
        }}
        onPrev={() => {
          if (inNoteSearchMatchCount === 0) return;
          setInNoteSearchMatchIndex((cur) => (cur - 1 + inNoteSearchMatchCount) % inNoteSearchMatchCount);
        }}
        onNext={() => {
          if (inNoteSearchMatchCount === 0) return;
          setInNoteSearchMatchIndex((cur) => (cur + 1) % inNoteSearchMatchCount);
        }}
        onClose={() => {
          setInNoteSearchOpen(false);
          setInNoteSearchAutoFocus(false);
          setInNoteSearchQuery('');
          setInNoteSearchMatchIndex(0);
        }}
      />

      <div
        ref={editorScrollRef}
        className={`mobile-body mobile-editor-scroll ${inNoteSearchOpen ? 'has-search-bar' : ''}`}
        onPointerDownCapture={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('.block-editable img, .image-viewport') && !target.closest('.block-editable a, .image-caption')) {
            imageTapAtRef.current = performance.now();
          } else {
            imageTapAtRef.current = -Infinity;
          }
        }}
        onFocusCapture={(event) => {
          if (!event.target.matches('input:not([type="color"]), textarea, [contenteditable="true"]')) return;
          if (currentPageLocked && event.target.closest('.mobile-locked-panel')) return;
          if (!isEditingFocus && !demoMode) {
            event.preventDefault();
            if (event.target instanceof HTMLElement) event.target.blur();
            return;
          }
          if (event.target.matches('[contenteditable="true"]') && performance.now() - imageTapAtRef.current < 450) {
            imageTapAtRef.current = -Infinity;
            window.getSelection()?.removeAllRanges();
            if (event.target instanceof HTMLElement) event.target.blur();
            return;
          }
          setIsEditingFocus(true);
          setStandaloneTableFocused(event.target.matches('.mobile-table-editable'));
          if (!event.target.closest('.image-block')) setSelectedObjectId(null);
        }}
        onBlurCapture={(event) => {
          if (event.target.matches('.mobile-table-editable') && !(event.relatedTarget instanceof Element && event.relatedTarget.closest('.mobile-table-block'))) {
            setStandaloneTableFocused(false);
          }
        }}
      >
        <div className="mobile-page-header">
          <input
            ref={titleInputRef}
            className="mobile-page-title-input page-title-input"
            aria-label="页面标题"
            value={titleDraft}
            disabled={currentPageLocked}
            readOnly={!isEditingFocus || currentPageLocked || demoMode}
            placeholder="未命名页面"
            onChange={(event) => setTitleDraft(event.target.value)}
            onCompositionStart={() => {
              titleComposingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              titleComposingRef.current = false;
              setTitleDraft(event.currentTarget.value);
            }}
            onBlur={() => {
              titleComposingRef.current = false;
              commitTitleDraft();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !titleComposingRef.current && !event.nativeEvent.isComposing) {
                event.preventDefault();
                commitTitleDraft();
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                titleComposingRef.current = false;
                setTitleDraft(editableTitleValue(currentPage.title));
                event.currentTarget.blur();
              }
            }}
          />
          <div className="mobile-page-meta-row">
            <time dateTime={new Date(currentPage.createdAt).toISOString()} aria-label={`创建时间：${formatEditorDate(currentPage.createdAt)}`}>
              {formatEditorDate(currentPage.createdAt)}
            </time>
            {characterCount !== null && <span className="mobile-page-word-count">共 {characterCount} 字</span>}
            <button
              type="button"
              className="mobile-section-tag-btn"
              disabled={currentPageLocked || !isEditingFocus || demoMode}
              style={currentPageSection?.color ? {
                color: currentPageSection.color,
                backgroundColor: `color-mix(in srgb, ${currentPageSection.color} 11%, transparent)`,
              } : undefined}
              onClick={() => {
                if (!isEditingFocus || demoMode) return;
                setMoveTargetIds([currentPage.id]);
              }}
            >
              <span>{currentPageSection?.name ?? '未分类'}</span>
              {isEditingFocus && !demoMode && <FluentIcon icon={ChevronDown24Regular} size={13} />}
            </button>
            {!currentPageLocked && (currentPage.lockHash || currentPageSection?.lockHash) && (
              <button
                type="button"
                className="mobile-lock-chip"
                title="点击立即重新锁定"
                onClick={() => {
                  if (currentPage.lockHash) lockTarget(currentPage.id);
                  if (currentPageSection?.lockHash) lockTarget(currentPageSection.id);
                }}
              >
                <FluentIcon icon={LockOpen24Regular} size={12} /> 已解锁 · 点击锁定
              </button>
            )}
          </div>
        </div>

        {currentPageLocked ? (
          <div className="mobile-locked-panel">
            <div className="mobile-locked-badge" aria-hidden="true">
              <FluentIcon icon={LockClosed24Regular} size={26} />
            </div>
            <p className="mobile-locked-title">此{sectionLocked ? '分区' : '页面'}已密码锁定</p>
            {currentLockHint && <p className="mobile-locked-hint">密码提示：{currentLockHint}</p>}
            <form
              className="mobile-locked-form"
              onSubmit={async (event) => {
                event.preventDefault();
                if (unlockSubmitting) return;
                if (!unlockPassword.trim()) {
                  setUnlockError('请输入密码');
                  return;
                }
                const lockKind = sectionLocked ? 'section' : 'page';
                const lockId = sectionLocked ? (currentPageSection?.id ?? currentPage.sectionId) : currentPage.id;
                setUnlockSubmitting(true);
                try {
                  const ok = await unlockTarget(lockKind, lockId, unlockPassword);
                  if (!ok) {
                    setUnlockError('密码不正确，请重试');
                  } else {
                    setUnlockPassword('');
                    setUnlockError('');
                  }
                } catch (err) {
                  setUnlockError(err instanceof Error ? err.message : '无法验证密码');
                } finally {
                  setUnlockSubmitting(false);
                }
              }}
            >
              <input
                type="password"
                className="mobile-locked-input"
                aria-label="输入解锁密码"
                placeholder="输入密码解锁…"
                value={unlockPassword}
                disabled={unlockSubmitting}
                onFocus={(event) => {
                  const form = event.currentTarget.form;
                  window.setTimeout(() => form?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 180);
                }}
                onChange={(event) => {
                  setUnlockPassword(event.target.value);
                  if (unlockError) setUnlockError('');
                }}
              />
              {unlockError && <span className="mobile-locked-error" role="alert">{unlockError}</span>}
              <button type="submit" className="mobile-locked-submit" disabled={unlockSubmitting}>
                {unlockSubmitting ? '验证中…' : '解锁查看'}
              </button>
            </form>
          </div>
        ) : (
          <>
            {isEditingFocus && !demoMode && <VoiceRecorderBar variant="mobile-inline" currentPageId={currentPage.id} />}
            {currentOverlayPreview && (
              <div className="mobile-overlay-ink-card">
                <div className="mobile-overlay-ink-label">
                  页面手写标注（共 {currentOverlayPreview.strokes.length} 笔，桌面端可继续叠加绘制）
                </div>
                <svg
                  className="mobile-overlay-ink-svg"
                  viewBox={currentOverlayPreview.viewBox}
                  preserveAspectRatio="xMidYMid meet"
                >
                  {currentOverlayPreview.strokes.map((s, idx) => renderInkStrokeElement(s, idx))}
                </svg>
              </div>
            )}
            {(currentPage.connectors?.length ?? 0) > 0 && (
              <MobileConnectorsPreviewCard
                blocks={pageBlocks}
                connectors={currentPage.connectors}
                onJumpToBlock={(blockId) => {
                  const el = editorScrollRef.current?.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
                  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }}
              />
            )}
            <div className="mobile-flow-blocks">
              {pageBlocks.map((block, index) => (
                <div className="mobile-flow-group" key={block.id}>
                  <div
                    className={`mobile-flow-item${selectedObjectId === block.id ? ' is-object-selected' : ''}`}
                    data-block-id={block.id}
                    data-flow-type={block.type}
                  >
                    {!demoMode && isEditingFocus && selectedObjectId === block.id && block.type in OBJECT_LABELS && (
                      <button type="button" className="mobile-object-actions" aria-label={`${OBJECT_LABELS[block.type as MobileObjectKind]}操作`} onClick={() => setBlockMenuId(block.id)}>
                        <FluentIcon icon={MoreHorizontal24Regular} size={20} />
                      </button>
                    )}
                    {block.type === 'table' ? (
                      <TableBlock block={block} mobile readOnly={!isEditingFocus || demoMode} onDeleteTable={!demoMode && isEditingFocus ? () => handleDeleteBlock(block.id) : undefined} />
                    ) : block.type === 'image' ? (
                      <ImageBlock block={block} mobile readOnly={!isEditingFocus || demoMode} showCrop={false} selected={selectedObjectId === block.id && !demoMode && isEditingFocus}
                        onSelect={!demoMode && isEditingFocus ? () => setSelectedObjectId(block.id) : undefined} />
                    ) : block.type === 'attachment' ? (
                      <div onClick={(event) => {
                        if (!demoMode && isEditingFocus && !(event.target instanceof Element && event.target.closest('button, a'))) setSelectedObjectId(block.id);
                      }}><AttachmentBlock block={block} mobile readOnly={!isEditingFocus || demoMode} /></div>
                    ) : block.type === 'ink' ? (
                      block.ink && block.ink.strokes.length > 0 ? (
                        <button type="button" className="mobile-flow-ink" aria-label="选择手写内容" aria-pressed={selectedObjectId === block.id}
                          onClick={() => { if (!demoMode && isEditingFocus) setSelectedObjectId(block.id); }}>
                          <svg viewBox={`0 0 ${block.ink.width} ${block.ink.height}`} role="img" aria-label="手写笔迹">
                            {block.ink.strokes.map((stroke, i) => renderInkStrokeElement(stroke, i))}
                          </svg>
                        </button>
                      ) : (
                        !demoMode && isEditingFocus && <button type="button" className="mobile-flow-empty-ink" onClick={() => openInkMode(block.id)}>编辑手写</button>
                      )
                    ) : (
                      <TextBlock block={block} mobile readOnly={!isEditingFocus || demoMode} />
                    )}
                  </div>
                  {!demoMode && isEditingFocus && block.type !== 'text' && index < pageBlocks.length - 1 && (
                    <button type="button" className="mobile-flow-gap" onClick={() => continueWriting(block.id)} aria-label="在此处输入正文" />
                  )}
                </div>
              ))}
            </div>
            {!demoMode && (
              <button
                type="button"
                className="mobile-empty-tap mobile-flow-tail"
                onClick={() => { if (isEditingFocus) continueWriting(); }}
                aria-label="在页面末尾继续写"
              >
                {pageBlocks.length === 0 && !currentOverlayPreview ? '开始记录内容…' : null}
              </button>
            )}
          </>
        )}
      </div>

      {!isEditingFocus && !currentPageLocked && !demoMode && !editorClosing && (
        <button
          type="button"
          className="mobile-readonly-fab"
          aria-label="进入编辑模式"
          onClick={() => {
            setIsEditingFocus(true);
          }}
        >
          <FluentIcon icon={Edit24Regular} size={20} />
        </button>
      )}

      <MobileEditorToolbar
        key={currentPage.id}
        pageId={currentPage.id}
        isOpen={isEditingFocus}
        disabled={currentPageLocked || demoMode || Boolean(editorClosing)}
        textToolsDisabled={standaloneTableFocused}
        onInsertTodo={handleInsertTodo}
        onInsertInk={(anchor) => openInkMode(undefined, anchor)}
        onInsertTable={insertMobileTable}
        onPickImageGallery={onPickImageGallery}
        onTakePhoto={onTakePhoto}
        onPickAttachment={onPickAttachment}
        onOpenLinkPicker={() => openLinkPicker(true)}
        onEnsureEditableFocus={ensureEditableFocus}
      />
    </div>
  );
}
