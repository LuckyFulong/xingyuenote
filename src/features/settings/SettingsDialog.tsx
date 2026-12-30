import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownload24Regular,
  ArrowLeft24Regular,
  ArrowReset24Regular,
  ArrowSync24Regular,
  ArrowUpload24Regular,
  Cloud24Regular,
  CloudSync24Regular,
  Color24Regular,
  Copy24Regular,
  Delete24Regular,
  Desktop24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Edit24Regular,
  FolderOpen24Regular,
  HardDrive24Regular,
  Keyboard24Regular,
  ScanText24Regular,
  Search24Regular,
  Sparkle24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { version as appVersion } from '../../../package.json';
import { useStore } from '../../store';
import { extractInlineAssetIds } from '../../blocks';
import {
  clearAllPageRevisions,
  cleanupOrphanAssets,
  deleteArchive,
  flush as flushDb,
  getStorageBreakdown,
  isUsingNativeSqlite,
  loadArchives,
  loadTrash,
  runAutoStorageMaintenance,
  type NotebookArchive,
  type StorageBreakdown,
} from '../../db';
import {
  listSqliteRollingBackups,
  openSqliteBackupsDir,
  restoreSqliteRollingBackup,
  type RollingBackupEntry,
} from '../../sqliteBridge';
import {
  readHistoryRetentionDays,
  readTrashRetentionDays,
  RETENTION_OPTIONS,
  saveHistoryRetentionDays,
  saveTrashRetentionDays,
  type RetentionDays,
} from '../../storageRetention';
import { download, pickFile } from '../../utils';
import { AppSelect } from '../../shared/ui/AppSelect';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { CloudSyncSection } from './CloudSyncSection';
import { AiSettingsSection } from './AiSettingsSection';
import { DesktopIntegrationSection } from './DesktopIntegrationSection';
import { ShortcutsSection } from './ShortcutsSection';
import { OcrSettingsSection } from './OcrSettingsSection';
import { FONT_OPTIONS } from '../../editor';
import {
  AUTO_LOCK_IDLE_MINUTES_OPTIONS,
  DEFAULT_AUTO_LOCK_IDLE_MINUTES,
  DEFAULT_EDITOR_FONT_SIZE,
  DEFAULT_EDITOR_FONT_SIZE_OPTIONS,
  updateUiPreferences,
  useUiPreferences,
} from './uiPreferences';
import { getVaultInfo, hasNativeAttachmentVault, openVaultDirectory, setVaultDataDir, type VaultInfo } from '../../attachmentVault';
import { clearLocalFolderSyncConfig, loadLocalFolderSyncConfig, pickLocalSyncDirectory, saveLocalFolderSyncConfig } from '../../localFolderSync';
import { getAutoSyncState, refreshAutoSyncConfig } from '../../autoSyncScheduler';
import { getSyncCoordinatorState } from '../../syncCoordinator';
import { runActiveCloudSync } from '../../cloudSyncActions';
import { readActiveSyncChannel, readSyncEnabled } from '../../syncChannels';
import { runScopedExport, type ExportFormat, type ExportLayout, type ExportScope } from '../../exportBundle';
import { importSingleDocumentFile } from '../../documentImport';
import { MigrationCenterModal, type MigrationTab } from '../../shared/ui/MigrationCenterModal';
import { isCapacitorRuntime, isTauriRuntime } from '../../platform';
import '../../shared/ui/Dialogs.css';
import './SettingsPage.css';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

type SettingsTab =
  | 'appearance'
  | 'editor'
  | 'ocr'
  | 'ai'
  | 'storage'
  | 'sync'
  | 'export'
  | 'desktop'
  | 'shortcuts';

interface SearchIndexEntry {
  tab: SettingsTab;
  tabLabel: string;
  title: string;
  desc: string;
  keywords: string;
  desktopOnly?: boolean;
}

const SETTINGS_SEARCH_INDEX: SearchIndexEntry[] = [
  {
    tab: 'appearance',
    tabLabel: '外观与界面',
    title: '主题模式与顶栏风格',
    desc: '切换浅色、深色或跟随系统，调整极简纯白、晨光云母、丝绸微渐变顶栏',
    keywords: '主题 深色 浅色 暗黑 顶栏 云母 丝绸 theme dark light',
  },
  {
    tab: 'appearance',
    tabLabel: '外观与界面',
    title: '主题色与周期性自动切换',
    desc: '选择晨露晴蓝、鼠尾草青等 6 款主题色，或定时自动轮换',
    keywords: '主题色 配色 颜色 轮换 切换 accent color',
  },
  {
    tab: 'editor',
    tabLabel: '编辑器与排版',
    title: '默认正文排版（字体与字号）',
    desc: '自定义笔记正文与表格默认字体、字号，并实时预览效果',
    keywords: '默认字体 字体 字号 大小 排版 正文 font size typography',
  },
  {
    tab: 'editor',
    tabLabel: '编辑器与排版',
    title: '标题自动多级编号与粘贴 Markdown 转换',
    desc: '自动生成 1 / 1.1 / 1.1.1 标题编号，粘贴纯文本时自动识别 Markdown 语法',
    keywords: '标题 编号 大纲 粘贴 markdown 转换 自动',
  },
  {
    tab: 'ocr',
    tabLabel: '图片识别 (OCR)',
    title: 'OCR 识别引擎与自动策略',
    desc: '选择 Windows 离线识别、RapidOCR 或视觉 AI 模型，控制粘贴自动识别',
    keywords: 'ocr 图片 识别 文字 引擎 windows rapidocr paddleocr 自动',
  },
  {
    tab: 'ocr',
    tabLabel: '图片识别 (OCR)',
    title: 'RapidOCR 高精度离线包',
    desc: '导入或卸载 RapidOCR-json 离线包，提升中英混排与模糊截图识别率',
    keywords: 'rapidocr 离线包 导入 安装 卸载 高精度',
    desktopOnly: true,
  },
  {
    tab: 'ocr',
    tabLabel: '图片识别 (OCR)',
    title: '批量识别与图内高亮坐标补齐',
    desc: '按笔记本或分区批量识别旧图片并补齐图内搜索高亮坐标',
    keywords: '批量 重新识别 坐标 高亮 pdf 笔记本 分区',
  },
  {
    tab: 'ai',
    tabLabel: 'AI 助手',
    title: 'AI 模型与 API 配置',
    desc: '配置兼容 OpenAI 接口的模型服务、视觉模型与助手行为',
    keywords: 'ai 助手 模型 api key 大模型 视觉',
  },
  {
    tab: 'storage',
    tabLabel: '存储与备份',
    title: '本地笔记库位置与目录迁移',
    desc: '查看 SQLite 笔记库与附件路径、占用统计、一键迁移或清理未使用资源',
    keywords: '本地 保存 路径 目录 迁移 清理 附件 sqlite 存储',
  },
  {
    tab: 'storage',
    tabLabel: '存储与备份',
    title: '历史快照与回收站保留策略',
    desc: '设置页面历史版本保留时长、回收站自动清理周期或清空全部历史',
    keywords: '历史 版本 快照 回收站 保留 清理',
  },
  {
    tab: 'editor',
    tabLabel: '编辑器与排版',
    title: '密码与自动锁定',
    desc: '设置加密笔记闲置自动锁定时间、离开页面/分节自动锁定与托盘锁定策略',
    keywords: '密码 加密 锁定 自动锁定 闲置 分节 托盘 lock password security',
  },
  {
    tab: 'storage',
    tabLabel: '存储与备份',
    title: '整库备份、恢复与危险操作',
    desc: '导出标准备份或完整灾备包、恢复替换前快照、清空本地笔记',
    keywords: '备份 恢复 灾备 快照 清空 重置 危险',
  },
  {
    tab: 'sync',
    tabLabel: '多端同步',
    title: '云端与局域网多端同步',
    desc: '配置 OneDrive、坚果云 WebDAV、本地目录或局域网直连同步',
    keywords: '同步 onedrive 坚果云 webdav 局域网 lan 云同步 sync',
  },
  {
    tab: 'export',
    tabLabel: '导入与导出',
    title: '导出中心（Markdown / Word / HTML / PDF）',
    desc: '按页面、分节、笔记本或全库导出，支持层级目录打包与高级选项',
    keywords: '导出 markdown word docx html pdf 打印 打包',
  },
  {
    tab: 'export',
    tabLabel: '导入与导出',
    title: '导入与数据迁移',
    desc: '导入单个文档、Obsidian 仓库、OneNote 云端/离线 .one 与通用文件夹',
    keywords: '导入 迁移 obsidian onenote notion typora zip',
  },
  {
    tab: 'desktop',
    tabLabel: '桌面与更新',
    title: '网页剪辑浏览器插件',
    desc: '打开内置 Chrome / Edge 扩展目录、复制插件路径与查看连接状态',
    keywords: '网页 剪辑 剪藏 浏览器 插件 扩展 chrome edge clipper',
    desktopOnly: true,
  },
  {
    tab: 'desktop',
    tabLabel: '桌面与更新',
    title: '开机自启、系统托盘与版本更新',
    desc: '管理桌面端启动项、关闭到托盘、全局速记与软件更新检查',
    keywords: '桌面 更新 自启 托盘 速记 update',
    desktopOnly: true,
  },
  {
    tab: 'shortcuts',
    tabLabel: '快捷键与关于',
    title: '快捷键自定义与预设',
    desc: '查看和修改搜索、编辑、面板及全局速记快捷键',
    keywords: '快捷键 按键 键位 冲突 shortcut hotkey',
  },
  {
    tab: 'shortcuts',
    tabLabel: '快捷键与关于',
    title: '关于星月笔记、隐私承诺与诊断导出',
    desc: '查看版本号、本地加密说明，或导出不含笔记内容的诊断信息',
    keywords: '关于 版本 隐私 加密 诊断 about',
  },
];

export function SettingsDialog() {
  const open = useStore((s) => s.settingsOpen);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const accent = useStore((s) => s.accent);
  const setAccent = useStore((s) => s.setAccent);
  const chromeStyle = useStore((s) => s.chromeStyle);
  const setChromeStyle = useStore((s) => s.setChromeStyle);
  const accentAutoRotate = useStore((s) => s.accentAutoRotate);
  const setAccentAutoRotate = useStore((s) => s.setAccentAutoRotate);
  const accentRotateIntervalHours = useStore((s) => s.accentRotateIntervalHours);
  const setAccentRotateIntervalHours = useStore((s) => s.setAccentRotateIntervalHours);
  const maybeRotateAccent = useStore((s) => s.maybeRotateAccent);
  const exportJSON = useStore((s) => s.exportJSON);
  const importJSON = useStore((s) => s.importJSON);
  const notify = useStore((s) => s.notify);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const outlineNumbering = useStore((s) => s.outlineNumbering);
  const setOutlineNumbering = useStore((s) => s.setOutlineNumbering);
  const unlockedCount = useStore((s) => s.unlockedIds.length);
  const lockAllProtected = useStore((s) => s.lockAllProtected);
  const notebookCount = useStore((s) => s.notebooks.length);
  const pageCount = useStore((s) => s.pages.length);
  const blockCount = useStore((s) => s.blocks.length);
  const trashCount = useStore((s) => s.trash.filter((item) => 'title' in item).length);
  const allSections = useStore((s) => s.sections);
  const allPages = useStore((s) => s.pages);
  const allBlocks = useStore((s) => s.blocks);

  const resourceCount = useMemo(() => {
    const ids = new Set<string>();
    for (const b of allBlocks) {
      if (b.image?.assetId) ids.add(b.image.assetId);
      if (b.attachment?.assetId) ids.add(b.attachment.assetId);
      for (const id of extractInlineAssetIds(b.html)) ids.add(id);
      for (const row of b.table?.rows ?? []) {
        for (const cell of row) for (const id of extractInlineAssetIds(cell)) ids.add(id);
      }
    }
    return ids.size;
  }, [allBlocks]);

  const currentPage = useStore((s) => s.pages.find((p) => p.id === s.currentPageId));
  const currentSection = useStore((s) => s.sections.find((x) => x.id === s.currentSectionId));
  const notebook = useStore((s) => s.notebooks.find((n) => n.id === s.currentNotebookId));

  const notebookSectionIds = new Set(
    allSections.filter((section) => section.notebookId === notebook?.id).map((section) => section.id),
  );
  const notebookPageCount = allPages.filter((page) => notebookSectionIds.has(page.sectionId)).length;
  const sectionPageCount = allPages.filter((page) => page.sectionId === currentSection?.id).length;

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    try {
      const pending = sessionStorage.getItem('mynote.settings.pendingTab') as SettingsTab | null;
      if (pending) {
        sessionStorage.removeItem('mynote.settings.pendingTab');
        return pending;
      }
    } catch { /* ignore */ }
    return 'appearance';
  });
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    const onOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<SettingsTab | { tab?: SettingsTab }>).detail;
      const tab = typeof detail === 'string' ? detail : detail?.tab;
      if (tab) {
        setActiveTab(tab);
        setSearchQuery('');
      }
    };
    window.addEventListener('xingyuenote:open-settings-tab', onOpenTab);
    return () => window.removeEventListener('xingyuenote:open-settings-tab', onOpenTab);
  }, []);

  useEffect(() => {
    if (!open) return;
    setSearchQuery('');
    try {
      const pending = sessionStorage.getItem('mynote.settings.pendingTab') as SettingsTab | null;
      if (pending) {
        sessionStorage.removeItem('mynote.settings.pendingTab');
        setActiveTab(pending);
      }
    } catch { /* ignore */ }
  }, [open]);

  const uiPrefs = useUiPreferences();
  const [vaultInfo, setVaultInfo] = useState<VaultInfo | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [storageBreakdown, setStorageBreakdown] = useState<StorageBreakdown | null>(null);
  const [historyRetention, setHistoryRetention] = useState<RetentionDays>(readHistoryRetentionDays);
  const [trashRetention, setTrashRetention] = useState<RetentionDays>(readTrashRetentionDays);
  const [backupBusy, setBackupBusy] = useState<'export' | 'import' | null>(null);
  const [importProgress, setImportProgress] = useState<{ label: string; percent: number } | null>(null);
  const [exportScope, setExportScope] = useState<Exclude<ExportScope, 'pages'>>('notebook');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('markdown');
  const [exportLayout, setExportLayout] = useState<ExportLayout>('tree');
  const [exportNumberPrefix, setExportNumberPrefix] = useState(true);
  const [exportFrontmatter, setExportFrontmatter] = useState(true);
  const [exportSkipLocked, setExportSkipLocked] = useState(false);
  const [migrationModalTab, setMigrationModalTab] = useState<MigrationTab | null>(null);
  const [importingBusy, setImportingBusy] = useState(false);
  const [archives, setArchives] = useState<NotebookArchive[]>([]);
  const [rollingBackups, setRollingBackups] = useState<RollingBackupEntry[]>([]);
  const [restoringRolling, setRestoringRolling] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const exportingRef = useRef(false);
  const pageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);

  const runExport = (label: string, task: () => Promise<void>) => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(label);
    void task().finally(() => {
      exportingRef.current = false;
      setExporting(null);
    });
  };

  const refreshStorageStats = () => {
    if (hasNativeAttachmentVault()) {
      void getVaultInfo().then(setVaultInfo);
    }
    if (isUsingNativeSqlite()) {
      void listSqliteRollingBackups().then(setRollingBackups).catch(() => {});
    }
    void getStorageBreakdown().then(setStorageBreakdown).catch(() => {});
  };

  useEffect(() => {
    if (!open) return;
    refreshStorageStats();
    void loadArchives().then(setArchives).catch((error) => notify(`加载归档失败：${(error as Error).message}`));
  }, [open, notify]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        if (searchQuery.trim()) {
          setSearchQuery('');
        } else {
          toggleSettings(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, searchQuery, toggleSettings]);

  const isDesktop = isTauriRuntime();

  const searchHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return SETTINGS_SEARCH_INDEX.filter((item) => {
      if (item.desktopOnly && !isDesktop) return false;
      const haystack = `${item.title} ${item.desc} ${item.tabLabel} ${item.keywords}`.toLowerCase();
      return q.split(/\s+/).every((term) => haystack.includes(term));
    });
  }, [searchQuery, isDesktop]);

  if (!open) return null;

  const navGroups: Array<{
    groupLabel: string;
    items: Array<{ id: SettingsTab; label: string; icon: typeof Color24Regular }>;
  }> = [
    {
      groupLabel: '个性化与写作',
      items: [
        { id: 'appearance', label: '外观与界面', icon: Color24Regular },
        { id: 'editor', label: '编辑器与排版', icon: Edit24Regular },
      ],
    },
    {
      groupLabel: '智能与识别',
      items: [
        { id: 'ocr', label: '图片识别 (OCR)', icon: ScanText24Regular },
        { id: 'ai', label: 'AI 助手', icon: Sparkle24Regular },
      ],
    },
    {
      groupLabel: '数据与同步',
      items: [
        { id: 'storage', label: '存储与备份', icon: HardDrive24Regular },
        { id: 'sync', label: '多端同步', icon: CloudSync24Regular },
        { id: 'export', label: '导入与导出', icon: DocumentText24Regular },
      ],
    },
    {
      groupLabel: '应用与系统',
      items: [
        ...(isDesktop ? [{ id: 'desktop' as const, label: '桌面与更新', icon: Desktop24Regular }] : []),
        { id: 'shortcuts', label: '快捷键与关于', icon: Keyboard24Regular },
      ],
    },
  ];

  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    setSearchQuery('');
    contentRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleExport = async () => {
    if (backupBusy) return;
    setBackupBusy('export');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    try {
      const json = await exportJSON();
      const saved = await download(`xingyuenote-backup-${stamp}.json`, json);
      notify(saved ? `迁移备份已保存到：${saved}` : '迁移备份已导出');
    } catch (error) {
      notify(`导出失败：${(error as Error).message}`);
    } finally {
      setBackupBusy(null);
    }
  };


  const handleImport = async () => {
    if (backupBusy) return;
    const file = await pickFile('application/json,.json');
    if (!file) return;
    setBackupBusy('import');
    setImportProgress({ label: '正在读取备份文件…', percent: 2 });
    try {
      const text = await file.text();
      if (!(await confirmDialog({
        title: '导入备份',
        message: '导入会替换当前全部笔记（导入前会自动保存一份本地替换前归档）。确定继续吗？',
        confirmLabel: '确定导入',
      }))) return;
      let importedAssetTotal = 0;
      await importJSON(text, undefined, (p) => {
        if (p.phase === 'saving' && typeof p.total === 'number' && p.total > importedAssetTotal) {
          importedAssetTotal = p.total;
        }
        setImportProgress({ label: p.label, percent: p.percent });
      });
      const isLargeBackup = text.length >= 16 * 1024 * 1024 || importedAssetTotal >= 30;
      toggleSettings(false);
      if (isLargeBackup) {
        try {
          sessionStorage.setItem('xingyuenote.postImportToast', '大型备份导入完成，已自动刷新并释放内存');
        } catch {
          /* ignore */
        }
        notify('大型备份导入完成，正在自动刷新工作区以释放内存…');
        window.setTimeout(() => {
          window.location.reload();
        }, 300);
      }
    } catch (error) {
      notify(`导入失败：${(error as Error).message}`);
    } finally {
      setBackupBusy(null);
      setImportProgress(null);
    }
  };

  const isSearching = searchQuery.trim().length > 0;

  return (
    <div className={`settings-page${isDesktop ? ' is-desktop' : ''}`} ref={pageRef} role="region" aria-label="设置">
      <header className="settings-page-topbar">
        <div className="settings-page-topbar-left">
          <button
            type="button"
            className="settings-back-btn"
            data-dialog-close
            onClick={() => toggleSettings(false)}
          >
            <FluentIcon icon={ArrowLeft24Regular} size={15} />
            返回笔记
          </button>
          <h2 className="settings-page-title">设置</h2>
        </div>

        <div className="settings-search-box">
          <span className="settings-search-icon" aria-hidden="true">
            <FluentIcon icon={Search24Regular} size={15} />
          </span>
          <input
            type="text"
            className="settings-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索设置项（字体、OCR、同步、备份…）"
            aria-label="搜索设置项"
          />
          {isSearching && (
            <button
              type="button"
              className="settings-search-clear"
              aria-label="清空搜索"
              onClick={() => setSearchQuery('')}
            >
              <FluentIcon icon={Dismiss24Regular} size={13} />
            </button>
          )}
        </div>

        <div className="settings-page-topbar-right">
          <span className="settings-esc-hint">Esc 返回</span>
        </div>
      </header>

      <div className="settings-page-layout">
        <nav className="settings-nav" aria-label="设置分类">
          {navGroups.map((group) => (
            <div className="settings-nav-group" key={group.groupLabel}>
              <div className="settings-nav-group-label">{group.groupLabel}</div>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`settings-nav-item ${!isSearching && activeTab === item.id ? 'is-active' : ''}`}
                  onClick={() => selectTab(item.id)}
                >
                  <FluentIcon icon={item.icon} size={16} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>

        <main className="settings-content" ref={contentRef}>
          <div className="settings-content-inner">
            {isSearching ? (
              <>
                <div className="settings-view-header">
                  <h1 className="settings-view-title">搜索设置</h1>
                  <p className="settings-view-subtitle">
                    关键词「{searchQuery.trim()}」共找到 {searchHits.length} 项相关设置，点击即可直达对应分组。
                  </p>
                </div>
                {searchHits.length > 0 ? (
                  <div className="settings-search-results">
                    {searchHits.map((hit) => (
                      <button
                        key={`${hit.tab}-${hit.title}`}
                        type="button"
                        className="settings-search-hit"
                        onClick={() => selectTab(hit.tab)}
                      >
                        <div className="settings-row-info">
                          <div className="settings-row-title">{hit.title}</div>
                          <div className="settings-row-desc">{hit.desc}</div>
                        </div>
                        <span className="settings-search-hit-tag">{hit.tabLabel}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="settings-search-empty">
                    没有找到与「{searchQuery.trim()}」匹配的设置项，可以试试搜索「字体」「OCR」「同步」或「备份」。
                  </div>
                )}
              </>
            ) : (
              <>
                {activeTab === 'appearance' && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">外观与界面</h1>
                      <p className="settings-view-subtitle">
                        定制星月笔记的主题风格、配色方案与界面入口，打造清爽专注的工作区。
                      </p>
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-section-header">
                        <h3 className="settings-section-overline">主题与色彩</h3>
                      </div>
                      <div className="settings-list-card">
                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">主题模式</div>
                            <div className="settings-row-desc">切换浅色或深色界面，或自动跟随操作系统外观</div>
                          </div>
                          <div className="settings-row-control">
                            <div className="segmented">
                              <button type="button" className={theme === 'light' ? 'is-on' : ''} onClick={() => setTheme('light')}>浅色</button>
                              <button type="button" className={theme === 'dark' ? 'is-on' : ''} onClick={() => setTheme('dark')}>深色</button>
                              <button type="button" className={theme === 'system' ? 'is-on' : ''} onClick={() => setTheme('system')}>跟随系统</button>
                            </div>
                          </div>
                        </div>

                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">顶栏风格</div>
                            <div className="settings-row-desc">调整窗口顶部标题栏与工具区的材质质感</div>
                          </div>
                          <div className="settings-row-control">
                            <div className="segmented" role="group" aria-label="顶栏风格">
                              {(
                                [
                                  ['clean', '极简纯白', 'linear-gradient(180deg, #fafbfc 0%, #f1f5f9 100%)'],
                                  ['mica', '晨光云母', 'linear-gradient(125deg, #d7eee8 0%, #eef3f9 55%, #e2eaf8 100%)'],
                                  ['silk', '丝绸微渐变', 'linear-gradient(180deg, #dfe6ef 0%, #f4f6f9 100%)'],
                                ] as const
                              ).map(([value, label, swatch]) => (
                                <button
                                  key={value}
                                  type="button"
                                  className={chromeStyle === value ? 'is-on' : ''}
                                  onClick={() => setChromeStyle(value)}
                                >
                                  <span className="accent-swatch-dot" style={{ background: swatch }} aria-hidden="true" />
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="settings-row-item is-stacked">
                          <div className="settings-row-info">
                            <div className="settings-row-title">主题色</div>
                            <div className="settings-row-desc">应用于选中高亮、主操作按钮与激活态指示条</div>
                          </div>
                          <div className="settings-row-control">
                            <div className="segmented">
                              {(
                                [
                                  ['blue', '晨露晴蓝', '#2c7be5'],
                                  ['mint', '鼠尾草青', '#139a7d'],
                                  ['coral', '珊瑚蜜桃', '#ea664e'],
                                  ['graphite', '极简石墨', '#22262e'],
                                  ['violet', '云雾薰衣', '#5e6ad2'],
                                  ['gold', '璀璨金黄', '#f7c631'],
                                ] as const
                              ).map(([value, label, swatch]) => (
                                <button
                                  key={value}
                                  type="button"
                                  className={accent === value ? 'is-on' : ''}
                                  onClick={() => setAccent(value)}
                                >
                                  <span className="accent-swatch-dot" style={{ backgroundColor: swatch }} aria-hidden="true" />
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">周期性自动切换主题色</div>
                            <div className="settings-row-desc">按设定时间间隔在预设主题色之间柔和轮换</div>
                          </div>
                          <div className="settings-row-control">
                            <button
                              type="button"
                              className={`switch ${accentAutoRotate ? 'is-on' : ''}`}
                              onClick={() => setAccentAutoRotate(!accentAutoRotate)}
                              role="switch"
                              aria-pressed={accentAutoRotate}
                              aria-checked={accentAutoRotate}
                              aria-label="周期性自动切换主题色"
                            >
                              <span className="switch-knob" />
                            </button>
                          </div>
                        </div>

                        {accentAutoRotate && (
                          <div className="settings-row-item">
                            <div className="settings-row-info">
                              <div className="settings-row-title">自动切换周期</div>
                              <div className="settings-row-desc">选择轮换频率，或立即切换到下一款主题色</div>
                            </div>
                            <div className="settings-row-control">
                              <div className="segmented" role="group" aria-label="主题色自动切换周期">
                                {([[4, '4 小时'], [8, '8 小时'], [12, '12 小时'], [24, '每天']] as const).map(([hours, label]) => (
                                  <button
                                    key={hours}
                                    type="button"
                                    className={accentRotateIntervalHours === hours ? 'is-on' : ''}
                                    onClick={() => setAccentRotateIntervalHours(hours)}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                              <button type="button" className="btn compact" onClick={() => maybeRotateAccent(true)}>
                                立即切换
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                  </>
                )}

                {activeTab === 'editor' && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">编辑器与排版</h1>
                      <p className="settings-view-subtitle">
                        设置笔记正文的默认字体字号、自动编号与粘贴行为，仅作用于笔记内容，不影响软件界面。
                      </p>
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-section-header">
                        <h3 className="settings-section-overline">默认正文排版</h3>
                        {(uiPrefs.defaultFontFamily !== '' || uiPrefs.defaultFontSize !== DEFAULT_EDITOR_FONT_SIZE) && (
                          <button
                            type="button"
                            className="btn compact"
                            onClick={() => updateUiPreferences({ defaultFontFamily: '', defaultFontSize: DEFAULT_EDITOR_FONT_SIZE })}
                          >
                            <FluentIcon icon={ArrowReset24Regular} size={13} /> 恢复默认
                          </button>
                        )}
                      </div>
                      <div className="settings-list-card">
                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">默认字体</div>
                            <div className="settings-row-desc">作用于未单独指定格式的笔记正文与表格文字，已手动修改的段落保持原样</div>
                          </div>
                          <div className="settings-row-control">
                            <AppSelect
                              aria-label="默认字体"
                              className="settings-select"
                              value={uiPrefs.defaultFontFamily}
                              onChange={(e) => updateUiPreferences({ defaultFontFamily: e.target.value })}
                            >
                              {FONT_OPTIONS.map((opt) => (
                                <option key={opt.label} value={opt.value}>{opt.label}</option>
                              ))}
                            </AppSelect>
                          </div>
                        </div>

                        <div className="settings-row-item" style={{ borderBottom: 0 }}>
                          <div className="settings-row-info">
                            <div className="settings-row-title">默认字号</div>
                            <div className="settings-row-desc">调整新建段落与表格单元格的基准阅读字号</div>
                          </div>
                          <div className="settings-row-control">
                            <AppSelect
                              aria-label="默认字号"
                              className="settings-select"
                              value={uiPrefs.defaultFontSize}
                              onChange={(e) => updateUiPreferences({ defaultFontSize: Number(e.target.value) })}
                            >
                              {DEFAULT_EDITOR_FONT_SIZE_OPTIONS.map((sz) => (
                                <option key={sz} value={sz}>{sz} px{sz === DEFAULT_EDITOR_FONT_SIZE ? '（默认）' : ''}</option>
                              ))}
                            </AppSelect>
                          </div>
                        </div>

                        <div
                          className="settings-typo-preview"
                          style={{
                            fontFamily: uiPrefs.defaultFontFamily ? `${uiPrefs.defaultFontFamily}, var(--font)` : 'var(--font)',
                            fontSize: `${uiPrefs.defaultFontSize}px`,
                          }}
                        >
                          <div className="settings-typo-preview-heading">星月笔记 · 默认排版实时预览</div>
                          <div className="settings-typo-preview-body">以星月为墨，刻永恒之明。XingYueNote 2026 — 123456</div>
                        </div>
                      </div>
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-section-header">
                        <h3 className="settings-section-overline">写作与粘贴行为</h3>
                      </div>
                      <div className="settings-list-card">
                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">标题自动多级编号（1 / 1.1 / 1.1.1）</div>
                            <div className="settings-row-desc">为页面中的各级标题自动生成层级编号，便于整理长文与技术文档</div>
                          </div>
                          <div className="settings-row-control">
                            <button
                              type="button"
                              className={`switch ${outlineNumbering ? 'is-on' : ''}`}
                              onClick={() => setOutlineNumbering(!outlineNumbering)}
                              role="switch"
                              aria-pressed={outlineNumbering}
                              aria-checked={outlineNumbering}
                              aria-label="标题自动多级编号（1 / 1.1 / 1.1.1）"
                            >
                              <span className="switch-knob" />
                            </button>
                          </div>
                        </div>

                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">粘贴纯文本时自动识别并转换 Markdown</div>
                            <div className="settings-row-desc">从外部复制 Markdown 文本粘贴进画布时，自动渲染为标题、列表与代码块</div>
                          </div>
                          <div className="settings-row-control">
                            <button
                              type="button"
                              className={`switch ${uiPrefs.autoConvertPastedMarkdown ? 'is-on' : ''}`}
                              onClick={() => updateUiPreferences({ autoConvertPastedMarkdown: !uiPrefs.autoConvertPastedMarkdown })}
                              role="switch"
                              aria-pressed={uiPrefs.autoConvertPastedMarkdown}
                              aria-checked={uiPrefs.autoConvertPastedMarkdown}
                              aria-label="粘贴纯文本时自动识别并转换 Markdown"
                            >
                              <span className="switch-knob" />
                            </button>
                          </div>
                        </div>

                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">启动时默认进入只读阅读模式</div>
                            <div className="settings-row-desc">打开软件时默认防误触与防误拖，适合查阅与复习（按快捷键或点顶栏按钮随时切回编辑）</div>
                          </div>
                          <div className="settings-row-control">
                            <button
                              type="button"
                              className={`switch ${uiPrefs.defaultReadModeOnLaunch ? 'is-on' : ''}`}
                              onClick={() => updateUiPreferences({ defaultReadModeOnLaunch: !uiPrefs.defaultReadModeOnLaunch })}
                              role="switch"
                              aria-pressed={uiPrefs.defaultReadModeOnLaunch}
                              aria-checked={uiPrefs.defaultReadModeOnLaunch}
                              aria-label="启动时默认进入只读阅读模式"
                            >
                              <span className="switch-knob" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-section-header">
                        <h3 className="settings-section-overline">密码与自动锁定</h3>
                      </div>
                      <div className="settings-list-card">
                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">闲置无操作自动锁定加密内容</div>
                            <div className="settings-row-desc">在设定时间内未操作时，自动重新锁定全部已解锁的加密页面与分节并清除内存密钥</div>
                          </div>
                          <div className="settings-row-control" style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                            <AppSelect
                              aria-label="闲置自动锁定时间"
                              className="settings-select"
                              disabled={!uiPrefs.autoLockIdleEnabled}
                              value={uiPrefs.autoLockIdleMinutes}
                              onChange={(e) => updateUiPreferences({ autoLockIdleMinutes: Number(e.target.value) })}
                            >
                              {AUTO_LOCK_IDLE_MINUTES_OPTIONS.map((mins) => (
                                <option key={mins} value={mins}>
                                  {mins} 分钟{mins === DEFAULT_AUTO_LOCK_IDLE_MINUTES ? '（默认）' : ''}
                                </option>
                              ))}
                            </AppSelect>
                            <button
                              type="button"
                              className={`switch ${uiPrefs.autoLockIdleEnabled ? 'is-on' : ''}`}
                              onClick={() => updateUiPreferences({ autoLockIdleEnabled: !uiPrefs.autoLockIdleEnabled })}
                              role="switch"
                              aria-pressed={uiPrefs.autoLockIdleEnabled}
                              aria-checked={uiPrefs.autoLockIdleEnabled}
                              aria-label="闲置无操作自动锁定加密内容"
                            >
                              <span className="switch-knob" />
                            </button>
                          </div>
                        </div>

                        <div className="settings-row-item">
                          <div className="settings-row-info">
                            <div className="settings-row-title">离开受密码保护的页面或分节时立即锁定</div>
                            <div className="settings-row-desc">默认关闭以方便对照阅读；开启后切换到其他页面或分节时会立刻重新上锁</div>
                          </div>
                          <div className="settings-row-control">
                            <button
                              type="button"
                              className={`switch ${uiPrefs.autoLockOnLeaveProtected ? 'is-on' : ''}`}
                              onClick={() => updateUiPreferences({ autoLockOnLeaveProtected: !uiPrefs.autoLockOnLeaveProtected })}
                              role="switch"
                              aria-pressed={uiPrefs.autoLockOnLeaveProtected}
                              aria-checked={uiPrefs.autoLockOnLeaveProtected}
                              aria-label="离开受密码保护的页面或分节时立即锁定"
                            >
                              <span className="switch-knob" />
                            </button>
                          </div>
                        </div>

                        <div className="settings-row-item" style={{ borderBottom: 0 }}>
                          <div className="settings-row-info">
                            <div className="settings-row-title">窗口隐藏到系统托盘时自动锁定</div>
                            <div className="settings-row-desc">点击窗口右上角 × 最小化到托盘或退出应用时，会立即自动锁定所有已解锁的加密内容</div>
                          </div>
                          <div className="settings-row-control">
                            <button
                              type="button"
                              className="btn compact"
                              disabled={unlockedCount === 0}
                              onClick={() => lockAllProtected()}
                            >
                              {unlockedCount > 0 ? `立即全部锁定 (${unlockedCount})` : '均已锁定'}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </>
                )}

                {activeTab === 'ocr' && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">图片识别 (OCR)</h1>
                      <p className="settings-view-subtitle">
                        识别后的文字与位置坐标会保存在本地，搜索笔记时可直接在图片对应位置高亮定位。
                      </p>
                    </div>
                    <OcrSettingsSection />
                  </>
                )}

                {activeTab === 'ai' && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">AI 助手</h1>
                      <p className="settings-view-subtitle">
                        配置模型服务商、API 密钥与视觉识别模型，凭据仅保存在本机安全存储中。
                      </p>
                    </div>
                    <div className="settings-card">
                      <AiSettingsSection />
                    </div>
                  </>
                )}

                {activeTab === 'storage' && (() => {
                  const activeDataDir = vaultInfo?.dataDir || vaultInfo?.rootDir || '';
                  const localFolderCfg = loadLocalFolderSyncConfig();
                  const isOneDriveBound = readSyncEnabled()
                    && readActiveSyncChannel() === 'localfolder'
                    && Boolean(localFolderCfg.rootDir.trim());
                  const storageBadge = isOneDriveBound
                    ? '● 已绑定 OneDrive 本地目录'
                    : vaultInfo?.isCustom
                      ? '● 自动保存到自定义目录'
                      : '● 系统默认目录';
                  return (
                    <>
                      <div className="settings-view-header">
                        <h1 className="settings-view-title">存储与备份</h1>
                        <p className="settings-view-subtitle">
                          管理本地笔记库位置、空间占用、版本保留周期以及整库灾备包。
                        </p>
                      </div>

                      <div className="settings-section-block">
                        <div className="settings-section-header">
                          <h3 className="settings-section-overline">本地笔记库</h3>
                          <span className="settings-status-badge">{storageBadge}</span>
                        </div>
                        <div className="settings-card">
                          <div className="settings-stat-row">
                            <div className="settings-stat-box">
                              <span className="settings-stat-label">页面</span>
                              <span className="settings-stat-value">{pageCount}</span>
                            </div>
                            <div className="settings-stat-box">
                              <span className="settings-stat-label">内容块</span>
                              <span className="settings-stat-value">{blockCount}</span>
                            </div>
                            <div className="settings-stat-box">
                              <span className="settings-stat-label">嵌入资源</span>
                              <span className="settings-stat-value">{resourceCount}</span>
                            </div>
                            <div className="settings-stat-box">
                              <span className="settings-stat-label">最近删除</span>
                              <span className="settings-stat-value">{trashCount} 项</span>
                            </div>
                          </div>

                          {hasNativeAttachmentVault() ? (
                            <>
                              <p className="setting-note" style={{ margin: 0 }}>
                                笔记分片与附件统一保存在下方目录（附件按 SHA-256 去重存放于 <code>attachments</code> 子目录）。当前共{' '}
                                <strong>{vaultInfo ? vaultInfo.fileCount : '…'}</strong> 个附件文件，占用{' '}
                                <strong>{vaultInfo ? formatBytes(vaultInfo.totalBytes) : '…'}</strong>。
                                {isDesktop && ' 仅本机使用时无需开启同步，修改停笔后将自动保存到该目录。'}
                              </p>
                              <div className="settings-vault-path">{activeDataDir || '正在读取本地笔记库目录…'}</div>
                              <div className="button-row" style={{ flexWrap: 'wrap' }}>
                                {isDesktop && vaultInfo?.isLegacyDefault && vaultInfo?.canMigrateToAppDir && vaultInfo?.appDirPath && (
                                  <button
                                    type="button"
                                    className="btn primary"
                                    disabled={vaultBusy}
                                    onClick={async () => {
                                      const targetDir = vaultInfo.appDirPath!;
                                      const ok = await confirmDialog({
                                        title: '迁移到应用所在目录',
                                        message: `将现有本地笔记库与附件从 C 盘旧默认目录迁移到：\n${targetDir}\n\n系统会自动复制现有附件并将当前笔记写入新目录（原目录文件会保留作为备份）。确定继续吗？`,
                                        confirmLabel: '一键迁移',
                                      });
                                      if (!ok) return;
                                      setVaultBusy(true);
                                      try {
                                        const nextInfo = await setVaultDataDir(targetDir, true);
                                        setVaultInfo(nextInfo);
                                        saveLocalFolderSyncConfig({ ...loadLocalFolderSyncConfig(), rootDir: nextInfo.dataDir || targetDir });
                                        refreshAutoSyncConfig();
                                        notify('已迁移到应用所在目录，正在后台写入最新笔记…');
                                        void runActiveCloudSync({ channel: 'localfolder', mode: 'incremental', background: true });
                                      } catch (error) {
                                        notify(`迁移失败：${(error as Error).message}`);
                                      } finally {
                                        setVaultBusy(false);
                                      }
                                    }}
                                  >
                                    <FluentIcon icon={ArrowSync24Regular} size={15} /> 一键迁移到应用目录
                                  </button>
                                )}
                                {isDesktop && (
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={vaultBusy}
                                    onClick={async () => {
                                      try {
                                        const picked = await pickLocalSyncDirectory(activeDataDir || undefined);
                                        if (!picked) return;
                                        const ok = await confirmDialog({
                                          title: '更改本地笔记库位置',
                                          message: `将本地笔记库与附件目录切换到：\n${picked}\n\n系统会自动复制现有附件并将当前笔记写入新目录（不会删除原目录文件）。确定继续吗？`,
                                          confirmLabel: '确认切换',
                                        });
                                        if (!ok) return;
                                        setVaultBusy(true);
                                        const nextInfo = await setVaultDataDir(picked, true);
                                        setVaultInfo(nextInfo);
                                        saveLocalFolderSyncConfig({ ...loadLocalFolderSyncConfig(), rootDir: nextInfo.dataDir || picked });
                                        refreshAutoSyncConfig();
                                        notify('本地笔记库位置已切换，正在后台写入最新笔记…');
                                        void runActiveCloudSync({ channel: 'localfolder', mode: 'incremental', background: true });
                                      } catch (error) {
                                        notify(`更改目录失败：${(error as Error).message}`);
                                      } finally {
                                        setVaultBusy(false);
                                      }
                                    }}
                                  >
                                    <FluentIcon icon={FolderOpen24Regular} size={15} /> 更改保存位置
                                  </button>
                                )}
                                {isDesktop && (
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={vaultBusy}
                                    onClick={async () => {
                                      try {
                                        await openVaultDirectory();
                                      } catch (error) {
                                        notify(`打开目录失败：${(error as Error).message}`);
                                      }
                                    }}
                                  >
                                    <FluentIcon icon={FolderOpen24Regular} size={15} /> 打开目录
                                  </button>
                                )}
                                {activeDataDir && (
                                  <button
                                    type="button"
                                    className="btn"
                                    onClick={async () => {
                                      try {
                                        await navigator.clipboard.writeText(activeDataDir);
                                        notify('已复制本地笔记库路径');
                                      } catch {
                                        notify('复制失败，请手动复制路径');
                                      }
                                    }}
                                  >
                                    <FluentIcon icon={Copy24Regular} size={15} /> 复制路径
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn"
                                  disabled={vaultBusy}
                                  onClick={async () => {
                                    try {
                                      const res = await runAutoStorageMaintenance();
                                      if (res.purgedTrash > 0) {
                                        const freshTrash = await loadTrash().catch(() => null);
                                        if (freshTrash) useStore.setState({ trash: freshTrash });
                                      }
                                      refreshStorageStats();
                                      const parts: string[] = [];
                                      if (res.purgedTrash > 0) parts.push(`过期回收站 ${res.purgedTrash} 项`);
                                      if (res.prunedRevisions > 0) parts.push(`过期/孤立历史 ${res.prunedRevisions} 个`);
                                      if (res.removedAssets > 0) parts.push(`未使用资源 ${res.removedAssets} 个`);
                                      notify(parts.length > 0 ? `已清理：${parts.join('，')}` : '当前没有需要清理的过期历史或未使用资源');
                                    } catch (error) {
                                      notify(`清理失败：${(error as Error).message}`);
                                    }
                                  }}
                                >
                                  <FluentIcon icon={Delete24Regular} size={15} /> 清理未使用资源
                                </button>
                                {isDesktop && vaultInfo?.isCustom && (
                                  <button
                                    type="button"
                                    className="btn ghost"
                                    disabled={vaultBusy}
                                    onClick={async () => {
                                      const ok = await confirmDialog({
                                        title: '恢复默认保存位置',
                                        message: '将本地笔记库路径恢复为系统默认目录，并复制现有附件回默认目录（原目录文件会保留）。确定继续吗？',
                                        confirmLabel: '恢复默认',
                                      });
                                      if (!ok) return;
                                      setVaultBusy(true);
                                      try {
                                        const nextInfo = await setVaultDataDir(null, true);
                                        setVaultInfo(nextInfo);
                                        clearLocalFolderSyncConfig();
                                        refreshAutoSyncConfig();
                                        notify('已恢复为系统默认保存位置');
                                      } catch (error) {
                                        notify(`恢复默认位置失败：${(error as Error).message}`);
                                      } finally {
                                        setVaultBusy(false);
                                      }
                                    }}
                                  >
                                    <FluentIcon icon={ArrowReset24Regular} size={15} /> 恢复默认位置
                                  </button>
                                )}
                              </div>
                            </>
                          ) : (
                            <div className="button-row">
                              <button
                                type="button"
                                className="btn"
                                onClick={async () => {
                                  try {
                                    const res = await runAutoStorageMaintenance();
                                    if (res.purgedTrash > 0) {
                                      const freshTrash = await loadTrash().catch(() => null);
                                      if (freshTrash) useStore.setState({ trash: freshTrash });
                                    }
                                    refreshStorageStats();
                                    const parts: string[] = [];
                                    if (res.purgedTrash > 0) parts.push(`过期回收站 ${res.purgedTrash} 项`);
                                    if (res.prunedRevisions > 0) parts.push(`过期/孤立历史 ${res.prunedRevisions} 个`);
                                    if (res.removedAssets > 0) parts.push(`未使用资源 ${res.removedAssets} 个`);
                                    notify(parts.length > 0 ? `已清理：${parts.join('，')}` : '当前没有需要清理的过期历史或未使用资源');
                                  } catch (error) {
                                    notify(`清理失败：${(error as Error).message}`);
                                  }
                                }}
                              >
                                <FluentIcon icon={Delete24Regular} size={15} /> 清理未使用资源与附件
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="settings-section-block">
                        <div className="settings-section-header">
                          <h3 className="settings-section-overline">存储占用与保留策略</h3>
                        </div>
                        <div className="settings-card">
                          <p className="setting-note" style={{ margin: 0 }}>
                            本机自动保留页面修改历史与回收站内容，超出下方保留时长后将自动清理并释放对应图片与附件。
                          </p>
                          {storageBreakdown && (
                            <div className="settings-breakdown-grid">
                              <div className="settings-breakdown-box">
                                <span className="settings-stat-label">当前正文资源</span>
                                <strong style={{ fontSize: 14 }}>{storageBreakdown.active.count} 项 · {formatBytes(storageBreakdown.active.bytes)}</strong>
                              </div>
                              <div className="settings-breakdown-box">
                                <span className="settings-stat-label">回收站占用（{storageBreakdown.trashCount} 条）</span>
                                <strong style={{ fontSize: 14 }}>{storageBreakdown.trashOnly.count} 项 · {formatBytes(storageBreakdown.trashOnly.bytes)}</strong>
                              </div>
                              <div className="settings-breakdown-box">
                                <span className="settings-stat-label">历史快照占用（{storageBreakdown.revisionCount} 版）</span>
                                <strong style={{ fontSize: 14 }}>{storageBreakdown.historyOnly.count} 项 · {formatBytes(storageBreakdown.historyOnly.bytes)}</strong>
                              </div>
                              <div className="settings-breakdown-box">
                                <span className="settings-stat-label">可立即释放（孤立资源）</span>
                                <strong style={{ fontSize: 14 }}>{storageBreakdown.orphan.count} 项 · {formatBytes(storageBreakdown.orphan.bytes)}</strong>
                              </div>
                            </div>
                          )}
                          <div className="setting-row">
                            <span>页面历史快照保留时长</span>
                            <AppSelect
                              aria-label="页面历史快照保留时长"
                              className="settings-select"
                              value={historyRetention}
                              onChange={(e) => {
                                const next = saveHistoryRetentionDays(Number(e.target.value) as RetentionDays);
                                setHistoryRetention(next);
                                notify(next > 0 ? `已设为自动保留 ${next} 天内的分层历史快照` : '已设为永不自动清理历史快照');
                              }}
                            >
                              {RETENTION_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </AppSelect>
                          </div>
                          <div className="setting-row">
                            <span>回收站自动清理周期</span>
                            <AppSelect
                              aria-label="回收站自动清理周期"
                              className="settings-select"
                              value={trashRetention}
                              onChange={(e) => {
                                const next = saveTrashRetentionDays(Number(e.target.value) as RetentionDays);
                                setTrashRetention(next);
                                notify(next > 0 ? `回收站项目超过 ${next} 天后将自动彻底清理` : '已关闭回收站自动清理');
                              }}
                            >
                              {RETENTION_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </AppSelect>
                          </div>
                          <div className="button-row">
                            <button
                              type="button"
                              className="btn ghost"
                              onClick={async () => {
                                const ok = await confirmDialog({
                                  title: '清空全部页面历史版本',
                                  message: '将清空本机所有页面的历史版本快照，并立即释放仅被历史引用的旧图片与附件。当前所有笔记正文不受影响。确定继续吗？',
                                  confirmLabel: '清空全部历史',
                                  danger: true,
                                });
                                if (!ok) return;
                                try {
                                  const removedRevs = await clearAllPageRevisions();
                                  const removedAssets = await cleanupOrphanAssets();
                                  refreshStorageStats();
                                  notify(
                                    removedRevs > 0 || removedAssets > 0
                                      ? `已清空 ${removedRevs} 个历史快照，释放 ${removedAssets} 项闲置资源`
                                      : '当前没有可清空的历史版本',
                                  );
                                } catch (error) {
                                  notify(`清空历史失败：${(error as Error).message}`);
                                }
                              }}
                            >
                              <FluentIcon icon={Delete24Regular} size={15} /> 清空全部历史版本
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="settings-section-block">
                        <div className="settings-section-header">
                          <h3 className="settings-section-overline">备份与恢复</h3>
                        </div>
                        <div className="settings-card">
                          <p className="setting-note" style={{ margin: 0 }}>
                            用于整机迁移或离线防丢（完整保留自由画布排版与图片附件）。日常导出 Markdown / Word / HTML 请前往左侧「导入与导出」。
                          </p>
                          <div className="button-row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn primary"
                              disabled={backupBusy !== null}
                              onClick={() => { void handleExport(); }}
                            >
                              <FluentIcon icon={ArrowDownload24Regular} size={15} /> {backupBusy === 'export' ? '导出中…' : '导出备份'}
                            </button>
                            <button type="button" className="btn" disabled={backupBusy !== null} onClick={handleImport}>
                              <FluentIcon icon={ArrowUpload24Regular} size={15} /> {backupBusy === 'import' ? '恢复中…' : '从备份恢复'}
                            </button>
                            <button type="button" className="btn" onClick={() => { toggleSettings(false); toggleTrash(true); }}>
                              <FluentIcon icon={Delete24Regular} size={15} /> 最近删除（{trashCount} 项）
                            </button>
                          </div>

                          {importProgress && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} role="status" aria-live="polite">
                              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                                <span>{importProgress.label}</span>
                                <span>{importProgress.percent}%</span>
                              </div>
                              <div className="settings-progress-track">
                                <div
                                  className="settings-progress-fill"
                                  style={{ width: `${Math.min(100, Math.max(0, importProgress.percent))}%` }}
                                />
                              </div>
                            </div>
                          )}

                          {(isUsingNativeSqlite() || archives.length > 0) && (
                            <details className="settings-fold-details">
                              <summary className="settings-fold-summary">
                                <span>
                                  自动防丢保护
                                  <span style={{ fontWeight: 400, color: 'var(--text-secondary)', marginLeft: 8 }}>
                                    {isUsingNativeSqlite()
                                      ? `每日自动热备 ${rollingBackups.length} 份${archives.length > 0 ? ` · 替换前记录 ${archives.length} 条` : ''}`
                                      : `替换前记录 ${archives.length} 条`}
                                  </span>
                                </span>
                                <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-secondary)' }}>查看或恢复</span>
                              </summary>
                              <div className="settings-fold-body">
                                {isUsingNativeSqlite() && (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                      <div style={{ fontSize: 13, fontWeight: 600 }}>每日自动热备（最多保留 7 天）</div>
                                      <button
                                        type="button"
                                        className="btn compact"
                                        onClick={async () => {
                                          try {
                                            await openSqliteBackupsDir();
                                          } catch (error) {
                                            notify(`打开备份目录失败：${(error as Error).message}`);
                                          }
                                        }}
                                      >
                                        <FluentIcon icon={FolderOpen24Regular} size={14} /> 打开备份目录
                                      </button>
                                    </div>
                                    {rollingBackups.length === 0 ? (
                                      <p className="setting-note" style={{ margin: 0 }}>
                                        暂无热备文件（主库有笔记后，每天首次启动应用时会自动生成一份）。
                                      </p>
                                    ) : (
                                      rollingBackups.map((entry) => (
                                        <div className="button-row" key={entry.filename} style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
                                          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }} title={entry.filename}>
                                            {entry.dateLabel} · {formatBytes(entry.sizeBytes)}
                                          </span>
                                          <button
                                            type="button"
                                            className="btn compact"
                                            disabled={restoringRolling !== null}
                                            onClick={async () => {
                                              if (!(await confirmDialog({
                                                title: '恢复每日自动热备',
                                                message: `将把笔记恢复到 ${entry.dateLabel} 的自动热备（覆盖前会自动把当前主库另存为应急副本，不影响本地图片与附件）。恢复完成后应用会自动重新加载，确定继续吗？`,
                                                confirmLabel: '确定恢复',
                                                danger: true,
                                              }))) return;
                                              setRestoringRolling(entry.filename);
                                              try {
                                                await flushDb();
                                                await restoreSqliteRollingBackup(entry.filename);
                                                window.location.reload();
                                              } catch (error) {
                                                setRestoringRolling(null);
                                                notify(`恢复热备失败：${(error as Error).message}`);
                                              }
                                            }}
                                          >
                                            <FluentIcon icon={ArrowReset24Regular} size={14} /> {restoringRolling === entry.filename ? '恢复中…' : '一键恢复'}
                                          </button>
                                        </div>
                                      ))
                                    )}
                                  </div>
                                )}

                                {archives.length > 0 && (
                                  <div
                                    style={{
                                      ...(isUsingNativeSqlite() ? { borderTop: '1px solid var(--stroke)', paddingTop: 12 } : {}),
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 10,
                                    }}
                                  >
                                    <div style={{ fontSize: 13, fontWeight: 600 }}>替换前自动记录</div>
                                    {archives.map((archive) => (
                                      <div className="button-row" key={archive.id} style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
                                        <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                                          {new Date(archive.createdAt).toLocaleString('zh-CN')} · {archive.snapshot.pages.length} 页
                                        </span>
                                        <div style={{ display: 'flex', gap: 8 }}>
                                          <button
                                            type="button"
                                            className="btn compact"
                                            onClick={async () => {
                                              if (!(await confirmDialog({
                                                title: '恢复替换前记录',
                                                message: '恢复此记录会替换当前全部笔记，并先自动保存当前笔记的记录。确定继续吗？',
                                                confirmLabel: '确定恢复',
                                              }))) return;
                                              try {
                                                await useStore.getState().restoreArchive(archive.id);
                                                toggleSettings(false);
                                              } catch (error) {
                                                notify(`恢复失败：${(error as Error).message}`);
                                              }
                                            }}
                                          >
                                            <FluentIcon icon={ArrowReset24Regular} size={14} /> 恢复
                                          </button>
                                          <button
                                            type="button"
                                            className="btn compact danger"
                                            onClick={async () => {
                                              if (!(await confirmDialog({
                                                title: '删除替换前记录',
                                                message: `确定删除 ${new Date(archive.createdAt).toLocaleString('zh-CN')}（${archive.snapshot.pages.length} 页）的替换前记录吗？删除后无法恢复，不会影响当前正在使用的笔记。`,
                                                confirmLabel: '确定删除',
                                                danger: true,
                                              }))) return;
                                              try {
                                                await deleteArchive(archive.id);
                                                setArchives((prev) => prev.filter((item) => item.id !== archive.id));
                                                refreshStorageStats();
                                                notify('已删除该条记录');
                                              } catch (error) {
                                                notify(`删除失败：${(error as Error).message}`);
                                              }
                                            }}
                                          >
                                            <FluentIcon icon={Delete24Regular} size={14} /> 删除
                                          </button>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </details>
                          )}
                        </div>
                      </div>

                      <details className="settings-danger-details">
                        <summary className="settings-danger-summary">
                          <span>危险操作（清空全部本地笔记）</span>
                          <span style={{ fontSize: 12, fontWeight: 400 }}>点击展开</span>
                        </summary>
                        <div className="settings-danger-body">
                          <p className="setting-note" style={{ margin: 0 }}>
                            清空全部本地笔记将彻底删除本机所有笔记、历史版本、回收站、归档及本地附件，并重置为空白笔记本，此操作不可撤销，请谨慎操作。
                          </p>
                          <div className="button-row" style={{ flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn danger"
                              onClick={async () => {
                                if (!(await confirmDialog({
                                  title: '清空全部本地笔记',
                                  message: '将彻底删除本机所有笔记本、页面、历史版本、回收站、归档以及本地图片与附件，并重置为一个空白笔记本（不保留归档）。确定清空吗？',
                                  confirmLabel: '彻底清空',
                                  danger: true,
                                }))) return;
                                try {
                                  await useStore.getState().wipeAllLocalNotes();
                                  refreshStorageStats();
                                  toggleSettings(false);
                                } catch (error) {
                                  notify(`清空失败：${(error as Error).message}`);
                                }
                              }}
                            >
                              <FluentIcon icon={Delete24Regular} size={15} /> 清空全部本地笔记
                            </button>
                          </div>
                        </div>
                      </details>
                    </>
                  );
                })()}

                {activeTab === 'sync' && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">多端同步</h1>
                      <p className="settings-view-subtitle">
                        通过 OneDrive、坚果云 WebDAV、本地目录或局域网在多台设备间直连同步笔记。
                      </p>
                    </div>
                    <div className="settings-card">
                      <CloudSyncSection />
                    </div>
                  </>
                )}

                {activeTab === 'export' && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">导入与导出</h1>
                      <p className="settings-view-subtitle">
                        将笔记按层级导出为通用文档，或从 Obsidian、OneNote 及本地文件夹一键迁移。
                      </p>
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-section-header">
                        <h3 className="settings-section-overline">导出中心</h3>
                      </div>
                      <div className="settings-card">
                        <p className="setting-note" style={{ margin: 0 }}>
                          多页导出默认按「笔记本 / 分节 / 页面」拆分为独立文件打包。平时也可直接在左侧笔记本、分节或页面上右键 →「导出」快捷导出。
                        </p>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div className="setting-row" style={{ flexWrap: 'wrap', gap: 10 }}>
                            <span>导出范围</span>
                            <div className="segmented">
                              <button type="button" className={exportScope === 'page' ? 'is-on' : ''} disabled={!currentPage} onClick={() => setExportScope('page')}>
                                当前页面
                              </button>
                              <button type="button" className={exportScope === 'section' ? 'is-on' : ''} disabled={!currentSection || sectionPageCount === 0} onClick={() => setExportScope('section')}>
                                当前分节 ({sectionPageCount})
                              </button>
                              <button type="button" className={exportScope === 'notebook' ? 'is-on' : ''} disabled={!notebook || notebookPageCount === 0} onClick={() => setExportScope('notebook')}>
                                当前笔记本 ({notebookPageCount})
                              </button>
                              <button type="button" className={exportScope === 'all' ? 'is-on' : ''} disabled={pageCount === 0} onClick={() => setExportScope('all')}>
                                全部笔记本 ({notebookCount} 本)
                              </button>
                            </div>
                          </div>

                          <div className="setting-row" style={{ flexWrap: 'wrap', gap: 10 }}>
                            <span>导出格式</span>
                            <div className="segmented">
                              <button type="button" className={exportFormat === 'markdown' ? 'is-on' : ''} onClick={() => setExportFormat('markdown')}>
                                Markdown
                              </button>
                              <button type="button" className={exportFormat === 'word' ? 'is-on' : ''} onClick={() => setExportFormat('word')}>
                                Word (.docx)
                              </button>
                              <button type="button" className={exportFormat === 'html' ? 'is-on' : ''} onClick={() => setExportFormat('html')}>
                                HTML
                              </button>
                              <button
                                type="button"
                                className={exportFormat === 'pdf' ? 'is-on' : ''}
                                disabled={!currentPage}
                                onClick={() => { setExportScope('page'); setExportFormat('pdf'); }}
                              >
                                打印 / PDF
                              </button>
                            </div>
                          </div>

                          {exportScope !== 'page' && exportFormat !== 'pdf' && (
                            <div className="setting-row" style={{ flexWrap: 'wrap', gap: 10 }}>
                              <span>多页组织</span>
                              <div className="segmented">
                                <button type="button" className={exportLayout === 'tree' ? 'is-on' : ''} onClick={() => setExportLayout('tree')}>
                                  按层级独立文件（推荐）
                                </button>
                                <button type="button" className={exportLayout === 'merged' ? 'is-on' : ''} onClick={() => setExportLayout('merged')}>
                                  合并为单个文件
                                </button>
                              </div>
                            </div>
                          )}
                        </div>

                        <p className="setting-note" style={{ margin: 0 }}>
                          {exportFormat === 'pdf'
                            ? '调起系统打印面板，可直接另存为保留自由画布排版的 PDF。'
                            : exportScope === 'page'
                              ? (exportFormat === 'markdown'
                                ? '纯文字导出为单个 .md 文件；包含图片或附件时自动打包为带 assets/ 的 .zip。'
                                : exportFormat === 'word'
                                  ? '按阅读顺序整理为标准 .docx Word 文档，保留标题、表格与图片。'
                                  : '导出为独立 .html 文件，100% 保留自由画布排版与内嵌图片。')
                              : exportLayout === 'tree'
                                ? (exportFormat === 'markdown'
                                  ? '按「笔记本/分节/页面.md」目录结构打包为 .zip，根目录去重存放 assets/，解压可直接用 Obsidian / Typora 打开。'
                                  : exportFormat === 'word'
                                    ? '每篇笔记生成独立 .docx 文件并按分节归类打包为 .zip，不再把整本混成一个超长文档。'
                                    : '每篇笔记生成独立 .html，并自动附带带左侧目录导航与搜索的 index.html 离线知识库入口。')
                                : '将所选范围内的全部页面按分节顺序合并输出为单个文档，适合制作汇报合集或长手册。'}
                        </p>

                        {exportFormat !== 'pdf' && (
                          <details style={{ borderTop: '1px solid var(--stroke)', paddingTop: 10 }}>
                            <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
                              高级导出选项
                            </summary>
                            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                              {exportScope !== 'page' && exportLayout === 'tree' && (
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                                  <input type="checkbox" checked={exportNumberPrefix} onChange={(e) => setExportNumberPrefix(e.target.checked)} />
                                  <span>目录与文件名保留序号前缀（如 01_、02_），防止资源管理器打乱顺序</span>
                                </label>
                              )}
                              {exportFormat === 'markdown' && (
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                                  <input type="checkbox" checked={exportFrontmatter} onChange={(e) => setExportFrontmatter(e.target.checked)} />
                                  <span>在 Markdown 顶部写入 YAML Frontmatter 元数据（标题、分节、时间、标签）</span>
                                </label>
                              )}
                              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                                <input type="checkbox" checked={exportSkipLocked} onChange={(e) => setExportSkipLocked(e.target.checked)} />
                                <span>遇到未解锁的加密页面时自动跳过，不再弹窗询问</span>
                              </label>
                            </div>
                          </details>
                        )}

                        <div className="button-row">
                          <button
                            type="button"
                            className="btn primary"
                            disabled={exporting !== null || (exportScope === 'page' && !currentPage) || (exportScope === 'section' && sectionPageCount === 0) || (exportScope === 'notebook' && notebookPageCount === 0) || pageCount === 0}
                            onClick={() => runExport('文档', async () => {
                              try {
                                await runScopedExport({
                                  scope: exportScope,
                                  format: exportFormat,
                                  pageId: currentPage?.id,
                                  sectionId: currentSection?.id,
                                  notebookId: notebook?.id,
                                  options: {
                                    layout: exportLayout,
                                    numberPrefix: exportNumberPrefix,
                                    includeFrontmatter: exportFrontmatter,
                                    skipLocked: exportSkipLocked,
                                  },
                                });
                              } catch (error) {
                                notify(`导出失败：${(error as Error).message}`);
                              }
                            })}
                          >
                            <FluentIcon icon={ArrowDownload24Regular} size={15} /> {exporting ? '正在导出…' : '开始导出'}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-section-header">
                        <h3 className="settings-section-overline">导入与数据迁移</h3>
                      </div>
                      <div className="settings-card">
                        <p className="setting-note" style={{ margin: 0 }}>
                          支持单文件快捷建页（<code>.md / .docx / .html / .txt</code>），或通过「数据迁移中心」一键迁入 Obsidian 仓库、OneNote 云端 / 离线 <code>.one</code> 文件以及通用本地文档文件夹 / ZIP（兼容 Notion / Typora 导出包与星月笔记备份）。
                        </p>
                        <p className="setting-note" style={{ margin: 0 }}>
                          OneNote 迁移说明：<strong>云端直导</strong>对富文本、表格与图文排版还原度更高，但<strong>不支持导入手写笔迹</strong>且大图分节易触发微软接口限流；<strong>离线 <code>.one</code> / <code>.onepkg</code></strong> 完全本地高速解析、无限流，且<strong>支持导入手写笔迹（转为高清矢量图）</strong>，可按笔记类型搭配使用。
                        </p>
                        <div className="button-row" style={{ flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn"
                            disabled={importingBusy}
                            onClick={async () => {
                              const file = await pickFile('.md,.markdown,.txt,.html,.htm,.docx');
                              if (!file) return;
                              setImportingBusy(true);
                              try {
                                const res = await importSingleDocumentFile(file);
                                notify(
                                  res.mediaUsed > 0
                                    ? `已导入「${res.title}」（含 ${res.mediaUsed} 张图片）`
                                    : `已导入并创建页面「${res.title}」`,
                                );
                                toggleSettings(false);
                              } catch (error) {
                                notify(`导入失败：${(error as Error).message}`);
                              } finally {
                                setImportingBusy(false);
                              }
                            }}
                          >
                            <FluentIcon icon={DocumentText24Regular} size={15} /> 导入单个文档
                          </button>
                          <button type="button" className="btn primary" onClick={() => setMigrationModalTab('obsidian')}>
                            <FluentIcon icon={FolderOpen24Regular} size={15} /> Obsidian 仓库导入
                          </button>
                          <button type="button" className="btn" onClick={() => setMigrationModalTab('onenote-cloud')}>
                            <FluentIcon icon={Cloud24Regular} size={15} /> OneNote 云端直导
                          </button>
                          <button type="button" className="btn" onClick={() => setMigrationModalTab('onenote-offline')}>
                            <FluentIcon icon={DocumentText24Regular} size={15} /> OneNote 离线 .one
                          </button>
                          <button type="button" className="btn" onClick={() => setMigrationModalTab('generic')}>
                            <FluentIcon icon={ArrowUpload24Regular} size={15} /> 通用文件夹 / ZIP 导入
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                )}

                {activeTab === 'desktop' && isDesktop && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">桌面与更新</h1>
                      <p className="settings-view-subtitle">
                        配置开机启动、系统托盘行为、全局速记窗口与桌面端版本更新。
                      </p>
                    </div>
                    <div className="settings-card">
                      <DesktopIntegrationSection />
                    </div>
                  </>
                )}

                {activeTab === 'shortcuts' && (
                  <>
                    <div className="settings-view-header">
                      <h1 className="settings-view-title">快捷键与关于</h1>
                      <p className="settings-view-subtitle">
                        自定义常用操作快捷键，查看隐私加密承诺或导出脱敏诊断信息。
                      </p>
                    </div>

                    <ShortcutsSection />

                    <div className="settings-section-block">
                      <div className="settings-section-header">
                        <h3 className="settings-section-overline">关于星月笔记</h3>
                      </div>
                      <div className="settings-card">
                        <p className="setting-note" style={{ margin: 0 }}>
                          <strong>星月笔记 v{appVersion}</strong> —— 本地优先的自由画布双端笔记软件。
                        </p>
                        <p className="setting-note" style={{ margin: 0, lineHeight: 1.65 }}>
                          <strong>隐私与数据承诺：</strong>星月笔记不设云端账号体系，不收集、不上传任何笔记内容或使用遥测。你的笔记与附件默认仅保存在本机；启用多端同步后，数据仅在你本机与你自行选择的同步方式（局域网端到端加密直连 / 本地文件夹 / OneDrive / WebDAV）之间直连传输。网盘凭据与 AI API 密钥仅保存在本机系统安全存储中，不包含在备份导出或同步文件里。
                        </p>
                        <p className="setting-note" style={{ margin: 0, lineHeight: 1.65 }}>
                          <strong>密码锁真加密：</strong>分区与页面密码锁采用 PBKDF2-SHA256（10万次迭代）+ AES-256-GCM 端到端加密，受保护内容在本地数据库、备份与云端同步中均以密文存储，密钥仅在解锁期间驻留内存。
                        </p>
                        <div className="button-row">
                          <button
                            type="button"
                            className="btn"
                            onClick={async () => {
                              try {
                                const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
                                const autoState = getAutoSyncState();
                                const syncState = getSyncCoordinatorState();
                                const diagnostics = {
                                  app: '星月笔记 (XingYueNote)',
                                  version: appVersion,
                                  exportedAt: new Date().toISOString(),
                                  runtime: isTauriRuntime() ? 'desktop-tauri' : isCapacitorRuntime() ? 'mobile-capacitor' : 'web',
                                  platform: typeof navigator !== 'undefined' ? navigator.platform : 'unknown',
                                  language: typeof navigator !== 'undefined' ? navigator.language : 'unknown',
                                  stats: {
                                    notebooks: notebookCount,
                                    sections: allSections.length,
                                    pages: pageCount,
                                    blocks: blockCount,
                                    resources: resourceCount,
                                    trash: trashCount,
                                  },
                                  vault: vaultInfo
                                    ? { isCustom: vaultInfo.isCustom, fileCount: vaultInfo.fileCount, totalBytes: vaultInfo.totalBytes }
                                    : null,
                                  sync: {
                                    enabled: readSyncEnabled(),
                                    activeChannel: readActiveSyncChannel(),
                                    busy: syncState.busy,
                                    phase: syncState.phase,
                                    status: syncState.status,
                                    autoSyncPhase: autoState.phase,
                                    autoSyncLastError: autoState.lastError ?? null,
                                    autoSyncRetryCount: autoState.retryCount,
                                  },
                                };
                                const saved = await download(
                                  `xingyuenote-diagnostics-${stamp}.json`,
                                  JSON.stringify(diagnostics, null, 2),
                                );
                                notify(saved ? `诊断信息已保存到：${saved}` : '诊断信息已导出（不含任何笔记正文与密钥）');
                              } catch (error) {
                                notify(`导出诊断信息失败：${(error as Error).message}`);
                              }
                            }}
                          >
                            <FluentIcon icon={ArrowDownload24Regular} size={15} /> 导出诊断信息（不含笔记与密钥）
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </main>
      </div>
      {migrationModalTab && (
        <MigrationCenterModal
          initialTab={migrationModalTab}
          onClose={() => setMigrationModalTab(null)}
        />
      )}
    </div>
  );
}
