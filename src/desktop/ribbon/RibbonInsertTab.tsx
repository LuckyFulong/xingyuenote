import { useRef, useState, type RefObject } from 'react';
import {
  Add20Regular,
  ArrowDownload20Regular,
  Attach20Regular,
  CalendarLtr24Regular,
  ChevronCircleDown20Regular,
  ChevronDown12Regular,
  Clock20Regular,
  Code20Regular,
  Dismiss16Regular,
  DocumentAdd20Regular,
  DocumentArrowUp16Regular,
  DocumentText16Regular,
  DocumentText24Regular,
  FolderOpen16Regular,
  Image20Regular,
  Lightbulb20Regular,
  LineHorizontal120Regular,
  MathFormula20Regular,
  Mic20Regular,
  Settings16Regular,
  Table16Regular,
  Table20Regular,
  TextQuote20Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { Popover } from '../../shared/ui/Popover';
import { MigrationCenterModal, type MigrationTab } from '../../shared/ui/MigrationCenterModal';
import { PasteMarkdownModal } from '../../shared/ui/PasteMarkdownModal';
import { CollapseSpaceIcon, InsertSpaceIcon, PageLinkIcon } from '../../shared/ui/ToolbarIcons';
import { CalloutIcon } from '../../features/blocks/CalloutIcon';
import {
  buildInlineTableHtmlFromMatrix,
  CALLOUT_VARIANTS,
  insertCalloutBox,
  insertCodeBlock,
  insertHorizontalRule,
  insertToggleBox,
  toggleBlockquote,
} from '../../editor';
import { insertTimestampAtCaret } from '../../inputRules';
import {
  createPageFromTemplate,
  deleteCustomTemplate,
  getAllPageTemplates,
  insertTemplateIntoPage,
} from '../../pageTemplates';
import { buildMonthlyCalendarHtml, buildSectionTocHtml } from '../../calendarAndToc';
import { importDocumentFileToPage } from '../../markdownImport';
import { importSingleDocumentFile } from '../../documentImport';
import { decodeCsvFile, parseCsvMatrix } from '../../tableCsv';
import { canvasPointer } from '../../linkInsertion';
import { audioRecorder } from '../../features/audio/audioRecorder';
import { useStore } from '../../store';
import { pickFile } from '../../utils';
import type { CmdState, RibbonPanel } from './ribbonConstants';
import { Group } from './RibbonPrimitives';

interface RibbonInsertTabProps {
  cmd: CmdState;
  panel: RibbonPanel;
  setPanel: (panel: RibbonPanel) => void;
  anchorTable: RefObject<HTMLButtonElement>;
  anchorCallout: RefObject<HTMLButtonElement>;
  anchorTemplates: RefObject<HTMLButtonElement>;
  tablePick: { rows: number; cols: number };
  setTablePick: (pick: { rows: number; cols: number }) => void;
  currentPageId: string | null;
  demoMode: boolean;
  insertTable: () => void;
  insertTableAt: (rows: number, cols: number) => void;
  insertImage: () => void;
  insertAttachment: () => void;
  runInTextEditorOrCreate: (fn: () => void) => void;
  rememberCanvasAnchor: () => void;
  setCurrentStyleTag: (tag: string) => void;
  createPage: () => string;
  startInternalLink: () => void;
  insertSpaceMode: boolean;
  spaceAdjustMode: 'insert' | 'collapse';
  setInsertSpaceMode: (on: boolean, mode?: 'insert' | 'collapse') => void;
}

export function RibbonInsertTab({
  cmd,
  panel,
  setPanel,
  anchorTable,
  anchorCallout,
  anchorTemplates,
  tablePick,
  setTablePick,
  currentPageId,
  demoMode,
  insertTable,
  insertTableAt,
  insertImage,
  insertAttachment,
  runInTextEditorOrCreate,
  rememberCanvasAnchor,
  setCurrentStyleTag,
  createPage,
  startInternalLink,
  insertSpaceMode,
  spaceAdjustMode,
  setInsertSpaceMode,
}: RibbonInsertTabProps) {
  const [, setTemplateVersion] = useState(0);
  const anchorImport = useRef<HTMLButtonElement>(null);
  const anchorCalendar = useRef<HTMLButtonElement>(null);
  const anchorSpace = useRef<HTMLButtonElement>(null);
  const nowDate = new Date();
  const [calYear, setCalYear] = useState(nowDate.getFullYear());
  const [calMonth, setCalMonth] = useState(nowDate.getMonth() + 1);
  const [calMondayFirst, setCalMondayFirst] = useState(true);
  const [pasteMdOpen, setPasteMdOpen] = useState(false);
  const [migrationTab, setMigrationTab] = useState<MigrationTab | null>(null);

  const insertMonthlyCalendar = (year: number, month: number, mondayFirst: boolean) => {
    const state = useStore.getState();
    if (!state.currentPageId) {
      state.notify('请先选择一个页面');
      return;
    }
    const pageBlocks = state.blocks.filter((b) => b.pageId === state.currentPageId);
    const y = pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 180)), 60) + 24;
    const html = buildMonthlyCalendarHtml({ year, month, weekStartsOnMonday: mondayFirst });
    state.addTextBlock(state.currentPageId, 56, y, html, { width: 780, focus: false });
    state.notify(`已插入 ${year} 年 ${month} 月月历`);
    setPanel(null);
  };

  const insertSectionToc = () => {
    const state = useStore.getState();
    const page = state.pages.find((p) => p.id === state.currentPageId);
    if (!page) {
      state.notify('请先选择一个页面');
      return;
    }
    const section = state.sections.find((s) => s.id === page.sectionId);
    const sectionPages = state.pages.filter((p) => p.sectionId === page.sectionId);
    const pageBlocks = state.blocks.filter((b) => b.pageId === page.id);
    const y = pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 160)), 60) + 24;
    const html = buildSectionTocHtml(section?.name ?? '当前分区', sectionPages, { excludePageId: page.id });
    state.addTextBlock(page.id, 56, y, html, { width: 440, focus: false });
    state.notify(`已插入「${section?.name ?? '当前分区'}」目录`);
  };

  const importCsvToCurrentPage = async () => {
    const file = await pickFile('.csv,.tsv,text/csv,text/tab-separated-values');
    if (!file) return;
    const state = useStore.getState();
    if (!state.currentPageId) {
      state.notify('请先选择一个页面');
      return;
    }
    try {
      const text = await decodeCsvFile(file);
      const matrix = parseCsvMatrix(text);
      if (matrix.length === 0) {
        state.notify('CSV 文件为空，未导入表格');
        return;
      }
      if (matrix.length > 200 || (matrix[0]?.length ?? 0) > 40) {
        state.notify('表格过大（超过 200 行或 40 列），请精简后再导入');
        return;
      }
      const pageBlocks = state.blocks.filter((b) => b.pageId === state.currentPageId);
      const y = pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 180)), 80) + 24;
      const colCount = Math.max(1, ...matrix.map((r) => r.length));
      const tableWidth = Math.min(840, Math.max(360, colCount * 128));
      const tableHtml = buildInlineTableHtmlFromMatrix(matrix, { header: true, width: tableWidth });
      const id = state.addTextBlock(state.currentPageId, 60, y, tableHtml, { width: tableWidth + 36, focus: false });
      if (id) {
        state.notify(`已从「${file.name}」导入 ${matrix.length}×${colCount} 内嵌表格`);
      }
    } catch (err) {
      state.notify(`CSV 导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const openExportSettings = () => {
    try { sessionStorage.setItem('mynote.settings.pendingTab', 'export'); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('xingyuenote:open-settings-tab', { detail: 'export' }));
    useStore.getState().toggleSettings(true);
  };

  const insertTemplateHere = (template: ReturnType<typeof getAllPageTemplates>[number]) => {
    if (!template.html && !template.table && !template.blocks?.length && !template.overlayStrokes?.length) {
      useStore.getState().notify('空白模板不需要插入内容');
      return;
    }
    if (!currentPageId) {
      useStore.getState().notify('请先选择一个页面');
      return;
    }
    const pageBlocks = useStore.getState().blocks.filter((block) => block.pageId === currentPageId);
    const bottom = pageBlocks.reduce(
      (max, block) => Math.max(max, block.y + (block.height ?? 220)),
      80,
    );
    insertTemplateIntoPage(template, currentPageId, bottom + 24, { ...useStore.getState(), addTableBlock: undefined });
    setPanel(null);
  };

  return (
    <>
      <Group label="内容">
        <button
          ref={anchorTable}
          className="ribbon-tile ribbon-tile--auto-icon"
          title="插入表格"
          aria-haspopup="dialog"
          aria-expanded={panel === 'tableSize'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={insertTable}
        >
          <FluentIcon icon={Table20Regular} size={20} />
          <span>表格</span>
        </button>
        {panel === 'tableSize' && (
          <Popover anchorRef={anchorTable} onClose={() => setPanel(null)} width={196} ariaLabel="插入表格大小">
            <div className="ribbon-table-size-popover" role="group" aria-label="插入表格大小">
              <div className="table-size-grid" onMouseLeave={() => setTablePick({ rows: 0, cols: 0 })}>
                {Array.from({ length: 8 }, (_, row) => Array.from({ length: 8 }, (_, col) => {
                  const selected = row < tablePick.rows && col < tablePick.cols;
                  return (
                    <button
                      key={`${row}:${col}`}
                      type="button"
                      className={`table-size-cell ${selected ? 'is-picked' : ''}`}
                      aria-label={`插入 ${row + 1} 行 ${col + 1} 列表格`}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setTablePick({ rows: row + 1, cols: col + 1 })}
                      onFocus={() => setTablePick({ rows: row + 1, cols: col + 1 })}
                      onClick={() => {
                        insertTableAt(row + 1, col + 1);
                        setPanel(null);
                      }}
                    />
                  );
                }))}
              </div>
              <div className="table-size-label">
                {tablePick.rows > 0 ? `${tablePick.rows} 行 × ${tablePick.cols} 列` : '选择行列'}

              </div>
              {!demoMode && (
                <>
                  <div className="menu-sep" />
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      setPanel(null);
                      void importCsvToCurrentPage();
                    }}
                  >
                    <FluentIcon icon={DocumentArrowUp16Regular} size={16} /> 导入 CSV / TSV
                  </button>
                </>
              )}
              <div hidden>

              </div>
            </div>
          </Popover>
        )}
        <button className="ribbon-tile ribbon-tile--auto-icon" title="插入图片" onMouseDown={(e) => e.preventDefault()} onClick={insertImage}>
          <FluentIcon icon={Image20Regular} size={20} />
          <span>图片</span>
        </button>
        <button className="ribbon-tile ribbon-tile--auto-icon" title="插入文件附件 (PDF/文档/压缩包等)" onMouseDown={(e) => e.preventDefault()} onClick={insertAttachment}>
          <FluentIcon icon={Attach20Regular} size={20} />
          <span>附件</span>
        </button>
        <button
          className="ribbon-tile ribbon-tile--auto-icon"
          title="录制语音笔记并插入播放卡片"
          onMouseDown={(e) => e.preventDefault()}
          onClick={async () => {
            const state = useStore.getState();
            if (demoMode) {
              state.notify('演示模式下无法录制语音笔记');
              return;
            }
            if (state.readMode) {
              state.notify('只读模式下无法插入录音');
              return;
            }
            if (!currentPageId) {
              state.notify('请先选择一个页面');
              return;
            }
            try {
              await audioRecorder.start(currentPageId, { x: canvasPointer.x, y: canvasPointer.y });
            } catch (err) {
              state.notify(`无法开始录音：${err instanceof Error ? err.message : String(err)}`);
            }
          }}
        >
          <FluentIcon icon={Mic20Regular} size={20} />
          <span>录音</span>
        </button>
        <button className="ribbon-tile ribbon-tile--auto-icon" title="插入公式 (Alt+=)" onMouseDown={(e) => e.preventDefault()} onClick={() => {
          runInTextEditorOrCreate(() => window.dispatchEvent(new CustomEvent('mynote:equation')));
        }}>
          <FluentIcon icon={MathFormula20Regular} size={20} />
          <span>公式</span>
        </button>
        <button className="ribbon-tile ribbon-tile--auto-icon" title="插入当前日期与时间 (Alt+Shift+F)" onMouseDown={(e) => e.preventDefault()} onClick={() => {
          runInTextEditorOrCreate(() => { insertTimestampAtCaret('datetime'); });
        }}>
          <FluentIcon icon={Clock20Regular} size={20} />
          <span>日期时间</span>
        </button>
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorCalendar}
            type="button"
            className={`ribbon-tile ribbon-tile--auto-icon ${panel === 'calendar' ? 'is-active' : ''}`}
            title="插入指定年月的月历表格（可直接在格子内写待办）"
            aria-haspopup="dialog"
            aria-expanded={panel === 'calendar'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'calendar' ? null : 'calendar')}
          >
            <FluentIcon icon={CalendarLtr24Regular} size={20} />
            <span>月历</span>
          </button>
          {panel === 'calendar' && (
            <Popover anchorRef={anchorCalendar} onClose={() => setPanel(null)} width={248} ariaLabel="插入月历">
              <div className="calendar-insert-popover">
                <div className="calendar-insert-year-row">
                  <button type="button" className="icon-btn xs" onClick={() => setCalYear((y) => Math.max(1970, y - 1))} aria-label="上一年">‹</button>
                  <span className="calendar-insert-year">{calYear} 年</span>
                  <button type="button" className="icon-btn xs" onClick={() => setCalYear((y) => Math.min(2100, y + 1))} aria-label="下一年">›</button>
                </div>
                <div className="calendar-insert-months">
                  {Array.from({ length: 12 }, (_, idx) => {
                    const m = idx + 1;
                    return (
                      <button
                        key={m}
                        type="button"
                        className={`calendar-insert-month-btn ${calMonth === m ? 'is-active' : ''}`}
                        onClick={() => setCalMonth(m)}
                      >
                        {m}月
                      </button>
                    );
                  })}
                </div>
                <label className="calendar-insert-opt">
                  <input
                    type="checkbox"
                    checked={calMondayFirst}
                    onChange={(e) => setCalMondayFirst(e.target.checked)}
                  />
                  <span>周一作为每周第一天</span>
                </label>
                <div className="calendar-insert-actions">
                  <button
                    type="button"
                    className="btn compact"
                    onClick={() => {
                      const t = new Date();
                      insertMonthlyCalendar(t.getFullYear(), t.getMonth() + 1, calMondayFirst);
                    }}
                  >
                    插入本月
                  </button>
                  <button
                    type="button"
                    className="btn primary compact"
                    onClick={() => insertMonthlyCalendar(calYear, calMonth, calMondayFirst)}
                  >
                    插入 {calYear}/{calMonth}
                  </button>
                </div>
              </div>
            </Popover>
          )}
        </div>
      </Group>
      <Group label="结构块">
        <button className="ribbon-tile ribbon-tile--auto-icon" title="插入代码块" onMouseDown={(e) => e.preventDefault()} onClick={() => {
          runInTextEditorOrCreate(() => { insertCodeBlock('plaintext'); });
        }}>
          <FluentIcon icon={Code20Regular} size={20} />
          <span>代码块</span>
        </button>
        <button
          className={`ribbon-tile ribbon-tile--auto-icon ${cmd.quote ? 'is-active' : ''}`}
          title="插入引用块"
          aria-label="引用"
          aria-pressed={cmd.quote}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            runInTextEditorOrCreate(() => {
              const wasQuote = cmd.quote;
              toggleBlockquote();
              setCurrentStyleTag(wasQuote ? 'p' : 'blockquote');
            });
          }}
        >
          <FluentIcon icon={TextQuote20Regular} size={20} />
          <span>引用</span>
        </button>
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorCallout}
            type="button"
            className={`ribbon-tile ribbon-tile--keep-label ${panel === 'callout' ? 'is-active' : ''}`}
            title="插入提示框 (Callout)"
            aria-expanded={panel === 'callout'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              rememberCanvasAnchor();
              setPanel(panel === 'callout' ? null : 'callout');
            }}
          >
            <FluentIcon icon={Lightbulb20Regular} size={20} />
            <span>提示框</span>
          </button>
        </div>
        {panel === 'callout' && (
          <Popover anchorRef={anchorCallout} onClose={() => setPanel(null)} width={156} ariaLabel="选择提示框类型">
            <div className="style-popover callout-picker-popover">
              {CALLOUT_VARIANTS.map((variant) => (
                <button
                  key={variant.value}
                  className="popover-item"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    runInTextEditorOrCreate(() => { insertCalloutBox(variant.value); });
                    setPanel(null);
                  }}
                >
                  <CalloutIcon kind={variant.value} size={14} />
                  <span>{variant.label}</span>
                </button>
              ))}
            </div>
          </Popover>
        )}
        <button
          type="button"
          className="ribbon-tile ribbon-tile--auto-icon"
          title="插入折叠块（行首输入 >> + 空格也可快捷生成）"
          aria-label="折叠块"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            runInTextEditorOrCreate(() => { insertToggleBox(); });
          }}
        >
          <FluentIcon icon={ChevronCircleDown20Regular} size={20} />
          <span>折叠块</span>
        </button>
        <button className="ribbon-tile ribbon-tile--auto-icon" title="插入分隔线" onMouseDown={(e) => e.preventDefault()} onClick={() => {
          runInTextEditorOrCreate(() => { insertHorizontalRule(); });
        }}>
          <FluentIcon icon={LineHorizontal120Regular} size={20} />
          <span>分隔线</span>
        </button>
      </Group>
      <Group label="页面">
        <button
          className="ribbon-tile ribbon-tile--keep-label"
          title="新建页面"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => currentPageId && createPage()}
        >
          <FluentIcon icon={Add20Regular} size={20} />
          <span>新建页面</span>
        </button>
        {!demoMode && (
          <div className="ribbon-popover-wrap">
            <button
              ref={anchorTemplates}
              type="button"
              className={`ribbon-tile ribbon-tile--keep-label ${panel === 'templates' ? 'is-active' : ''}`}
              title="页面模板"
              aria-label="页面模板"
              aria-haspopup="menu"
              aria-expanded={panel === 'templates'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPanel(panel === 'templates' ? null : 'templates')}
            >
              <FluentIcon icon={DocumentAdd20Regular} size={20} />
              <span>页面模板</span>
            </button>
            {panel === 'templates' && (
              <Popover anchorRef={anchorTemplates} onClose={() => setPanel(null)} width={310} ariaLabel="页面模板">
                <div className="template-popover-list" role="menu" aria-label="页面模板">
                  {getAllPageTemplates().map((template) => (
                    <div className="template-menu-row" role="none" key={template.id}>
                      <button
                        type="button"
                        className="menu-item template-menu-new"
                        role="menuitem"
                        title={`新建「${template.label}」页面`}
                        onClick={() => {
                          createPageFromTemplate(template, { ...useStore.getState(), addTableBlock: undefined });
                          setPanel(null);
                        }}
                      >
                        <span>{template.label}</span>
                        {template.description && <small>{template.description}</small>}
                      </button>
                      <button
                        type="button"
                        className="menu-item template-menu-insert"
                        role="menuitem"
                        title={`把「${template.label}」插入当前页`}
                        aria-label={`把「${template.label}」插入当前页`}
                        onClick={() => insertTemplateHere(template)}
                      >
                        <FluentIcon icon={Add20Regular} size={14} /> 当前页
                      </button>
                      {template.custom && (
                        <button
                          type="button"
                          className="icon-btn xs"
                          title="删除此自定义模板"
                          aria-label={`删除模板 ${template.label}`}
                          onClick={() => {
                            deleteCustomTemplate(template.id);
                            setTemplateVersion((v) => v + 1);
                            useStore.getState().notify(`已删除模板「${template.label}」`);
                          }}
                        >
                          <FluentIcon icon={Dismiss16Regular} size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                  <div className="menu-sep" />
                  <button
                    type="button"
                    className="menu-item"
                    role="menuitem"
                    onClick={async () => {
                      setPanel(null);
                      const file = await pickFile('.md,.markdown,.txt,.html,.htm');
                      if (!file) return;
                      try {
                        const res = await importDocumentFileToPage(file, useStore.getState());
                        useStore.getState().notify(`已导入并创建页面「${res.title}」`);
                      } catch (err) {
                        useStore.getState().notify(`导入失败：${(err as Error).message}`);
                      }
                    }}
                  >
                    <FluentIcon icon={DocumentArrowUp16Regular} size={16} /> 导入文档新建页 (.md/.txt/.html)
                  </button>
                </div>
              </Popover>
            )}
          </div>
        )}
        <button className="ribbon-tile ribbon-tile--keep-label" title="插入页面链接 (Ctrl+Shift+K)" onMouseDown={(e) => e.preventDefault()} onClick={startInternalLink}>
          <PageLinkIcon />
          <span>页面链接</span>
        </button>
        <button
          type="button"
          className="ribbon-tile ribbon-tile--keep-label"
          title="生成本分区所有笔记的可点击跳转目录"
          onMouseDown={(e) => e.preventDefault()}
          onClick={insertSectionToc}
        >
          <FluentIcon icon={DocumentText24Regular} size={20} />
          <span>分区目录</span>
        </button>
        {!demoMode && (
          <>
            <div className="ribbon-popover-wrap">
              <button
                ref={anchorSpace}
                type="button"
                className={`ribbon-tile ribbon-tile--keep-label ${insertSpaceMode || panel === 'space' ? 'is-active' : ''}`}
                title="调整画布垂直空间（插入空间 / 收拢空间，Esc 退出）"
                aria-label="画布空间"
                aria-haspopup="menu"
                aria-expanded={panel === 'space'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPanel(panel === 'space' ? null : 'space')}
              >
                {insertSpaceMode && spaceAdjustMode === 'collapse'
                  ? <CollapseSpaceIcon size={20} />
                  : <InsertSpaceIcon size={20} />}
                <span>空间</span>
                <FluentIcon icon={ChevronDown12Regular} size={11} />
              </button>
              {panel === 'space' && (
                <Popover anchorRef={anchorSpace} onClose={() => setPanel(null)} width={180} ariaLabel="画布垂直空间">
                  <div className="ribbon-compact-menu" role="menu">
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={insertSpaceMode && spaceAdjustMode === 'insert'}
                      className={`popover-item ribbon-menu-item ${insertSpaceMode && spaceAdjustMode === 'insert' ? 'is-selected' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (insertSpaceMode && spaceAdjustMode === 'insert') setInsertSpaceMode(false);
                        else setInsertSpaceMode(true, 'insert');
                        setPanel(null);
                      }}
                    >
                      <InsertSpaceIcon size={18} />
                      <span>插入空间</span>
                    </button>
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={insertSpaceMode && spaceAdjustMode === 'collapse'}
                      className={`popover-item ribbon-menu-item ${insertSpaceMode && spaceAdjustMode === 'collapse' ? 'is-selected' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (insertSpaceMode && spaceAdjustMode === 'collapse') setInsertSpaceMode(false);
                        else setInsertSpaceMode(true, 'collapse');
                        setPanel(null);
                      }}
                    >
                      <CollapseSpaceIcon size={18} />
                      <span>收拢空间</span>
                    </button>
                  </div>
                </Popover>
              )}
            </div>
            <div className="ribbon-popover-wrap">
              <button
                ref={anchorImport}
                type="button"
                className={`ribbon-tile ribbon-tile--keep-label ${panel === 'import' ? 'is-active' : ''}`}
                title="快捷导入文档、CSV 表格、Obsidian / OneNote 或本地文件夹"
                aria-label="导入"
                aria-haspopup="menu"
                aria-expanded={panel === 'import'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPanel(panel === 'import' ? null : 'import')}
              >
                <FluentIcon icon={ArrowDownload20Regular} size={19} />
                <span>导入</span>
                <FluentIcon icon={ChevronDown12Regular} size={11} />
              </button>
              {panel === 'import' && (
                <Popover anchorRef={anchorImport} onClose={() => setPanel(null)} width={316} ariaLabel="快捷导入">
                  <div className="import-menu-list" role="menu" aria-label="快捷导入">
                    <div className="import-menu-group-label">快速导入到页面</div>
                    <button
                      type="button"
                      className="import-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setPanel(null);
                        setPasteMdOpen(true);
                      }}
                    >
                      <span className="import-menu-item-icon">
                        <FluentIcon icon={DocumentText16Regular} size={16} />
                      </span>
                      <span className="import-menu-item-text">
                        <span className="import-menu-item-title">粘贴并转换 Markdown</span>
                        <span className="import-menu-item-sub">把外部复制的 MD 文本实时预览后转为富文本</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="import-menu-item"
                      role="menuitem"
                      onClick={async () => {
                        setPanel(null);
                        const file = await pickFile('.md,.markdown,.txt,.html,.htm,.docx');
                        if (!file) return;
                        try {
                          const res = await importSingleDocumentFile(file);
                          useStore.getState().notify(
                            res.mediaUsed > 0
                              ? `已导入「${res.title}」（含 ${res.mediaUsed} 张图片）`
                              : `已导入并创建页面「${res.title}」`,
                          );
                        } catch (err) {
                          useStore.getState().notify(`导入失败：${(err as Error).message}`);
                        }
                      }}
                    >
                      <span className="import-menu-item-icon">
                        <FluentIcon icon={DocumentArrowUp16Regular} size={16} />
                      </span>
                      <span className="import-menu-item-text">
                        <span className="import-menu-item-title">导入单个文档</span>
                        <span className="import-menu-item-sub">支持 .md / .docx / .html / .txt，自动新建页</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="import-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setPanel(null);
                        void importCsvToCurrentPage();
                      }}
                    >
                      <span className="import-menu-item-icon">
                        <FluentIcon icon={Table16Regular} size={16} />
                      </span>
                      <span className="import-menu-item-text">
                        <span className="import-menu-item-title">导入表格到当前页</span>
                        <span className="import-menu-item-sub">支持 .csv / .tsv，自动生成可编辑表格</span>
                      </span>
                    </button>

                    <div className="menu-sep" />
                    <div className="import-menu-group-label">批量迁移与整库导入</div>

                    <button
                      type="button"
                      className="import-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setPanel(null);
                        setMigrationTab('obsidian');
                      }}
                    >
                      <span className="import-menu-item-icon">
                        <FluentIcon icon={FolderOpen16Regular} size={16} />
                      </span>
                      <span className="import-menu-item-text">
                        <span className="import-menu-item-title">数据迁移与整库导入…</span>
                        <span className="import-menu-item-sub">支持 Obsidian、OneNote、Notion/Typora 目录与 ZIP</span>
                      </span>
                    </button>

                    <div className="menu-sep" />
                    <button
                      type="button"
                      className="import-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setPanel(null);
                        openExportSettings();
                      }}
                    >
                      <span className="import-menu-item-icon">
                        <FluentIcon icon={Settings16Regular} size={16} />
                      </span>
                      <span className="import-menu-item-text">
                        <span className="import-menu-item-title">前往设置 · 导入与导出中心…</span>
                      </span>
                    </button>
                  </div>
                </Popover>
              )}
            </div>
            {pasteMdOpen && (
              <PasteMarkdownModal onClose={() => setPasteMdOpen(false)} />
            )}
            {migrationTab && (
              <MigrationCenterModal initialTab={migrationTab} onClose={() => setMigrationTab(null)} />
            )}
          </>
        )}
      </Group>
    </>
  );
}
