import {
  ArrowDownload24Regular,
  DocumentText24Regular,
  Globe24Regular,
  Print24Regular,
  Settings24Regular,
} from '@fluentui/react-icons';
import { ContextSubmenu } from '../../shared/ui/ContextMenu';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { runScopedExport, type ExportFormat, type ExportLayout, type ExportScope } from '../../exportBundle';
import { useStore } from '../../store';

export function openSettingsToTab(tab: 'appearance' | 'storage' | 'export' | 'sync' | 'ai' | 'desktop' | 'shortcuts') {
  useStore.getState().toggleSettings(true);
  window.dispatchEvent(new CustomEvent('xingyuenote:open-settings-tab', { detail: { tab } }));
}

export interface ExportContextSubmenuProps {
  scope: ExportScope;
  pageId?: string;
  pageIds?: string[];
  sectionId?: string;
  notebookId?: string;
  label?: string;
  onClose: () => void;
}

export function ExportContextSubmenu({
  scope,
  pageId,
  pageIds,
  sectionId,
  notebookId,
  label,
  onClose,
}: ExportContextSubmenuProps) {
  const isSinglePage = scope === 'page' || (scope === 'pages' && (pageIds?.length ?? 0) <= 1);
  const resolvedLabel = label ?? (
    scope === 'pages' && (pageIds?.length ?? 0) > 1
      ? `导出已选 ${pageIds!.length} 页`
      : scope === 'section'
        ? '导出分节'
        : scope === 'notebook'
          ? '导出笔记本'
          : '导出'
  );

  const trigger = (format: ExportFormat, layout: ExportLayout = 'tree') => {
    onClose();
    void runScopedExport({
      scope: isSinglePage && scope === 'pages' ? 'page' : scope,
      format,
      pageId: pageId ?? pageIds?.[0],
      pageIds,
      sectionId,
      notebookId,
      options: { layout, numberPrefix: true, includeFrontmatter: true },
    }).catch((error) => {
      useStore.getState().notify(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    });
  };

  return (
    <ContextSubmenu label={resolvedLabel} icon={<FluentIcon icon={ArrowDownload24Regular} size={14} />}>
      {isSinglePage ? (
        <>
          <button type="button" className="menu-item" onClick={() => trigger('markdown', 'tree')}>
            <FluentIcon icon={DocumentText24Regular} size={14} /> Markdown (.md)
          </button>
          <button type="button" className="menu-item" onClick={() => trigger('word', 'tree')}>
            <FluentIcon icon={DocumentText24Regular} size={14} /> Word (.docx)
          </button>
          <button type="button" className="menu-item" onClick={() => trigger('html', 'tree')}>
            <FluentIcon icon={Globe24Regular} size={14} /> HTML（保留自由排版）
          </button>
          <div className="menu-divider" role="separator" />
          <button type="button" className="menu-item" onClick={() => trigger('pdf', 'tree')}>
            <FluentIcon icon={Print24Regular} size={14} /> 打印 / 另存 PDF
          </button>
        </>
      ) : (
        <>
          <button type="button" className="menu-item" onClick={() => trigger('markdown', 'tree')}>
            <FluentIcon icon={DocumentText24Regular} size={14} /> Markdown（独立文件 ZIP）
          </button>
          <button type="button" className="menu-item" onClick={() => trigger('word', 'tree')}>
            <FluentIcon icon={DocumentText24Regular} size={14} /> Word（独立文件 ZIP）
          </button>
          <button type="button" className="menu-item" onClick={() => trigger('html', 'tree')}>
            <FluentIcon icon={Globe24Regular} size={14} /> HTML（带目录索引 ZIP）
          </button>
          <div className="menu-divider" role="separator" />
          <button type="button" className="menu-item" onClick={() => trigger('word', 'merged')}>
            <FluentIcon icon={DocumentText24Regular} size={14} /> 合并为单个 Word
          </button>
          <button type="button" className="menu-item" onClick={() => trigger('html', 'merged')}>
            <FluentIcon icon={Globe24Regular} size={14} /> 合并为单个 HTML
          </button>
          <div className="menu-divider" role="separator" />
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onClose();
              openSettingsToTab('export');
            }}
          >
            <FluentIcon icon={Settings24Regular} size={14} /> 更多导出选项…
          </button>
        </>
      )}
    </ContextSubmenu>
  );
}
