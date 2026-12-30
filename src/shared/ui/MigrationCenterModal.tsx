import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft24Regular,
  ArrowSync24Regular,
  ArrowUpload24Regular,
  Cloud24Regular,
  DocumentText24Regular,
  FolderOpen24Regular,
  Open24Regular,
  Search20Regular,
  SignOut24Regular,
} from '@fluentui/react-icons';
import {
  executeImportPlan,
  importSingleDocumentFile,
  pickNativeImportFolder,
  scanImportFolderFiles,
  scanImportZipFile,
  scanNativeImportFolder,
  type ImportExecutionResult,
  type ImportPlan,
  type ImportProgress,
} from '../../documentImport';
import {
  cancelDesktopOAuthLoopback,
  consumeBootOAuthCallback,
  listenDesktopOAuthLoopback,
  loadPendingPkceSession,
  startDesktopOAuthLoopback,
} from '../../oauthPkce';
import {
  clearOneNoteAuth,
  completeOneNoteAuth,
  fetchOneNoteCatalog,
  getCachedOneNoteCatalog,
  getOneNoteAuthState,
  getOneNoteRememberLogin,
  importOneNoteCloudSections,
  retryOneNoteFailedItems,
  setOneNoteRememberLogin,
  startOneNoteAuth,
  type OneNoteAuthState,
  type OneNoteCloudNotebook,
  type OneNoteImportResult,
} from '../../onenoteGraphImport';
import {
  cleanupOfflineImportStaging,
  importOfflineOneNoteManifest,
  pickOfflineOneNoteFile,
  pickOfflineOneNoteFolder,
  scanOfflineOneNoteManifest,
  type OfflineOneNoteScanManifest,
} from '../../onenoteOfflineImport';
import { isTauriRuntime, openExternalUrl } from '../../platform';
import { useStore } from '../../store';
import { pickFile } from '../../utils';
import { FluentIcon } from './FluentIcon';
import './Dialogs.css';
import './MigrationCenterModal.css';

export type MigrationTab = 'obsidian' | 'onenote-cloud' | 'onenote-offline' | 'generic';

const WARNINGS_COLLAPSE_LIMIT = 25;

function MigrationWarningsList({ warnings }: { warnings: string[] }) {
  const [expanded, setExpanded] = useState(false);
  if (warnings.length === 0) return null;
  const hiddenCount = warnings.length - WARNINGS_COLLAPSE_LIMIT;
  const visible = expanded || hiddenCount <= 0 ? warnings : warnings.slice(0, WARNINGS_COLLAPSE_LIMIT);
  return (
    <div className="migration-warnings">
      {visible.map((w, i) => (
        <div key={i}>· {w}</div>
      ))}
      {hiddenCount > 0 && (
        <button
          type="button"
          className="migration-warnings-toggle"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? '收起部分提示' : `展开其余 ${hiddenCount} 条提示（共 ${warnings.length} 条）`}
        </button>
      )}
    </div>
  );
}

interface MigrationCenterModalProps {
  initialTab?: MigrationTab;
  embedded?: boolean;
  onClose: () => void;
}

export function MigrationCenterModal({
  initialTab = 'onenote-cloud',
  embedded = false,
  onClose,
}: MigrationCenterModalProps) {
  const notify = useStore((s) => s.notify);
  const demoMode = useStore((s) => s.demoMode);
  const replacing = useStore((s) => s.replacing);
  const nativeDesktop = isTauriRuntime();

  const ensureWritableWorkspace = (): boolean => {
    if (demoMode) {
      setError('当前处于只读演示模式，无法执行导入，请先退出或重载进入正常模式');
      return false;
    }
    if (replacing) {
      setError('当前正在切换或恢复工作区数据，请稍候再执行导入');
      return false;
    }
    return true;
  };

  const [tab, setTab] = useState<MigrationTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogWarning, setCatalogWarning] = useState<string | null>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [targetMode, setTargetMode] = useState<'new-notebook' | 'current-notebook'>('new-notebook');
  const [notebookName, setNotebookName] = useState('');

  // Obsidian tab state
  const webFolderRef = useRef<HTMLInputElement>(null);
  const [obsidianPlan, setObsidianPlan] = useState<ImportPlan | null>(null);
  const [selectedObsidianSections, setSelectedObsidianSections] = useState<Set<string>>(new Set());
  const [obsidianReport, setObsidianReport] = useState<ImportExecutionResult | null>(null);

  // OneNote Cloud tab state
  const [auth, setAuth] = useState<OneNoteAuthState>(() => getOneNoteAuthState());
  const [authCallbackInput, setAuthCallbackInput] = useState('');
  const [waitingCallback, setWaitingCallback] = useState(false);
  const [loopbackListening, setLoopbackListening] = useState(false);
  const completingAuthRef = useRef(false);
  const importAbortRef = useRef<AbortController | null>(null);
  const catalogAbortRef = useRef<AbortController | null>(null);
  const [rememberOneNoteLogin, setRememberOneNoteLoginState] = useState(() => getOneNoteRememberLogin());
  const [skipCloudDuplicates, setSkipCloudDuplicates] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogStatus, setCatalogStatus] = useState('正在读取微软云端笔记本与分节目录…');
  const [cloudFilter, setCloudFilter] = useState('');
  const [cloudNotebooks, setCloudNotebooks] = useState<OneNoteCloudNotebook[]>(() => getCachedOneNoteCatalog() ?? []);
  const [selectedCloudSecIds, setSelectedCloudSecIds] = useState<Set<string>>(() => {
    const cached = getCachedOneNoteCatalog();
    const ids = new Set<string>();
    if (cached) {
      for (const nb of cached) {
        for (const s of nb.sections) ids.add(s.id);
      }
    }
    return ids;
  });
  const [cloudReport, setCloudReport] = useState<OneNoteImportResult | null>(null);

  // OneNote Offline tab state
  const [offlineResult, setOfflineResult] = useState<OfflineOneNoteScanManifest | null>(null);
  const [selectedOfflineSecIndices, setSelectedOfflineSecIndices] = useState<Set<number>>(new Set());
  const [offlineReport, setOfflineReport] = useState<OneNoteImportResult | null>(null);

  // Generic folder / ZIP tab state
  const genericFolderRef = useRef<HTMLInputElement>(null);
  const [genericPlan, setGenericPlan] = useState<ImportPlan | null>(null);
  const [genericReport, setGenericReport] = useState<ImportExecutionResult | null>(null);

  const isSignedIn = Boolean(auth.accessToken || auth.refreshToken);

  useEffect(() => {
    if (embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        catalogAbortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, embedded, onClose]);

  useEffect(() => {
    return () => {
      catalogAbortRef.current?.abort();
      importAbortRef.current?.abort();
      void cleanupOfflineImportStaging();
    };
  }, []);

  const loadCloudCatalog = async () => {
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    setCatalogLoading(true);
    setCatalogStatus('正在读取微软云端笔记本与分节目录…');
    setCatalogWarning(null);
    setError(null);
    setCloudReport(null);
    try {
      const catalog = await fetchOneNoteCatalog(controller.signal, setCatalogStatus, (warn) => {
        setCatalogWarning((prev) => (prev ? `${prev}；${warn}` : warn));
      });
      if (controller.signal.aborted) return;
      setCloudNotebooks(catalog);
      const allIds = new Set<string>();
      for (const nb of catalog) {
        for (const s of nb.sections) allIds.add(s.id);
      }
      setSelectedCloudSecIds(allIds);
      if (catalog.length === 1 && !notebookName) setNotebookName(catalog[0].displayName);
      else if (catalog.length > 0 && !notebookName) setNotebookName('OneNote 导入');
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (catalogAbortRef.current === controller) {
        catalogAbortRef.current = null;
        setCatalogLoading(false);
      }
    }
  };

  useEffect(() => {
    if (tab === 'onenote-cloud' && isSignedIn && cloudNotebooks.length === 0 && !busy && !catalogLoading && !catalogAbortRef.current) {
      void loadCloudCatalog();
    }
  }, [tab, isSignedIn]);

  // ---------- Obsidian Handlers ----------
  const handlePickObsidian = async () => {
    setError(null);
    setObsidianReport(null);
    if (nativeDesktop) {
      try {
        const dir = await pickNativeImportFolder('选择 Obsidian 仓库根目录文件夹');
        if (!dir) return;
        setBusy(true);
        const plan = await scanNativeImportFolder(dir);
        if (plan.pageCount === 0) {
          setError('所选文件夹中未找到可导入的笔记文档（支持 .md / .canvas / .docx / .html / .txt）');
          return;
        }
        setObsidianPlan(plan);
        setSelectedObsidianSections(new Set(plan.sections.map((s) => s.name)));
        setNotebookName(plan.sourceName);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    } else {
      webFolderRef.current?.click();
    }
  };

  const handleRunObsidianImport = async () => {
    if (!obsidianPlan || busy) return;
    if (!ensureWritableWorkspace()) return;
    if (selectedObsidianSections.size === 0) {
      setError('请至少勾选一个要迁移的分节');
      return;
    }
    const controller = new AbortController();
    importAbortRef.current = controller;
    setBusy(true);
    setError(null);
    setObsidianReport(null);
    try {
      const res = await executeImportPlan(obsidianPlan, {
        mode: targetMode,
        notebookName: notebookName.trim() || obsidianPlan.sourceName,
        selectedSections: Array.from(selectedObsidianSections),
        signal: controller.signal,
        onProgress: setProgress,
      });
      setObsidianReport(res);
      if (res.cancelled) {
        notify(`已停止迁移：已安全保存 ${res.pageCount} 篇笔记`);
      } else {
        notify(`Obsidian 迁移完成：${res.pageCount} 篇笔记${res.wikilinkCount > 0 ? `，重建 ${res.wikilinkCount} 条双链` : ''}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      importAbortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  // ---------- OneNote Cloud Handlers ----------
  const handleStartOneNoteLogin = async () => {
    setError(null);
    try {
      const url = await startOneNoteAuth();
      const pending = loadPendingPkceSession();
      let listening = false;
      let loopbackReason: string | undefined;
      if (nativeDesktop && pending) {
        const lb = await startDesktopOAuthLoopback(pending.redirectUri, pending.state);
        listening = lb.listening;
        loopbackReason = lb.reason;
      }
      setLoopbackListening(listening);
      setWaitingCallback(true);
      await openExternalUrl(url);
      notify(listening
        ? '已在浏览器打开微软登录页，同意授权后将自动返回星月笔记'
        : (loopbackReason || '已在浏览器打开微软登录页，请完成授权后粘贴回调地址'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCompleteOneNoteLogin = async (directCallbackUrl?: string) => {
    const rawCallback = (directCallbackUrl ?? authCallbackInput).trim();
    if (!rawCallback) {
      setError('请先粘贴浏览器回调地址或授权码');
      return;
    }
    if (completingAuthRef.current) return;
    completingAuthRef.current = true;
    setBusy(true);
    setError(null);
    let signedInOk = false;
    try {
      const next = await completeOneNoteAuth(rawCallback);
      void cancelDesktopOAuthLoopback();
      setAuth(next);
      setAuthCallbackInput('');
      setWaitingCallback(false);
      setLoopbackListening(false);
      notify(`已登录微软账号${next.accountEmail ? `：${next.accountEmail}` : ''}`);
      signedInOk = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      completingAuthRef.current = false;
      setBusy(false);
    }
    if (signedInOk) {
      void loadCloudCatalog();
    }
  };

  const handleLogoutOneNote = () => {
    catalogAbortRef.current?.abort();
    catalogAbortRef.current = null;
    void cancelDesktopOAuthLoopback();
    clearOneNoteAuth();
    setAuth(getOneNoteAuthState());
    setCloudNotebooks([]);
    setSelectedCloudSecIds(new Set());
    setCloudFilter('');
    setCloudReport(null);
    setCatalogLoading(false);
    setWaitingCallback(false);
    setLoopbackListening(false);
  };

  useEffect(() => {
    // Web / mobile boot callback & popup postMessage listener for provider === 'onenote'
    const bootCallback = consumeBootOAuthCallback('onenote');
    if (bootCallback) {
      if (bootCallback.error) {
        setError(`微软账号授权取消或失败：${bootCallback.errorDescription || bootCallback.error}`);
      } else if (bootCallback.code) {
        const query = `?code=${encodeURIComponent(bootCallback.code)}${bootCallback.state ? `&state=${encodeURIComponent(bootCallback.state)}` : ''}`;
        void handleCompleteOneNoteLogin(query);
      }
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        type?: string;
        provider?: 'onedrive' | 'onenote';
        code?: string;
        state?: string;
        error?: string;
        errorDescription?: string;
      };
      if (data?.type !== 'mynote-oauth-callback' || data.provider !== 'onenote') return;
      if (data.error) {
        setError(`微软账号授权取消或失败：${data.errorDescription || data.error}`);
        return;
      }
      if (data.code) {
        const query = `?code=${encodeURIComponent(data.code)}${data.state ? `&state=${encodeURIComponent(data.state)}` : ''}`;
        void handleCompleteOneNoteLogin(query);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!nativeDesktop) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenDesktopOAuthLoopback((payload) => {
      if (disposed) return;
      const pending = loadPendingPkceSession();
      if (pending?.provider !== 'onenote') return;
      void handleCompleteOneNoteLogin(payload.callbackUrl);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
      void cancelDesktopOAuthLoopback();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeDesktop]);

  const handleRunCloudImport = async () => {
    if (!ensureWritableWorkspace()) return;
    const sections = cloudNotebooks.flatMap((nb) => nb.sections.filter((s) => selectedCloudSecIds.has(s.id)));
    if (sections.length === 0) {
      setError('请至少勾选一个要导入的 OneNote 分节');
      return;
    }
    const controller = new AbortController();
    importAbortRef.current = controller;
    setBusy(true);
    setError(null);
    setCloudReport(null);
    try {
      const res = await importOneNoteCloudSections(
        {
          notebookName: notebookName.trim() || cloudNotebooks[0]?.displayName || 'OneNote 导入',
          sections,
          targetMode,
          skipDuplicates: targetMode === 'current-notebook' && skipCloudDuplicates,
          signal: controller.signal,
        },
        setProgress,
      );
      setCloudReport(res);
      if (res.cancelled) {
        notify(`已停止导入：已安全保存 ${res.sectionCount} 个分节、${res.pageCount} 篇笔记`);
      } else {
        notify(
          `OneNote 云端导入完成：${res.sectionCount} 个分节、${res.pageCount} 篇笔记${res.skippedCount ? `（跳过重复 ${res.skippedCount} 篇）` : ''}`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      importAbortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  const handleCancelCloudImport = () => {
    importAbortRef.current?.abort();
    notify('正在停止导入，完成当前步骤后立即停止…');
  };

  const handleContinueCloudImport = () => {
    setCloudReport(null);
    setError(null);
  };

  const handleRetryCloudFailed = async () => {
    if (!cloudReport?.failedItems?.length || busy) return;
    if (!ensureWritableWorkspace()) return;
    const controller = new AbortController();
    importAbortRef.current = controller;
    setBusy(true);
    setError(null);
    try {
      const res = await retryOneNoteFailedItems(cloudReport.failedItems, setProgress, controller.signal);
      const recoveredTotal = res.recoveredPages + res.recoveredMedia + res.recoveredAttachments;
      setCloudReport((prev) => prev ? {
        ...prev,
        mediaCount: prev.mediaCount + res.recoveredMedia,
        attachmentCount: prev.attachmentCount + res.recoveredAttachments,
        warnings: res.warnings,
        failedItems: res.remainingFailed,
      } : prev);
      if (res.remainingFailed.length === 0) {
        notify('重试完成，所有失败项已全部补齐');
      } else {
        notify(`重试完成：补齐 ${recoveredTotal} 项，仍有 ${res.remainingFailed.length} 项失败`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      importAbortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  // ---------- OneNote Offline Handlers ----------
  const handlePickOffline = async (kind: 'file' | 'folder') => {
    setError(null);
    setOfflineReport(null);
    try {
      const chosen = kind === 'file' ? await pickOfflineOneNoteFile() : await pickOfflineOneNoteFolder();
      if (!chosen) return;
      await cleanupOfflineImportStaging();
      setBusy(true);
      const manifest = await scanOfflineOneNoteManifest(chosen);
      setOfflineResult(manifest);
      setSelectedOfflineSecIndices(new Set(manifest.sections.map((_, idx) => idx)));
      setNotebookName(manifest.sourceName || 'OneNote 离线导入');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunOfflineImport = async () => {
    if (!ensureWritableWorkspace()) return;
    if (!offlineResult || selectedOfflineSecIndices.size === 0) {
      setError('请先扫描离线文件并勾选至少一个分节');
      return;
    }
    const controller = new AbortController();
    importAbortRef.current = controller;
    setBusy(true);
    setError(null);
    setOfflineReport(null);
    try {
      const res = await importOfflineOneNoteManifest(
        offlineResult,
        Array.from(selectedOfflineSecIndices).sort((a, b) => a - b),
        { targetMode, notebookName: notebookName.trim() || offlineResult.sourceName, signal: controller.signal },
        setProgress,
      );
      setOfflineReport(res);
      if (res.cancelled) {
        notify(`已停止离线导入：已安全保存 ${res.sectionCount} 个分节、${res.pageCount} 篇笔记`);
      } else {
        notify(`OneNote 离线导入完成：${res.sectionCount} 个分节、${res.pageCount} 篇笔记`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      importAbortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  // ---------- Generic Folder / ZIP Handlers ----------
  const handlePickGenericFolder = async () => {
    setError(null);
    setGenericReport(null);
    if (nativeDesktop) {
      try {
        const dir = await pickNativeImportFolder('选择要导入的本地笔记文件夹');
        if (!dir) return;
        setBusy(true);
        const plan = await scanNativeImportFolder(dir);
        if (plan.pageCount === 0) {
          setError('所选文件夹中未找到可导入的笔记文档（支持 .md / .docx / .html / .txt）');
          return;
        }
        setGenericPlan(plan);
        setNotebookName(plan.sourceName);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    } else {
      genericFolderRef.current?.click();
    }
  };

  const handlePickGenericZip = async () => {
    setError(null);
    setGenericReport(null);
    const file = await pickFile('.zip,application/zip');
    if (!file) return;
    setBusy(true);
    try {
      const plan = await scanImportZipFile(file);
      if (plan.pageCount === 0) {
        setError('压缩包中未找到可导入的笔记文档（支持 .md / .docx / .html / .txt）');
        return;
      }
      setGenericPlan(plan);
      setNotebookName(plan.sourceName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunGenericImport = async () => {
    if (!genericPlan || busy) return;
    if (!ensureWritableWorkspace()) return;
    const controller = new AbortController();
    importAbortRef.current = controller;
    setBusy(true);
    setError(null);
    setGenericReport(null);
    try {
      const res = await executeImportPlan(genericPlan, {
        mode: targetMode,
        notebookName: notebookName.trim() || genericPlan.sourceName,
        signal: controller.signal,
        onProgress: setProgress,
      });
      setGenericReport(res);
      if (res.cancelled) {
        notify(`已停止导入：已安全保存 ${res.sectionCount} 个分节、${res.pageCount} 篇笔记`);
      } else {
        notify(`批量导入完成：${res.sectionCount} 个分节、${res.pageCount} 篇笔记${res.mediaCount > 0 ? `、${res.mediaCount} 张图片` : ''}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      importAbortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  const pct = progress ? Math.min(100, Math.round((progress.current / Math.max(1, progress.total)) * 100)) : 0;

  const handlePickSingleDocument = async () => {
    if (!ensureWritableWorkspace()) return;
    const file = await pickFile('.md,.markdown,.txt,.html,.htm,.docx');
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const res = await importSingleDocumentFile(file);
      notify(
        res.mediaUsed > 0
          ? `已导入「${res.title}」（含 ${res.mediaUsed} 张图片）`
          : `已导入并创建页面「${res.title}」`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSafeClose = () => {
    if (busy) return;
    catalogAbortRef.current?.abort();
    onClose();
  };

  const tabsMarkup = (
    <div className={`migration-tabs${embedded ? ' is-embedded' : ''}`} role="tablist" aria-label="迁移来源">
      <div className="migration-tabs-inner">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'onenote-cloud'}
          className={`migration-tab ${tab === 'onenote-cloud' ? 'is-active' : ''}`}
          disabled={busy}
          onClick={() => { setTab('onenote-cloud'); setError(null); }}
        >
          <FluentIcon icon={Cloud24Regular} size={15} />
          <span>OneNote 云端</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'onenote-offline'}
          className={`migration-tab ${tab === 'onenote-offline' ? 'is-active' : ''}`}
          disabled={busy}
          onClick={() => { setTab('onenote-offline'); setError(null); }}
        >
          <FluentIcon icon={DocumentText24Regular} size={15} />
          <span>OneNote 离线 .one</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'obsidian'}
          className={`migration-tab ${tab === 'obsidian' ? 'is-active' : ''}`}
          disabled={busy}
          onClick={() => { setTab('obsidian'); setError(null); }}
        >
          <FluentIcon icon={FolderOpen24Regular} size={15} />
          <span>Obsidian 仓库</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'generic'}
          className={`migration-tab ${tab === 'generic' ? 'is-active' : ''}`}
          disabled={busy}
          onClick={() => { setTab('generic'); setError(null); }}
        >
          <FluentIcon icon={ArrowUpload24Regular} size={15} />
          <span>文档 / 文件夹 / ZIP</span>
        </button>
      </div>
    </div>
  );

  const migrationContent = (
    <div
      className={embedded ? 'migration-embedded' : `migration-page${nativeDesktop ? ' is-desktop' : ''}`}
      role="region"
      aria-label="数据迁移中心"
      onPointerDown={embedded ? undefined : (e) => e.stopPropagation()}
      onMouseDown={embedded ? undefined : (e) => e.stopPropagation()}
    >
      {!embedded && (
        <header className="migration-page-topbar">
          <div className="migration-page-topbar-left">
            <button
              type="button"
              className="migration-back-btn"
              disabled={busy}
              onClick={handleSafeClose}
            >
              <FluentIcon icon={ArrowLeft24Regular} size={15} />
              返回
            </button>
            <h2 className="migration-page-title">数据迁移中心</h2>
          </div>
          <div className="migration-page-topbar-right">
            <span className="migration-esc-hint">{busy ? '正在导入，可点击下方「停止导入」' : 'Esc 返回'}</span>
          </div>
        </header>
      )}

      {tabsMarkup}

      <div className={`migration-body${embedded ? ' is-embedded' : ''}`}>
        <div className="migration-body-inner">
          <input
            ref={genericFolderRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            {...({ webkitdirectory: '' } as Record<string, string>)}
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) {
                const plan = scanImportFolderFiles(files);
                if (plan.pageCount === 0) {
                  setError('所选文件夹中未找到可导入的笔记文档（支持 .md / .docx / .html / .txt）');
                } else {
                  setGenericPlan(plan);
                  setNotebookName(plan.sourceName);
                  setGenericReport(null);
                }
              }
              e.target.value = '';
            }}
          />
          <input
            ref={webFolderRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            {...({ webkitdirectory: '' } as Record<string, string>)}
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) {
                const plan = scanImportFolderFiles(files);
                if (plan.pageCount === 0) {
                  setError('所选文件夹中未找到可导入的笔记文档');
                } else {
                  setObsidianPlan(plan);
                  setSelectedObsidianSections(new Set(plan.sections.map((s) => s.name)));
                  setNotebookName(plan.sourceName);
                  setObsidianReport(null);
                }
              }
              e.target.value = '';
            }}
          />

          {error && (
            <div className="migration-error" role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ flex: 1, minWidth: 220 }}>{error}</span>
              {tab === 'onenote-cloud' && /429|限流/.test(error) && !busy && (
                <button
                  type="button"
                  className="btn compact"
                  onClick={() => {
                    setTab('onenote-offline');
                    setError(null);
                  }}
                >
                  切换到离线文件导入
                </button>
              )}
            </div>
          )}

          {/* ================= TAB 1: OBSIDIAN ================= */}
          {tab === 'obsidian' && (
            <>
              <div className="migration-card">
                <div className="migration-card-head">
                  <span className="migration-card-title">
                    选中 Obsidian 库根目录即可一键迁移
                    {obsidianPlan?.isObsidianVault && <span className="migration-badge">已识别 .obsidian 仓库</span>}
                  </span>
                  <button type="button" className="btn" disabled={busy} onClick={() => { void handlePickObsidian(); }}>
                    <FluentIcon icon={FolderOpen24Regular} size={15} />
                    {obsidianPlan ? '重新选择文件夹' : '选择 Obsidian 仓库文件夹'}
                  </button>
                </div>
                <p className="setting-note" style={{ margin: 0, lineHeight: 1.55 }}>
                  自动忽略 <code>.obsidian/</code> 与隐藏目录；1 级文件夹映射为分节，深层目录映射为嵌套子页面树；两阶段重建 <code>[[双链]]</code> 进入关系图谱，同步导入图片、附件、公式、折叠 Callout 与 <code>.canvas</code> 白板。
                </p>
                {obsidianPlan && (
                  <div className="migration-stats">
                    <span className="migration-stat-chip">分节 <strong>{obsidianPlan.sections.length}</strong></span>
                    <span className="migration-stat-chip">笔记 <strong>{obsidianPlan.pageCount}</strong></span>
                    <span className="migration-stat-chip">图片 <strong>{obsidianPlan.mediaCount}</strong></span>
                    <span className="migration-stat-chip">附件 <strong>{obsidianPlan.attachmentCount}</strong></span>
                    {obsidianPlan.canvasCount > 0 && (
                      <span className="migration-stat-chip">白板 <strong>{obsidianPlan.canvasCount}</strong></span>
                    )}
                  </div>
                )}
              </div>

              {obsidianPlan && !obsidianReport && (
                <div className="migration-card">
                  {obsidianPlan.truncated && (
                    <div className="migration-warnings">
                      · 检测到仓库文件数超过 20,000 个扫描上限，部分文件未被列出；建议按子文件夹分批迁移。
                    </div>
                  )}
                  {obsidianPlan.sections.length > 1 && (
                    <>
                      <div className="migration-card-head">
                        <span className="migration-card-title">勾选要迁移的分节</span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                          <span style={{ color: 'var(--text-tertiary)' }}>
                            已选 <strong style={{ color: 'var(--text)' }}>{selectedObsidianSections.size}</strong> / {obsidianPlan.sections.length} 个分节
                          </span>
                          <button
                            type="button"
                            className="migration-nb-link-btn"
                            disabled={busy}
                            onClick={() => {
                              const allOn = obsidianPlan.sections.every((s) => selectedObsidianSections.has(s.name));
                              setSelectedObsidianSections(
                                allOn ? new Set() : new Set(obsidianPlan.sections.map((s) => s.name)),
                              );
                            }}
                          >
                            {obsidianPlan.sections.every((s) => selectedObsidianSections.has(s.name)) ? '取消全选' : '全选'}
                          </button>
                        </div>
                      </div>
                      <div className="migration-check-list">
                        {obsidianPlan.sections.map((sec) => (
                          <label className="migration-check-item" key={sec.name}>
                            <span className="migration-check-left">
                              <input
                                type="checkbox"
                                checked={selectedObsidianSections.has(sec.name)}
                                disabled={busy}
                                onChange={() => {
                                  setSelectedObsidianSections((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(sec.name)) next.delete(sec.name);
                                    else next.add(sec.name);
                                    return next;
                                  });
                                }}
                              />
                              <span>{sec.name}</span>
                            </span>
                            <span className="migration-check-meta">{sec.pages.length} 页</span>
                          </label>
                        ))}
                      </div>
                    </>
                  )}
                  <div className="migration-field">
                    <span>导入目标</span>
                    <div className="segmented">
                      <button type="button" className={targetMode === 'new-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('new-notebook')}>
                        新建独立笔记本（推荐）
                      </button>
                      <button type="button" className={targetMode === 'current-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('current-notebook')}>
                        合并到当前笔记本
                      </button>
                    </div>
                  </div>
                  {targetMode === 'new-notebook' && (
                    <label className="migration-field">
                      <span>新笔记本名称</span>
                      <input className="migration-input" value={notebookName} disabled={busy} onChange={(e) => setNotebookName(e.target.value)} />
                    </label>
                  )}
                </div>
              )}

              {obsidianReport && (
                <div className="migration-report">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <strong>迁移完成</strong>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setObsidianReport(null);
                        setObsidianPlan(null);
                        setSelectedObsidianSections(new Set());
                        setError(null);
                      }}
                    >
                      继续导入其他仓库
                    </button>
                  </div>
                  <div className="migration-stats">
                    <span className="migration-stat-chip">分节 <strong>{obsidianReport.sectionCount}</strong></span>
                    <span className="migration-stat-chip">笔记 <strong>{obsidianReport.pageCount}</strong></span>
                    <span className="migration-stat-chip">双链重建 <strong>{obsidianReport.wikilinkCount}</strong></span>
                    <span className="migration-stat-chip">图片 <strong>{obsidianReport.mediaCount}</strong></span>
                    <span className="migration-stat-chip">附件 <strong>{obsidianReport.attachmentCount}</strong></span>
                    {obsidianReport.canvasCount > 0 && (
                      <span className="migration-stat-chip">白板 <strong>{obsidianReport.canvasCount}</strong></span>
                    )}
                  </div>
                  {obsidianReport.warnings.length > 0 && (
                    <MigrationWarningsList warnings={obsidianReport.warnings} />
                  )}
                </div>
              )}
            </>
          )}

          {/* ================= TAB 2: ONENOTE CLOUD ================= */}
          {tab === 'onenote-cloud' && (
            <>
              <div className="migration-card" style={{ padding: isSignedIn ? '11px 15px' : undefined }}>
                <div className="migration-card-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span className="migration-card-title">
                      {isSignedIn ? `已登录：${auth.accountEmail || '微软账号'}` : '登录微软账号直导 OneNote'}
                      <span className="migration-badge">仅申请 Notes.Read 只读</span>
                    </span>
                    {isSignedIn && (
                      <label className="setting-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={rememberOneNoteLogin}
                          disabled={busy || catalogLoading}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setRememberOneNoteLoginState(checked);
                            setOneNoteRememberLogin(checked);
                          }}
                        />
                        <span>记住登录态</span>
                      </label>
                    )}
                  </div>
                  {isSignedIn ? (
                    <div className="migration-actions">
                      <button
                        type="button"
                        className="btn"
                        disabled={busy || catalogLoading}
                        onClick={() => { void loadCloudCatalog(); }}
                      >
                        <span className={catalogLoading ? 'migration-spin' : undefined}>
                          <FluentIcon icon={ArrowSync24Regular} size={14} />
                        </span>
                        {catalogLoading ? '正在读取目录…' : '刷新目录'}
                      </button>
                      <button type="button" className="btn ghost" disabled={busy || catalogLoading} onClick={handleLogoutOneNote}>
                        <FluentIcon icon={SignOut24Regular} size={14} /> 退出
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="btn primary" disabled={busy} onClick={() => { void handleStartOneNoteLogin(); }}>
                      <FluentIcon icon={Open24Regular} size={14} /> 登录微软账号
                    </button>
                  )}
                </div>
                {!isSignedIn && (
                  <>
                    <label className="setting-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={rememberOneNoteLogin}
                        disabled={busy}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setRememberOneNoteLoginState(checked);
                          setOneNoteRememberLogin(checked);
                        }}
                      />
                      <span>记住微软登录态（使用系统安全凭据库加密保存，便于分批迁移）</span>
                    </label>
                    <p className="setting-note" style={{ margin: 0, lineHeight: 1.55 }}>
                      通过微软官方接口直连读取，可高保真还原富文本排版、表格、图片、标记与原始创建时间（不含手写笔迹；如需导入手写笔记或超大图文分节，可切换至「OneNote 离线文件」）。支持个人微软账号（Outlook / Hotmail / Live）与组织账号，仅申请只读权限 <code>Notes.Read</code>，绝不修改任何云端内容。
                    </p>
                    {(waitingCallback || authCallbackInput) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {waitingCallback && loopbackListening && (
                          <div className="setting-note" style={{ margin: 0, color: 'var(--accent-ink)' }}>
                            正在等待浏览器完成授权，授权后将自动返回星月笔记（如未自动跳转，也可在下方手动粘贴回调地址）
                          </div>
                        )}
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <input
                            className="migration-input"
                            style={{ flex: 1 }}
                            placeholder="授权完成后，粘贴浏览器地址栏的完整回调 URL 或 code"
                            value={authCallbackInput}
                            onChange={(e) => setAuthCallbackInput(e.target.value)}
                          />
                          <button type="button" className="btn primary" disabled={busy} onClick={() => { void handleCompleteOneNoteLogin(); }}>
                            完成授权
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              {isSignedIn && catalogLoading && !cloudReport && (
                <div className="migration-card is-grow">
                  <div className="migration-loading-banner" role="status" aria-live="polite" style={{ justifyContent: 'space-between' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <span className="migration-loading-ring" />
                      <span>{catalogStatus}</span>
                    </div>
                    <button
                      type="button"
                      className="btn compact ghost"
                      onClick={() => {
                        catalogAbortRef.current?.abort();
                        catalogAbortRef.current = null;
                        setCatalogLoading(false);
                      }}
                    >
                      取消读取
                    </button>
                  </div>
                  <div className="migration-skeleton-grid" aria-hidden="true">
                    <div className="migration-skeleton-line is-title" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line is-title" style={{ marginTop: 8 }} />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                    <div className="migration-skeleton-line" />
                  </div>
                </div>
              )}

              {isSignedIn && !catalogLoading && cloudNotebooks.length > 0 && !cloudReport && (
                <div className="migration-card is-grow">
                  <div className="migration-catalog-toolbar">
                    <span className="migration-card-title">勾选要导入的笔记本 / 分节</span>
                    <div className="migration-catalog-search">
                      <FluentIcon icon={Search20Regular} size={14} />
                      <input
                        type="text"
                        placeholder="快速筛选分节名称…"
                        value={cloudFilter}
                        onChange={(e) => setCloudFilter(e.target.value)}
                      />
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      已选 <strong style={{ color: 'var(--text)' }}>{selectedCloudSecIds.size}</strong> 个分节
                    </span>
                  </div>
                  {catalogWarning && (
                    <div className="migration-tip-inline" style={{ background: 'rgba(245, 158, 11, 0.1)', borderColor: 'rgba(245, 158, 11, 0.35)', color: 'var(--text)' }}>
                      注意：{catalogWarning}
                    </div>
                  )}
                  <div className="migration-tip-inline">
                    提示：云端直导<strong>不支持导入 OneNote 手写笔迹</strong>，且受密码保护的分区会被微软接口自动隐藏或跳过（加密分区需先在 OneNote 中解除密码）。<br />
                    建议：含手写笔迹的分节，或「网页收藏 / 网页剪辑」等包含大量高清图、易触发微软限流（HTTP 429）的分节，建议改用「OneNote 离线文件」导入（支持手写笔迹且无限流），或先跳过、单独分批导入；新收藏网页推荐直接使用星月网页剪辑插件。
                  </div>
                  <div className="migration-section-scroll">
                    {(() => {
                      const q = cloudFilter.trim().toLowerCase();
                      const rendered = cloudNotebooks
                        .map((nb) => {
                          const visibleSections = nb.sections.filter(
                            (s) => !q || s.label.toLowerCase().includes(q) || nb.displayName.toLowerCase().includes(q),
                          );
                          if (visibleSections.length === 0) return null;
                          const nbIds = visibleSections.map((s) => s.id);
                          const allOn = nbIds.every((id) => selectedCloudSecIds.has(id));
                          return (
                            <div key={nb.id}>
                              <div className="migration-nb-group-head">
                                <span className="migration-nb-group-title">
                                  <span>{nb.displayName}</span>
                                  <span className="migration-nb-count">{visibleSections.length} 个分节</span>
                                </span>
                                <button
                                  type="button"
                                  className="migration-nb-link-btn"
                                  onClick={() => {
                                    setSelectedCloudSecIds((prev) => {
                                      const next = new Set(prev);
                                      for (const id of nbIds) {
                                        if (allOn) next.delete(id);
                                        else next.add(id);
                                      }
                                      return next;
                                    });
                                  }}
                                >
                                  {allOn ? '取消全选' : '全选本本'}
                                </button>
                              </div>
                              <div className="migration-sec-grid">
                                {visibleSections.map((sec) => {
                                  const checked = selectedCloudSecIds.has(sec.id);
                                  return (
                                    <label
                                      className={`migration-sec-item${checked ? ' is-checked' : ''}`}
                                      key={sec.id}
                                      title={sec.label}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => {
                                          setSelectedCloudSecIds((prev) => {
                                            const next = new Set(prev);
                                            if (next.has(sec.id)) next.delete(sec.id);
                                            else next.add(sec.id);
                                            return next;
                                          });
                                        }}
                                      />
                                      <span>{sec.label}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })
                        .filter(Boolean);
                      return rendered.length > 0 ? rendered : (
                        <div style={{ padding: 28, textAlign: 'center', fontSize: 13, color: 'var(--text-tertiary)' }}>
                          没有匹配「{cloudFilter.trim()}」的分节
                        </div>
                      );
                    })()}
                  </div>
                  <div className="migration-target-bar">
                    <div className="segmented">
                      <button type="button" className={targetMode === 'new-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('new-notebook')}>
                        新建独立笔记本（推荐）
                      </button>
                      <button type="button" className={targetMode === 'current-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('current-notebook')}>
                        合并到当前笔记本
                      </button>
                    </div>
                    {targetMode === 'new-notebook' ? (
                      <input
                        className="migration-input"
                        value={notebookName}
                        disabled={busy}
                        placeholder="输入新笔记本名称"
                        onChange={(e) => setNotebookName(e.target.value)}
                      />
                    ) : (
                      <label className="setting-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={skipCloudDuplicates}
                          disabled={busy}
                          onChange={(e) => setSkipCloudDuplicates(e.target.checked)}
                        />
                        <span>跳过当前笔记本中已导入的同名分节与页面（断点续导防重复，并自动原地补齐此前下载失败的占位页）</span>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {cloudReport && (
                <div className="migration-report">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <strong>{cloudReport.cancelled ? 'OneNote 云端导入已停止' : 'OneNote 云端导入完成'}</strong>
                    <div className="migration-actions">
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={handleContinueCloudImport}
                      >
                        继续导入其他分节
                      </button>
                      {(cloudReport.failedItems?.length ?? 0) > 0 && (
                        <button
                          type="button"
                          className="btn primary"
                          disabled={busy}
                          onClick={() => { void handleRetryCloudFailed(); }}
                        >
                          <FluentIcon icon={ArrowSync24Regular} size={14} />
                          一键重试失败项（{cloudReport.failedItems?.length ?? 0}）
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="migration-stats">
                    <span className="migration-stat-chip">分节 <strong>{cloudReport.sectionCount}</strong></span>
                    <span className="migration-stat-chip">页面 <strong>{cloudReport.pageCount}</strong></span>
                    <span className="migration-stat-chip">图片 <strong>{cloudReport.mediaCount}</strong></span>
                    <span className="migration-stat-chip">附件 <strong>{cloudReport.attachmentCount}</strong></span>
                    {(cloudReport.skippedCount ?? 0) > 0 && (
                      <span className="migration-stat-chip">跳过重复 <strong>{cloudReport.skippedCount}</strong></span>
                    )}
                  </div>
                  {cloudReport.warnings.length > 0 && (
                    <MigrationWarningsList warnings={cloudReport.warnings} />
                  )}
                </div>
              )}
            </>
          )}

          {/* ================= TAB 3: ONENOTE OFFLINE ================= */}
          {tab === 'onenote-offline' && (
            <>
              <div className="migration-card">
                <div className="migration-card-head">
                  <span className="migration-card-title">
                    本地原生解析 .one / .onepkg / .onetoc2
                    <span className="migration-badge">完全离线 · 无需 Office</span>
                  </span>
                </div>
                {nativeDesktop ? (
                  <>
                    <p className="setting-note" style={{ margin: 0, lineHeight: 1.55 }}>
                      内置纯 Rust <code>onenote_parser</code> 引擎，直接离线还原自由画布坐标、富文本格式、待办清单、表格、图片、附件与手写墨迹 SVG。
                    </p>
                    <div className="migration-actions">
                      <button type="button" className="btn primary" disabled={busy} onClick={() => { void handlePickOffline('file'); }}>
                        <FluentIcon icon={DocumentText24Regular} size={14} /> 选择 .one / .onepkg / .onetoc2 文件
                      </button>
                      <button type="button" className="btn" disabled={busy} onClick={() => { void handlePickOffline('folder'); }}>
                        <FluentIcon icon={FolderOpen24Regular} size={14} /> 选择 OneNote 笔记本文件夹
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="setting-note" style={{ margin: 0, lineHeight: 1.55 }}>
                    离线二进制 <code>.one / .onepkg</code> 解析依赖 PC 桌面客户端。当前为网页/移动端环境，请切换到「OneNote 云端账号」页签直接登录导入。
                  </p>
                )}
              </div>

              {offlineResult && !offlineReport && (
                <div className="migration-card">
                  <div className="migration-card-head">
                    <span className="migration-card-title">{offlineResult.sourceName}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      共 {offlineResult.sections.length} 个分节 · 已选 {selectedOfflineSecIndices.size} 个
                    </span>
                  </div>
                  {offlineResult.warnings.length > 0 && (
                    <MigrationWarningsList warnings={offlineResult.warnings} />
                  )}
                  <div className="migration-check-list">
                    {offlineResult.sections.map((sec, idx) => (
                      <label className="migration-check-item" key={`${sec.name}-${idx}`}>
                        <span className="migration-check-left">
                          <input
                            type="checkbox"
                            checked={selectedOfflineSecIndices.has(idx)}
                            onChange={() => {
                              setSelectedOfflineSecIndices((prev) => {
                                const next = new Set(prev);
                                if (next.has(idx)) next.delete(idx);
                                else next.add(idx);
                                return next;
                              });
                            }}
                          />
                          <span>{sec.name}</span>
                        </span>
                        <span className="migration-check-meta">
                          {sec.sizeBytes >= 1024 * 1024
                            ? `${(sec.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                            : `${Math.max(1, Math.round(sec.sizeBytes / 1024))} KB`}
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="migration-field">
                    <span>导入目标</span>
                    <div className="segmented">
                      <button type="button" className={targetMode === 'new-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('new-notebook')}>
                        新建独立笔记本（推荐）
                      </button>
                      <button type="button" className={targetMode === 'current-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('current-notebook')}>
                        合并到当前笔记本
                      </button>
                    </div>
                  </div>
                  {targetMode === 'new-notebook' && (
                    <label className="migration-field">
                      <span>新笔记本名称</span>
                      <input className="migration-input" value={notebookName} disabled={busy} onChange={(e) => setNotebookName(e.target.value)} />
                    </label>
                  )}
                </div>
              )}

              {offlineReport && (
                <div className="migration-report">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <strong>OneNote 离线导入完成</strong>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setOfflineReport(null);
                        setOfflineResult(null);
                        setSelectedOfflineSecIndices(new Set());
                        setError(null);
                      }}
                    >
                      继续导入其他文件
                    </button>
                  </div>
                  <div className="migration-stats">
                    <span className="migration-stat-chip">分节 <strong>{offlineReport.sectionCount}</strong></span>
                    <span className="migration-stat-chip">页面 <strong>{offlineReport.pageCount}</strong></span>
                    <span className="migration-stat-chip">图片 <strong>{offlineReport.mediaCount}</strong></span>
                    <span className="migration-stat-chip">附件 <strong>{offlineReport.attachmentCount}</strong></span>
                  </div>
                  {offlineReport.warnings.length > 0 && (
                    <MigrationWarningsList warnings={offlineReport.warnings} />
                  )}
                </div>
              )}
            </>
          )}

          {/* ================= TAB 4: GENERIC FOLDER / ZIP ================= */}
          {tab === 'generic' && (
            <>
              <div className="migration-card">
                <div className="migration-card-head">
                  <span className="migration-card-title">
                    把本地笔记目录或导出 ZIP 还原为分节与页面
                  </span>
                  <div className="migration-format-badges" aria-label="支持的文件格式">
                    <span className="migration-format-pill">.md</span>
                    <span className="migration-format-pill">.docx</span>
                    <span className="migration-format-pill">.html</span>
                    <span className="migration-format-pill">.txt</span>
                  </div>
                </div>
                <p className="setting-note" style={{ margin: 0, lineHeight: 1.55 }}>
                  适用于 <strong>星月笔记导出包、Notion 导出 ZIP、Typora 笔记目录</strong> 或普通文档文件夹；自动跳过隐藏目录并把相对路径引用到的图片存入本地附件库。
                </p>
                <div className="migration-tree-guide" aria-label="目录映射规则">
                  <div className="migration-tree-title">目录结构 → 星月笔记映射规则</div>
                  <div className="migration-tree-row">
                    <span>我的笔记库/</span>
                    <span className="migration-tree-note">→ 新建独立笔记本</span>
                  </div>
                  <div className="migration-tree-row indent-1">
                    <span>├── 工作笔记/</span>
                    <span className="migration-tree-note">→ 1 级目录映射为「分节」</span>
                  </div>
                  <div className="migration-tree-row indent-2">
                    <span>├── 周报.md</span>
                    <span className="migration-tree-note is-ok">→ 导入为页面</span>
                  </div>
                  <div className="migration-tree-row indent-2">
                    <span>└── 项目A/架构.docx</span>
                    <span className="migration-tree-note is-ok">→ 映射为嵌套子页面树</span>
                  </div>
                  <div className="migration-tree-row indent-1">
                    <span>└── assets/image.png</span>
                    <span className="migration-tree-note is-muted">→ 自动去重收入本地图片库</span>
                  </div>
                </div>
                <div className="migration-actions" style={{ flexWrap: 'wrap' }}>
                  <button type="button" className="btn" disabled={busy} onClick={() => { void handlePickSingleDocument(); }}>
                    <FluentIcon icon={DocumentText24Regular} size={14} /> 导入单个文档
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => { void handlePickGenericFolder(); }}>
                    <FluentIcon icon={FolderOpen24Regular} size={14} /> 选择本地文件夹
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => { void handlePickGenericZip(); }}>
                    <FluentIcon icon={ArrowUpload24Regular} size={14} /> 选择 ZIP 压缩包
                  </button>
                </div>
                {genericPlan && (
                  <div className="migration-stats">
                    <span className="migration-stat-chip">来源 <strong>{genericPlan.sourceName}</strong></span>
                    <span className="migration-stat-chip">分节 <strong>{genericPlan.sections.length}</strong></span>
                    <span className="migration-stat-chip">笔记 <strong>{genericPlan.pageCount}</strong></span>
                    <span className="migration-stat-chip">图片 <strong>{genericPlan.mediaCount}</strong></span>
                    {genericPlan.skippedCount > 0 && (
                      <span className="migration-stat-chip">已忽略 <strong>{genericPlan.skippedCount}</strong></span>
                    )}
                  </div>
                )}
              </div>

              {genericPlan && !genericReport && (
                <div className="migration-card">
                  <div className="migration-field">
                    <span>导入目标</span>
                    <div className="segmented">
                      <button type="button" className={targetMode === 'new-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('new-notebook')}>
                        新建独立笔记本（推荐）
                      </button>
                      <button type="button" className={targetMode === 'current-notebook' ? 'is-on' : ''} disabled={busy} onClick={() => setTargetMode('current-notebook')}>
                        合并到当前笔记本
                      </button>
                    </div>
                  </div>
                  {targetMode === 'new-notebook' && (
                    <label className="migration-field">
                      <span>新笔记本名称</span>
                      <input className="migration-input" value={notebookName} disabled={busy} onChange={(e) => setNotebookName(e.target.value)} />
                    </label>
                  )}
                </div>
              )}

              {genericReport && (
                <div className="migration-report">
                  <strong>批量导入完成</strong>
                  <div className="migration-stats">
                    <span className="migration-stat-chip">分节 <strong>{genericReport.sectionCount}</strong></span>
                    <span className="migration-stat-chip">笔记 <strong>{genericReport.pageCount}</strong></span>
                    <span className="migration-stat-chip">图片 <strong>{genericReport.mediaCount}</strong></span>
                    <span className="migration-stat-chip">附件 <strong>{genericReport.attachmentCount}</strong></span>
                  </div>
                  {genericReport.warnings.length > 0 && (
                    <MigrationWarningsList warnings={genericReport.warnings} />
                  )}
                </div>
              )}
            </>
          )}

          {progress && (
            <div className="migration-progress" role="status" aria-live="polite">
              <div className="migration-progress-head">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {progress.phase}{progress.detail ? `：${progress.detail}` : ''}
                </span>
                <span style={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{pct}%</span>
              </div>
              <div className="migration-progress-track">
                <div className="migration-progress-bar" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
        </div>
      </div>

      <footer className={`migration-foot${embedded ? ' is-embedded' : ''}`}>
        <div className="migration-foot-inner">
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            所有导入仅在本地执行，绝不修改源文件夹或云端原笔记。
          </span>
          <div className="migration-actions">
            {!embedded && (
              <button type="button" className="btn" disabled={busy} onClick={handleSafeClose}>
                {obsidianReport || cloudReport || offlineReport || genericReport ? '完成返回' : '返回'}
              </button>
            )}
            {busy && importAbortRef.current && (
              <button type="button" className="btn" onClick={handleCancelCloudImport}>
                停止导入
              </button>
            )}
            {tab === 'obsidian' && obsidianPlan && !obsidianReport && (
              <button type="button" className="btn primary" disabled={busy || selectedObsidianSections.size === 0} onClick={() => { void handleRunObsidianImport(); }}>
                {busy ? '正在迁移…' : obsidianPlan.sections.length > 1 ? `开始迁移 (${selectedObsidianSections.size})` : '开始迁移 Obsidian'}
              </button>
            )}
            {tab === 'onenote-cloud' && isSignedIn && !cloudReport && (catalogLoading || cloudNotebooks.length > 0) && (
              <button
                type="button"
                className="btn primary"
                disabled={busy || catalogLoading || selectedCloudSecIds.size === 0}
                onClick={() => { void handleRunCloudImport(); }}
              >
                {catalogLoading ? '读取目录中…' : busy ? '正在导入…' : `开始导入 (${selectedCloudSecIds.size})`}
              </button>
            )}
            {tab === 'onenote-offline' && offlineResult && !offlineReport && (
              <button type="button" className="btn primary" disabled={busy || selectedOfflineSecIndices.size === 0} onClick={() => { void handleRunOfflineImport(); }}>
                {busy ? '正在导入…' : `开始导入 (${selectedOfflineSecIndices.size})`}
              </button>
            )}
            {tab === 'generic' && genericPlan && !genericReport && (
              <button type="button" className="btn primary" disabled={busy} onClick={() => { void handleRunGenericImport(); }}>
                {busy ? '正在导入…' : '开始批量导入'}
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );

  return embedded ? migrationContent : createPortal(migrationContent, document.body);
}
