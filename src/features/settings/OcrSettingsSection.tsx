import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Delete24Regular,
  FolderOpen24Regular,
  ScanText24Regular,
} from '@fluentui/react-icons';
import { AppSelect } from '../../shared/ui/AppSelect';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { isTauriRuntime, openExternalUrl } from '../../platform';
import { useStore } from '../../store';
import {
  collectBatchOcrTargets,
  runBatchOcr,
  type BatchOcrMode,
  type BatchOcrProgress,
} from '../ocr/batchOcr';
import {
  getRapidOcrStatus,
  installRapidOcrFromDir,
  openRapidOcrDir,
  removeRapidOcr,
  type RapidOcrStatus,
} from '../ocr/imageOcr';
import { updateOcrConfig, useOcrConfig, type OcrEnginePreference } from '../ocr/ocrConfig';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const ENGINE_OPTIONS: { value: OcrEnginePreference; label: string; desc: string }[] = [
  {
    value: 'auto',
    label: '自动优先高精度（推荐）',
    desc: '已安装 RapidOCR 离线包时优先使用，未安装时自动使用 Windows 系统离线识别。',
  },
  {
    value: 'winrt',
    label: '仅 Windows 系统离线识别（免离线包）',
    desc: '无需额外下载，零体积占用，支持图内搜索定位高亮，便于对比测试无离线包效果。',
  },
  {
    value: 'rapidocr',
    label: '仅 RapidOCR 高精度离线包（PaddleOCR）',
    desc: '中文、中英混排、模糊截图与密集 PDF 识别准确度最高，需先导入 RapidOCR-json 离线包。',
  },
  {
    value: 'ai-vision',
    label: '视觉 AI 大模型',
    desc: '使用「AI 助手」中已配置的视觉模型，适合复杂图表与手写公式（需联网，不输出图内坐标）。',
  },
];

export function OcrSettingsSection() {
  const cfg = useOcrConfig();
  const notify = useStore((s) => s.notify);
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const blocks = useStore((s) => s.blocks);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const readMode = useStore((s) => s.readMode);
  const demoMode = useStore((s) => s.demoMode);
  const desktop = isTauriRuntime();
  const [rapidStatus, setRapidStatus] = useState<RapidOcrStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [importPath, setImportPath] = useState('');

  // Batch OCR state
  const [batchNotebookId, setBatchNotebookId] = useState<string>('all');
  const [batchSectionId, setBatchSectionId] = useState<string>('all');
  const [batchMode, setBatchMode] = useState<BatchOcrMode>('missing');
  const [includePdf, setIncludePdf] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchOcrProgress | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);

  const refreshStatus = async () => {
    if (!desktop) return;
    const st = await getRapidOcrStatus();
    setRapidStatus(st);
  };

  useEffect(() => {
    void refreshStatus();
  }, [desktop]);

  useEffect(() => {
    void useStore.getState().ensureAllBlocksLoaded();
    return () => {
      batchAbortRef.current?.abort();
    };
  }, []);

  const availableSections = useMemo(
    () => (batchNotebookId === 'all' ? sections : sections.filter((s) => s.notebookId === batchNotebookId)),
    [batchNotebookId, sections],
  );

  useEffect(() => {
    if (batchSectionId !== 'all' && !availableSections.some((s) => s.id === batchSectionId)) {
      setBatchSectionId('all');
    }
  }, [availableSections, batchSectionId]);

  const batchScan = useMemo(
    () => collectBatchOcrTargets({
      blocks,
      pages,
      sections,
      unlockedIds,
      notebookId: batchNotebookId,
      sectionId: batchSectionId,
      includePdfPrintouts: includePdf,
      mode: batchMode,
    }),
    [blocks, pages, sections, unlockedIds, batchNotebookId, batchSectionId, includePdf, batchMode],
  );

  const handleStartBatchOcr = async () => {
    if (batchRunning || readMode || demoMode) return;
    if (batchScan.targets.length === 0) {
      notify('当前范围内没有需要识别的图片');
      return;
    }
    const controller = new AbortController();
    batchAbortRef.current = controller;
    setBatchRunning(true);
    setBatchProgress({
      done: 0,
      total: batchScan.targets.length,
      succeeded: 0,
      empty: 0,
      failed: 0,
      currentPageTitle: batchScan.targets[0]?.pageTitle ?? '',
      cancelled: false,
    });
    try {
      const result = await runBatchOcr(batchScan.targets, {
        signal: controller.signal,
        onProgress: (p) => setBatchProgress(p),
      });
      setBatchProgress(result);
      if (result.cancelled) {
        notify(`已停止批量识别：已完成 ${result.done}/${result.total} 张（成功 ${result.succeeded} 张）`);
      } else {
        notify(`批量识别完成：共处理 ${result.done} 张，识别出文字 ${result.succeeded} 张${result.failed > 0 ? `，失败 ${result.failed} 张` : ''}`);
      }
    } finally {
      batchAbortRef.current = null;
      setBatchRunning(false);
    }
  };

  const handleImport = async () => {
    const trimmed = importPath.trim();
    if (!trimmed) {
      notify('请先输入已解压的 RapidOCR-json 文件夹路径');
      return;
    }
    setBusy(true);
    try {
      const next = await installRapidOcrFromDir(trimmed);
      setRapidStatus(next);
      setImportPath('');
      notify('已成功导入 RapidOCR 高精度离线包');
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入离线包失败');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setBusy(true);
    try {
      const next = await removeRapidOcr();
      setRapidStatus(next);
      notify('已卸载 RapidOCR 离线包，当前将使用 Windows 系统自带识别');
    } catch (err) {
      notify(err instanceof Error ? err.message : '卸载离线包失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="settings-section-block">
        <div className="settings-section-header">
          <h3 className="settings-section-overline">识别引擎与自动策略</h3>
        </div>
        <div className="settings-list-card">
          <div className="settings-row-item is-stacked">
            <div className="settings-row-info">
              <div className="settings-row-title">识别引擎选择</div>
              <div className="settings-row-desc">
                {ENGINE_OPTIONS.find((o) => o.value === cfg.engine)?.desc}
              </div>
            </div>
            <AppSelect
              aria-label="OCR 识别引擎选择"
              className="settings-select is-full"
              value={cfg.engine}
              onChange={(e) => updateOcrConfig({ engine: e.target.value as OcrEnginePreference })}
            >
              {ENGINE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </AppSelect>
          </div>

          <div className="settings-row-item">
            <div className="settings-row-info">
              <div className="settings-row-title">图片粘贴后后台自动离线识别</div>
              <div className="settings-row-desc">插入或粘贴图片后自动提取文字与位置坐标，便于后续全文检索与图内高亮</div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className={`switch ${cfg.autoOcrOnPaste ? 'is-on' : ''}`}
                onClick={() => updateOcrConfig({ autoOcrOnPaste: !cfg.autoOcrOnPaste })}
                role="switch"
                aria-pressed={cfg.autoOcrOnPaste}
                aria-checked={cfg.autoOcrOnPaste}
                aria-label="图片粘贴后后台自动离线识别"
              >
                <span className="switch-knob" />
              </button>
            </div>
          </div>

          <div className="settings-row-item">
            <div className="settings-row-info">
              <div className="settings-row-title">本地离线识别失败时允许回退视觉 AI 模型</div>
              <div className="settings-row-desc">仅在本地引擎报错或无法提取时，尝试调用已在「AI 助手」中配置的视觉模型</div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className={`switch ${cfg.allowAiFallback ? 'is-on' : ''}`}
                onClick={() => updateOcrConfig({ allowAiFallback: !cfg.allowAiFallback })}
                role="switch"
                aria-pressed={cfg.allowAiFallback}
                aria-checked={cfg.allowAiFallback}
                aria-label="本地离线识别失败时允许回退视觉 AI 模型"
              >
                <span className="switch-knob" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {desktop && (
        <div className="settings-section-block">
          <div className="settings-section-header">
            <h3 className="settings-section-overline">高精度离线识别包</h3>
            <span className={`settings-status-badge ${rapidStatus?.installed ? '' : 'is-muted'}`}>
              {rapidStatus?.installed
                ? `● 已安装（${formatBytes(rapidStatus.sizeBytes)}）`
                : '○ 未安装（当前使用系统识别）'}
            </span>
          </div>
          <div className="settings-card">
            <div className="settings-row-info">
              <div className="settings-row-title">RapidOCR 高精度离线包（PaddleOCR 开源免费）</div>
              <div className="settings-row-desc">
                下载开源的 <strong>RapidOCR-json</strong>（Windows 离线版）解压后，将其文件夹放入离线包目录，或直接粘贴解压路径点击导入即可永久离线使用。
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                value={importPath}
                onChange={(e) => setImportPath(e.target.value)}
                placeholder="粘贴已解压的 RapidOCR-json 文件夹路径…"
                aria-label="RapidOCR 离线包文件夹路径"
                style={{
                  flex: '1 1 240px',
                  height: 34,
                  padding: '0 11px',
                  borderRadius: 8,
                  border: '1px solid var(--stroke-strong)',
                  background: 'var(--bg-app)',
                  color: 'var(--text)',
                  fontSize: 13,
                }}
              />
              <button
                type="button"
                className="btn primary"
                disabled={busy || !importPath.trim()}
                onClick={() => { void handleImport(); }}
              >
                导入离线包
              </button>
            </div>

            <div className="button-row" style={{ flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  void openRapidOcrDir().then(
                    () => notify('已打开离线包目录，放入 RapidOCR-json.exe 后点击刷新状态即可'),
                    (err) => notify(err instanceof Error ? err.message : '打开目录失败'),
                  );
                }}
              >
                <FluentIcon icon={FolderOpen24Regular} size={14} /> 打开离线包目录
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => { void refreshStatus().then(() => notify('已刷新离线包状态')); }}
              >
                刷新状态
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => { void openExternalUrl('https://github.com/hiroi-sora/RapidOCR-json/releases'); }}
              >
                获取开源离线包 ↗
              </button>
              {rapidStatus?.installed && (
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() => { void handleRemove(); }}
                >
                  <FluentIcon icon={Delete24Regular} size={14} /> 卸载离线包
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {!readMode && !demoMode && (
        <div className="settings-section-block">
          <div className="settings-section-header">
            <h3 className="settings-section-overline">批量识别与坐标补齐</h3>
            <span className="settings-status-badge is-muted">
              预计处理 {batchScan.targets.length} 张
              {batchScan.skippedLockedPages > 0 ? `（已跳过 ${batchScan.skippedLockedPages} 个锁定页）` : ''}
            </span>
          </div>
          <div className="settings-card">
            <div className="settings-row-info">
              <div className="settings-row-title">批量识别 / 重新识别图片</div>
              <div className="settings-row-desc">
                切换高精度引擎或为旧图片补齐「图内搜索高亮定位坐标」时，可按笔记本或分区批量刷新。
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                <span>选择笔记本</span>
                <AppSelect
                  aria-label="批量识别笔记本范围"
                  className="settings-select is-full"
                  disabled={batchRunning}
                  value={batchNotebookId}
                  onChange={(e) => setBatchNotebookId(e.target.value)}
                >
                  <option value="all">全部笔记本</option>
                  {notebooks.map((nb) => (
                    <option key={nb.id} value={nb.id}>{nb.name}</option>
                  ))}
                </AppSelect>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                <span>选择分区</span>
                <AppSelect
                  aria-label="批量识别分区范围"
                  className="settings-select is-full"
                  disabled={batchRunning}
                  value={batchSectionId}
                  onChange={(e) => setBatchSectionId(e.target.value)}
                >
                  <option value="all">全部分区</option>
                  {availableSections.map((sec) => (
                    <option key={sec.id} value={sec.id}>{sec.name}</option>
                  ))}
                </AppSelect>
              </label>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              <span>识别模式</span>
              <AppSelect
                aria-label="批量识别模式"
                className="settings-select is-full"
                disabled={batchRunning}
                value={batchMode}
                onChange={(e) => setBatchMode(e.target.value as BatchOcrMode)}
              >
                <option value="missing">仅补齐未识别或缺少图内高亮坐标的图片（推荐）</option>
                <option value="all">强制用当前引擎重新识别范围内全部图片</option>
              </AppSelect>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)', cursor: batchRunning ? 'not-allowed' : 'pointer' }}>
              <input
                type="checkbox"
                checked={includePdf}
                disabled={batchRunning}
                onChange={(e) => setIncludePdf(e.target.checked)}
              />
              <span>同时包含 PDF 展开页面</span>
            </label>

            {batchProgress && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '72%' }}>
                    {batchRunning
                      ? `正在识别：${batchProgress.currentPageTitle}`
                      : batchProgress.cancelled
                        ? '已停止批量识别'
                        : '批量识别已完成'}
                  </span>
                  <span>{batchProgress.done} / {batchProgress.total}</span>
                </div>
                <div className="settings-progress-track">
                  <div
                    className="settings-progress-fill"
                    style={{
                      width: `${batchProgress.total > 0 ? Math.round((batchProgress.done / batchProgress.total) * 100) : 0}%`,
                    }}
                  />
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  识别出文字 {batchProgress.succeeded} 张 · 无文字 {batchProgress.empty} 张 · 失败 {batchProgress.failed} 张
                </div>
              </div>
            )}

            <div className="button-row">
              {!batchRunning ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={batchScan.targets.length === 0}
                  onClick={() => { void handleStartBatchOcr(); }}
                >
                  <FluentIcon icon={ScanText24Regular} size={15} /> 开始批量识别（{batchScan.targets.length} 张）
                </button>
              ) : (
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => batchAbortRef.current?.abort()}
                >
                  停止识别
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
