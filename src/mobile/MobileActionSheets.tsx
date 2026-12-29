import type React from 'react';
import {
  ArrowDownload24Regular,
  ArrowMaximize24Regular,
  Clock24Regular,
  Delete24Regular,
  Edit24Regular,
  FolderArrowRight24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  Pin24Filled,
  Pin24Regular,
  Star24Filled,
  Star24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { isSectionLocked } from '../security';
import { useStore } from '../store';
import type { Block, Notebook, Page, Section } from '../types';
import { MobileBottomSheet } from './MobileBottomSheet';
import { OBJECT_LABELS, type MobileObjectKind } from './mobileAppHelpers';

export interface MobileBlockActionSheetProps {
  menuBlock: Block | undefined;
  currentPageLocked: boolean;
  demoMode: boolean;
  onClose: () => void;
  onContinueWriting: (blockId: string) => void;
  onOpenInkMode: (blockId: string) => void;
  onDeleteBlock: (blockId: string) => void;
}

export function MobileBlockActionSheet({
  menuBlock,
  currentPageLocked,
  demoMode,
  onClose,
  onContinueWriting,
  onOpenInkMode,
  onDeleteBlock,
}: MobileBlockActionSheetProps) {
  return (
    <MobileBottomSheet
      open={Boolean(menuBlock && !currentPageLocked && !demoMode)}
      onClose={onClose}
      ariaLabel="所选内容操作"
      title={menuBlock && menuBlock.type in OBJECT_LABELS ? OBJECT_LABELS[menuBlock.type as MobileObjectKind] : undefined}
    >
      {menuBlock && (
        <>
          {menuBlock.image && (
            <>
              <button
                type="button"
                className="mobile-sheet-item"
                onClick={() => {
                  onClose();
                  if (menuBlock.image) useStore.getState().openLightbox(menuBlock.image.assetId);
                }}
              >
                <FluentIcon icon={ArrowMaximize24Regular} size={18} /> 查看大图
              </button>
              <button type="button" className="mobile-sheet-item" onClick={() => onContinueWriting(menuBlock.id)}>
                <FluentIcon icon={Edit24Regular} size={18} /> 在下方继续输入
              </button>
            </>
          )}
          {menuBlock.type === 'ink' && (
            <button type="button" className="mobile-sheet-item" onClick={() => onOpenInkMode(menuBlock.id)}>
              <FluentIcon icon={Edit24Regular} size={18} /> 编辑手写
            </button>
          )}
          <button type="button" className="mobile-sheet-item is-danger" onClick={() => onDeleteBlock(menuBlock.id)}>
            <FluentIcon icon={Delete24Regular} size={18} /> 删除{OBJECT_LABELS[menuBlock.type as MobileObjectKind] ?? '所选内容'}
          </button>
        </>
      )}
    </MobileBottomSheet>
  );
}

export interface MobileEditorMoreSheetProps {
  open: boolean;
  currentPage: Page | null | undefined;
  currentPageSection: Section | null | undefined;
  currentPageLocked: boolean;
  demoMode: boolean;
  favoritePageIds: string[];
  unlockedIds: string[];
  hasAnyLock: boolean;
  onClose: () => void;
  onToggleFavorite: (pageId: string) => void;
  onTogglePagePin: (pageId: string) => void;
  onOpenInlineHistory: (pageId: string) => void;
  onStartMovePage: (pageId: string) => void;
  onExportMarkdown: () => void;
  onLockTarget: (id: string) => void;
  onOpenLockPrompt: (target: { kind: 'page' | 'section'; id: string; mode: 'set' | 'clear' }) => void;
  onLockAllProtected: () => void;
  onDeleteCurrentPage: () => void;
}

export function MobileEditorMoreSheet({
  open,
  currentPage,
  currentPageSection,
  currentPageLocked,
  demoMode,
  favoritePageIds,
  unlockedIds,
  hasAnyLock,
  onClose,
  onToggleFavorite,
  onTogglePagePin,
  onOpenInlineHistory,
  onStartMovePage,
  onExportMarkdown,
  onLockTarget,
  onOpenLockPrompt,
  onLockAllProtected,
  onDeleteCurrentPage,
}: MobileEditorMoreSheetProps) {
  return (
    <MobileBottomSheet open={Boolean(open && currentPage)} onClose={onClose} ariaLabel="页面更多操作">
      {currentPage && (
        <>
          <button
            type="button"
            className="mobile-sheet-item"
            onClick={() => {
              onToggleFavorite(currentPage.id);
              onClose();
            }}
          >
            <FluentIcon icon={Star24Regular} filledIcon={Star24Filled} active={favoritePageIds.includes(currentPage.id)} size={18} />
            {favoritePageIds.includes(currentPage.id) ? '取消收藏' : '收藏此页面'}
          </button>
          <button
            type="button"
            className="mobile-sheet-item"
            disabled={demoMode}
            onClick={() => {
              onTogglePagePin(currentPage.id);
              onClose();
            }}
          >
            <FluentIcon icon={Pin24Regular} filledIcon={Pin24Filled} active={Boolean(currentPage.pinned)} size={18} />
            {currentPage.pinned ? '取消置顶' : '置顶此页面'}
          </button>
          <button
            type="button"
            className="mobile-sheet-item"
            disabled={currentPageLocked || demoMode}
            title={currentPageLocked ? '解锁后可查看版本历史' : undefined}
            onClick={() => {
              if (currentPageLocked || demoMode) return;
              onClose();
              onOpenInlineHistory(currentPage.id);
            }}
          >
            <FluentIcon icon={Clock24Regular} size={18} /> 版本历史
          </button>
          <button
            type="button"
            className="mobile-sheet-item"
            disabled={currentPageLocked}
            onClick={() => {
              if (currentPageLocked) return;
              onClose();
              onStartMovePage(currentPage.id);
            }}
          >
            <FluentIcon icon={FolderArrowRight24Regular} size={18} /> 移动到其他分区
          </button>
          <button
            type="button"
            className="mobile-sheet-item"
            disabled={currentPageLocked}
            onClick={onExportMarkdown}
          >
            <FluentIcon icon={ArrowDownload24Regular} size={18} /> 导出本页为 Markdown
          </button>
          {!currentPageLocked && !demoMode && (
            <>
              {currentPage.lockHash ? (
                <>
                  {unlockedIds.includes(currentPage.id) && (
                    <button
                      type="button"
                      className="mobile-sheet-item"
                      onClick={() => {
                        onClose();
                        onLockTarget(currentPage.id);
                      }}
                    >
                      <FluentIcon icon={LockClosed24Regular} size={18} /> 立即锁定页面
                    </button>
                  )}
                  <button
                    type="button"
                    className="mobile-sheet-item"
                    onClick={() => {
                      onClose();
                      onOpenLockPrompt({ kind: 'page', id: currentPage.id, mode: 'clear' });
                    }}
                  >
                    <FluentIcon icon={LockOpen24Regular} size={18} /> 移除页面密码锁
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="mobile-sheet-item"
                  onClick={() => {
                    onClose();
                    onOpenLockPrompt({ kind: 'page', id: currentPage.id, mode: 'set' });
                  }}
                >
                  <FluentIcon icon={LockClosed24Regular} size={18} /> 设置页面密码锁
                </button>
              )}
              {currentPageSection && (
                currentPageSection.lockHash ? (
                  <button
                    type="button"
                    className="mobile-sheet-item"
                    onClick={() => {
                      onClose();
                      onOpenLockPrompt({ kind: 'section', id: currentPageSection.id, mode: 'clear' });
                    }}
                  >
                    <FluentIcon icon={LockOpen24Regular} size={18} /> 移除分区密码锁
                  </button>
                ) : (
                  <button
                    type="button"
                    className="mobile-sheet-item"
                    onClick={() => {
                      onClose();
                      onOpenLockPrompt({ kind: 'section', id: currentPageSection.id, mode: 'set' });
                    }}
                  >
                    <FluentIcon icon={LockClosed24Regular} size={18} /> 设置当前分区密码锁
                  </button>
                )
              )}
            </>
          )}
          {hasAnyLock && unlockedIds.length > 0 && (
            <button
              type="button"
              className="mobile-sheet-item"
              onClick={() => {
                onClose();
                onLockAllProtected();
              }}
            >
              <FluentIcon icon={LockClosed24Regular} size={18} /> 全部锁定受保护内容
            </button>
          )}
          <button
            type="button"
            className="mobile-sheet-item is-danger"
            disabled={currentPageLocked || demoMode}
            onClick={onDeleteCurrentPage}
          >
            <FluentIcon icon={Delete24Regular} size={18} /> 删除当前页面
          </button>
        </>
      )}
    </MobileBottomSheet>
  );
}

export interface MobileMoveSectionSheetProps {
  moveTargetIds: string[] | null;
  notebooks: Notebook[];
  sections: Section[];
  pages: Page[];
  unlockedIds: string[];
  demoMode: boolean;
  onClose: () => void;
  onSelectDestination: (notebook: Notebook, section: Section) => void;
}

export function MobileMoveSectionSheet({
  moveTargetIds,
  notebooks,
  sections,
  pages,
  unlockedIds,
  demoMode,
  onClose,
  onSelectDestination,
}: MobileMoveSectionSheetProps) {
  return (
    <MobileBottomSheet
      open={Boolean(moveTargetIds && moveTargetIds.length > 0)}
      onClose={onClose}
      ariaLabel="选择所属分区"
      title={moveTargetIds && moveTargetIds.length > 1 ? `移动 ${moveTargetIds.length} 篇笔记到分区` : '移动页面到分区'}
    >
      {moveTargetIds && moveTargetIds.length > 0 && (
        <div className="mobile-sheet-scroll">
          {notebooks.map((notebook) => {
            const destinations = sections
              .filter((section) => section.notebookId === notebook.id)
              .sort((a, b) => a.order - b.order);
            return destinations.length > 0 && (
              <section key={notebook.id} className="mobile-move-group" aria-label={notebook.name}>
                <h3>{notebook.name}</h3>
                {destinations.map((sec) => {
                  const targetPages = pages.filter((p) => moveTargetIds.includes(p.id));
                  const isCurrent = targetPages.length > 0 && targetPages.every((p) => p.sectionId === sec.id);
                  const isLocked = isSectionLocked(sec, unlockedIds);
                  return (
                    <button
                      type="button"
                      key={sec.id}
                      className={`mobile-sheet-item${isCurrent ? ' is-selected' : ''}`}
                      disabled={isCurrent || isLocked || demoMode}
                      onClick={() => onSelectDestination(notebook, sec)}
                    >
                      <span className="mobile-drawer-swatch" style={{ background: sec.color }} />
                      <span>{sec.name}</span>
                      {isCurrent && <small>当前分区</small>}
                      {isLocked && <small><FluentIcon icon={LockClosed24Regular} size={13} /> 已锁定</small>}
                    </button>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
    </MobileBottomSheet>
  );
}

export interface MobileBatchLockSheetProps {
  open: boolean;
  count: number;
  password: string;
  confirm: string;
  hint: string;
  error: string;
  submitting: boolean;
  onClose: () => void;
  onChangePassword: (v: string) => void;
  onChangeConfirm: (v: string) => void;
  onChangeHint: (v: string) => void;
  onSubmit: (event: React.FormEvent) => void;
}

export function MobileBatchLockSheet({
  open,
  count,
  password,
  confirm,
  hint,
  error,
  submitting,
  onClose,
  onChangePassword,
  onChangeConfirm,
  onChangeHint,
  onSubmit,
}: MobileBatchLockSheetProps) {
  return (
    <MobileBottomSheet
      open={open}
      onClose={onClose}
      ariaLabel="批量设置密码锁"
      title={`为 ${count} 篇笔记设置密码锁`}
    >
      <form className="mobile-batch-lock-form" onSubmit={onSubmit}>
        <p className="mobile-batch-lock-note">
          已有密码锁的笔记将自动跳过，其余笔记将启用 AES-256-GCM 端到端加密。
        </p>
        <input
          type="password"
          className="mobile-batch-lock-input"
          placeholder="设置密码（至少 2 位）"
          value={password}
          onChange={(e) => onChangePassword(e.target.value)}
        />
        <input
          type="password"
          className="mobile-batch-lock-input"
          placeholder="再次确认密码"
          value={confirm}
          onChange={(e) => onChangeConfirm(e.target.value)}
        />
        <input
          type="text"
          className="mobile-batch-lock-input"
          placeholder="密码提示（可选）"
          value={hint}
          onChange={(e) => onChangeHint(e.target.value)}
        />
        {error && <div className="mobile-batch-lock-error" role="alert">{error}</div>}
        <button type="submit" className="mobile-batch-lock-submit" disabled={submitting}>
          {submitting ? '正在加密加锁…' : '确认启用加密密码锁'}
        </button>
      </form>
    </MobileBottomSheet>
  );
}
