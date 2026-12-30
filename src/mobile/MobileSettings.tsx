import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  Archive24Regular,
  ArrowDownload24Regular,
  ArrowSync24Regular,
  ArrowUpload24Regular,
  BookOpen24Regular,
  ChevronLeft24Regular,
  ChevronRight24Regular,
  Cloud24Regular,
  DarkTheme24Filled,
  DarkTheme24Regular,
  Delete24Regular,
  DocumentAdd24Regular,
  HardDrive24Regular,
  WeatherMoon24Filled,
  WeatherMoon24Regular,
  WeatherSunny24Filled,
  WeatherSunny24Regular,
  type FluentIcon as FluentIconComponent,
} from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { version as appVersion } from '../../package.json';
import {
  checkForAppUpdate,
  DOMESTIC_DOWNLOAD_PASSCODE,
  openDomesticDownloadPage,
  openUpdateModal,
} from '../appUpdater';
import { AppSelect } from '../shared/ui/AppSelect';
import { confirmDialog } from '../shared/ui/ConfirmDialog';
import { ErrorBoundary } from '../shared/ui/ErrorBoundary';
import {
  clearAllPageRevisions,
  cleanupOrphanAssets,
  deleteArchive,
  getStorageBreakdown,
  listAssets,
  loadArchives,
  loadTrash,
  runAutoStorageMaintenance,
  storageEstimate,
  type NotebookArchive,
  type StorageBreakdown,
} from '../db';
import {
  readHistoryRetentionDays,
  readTrashRetentionDays,
  RETENTION_OPTIONS,
  saveHistoryRetentionDays,
  saveTrashRetentionDays,
  type RetentionDays,
} from '../storageRetention';
import { exportSnapshotJSON, useStore } from '../store';
import { download } from '../utils';
import './MobileSettings.css';

const CloudSyncSection = lazy(() => import('../features/settings/CloudSyncSection').then(({ CloudSyncSection }) => ({ default: CloudSyncSection })));

const THEMES = [
  { value: 'light', label: '浅色', Icon: WeatherSunny24Regular, FilledIcon: WeatherSunny24Filled },
  { value: 'dark', label: '深色', Icon: WeatherMoon24Regular, FilledIcon: WeatherMoon24Filled },
  { value: 'system', label: '跟随系统', Icon: DarkTheme24Regular, FilledIcon: DarkTheme24Filled },
] as const;

const ACCENTS = [
  { value: 'blue', label: '晨露晴蓝', swatch: '#2c7be5' },
  { value: 'mint', label: '鼠尾草青', swatch: '#139a7d' },
  { value: 'coral', label: '珊瑚蜜桃', swatch: '#ea664e' },
  { value: 'graphite', label: '极简石墨', swatch: '#22262e' },
  { value: 'violet', label: '云雾薰衣', swatch: '#5e6ad2' },
  { value: 'gold', label: '琥珀奶油', swatch: '#e09f24' },
] as const;

export interface MobileSettingsProps {
  open: boolean;
  onClose: () => void;
}

function SettingsSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="mobile-settings-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function ActionRow({ icon: Icon, label, note, disabled, danger, onClick, buttonRef }: {
  icon: FluentIconComponent;
  label: string;
  note?: string;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const noteId = useId();
  return (
    <button ref={buttonRef} type="button" className={`mobile-settings-action${danger ? ' is-danger' : ''}`} aria-label={label} aria-describedby={note ? noteId : undefined}
      disabled={disabled} onClick={onClick}>
      <span className="mobile-settings-action-icon">
        <FluentIcon icon={Icon} size={20} />
      </span>
      <span className="mobile-settings-action-copy">
        <span className="mobile-settings-action-label">{label}</span>
        {note && <span id={noteId} className="mobile-settings-note">{note}</span>}
      </span>
      <FluentIcon icon={ChevronRight24Regular} size={17} className="mobile-settings-chevron" />
    </button>
  );
}

function formatStorageUsage(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function MobileSettings({ open, onClose }: MobileSettingsProps) {
  // Unmount only the view; returning to the list from sync preserves its scroll position.
  return open ? <MobileSettingsScreen onClose={onClose} /> : null;
}

function MobileSettingsScreen({ onClose }: Pick<MobileSettingsProps, 'onClose'>) {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const accent = useStore((s) => s.accent);
  const setAccent = useStore((s) => s.setAccent);
  const accentAutoRotate = useStore((s) => s.accentAutoRotate);
  const setAccentAutoRotate = useStore((s) => s.setAccentAutoRotate);
  const accentRotateIntervalHours = useStore((s) => s.accentRotateIntervalHours);
  const setAccentRotateIntervalHours = useStore((s) => s.setAccentRotateIntervalHours);
  const pageCount = useStore((s) => s.pages.length);
  const demoMode = useStore((s) => s.demoMode);
  const notify = useStore((s) => s.notify);

  const [initialSync] = useState<boolean>(() => {
    try {
      if (sessionStorage.getItem('mynote.settings.pendingTab') === 'sync') {
        sessionStorage.removeItem('mynote.settings.pendingTab');
        return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  });
  const [view, setView] = useState<'settings' | 'sync'>(initialSync ? 'sync' : 'settings');
  const [syncMounted, setSyncMounted] = useState(initialSync);
  const [usage, setUsage] = useState<number | null>(null);
  const [storageBreakdown, setStorageBreakdown] = useState<StorageBreakdown | null>(null);
  const [historyRetention, setHistoryRetention] = useState<RetentionDays>(readHistoryRetentionDays);
  const [trashRetention, setTrashRetention] = useState<RetentionDays>(readTrashRetentionDays);
  const [archives, setArchives] = useState<NotebookArchive[]>([]);
  const [working, setWorking] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{ label: string; percent: number } | null>(null);
  const workingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const syncEntryRef = useRef<HTMLButtonElement>(null);
  const backupPickerRef = useRef<HTMLInputElement>(null);
  const documentPickerRef = useRef<HTMLInputElement>(null);
  const visitedSync = useRef(initialSync);
  const nested = view === 'sync';

  useEffect(() => {
    const onOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail === 'sync') {
        try { sessionStorage.removeItem('mynote.settings.pendingTab'); } catch { /* ignore */ }
        setSyncMounted(true);
        setView('sync');
      }
    };
    window.addEventListener('xingyuenote:open-settings-tab', onOpenTab);
    return () => window.removeEventListener('xingyuenote:open-settings-tab', onOpenTab);
  }, []);

  useEffect(() => {
    let alive = true;
    void storageEstimate().then((estimate) => {
      if (alive) setUsage(estimate?.usage ?? null);
    }).catch(() => { /* The estimate is optional. */ });
    if (!demoMode) {
      void getStorageBreakdown().then((bd) => {
        if (alive) setStorageBreakdown(bd);
      }).catch(() => {});
      void loadArchives().then((items) => {
        if (alive) setArchives(items);
      }).catch(() => { if (alive) notify('无法读取本地归档'); });
    }
    return () => { alive = false; };
  }, [demoMode, notify]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backRef.current?.focus({ preventScroll: true });
    return () => { requestAnimationFrame(() => {
      if (document.activeElement === document.body && previous?.isConnected && !previous.closest('[inert]')) {
        previous.focus({ preventScroll: true });
      }
    }); };
  }, []);

  useEffect(() => {
    if (nested) {
      visitedSync.current = true;
      backRef.current?.focus({ preventScroll: true });
    } else if (visitedSync.current) {
      syncEntryRef.current?.focus({ preventScroll: true });
    }
  }, [nested]);

  const goBack = () => {
    if (nested) setView('settings');
    else onClose();
  };

  const runDataAction = (label: string, task: () => Promise<void>) => {
    if (workingRef.current) return;
    workingRef.current = true;
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setWorking(label);
    void task().catch((error: unknown) => {
      notify(`${label}失败：${error instanceof Error ? error.message : String(error)}`);
    }).finally(() => {
      workingRef.current = false;
      setWorking(null);
      // A file picker or confirmation may leave focus on the document body.
      requestAnimationFrame(() => {
        if (origin?.isConnected && document.activeElement === document.body) origin.focus({ preventScroll: true });
      });
    });
  };

  const exportBackup = (full: boolean) => {
    const label = full ? '导出完整灾备' : '导出备份';
    runDataAction(label, async () => {
      const store = useStore.getState();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const contents = full ? await store.exportFullJSON() : await store.exportJSON();
      await download(`xingyuenote-${full ? 'full-' : ''}backup-${stamp}.json`, contents);
      notify(full ? '完整灾备已导出，不含云端凭据' : '备份已导出，不含回收站、历史、归档及云端凭据');
    });
  };

  const importBackup = (file: File) => runDataAction('导入备份', async () => {
    setImportProgress({ label: '正在读取备份文件…', percent: 2 });
    try {
      const raw = await file.text();
      const { prepareBackup } = await import('../backup');
      const prepared = await prepareBackup(raw, await listAssets(), (p) => {
        setImportProgress({ label: p.label, percent: p.percent });
      });
      const { notebooks, pages, blocks } = prepared.snapshot;
      // Navigation away while the picker or verification is running must not reveal a late replacement prompt.
      if (!rootRef.current) return;
      if (!(await confirmDialog({
        title: '确认导入备份',
        message: `已校验 ${notebooks.length} 个笔记本、${pages.length} 页、${blocks.length} 个内容块。导入将替换当前全部笔记，并先保存替换前的本地归档。`,
        confirmLabel: '确认导入',
        danger: true,
      }))) return;
      const store = useStore.getState();
      if (store.replacing) throw new Error('另一项笔记替换正在进行，请稍后再试');
      await store.importJSON(raw, prepared, (p) => {
        setImportProgress({ label: p.label, percent: p.percent });
      });
      const isLargeBackup = raw.length >= 16 * 1024 * 1024 || prepared.assets.length >= 30;
      if (rootRef.current) onClose();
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
    } finally {
      setImportProgress(null);
    }
  });

  const importDocument = (file: File) => runDataAction('导入文档', async () => {
    const { importDocumentFileToPage } = await import('../markdownImport');
    const store = useStore.getState();
    if (!rootRef.current) return;
    const { pageId, title } = await importDocumentFileToPage(file, store);
    if (!pageId) throw new Error('当前分区无法新建页面');
    store.notify(`已导入并创建页面「${title}」`);
    store.requestMobileOpenPage(pageId);
    if (rootRef.current) onClose();
  });

  const cleanAssets = () => runDataAction('清理未使用资源', async () => {
    if (!(await confirmDialog({
      title: '清理未使用资源与过期历史',
      message: '将按保留策略清理过期回收站、过期或孤立页面历史，并释放不再被引用的本地图片与附件。清理后不可撤销。',
      confirmLabel: '确认清理',
      danger: true,
    }))) return;
    const res = await runAutoStorageMaintenance();
    if (res.purgedTrash > 0) {
      const freshTrash = await loadTrash().catch(() => null);
      if (freshTrash) useStore.setState({ trash: freshTrash });
    }
    const parts: string[] = [];
    if (res.purgedTrash > 0) parts.push(`过期回收站 ${res.purgedTrash} 项`);
    if (res.prunedRevisions > 0) parts.push(`过期/孤立历史 ${res.prunedRevisions} 个`);
    if (res.removedAssets > 0) parts.push(`未使用资源 ${res.removedAssets} 项`);
    notify(parts.length > 0 ? `已清理：${parts.join('，')}` : '没有需要清理的过期历史或未使用资源');
    void storageEstimate().then((estimate) => setUsage(estimate?.usage ?? null)).catch(() => {});
    void getStorageBreakdown().then(setStorageBreakdown).catch(() => {});
  });

  const clearAllHistory = () => runDataAction('清空全部历史版本', async () => {
    if (!(await confirmDialog({
      title: '清空全部历史版本',
      message: '将清空本机所有页面的历史快照，并立即释放仅被历史引用的旧图片与附件。当前所有笔记正文不受影响。',
      confirmLabel: '清空全部历史',
      danger: true,
    }))) return;
    const removedRevs = await clearAllPageRevisions();
    const removedAssets = await cleanupOrphanAssets();
    notify(
      removedRevs > 0 || removedAssets > 0
        ? `已清空 ${removedRevs} 个历史快照，释放 ${removedAssets} 项闲置资源`
        : '当前没有可清空的历史版本',
    );
    void storageEstimate().then((estimate) => setUsage(estimate?.usage ?? null)).catch(() => {});
    void getStorageBreakdown().then(setStorageBreakdown).catch(() => {});
  });

  const wipeAllNotes = () => runDataAction('清空全部本地笔记', async () => {
    if (!(await confirmDialog({
      title: '清空全部本地笔记',
      message: '将彻底清空本机所有笔记本、页面、回收站、历史快照、归档与附件文件，并重置为一个空白笔记本。此操作不可撤销。',
      confirmLabel: '彻底清空',
      danger: true,
    }))) return;
    const store = useStore.getState();
    if (store.replacing) throw new Error('另一项笔记替换正在进行，请稍后再试');
    await store.wipeAllLocalNotes();
    if (rootRef.current) onClose();
  });

  return (
    <div
      className="mobile-settings-screen"
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-settings-title"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          goBack();
        } else if (event.key === 'Tab') {
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary',
          )).filter((element) => element.getClientRects().length > 0);
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}
    >
      <header className="mobile-settings-header">
        <div className="mobile-settings-header-inner">
          <button
            type="button"
            ref={backRef}
            className="mobile-circle-btn mobile-settings-back"
            data-mobile-settings-back
            data-dialog-close
            aria-label={nested ? '返回设置' : '关闭设置'}
            onClick={goBack}
          >
            <FluentIcon icon={ChevronLeft24Regular} size={22} />
          </button>
          <h1 id="mobile-settings-title">{nested ? '同步' : '设置'}</h1>
        </div>
      </header>

      <div className="mobile-settings-scroll" hidden={nested}>
        <div className="mobile-settings-content">
          <SettingsSection id="mobile-settings-appearance" title="外观与编辑">
            <div className="mobile-settings-card mobile-settings-preferences">
              <div className="mobile-settings-preference">
                <h3 id="mobile-settings-theme-label">主题</h3>
                <div className="mobile-settings-options" role="group" aria-labelledby="mobile-settings-theme-label">
                  {THEMES.map(({ value, label, Icon, FilledIcon }) => (
                    <button type="button" key={value} aria-pressed={theme === value} onClick={() => setTheme(value)}>
                      <FluentIcon icon={Icon} filledIcon={FilledIcon} active={theme === value} size={17} /> {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mobile-settings-preference">
                <h3 id="mobile-settings-accent-label">主题色</h3>
                <div className="mobile-settings-options" role="group" aria-labelledby="mobile-settings-accent-label">
                  {ACCENTS.map(({ value, label, swatch }) => (
                    <button type="button" key={value} aria-pressed={accent === value} onClick={() => setAccent(value)}>
                      <span className="mobile-settings-swatch" style={{ backgroundColor: swatch }} aria-hidden="true" /> {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mobile-settings-preference mobile-settings-rotate-row">
                <div className="mobile-settings-rotate-head">
                  <div>
                    <h3>自动定期切换主题色</h3>
                    <p className="mobile-settings-note">按设定周期在预设主题色间柔和轮换</p>
                  </div>
                  <button
                    type="button"
                    className={`switch ${accentAutoRotate ? 'is-on' : ''}`}
                    role="switch"
                    aria-checked={accentAutoRotate}
                    aria-pressed={accentAutoRotate}
                    aria-label="自动定期切换主题色"
                    onClick={() => setAccentAutoRotate(!accentAutoRotate)}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>
                {accentAutoRotate && (
                  <div className="mobile-settings-options" role="group" aria-label="自动切换周期">
                    {([[4, '4 小时'], [8, '8 小时'], [12, '12 小时'], [24, '每天']] as const).map(([hours, label]) => (
                      <button
                        key={hours}
                        type="button"
                        aria-pressed={accentRotateIntervalHours === hours}
                        onClick={() => setAccentRotateIntervalHours(hours)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </SettingsSection>

          <SettingsSection id="mobile-settings-sync" title="同步">
            <div className="mobile-settings-card">
              <ActionRow icon={Cloud24Regular} label="多端同步" note="OneDrive、WebDAV / 坚果云、局域网扫码直连"
                buttonRef={syncEntryRef} onClick={() => { setSyncMounted(true); setView('sync'); }} />
            </div>
          </SettingsSection>

          <SettingsSection id="mobile-settings-data" title="数据与备份">
            <div className="mobile-settings-card">
              <div className="mobile-settings-storage">
                <FluentIcon icon={HardDrive24Regular} size={19} />
                <span>本地存储</span>
                <span>{pageCount} 页{usage !== null ? ` · 约 ${formatStorageUsage(usage)}` : ''}</span>
              </div>
              <ActionRow icon={ArrowDownload24Regular} label="导出备份" note="当前笔记与资源，可用于迁移" disabled={Boolean(working)} onClick={() => exportBackup(false)} />
              <ActionRow icon={Archive24Regular} label="导出完整灾备" note="另含回收站、页面历史、归档与模板" disabled={demoMode || Boolean(working)} onClick={() => exportBackup(true)} />
              <ActionRow icon={ArrowUpload24Regular} label="导入备份" note="校验文件后可替换当前笔记" disabled={demoMode || Boolean(working)} onClick={() => backupPickerRef.current?.click()} />
              <ActionRow icon={DocumentAdd24Regular} label="导入文档建页" note="Markdown、纯文本或 HTML" disabled={demoMode || Boolean(working)} onClick={() => documentPickerRef.current?.click()} />
              <ActionRow icon={Delete24Regular} label="最近删除" note="查看或恢复删除的笔记" onClick={() => useStore.getState().toggleTrash(true)} />
              {!demoMode && (
                <ActionRow icon={Delete24Regular} label="清空全部本地笔记" note="彻底清空全部笔记、历史、归档与附件并重置为空白" danger
                  disabled={Boolean(working)} onClick={wipeAllNotes} />
              )}
            </div>
            <input type="file" ref={backupPickerRef} accept="application/json,.json" hidden onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) importBackup(file);
            }} />
            <input type="file" ref={documentPickerRef} accept=".md,.markdown,.txt,.html,.htm" hidden onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) importDocument(file);
            }} />
            {importProgress ? (
              <div className="mobile-settings-card" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }} role="status" aria-live="polite">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>{importProgress.label}</span>
                  <span>{importProgress.percent}%</span>
                </div>
                <div style={{ height: 6, borderRadius: 999, background: 'var(--stroke)', overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${Math.min(100, Math.max(0, importProgress.percent))}%`, background: 'var(--accent)', transition: 'width 140ms ease' }} />
                </div>
              </div>
            ) : working ? (
              <div className="mobile-settings-note mobile-settings-progress" role="status">正在处理：{working}…</div>
            ) : null}
            {archives.length > 0 && (
              <details className="mobile-settings-card mobile-settings-archives">
                <summary>替换前归档 <span>{archives.length} 个</span></summary>
                {archives.map((archive) => (
                  <div key={archive.id} className="mobile-settings-archive">
                    <p>{new Date(archive.createdAt).toLocaleString('zh-CN')} · {archive.snapshot.pages.length} 页</p>
                    <div className="mobile-settings-options">
                      <button type="button" disabled={Boolean(working)} onClick={() => runDataAction('导出归档', async () => {
                        const json = await exportSnapshotJSON(archive.snapshot, archive.trash?.length ? { trash: archive.trash } : undefined);
                        await download(`xingyuenote-archive-${archive.id}.json`, json);
                        notify('归档已导出，可通过「导入备份」恢复');
                      })}>导出归档</button>
                      <button type="button" disabled={Boolean(working)} onClick={() => runDataAction('恢复归档', async () => {
                        if (!(await confirmDialog({
                          title: '恢复本地归档',
                          message: '恢复此归档会替换当前全部笔记，并先保存当前笔记的本地归档。确定继续吗？',
                          confirmLabel: '确定恢复',
                          danger: true,
                        }))) return;
                        await useStore.getState().restoreArchive(archive.id);
                        if (rootRef.current) onClose();
                      })}>恢复归档</button>
                      <button type="button" disabled={Boolean(working)} onClick={() => runDataAction('删除归档', async () => {
                        if (!(await confirmDialog({
                          title: '删除本地归档',
                          message: `确定删除 ${new Date(archive.createdAt).toLocaleString('zh-CN')}（${archive.snapshot.pages.length} 页）的替换前归档吗？删除后无法恢复，不会影响当前笔记。`,
                          confirmLabel: '确定删除',
                          danger: true,
                        }))) return;
                        await deleteArchive(archive.id);
                        setArchives((prev) => prev.filter((item) => item.id !== archive.id));
                        const bd = await getStorageBreakdown().catch(() => null);
                        if (bd && rootRef.current) setStorageBreakdown(bd);
                        notify('已删除该条本地归档');
                      })}>删除</button>
                    </div>
                  </div>
                ))}
              </details>
            )}
            {!demoMode && (
              <details className="mobile-settings-card mobile-settings-archives mobile-settings-maintenance">
                <summary>存储占用与保留策略</summary>
                {storageBreakdown && (
                  <p className="mobile-settings-note" style={{ margin: '6px 0 10px', lineHeight: 1.6 }}>
                    正文资源 {storageBreakdown.active.count} 项（{formatStorageUsage(storageBreakdown.active.bytes)}） ·
                    回收站 {storageBreakdown.trashOnly.count} 项（{formatStorageUsage(storageBreakdown.trashOnly.bytes)}） ·
                    历史快照 {storageBreakdown.revisionCount} 版/{storageBreakdown.historyOnly.count} 项（{formatStorageUsage(storageBreakdown.historyOnly.bytes)}） ·
                    可释放 {storageBreakdown.orphan.count} 项（{formatStorageUsage(storageBreakdown.orphan.bytes)}）
                  </p>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 13 }}>历史快照保留</span>
                  <AppSelect
                    aria-label="历史快照保留"
                    value={historyRetention}
                    onChange={(e) => {
                      const next = saveHistoryRetentionDays(Number(e.target.value) as RetentionDays);
                      setHistoryRetention(next);
                      notify(next > 0 ? `已设为自动保留 ${next} 天内的分层历史` : '已设为永不自动清理历史');
                    }}
                  >
                    {RETENTION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </AppSelect>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <span style={{ fontSize: 13 }}>回收站自动清理</span>
                  <AppSelect
                    aria-label="回收站自动清理"
                    value={trashRetention}
                    onChange={(e) => {
                      const next = saveTrashRetentionDays(Number(e.target.value) as RetentionDays);
                      setTrashRetention(next);
                      notify(next > 0 ? `回收站超过 ${next} 天将自动清理` : '已关闭回收站自动清理');
                    }}
                  >
                    {RETENTION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </AppSelect>
                </div>
                <ActionRow icon={Delete24Regular} label="清理未使用资源与过期历史" note="自动清理过期回收站、历史及闲置图片附件"
                  disabled={Boolean(working)} onClick={cleanAssets} />
                <ActionRow icon={Delete24Regular} label="清空全部历史版本" note="立即释放被历史快照占用的旧图片与附件" danger
                  disabled={Boolean(working)} onClick={clearAllHistory} />
              </details>
            )}
          </SettingsSection>

          <SettingsSection id="mobile-settings-about" title="关于">
            <div className="mobile-settings-card mobile-settings-about">
              <div className="mobile-settings-app-mark">
                <FluentIcon icon={BookOpen24Regular} size={22} />
              </div>
              <div>
                <h3>星月笔记 <span>v{appVersion}</span></h3>
                <p className="mobile-settings-note">笔记保存在本机。启用云同步后，同步内容也会发送到所选服务。请定期在设备之外保留备份。</p>
              </div>
            </div>
            <ActionRow
              icon={ArrowSync24Regular}
              label="检查更新"
              note={`当前版本 v${appVersion} · 从官方 GitHub Releases 获取新版`}
              disabled={Boolean(working)}
              onClick={() => runDataAction('检查更新', async () => {
                const info = await checkForAppUpdate();
                if (!info.available) {
                  notify(`当前已是最新版本（v${info.currentVersion}）`);
                  return;
                }
                openUpdateModal(info);
              })}
            />
            <ActionRow
              icon={ArrowDownload24Regular}
              label="国内网盘下载"
              note={`蓝奏云免登录直下 · 提取码 ${DOMESTIC_DOWNLOAD_PASSCODE}（点击自动复制并打开）`}
              onClick={() => {
                void openDomesticDownloadPage().then((copied) => {
                  notify(
                    copied
                      ? `已打开国内网盘，提取码 ${DOMESTIC_DOWNLOAD_PASSCODE} 已复制到剪贴板`
                      : `已打开国内网盘（提取码：${DOMESTIC_DOWNLOAD_PASSCODE}）`,
                  );
                });
              }}
            />
          </SettingsSection>
        </div>
      </div>

      <div className="mobile-settings-scroll" hidden={!nested}>
        <div className="mobile-settings-content mobile-settings-cloud">
          {syncMounted && (
            <ErrorBoundary fallback={() => (
              <p className="mobile-settings-note" role="alert">无法加载同步设置。可以返回其他设置，或重新打开应用后再试。</p>
            )}>
              <Suspense fallback={<p className="mobile-settings-note" role="status">正在加载同步设置…</p>}>
                <CloudSyncSection />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
      </div>
    </div>
  );
}
