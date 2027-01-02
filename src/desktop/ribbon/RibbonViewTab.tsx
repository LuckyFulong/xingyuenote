import { useRef } from 'react';
import {
  BookOpen20Regular,
  ChevronDown12Regular,
  DocumentText20Regular,
  Grid20Regular,
  GridDots20Regular,
  LockClosed20Regular,
  Square20Regular,
  TextAlignJustify20Regular,
  TextBulletListTree20Regular,
  TextNumberListLtr20Regular,
  ZoomIn20Regular,
  PanelRight20Regular,
  ZoomOut20Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { Popover } from '../../shared/ui/Popover';
import { useStore } from '../../store';
import { toggleNavigationLayout, useUiPreferences } from '../../features/settings/uiPreferences';
import type { PaperStyle } from '../../types';
import type { RibbonPanel } from './ribbonConstants';
import { Group, IconButton } from './RibbonPrimitives';

const PAPER_OPTIONS = [
  ['plain', '空白', Square20Regular],
  ['ruled', '横线', TextAlignJustify20Regular],
  ['grid', '网格', Grid20Regular],
  ['dots', '点阵', GridDots20Regular],
] as const;

interface RibbonViewTabProps {
  panel: RibbonPanel;
  setPanel: (panel: RibbonPanel) => void;
  railOpen: boolean;
  toggleRail: () => void;
  pagePanelOpen: boolean;
  togglePagePanel: () => void;
  paper: PaperStyle;
  setPaper: (paper: PaperStyle) => void;
  outlineNumbering: boolean;
  setOutlineNumbering: (enabled: boolean) => void;
  outlineOpen: boolean;
  toggleOutline: () => void;
  hasAnyLock: boolean;
  unlockedCount: number;
  lockAllProtected: () => void;
  zoom: number;
  setZoom: (zoom: number) => void;
  docked?: boolean;
  onToggleDock?: () => void;
}

export function RibbonViewTab({
  panel,
  setPanel,
  railOpen,
  toggleRail,
  pagePanelOpen,
  togglePagePanel,
  paper,
  setPaper,
  outlineNumbering,
  setOutlineNumbering,
  outlineOpen,
  toggleOutline,
  hasAnyLock,
  unlockedCount,
  lockAllProtected,
  zoom,
  setZoom,
  docked,
  onToggleDock,
}: RibbonViewTabProps) {
  const anchorPaper = useRef<HTMLButtonElement>(null);
  const uiPrefs = useUiPreferences();
  const isSidebarLayout = uiPrefs.navigationLayout === 'sidebar';
  const readMode = useStore((s) => s.readMode);
  const toggleReadMode = useStore((s) => s.toggleReadMode);
  const splitPageId = useStore((s) => s.splitPageId);
  const openSplitPage = useStore((s) => s.openSplitPage);
  const closeSplitPage = useStore((s) => s.closeSplitPage);
  const recentPageIds = useStore((s) => s.recentPageIds);
  const currentPageId = useStore((s) => s.currentPageId);
  const pages = useStore((s) => s.pages);
  const activePaper = PAPER_OPTIONS.find(([id]) => id === paper) ?? PAPER_OPTIONS[0];
  const ActivePaperIcon = activePaper[2];

  const handleToggleSplit = () => {
    if (splitPageId) {
      closeSplitPage();
      return;
    }
    const candidate = recentPageIds.find((id) => id !== currentPageId && pages.some((p) => p.id === id))
      ?? pages.find((p) => p.id !== currentPageId)?.id
      ?? currentPageId;
    if (candidate) openSplitPage(candidate);
  };

  return (
    <>
      <Group label="面板">
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${isSidebarLayout ? 'is-on' : ''}`}
          title={isSidebarLayout ? '当前为侧边三栏，点击切换为顶部两栏' : '切换为侧边三栏布局（笔记本树 + 页面栏 + 正文）'}
          aria-pressed={isSidebarLayout}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const next = toggleNavigationLayout();
            if (next === 'sidebar' && !railOpen) toggleRail();
          }}
        >
          <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="2" y="3" width="14" height="12" rx="2" />
            <line x1="6.2" y1="3" x2="6.2" y2="15" />
            <line x1="10.4" y1="3" x2="10.4" y2="15" />
          </svg>
          <span>三栏布局</span>
        </button>
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${railOpen ? 'is-on' : ''}`}
          title="切换笔记本栏"
          aria-pressed={railOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleRail}
        >
          <FluentIcon icon={BookOpen20Regular} size={18} />
          <span>笔记本栏</span>
        </button>
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${pagePanelOpen ? 'is-on' : ''}`}
          title="切换页面栏"
          aria-pressed={pagePanelOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={togglePagePanel}
        >
          <FluentIcon icon={DocumentText20Regular} size={18} />
          <span>页面栏</span>
        </button>
      </Group>
      <Group label="纸张">
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorPaper}
            type="button"
            className={`ribbon-toggle ribbon-tile--keep-label ${paper !== 'plain' || panel === 'paper' ? 'is-on' : ''}`}
            title={`纸张样式：${activePaper[1]}`}
            aria-label="纸张样式"
            aria-haspopup="menu"
            aria-expanded={panel === 'paper'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'paper' ? null : 'paper')}
          >
            <FluentIcon icon={ActivePaperIcon} size={18} />
            <span>纸张</span>
            <FluentIcon icon={ChevronDown12Regular} size={11} />
          </button>
          {panel === 'paper' && (
            <Popover anchorRef={anchorPaper} onClose={() => setPanel(null)} width={148} ariaLabel="纸张样式">
              <div className="ribbon-compact-menu" role="menu">
                {PAPER_OPTIONS.map(([id, label, PaperIcon]) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={paper === id}
                    className={`popover-item ribbon-menu-item ${paper === id ? 'is-selected' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setPaper(id);
                      setPanel(null);
                    }}
                  >
                    <FluentIcon icon={PaperIcon} size={18} />
                    <span>{label}纸张</span>
                  </button>
                ))}
              </div>
            </Popover>
          )}
        </div>
      </Group>
      <Group label="大纲">
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${outlineNumbering ? 'is-on' : ''}`}
          title="标题自动编号"
          aria-pressed={outlineNumbering}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOutlineNumbering(!outlineNumbering)}
        >
          <FluentIcon icon={TextNumberListLtr20Regular} size={18} />
          <span>自动编号</span>
        </button>
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${outlineOpen ? 'is-on' : ''}`}
          title="打开/关闭页内目录"
          aria-pressed={outlineOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleOutline()}
        >
          <FluentIcon icon={TextBulletListTree20Regular} size={18} />
          <span>页内目录</span>
        </button>
      </Group>
      <Group label="专注与对照">
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${readMode ? 'is-on' : ''}`}
          title="只读阅读模式，防误拖动与误编辑 (Ctrl+Shift+R)"
          aria-pressed={readMode}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleReadMode()}
        >
          <FluentIcon icon={BookOpen20Regular} size={18} />
          <span>阅读模式</span>
        </button>
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${splitPageId ? 'is-on' : ''}`}
          title="在右侧打开对照页面进行双页分屏阅读"
          aria-pressed={Boolean(splitPageId)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleToggleSplit}
        >
          <FluentIcon icon={PanelRight20Regular} size={18} />
          <span>双页对照</span>
        </button>
        <button
          className={`ribbon-toggle ribbon-tile--keep-label ${docked ? 'is-on' : ''}`}
          title={docked ? '退出靠边停靠模式' : '靠边停靠模式（OneNote 停靠）'}
          aria-pressed={Boolean(docked)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (onToggleDock) onToggleDock();
            else window.dispatchEvent(new CustomEvent('xingyuenote:toggle-dock'));
          }}
        >
          <FluentIcon icon={PanelRight20Regular} size={18} />
          <span>{docked ? '退出停靠' : '靠边停靠'}</span>
        </button>
      </Group>
      {hasAnyLock && (
        <Group label="安全">
          <button
            className="ribbon-toggle ribbon-tile--auto-icon"
            disabled={unlockedCount === 0}
            title={unlockedCount > 0 ? '立即锁定全部已解锁的受保护分节和页面' : '当前受保护内容均已处于锁定状态'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={lockAllProtected}
          >
            <FluentIcon icon={LockClosed20Regular} size={18} />
            <span>全部锁定</span>
          </button>
        </Group>
      )}
      <Group label="缩放">
        <IconButton compact title="缩小 (Ctrl+滚轮向下)" onClick={() => setZoom(zoom - 0.1)}>
          <FluentIcon icon={ZoomOut20Regular} size={20} />
        </IconButton>
        <button
          type="button"
          className="zoom-value zoom-reset-btn"
          title="点击重置为 100%（也可按住 Ctrl + 滚轮缩放）"
          aria-label={`当前缩放 ${Math.round(zoom * 100)}%，点击重置为 100%`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <IconButton compact title="放大 (Ctrl+滚轮向上)" onClick={() => setZoom(zoom + 0.1)}>
          <FluentIcon icon={ZoomIn20Regular} size={20} />
        </IconButton>
      </Group>
    </>
  );
}
