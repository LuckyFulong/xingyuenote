import { useMemo, useState } from 'react';
import {
  ArrowSort24Regular,
  CheckmarkCircle24Regular,
  DocumentText24Regular,
  Grid24Regular,
  Image24Regular,
  Link24Regular,
  Merge24Regular,
  Organization24Regular,
  Search20Regular,
  Sparkle24Regular,
  Stop24Regular,
  Tag24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import type { Block, Page, Section } from '../../types';
import { AI_VISION_MAX_IMAGES, buildImageModeNotice, countImagesInBlocks } from './imageContext';
import type { LibraryHealthReport } from './organizer';
import { SINGLE_PAGE_PRESETS, type SinglePagePreset, type WorkflowProgress } from './workflows';

export type CrossPageTargetMode = 'section' | 'notebook' | 'manual';

export interface AiOrganizeTabProps {
  configured: boolean;
  busy: boolean;
  progress: WorkflowProgress | null;
  currentPage: Page | undefined;
  currentSectionId: string | null;
  currentNotebookId: string | null;
  sections: readonly Section[];
  unlockedPages: readonly Page[];
  blocks: readonly Block[];
  selectedBlockCount: number;
  currentPageImageCount: number;
  visionEnabled: boolean;
  onToggleVision: () => void;
  crossScope: CrossPageTargetMode;
  onChangeCrossScope: (next: CrossPageTargetMode) => void;
  manualPageIds: string[];
  onChangeManualPageIds: (next: string[]) => void;
  topicHint: string;
  onChangeTopicHint: (next: string) => void;
  healthReport: LibraryHealthReport | null;
  onRunSinglePreset: (preset: SinglePagePreset) => void;
  onProposeReflow: () => void;
  onRunClassify: (targetPageIds: string[]) => void;
  onRunStructureOrganize: (targetPageIds: string[]) => void;
  onRunMerge: (targetPageIds: string[]) => void;
  onRunDeepOverview: (targetPageIds: string[]) => void;
  onRunTodoDigest: (targetPageIds: string[]) => void;
  onRunDiscoverLinks: (targetPageIds: string[]) => void;
  onRunHealthCheck: () => void;
  onCancelWorkflow: () => void;
  onOpenAiSettings: () => void;
}

export function AiOrganizeTab({
  configured,
  busy,
  progress,
  currentPage,
  currentSectionId,
  currentNotebookId,
  sections,
  unlockedPages,
  blocks,
  selectedBlockCount,
  currentPageImageCount,
  visionEnabled,
  onToggleVision,
  crossScope,
  onChangeCrossScope,
  manualPageIds,
  onChangeManualPageIds,
  topicHint,
  onChangeTopicHint,
  healthReport,
  onRunSinglePreset,
  onProposeReflow,
  onRunClassify,
  onRunStructureOrganize,
  onRunMerge,
  onRunDeepOverview,
  onRunTodoDigest,
  onRunDiscoverLinks,
  onRunHealthCheck,
  onCancelWorkflow,
  onOpenAiSettings,
}: AiOrganizeTabProps) {
  const [pageFilter, setPageFilter] = useState('');
  const [showAllPickerPages, setShowAllPickerPages] = useState(false);

  const sectionMap = useMemo(() => new Map(sections.map((s) => [s.id, s])), [sections]);

  const sectionPages = useMemo(
    () => unlockedPages.filter((p) => p.sectionId === currentSectionId),
    [unlockedPages, currentSectionId],
  );

  const notebookPages = useMemo(() => {
    if (!currentNotebookId) return unlockedPages;
    return unlockedPages.filter((p) => sectionMap.get(p.sectionId)?.notebookId === currentNotebookId);
  }, [unlockedPages, currentNotebookId, sectionMap]);

  const targetPageIds = useMemo(() => {
    if (crossScope === 'section') return sectionPages.map((p) => p.id);
    if (crossScope === 'notebook') return notebookPages.map((p) => p.id);
    const valid = new Set(unlockedPages.map((p) => p.id));
    return manualPageIds.filter((id) => valid.has(id));
  }, [crossScope, sectionPages, notebookPages, manualPageIds, unlockedPages]);

  const crossImageCount = useMemo(() => {
    if (targetPageIds.length === 0) return 0;
    const set = new Set(targetPageIds);
    return countImagesInBlocks(blocks.filter((b) => set.has(b.pageId))).totalImages;
  }, [targetPageIds, blocks]);

  const pageImageNotice = buildImageModeNotice({
    totalImages: currentPageImageCount,
    visionEnabled,
    maxVision: AI_VISION_MAX_IMAGES,
  });

  const crossImageNotice = buildImageModeNotice({
    totalImages: crossImageCount,
    visionEnabled,
    maxVision: AI_VISION_MAX_IMAGES,
  });

  const filteredManualCandidates = useMemo(() => {
    const q = pageFilter.trim().toLowerCase();
    const pool = notebookPages.length > 0 ? notebookPages : unlockedPages;
    if (!q) return pool;
    return pool.filter((p) => {
      const secName = sectionMap.get(p.sectionId)?.name ?? '';
      return p.title.toLowerCase().includes(q)
        || secName.toLowerCase().includes(q)
        || (p.tags ?? []).some((t) => t.toLowerCase().includes(q));
    });
  }, [pageFilter, notebookPages, unlockedPages, sectionMap]);

  const visiblePickerPages = showAllPickerPages || pageFilter.trim()
    ? filteredManualCandidates
    : filteredManualCandidates.slice(0, 14);

  const manualSet = useMemo(() => new Set(manualPageIds), [manualPageIds]);

  const toggleManualPage = (id: string) => {
    if (manualSet.has(id)) {
      onChangeManualPageIds(manualPageIds.filter((x) => x !== id));
    } else {
      onChangeManualPageIds([...manualPageIds, id]);
    }
  };

  return (
    <div className="ai-organize-tab">
      {progress && (
        <div className="ai-progress-card" role="status" aria-live="polite">
          <div className="ai-progress-head">
            <span>{progress.label}</span>
            <button type="button" className="btn compact" onClick={onCancelWorkflow}>
              <FluentIcon icon={Stop24Regular} size={13} />
              <span>停止</span>
            </button>
          </div>
          <div className="ai-progress-track">
            <div
              className="ai-progress-fill"
              style={{ width: `${Math.max(8, Math.min(100, Math.round((progress.done / Math.max(1, progress.total)) * 100)))}%` }}
            />
          </div>
        </div>
      )}

      {/* Section 1: Single Page Organize */}
      <section className="ai-org-section" aria-label="本页整理">
        <div className="ai-org-section-head">
          <span className="ai-org-section-title">本页整理</span>
          <span className="ai-org-section-meta">
            {currentPage
              ? (selectedBlockCount > 0 ? `已聚焦 ${selectedBlockCount} 个选中块` : `整页：${currentPage.title || '无标题页面'}`)
              : '未打开页面'}
          </span>
        </div>

        <div className="ai-vision-bar">
          <div className="ai-vision-bar-info">
            <FluentIcon icon={Image24Regular} size={14} />
            <span>
              {visionEnabled
                ? `附带看图已开启（单次最多直传 ${AI_VISION_MAX_IMAGES} 张压缩图）`
                : '图片极速保位（原位还原，零等待、无张数限制）'}
            </span>
          </div>
          <button
            type="button"
            className={`ai-thinking-toggle ${visionEnabled ? 'is-active' : ''}`}
            title="开启后将压缩前 8 张图直传给多模态模型看图；关闭时仅用占位符与已有图注/OCR，速度最快"
            onClick={onToggleVision}
          >
            {visionEnabled ? '看图·开' : '看图·关'}
          </button>
        </div>

        {pageImageNotice && (
          <div className={`ai-img-notice is-${pageImageNotice.tone}`} role="status">
            {pageImageNotice.text}
          </div>
        )}

        <div className="ai-preset-grid">
          {SINGLE_PAGE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="ai-preset-card"
              disabled={busy || !currentPage || !configured}
              title={!configured ? '请先配置 AI 模型' : preset.shortDesc}
              onClick={() => onRunSinglePreset(preset)}
            >
              <span className="ai-preset-name">{preset.label}</span>
              <span className="ai-preset-desc">{preset.shortDesc}</span>
            </button>
          ))}
        </div>

        <button
          type="button"
          className="ai-org-row-btn"
          disabled={busy || !currentPage}
          onClick={onProposeReflow}
        >
          <FluentIcon icon={Grid24Regular} size={15} />
          <div className="ai-org-row-text">
            <strong>重排当前页画布</strong>
            <small>检测重叠并切换单栏 / 双栏 / 瀑布流（本地秒排，无需模型）</small>
          </div>
        </button>
      </section>

      {/* Section 2: Cross-Page & Library Organize */}
      <section className="ai-org-section" aria-label="跨页与全库整理">
        <div className="ai-org-section-head">
          <span className="ai-org-section-title">跨页与全库整理</span>
          <span className="ai-org-section-meta">目标 {targetPageIds.length} 篇未锁定页</span>
        </div>

        <div className="ai-cross-scope-seg" role="tablist" aria-label="跨页整理范围">
          <button
            type="button"
            role="tab"
            aria-selected={crossScope === 'section'}
            className={`ai-scope-btn ${crossScope === 'section' ? 'is-active' : ''}`}
            onClick={() => onChangeCrossScope('section')}
          >
            当前分节 ({sectionPages.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={crossScope === 'notebook'}
            className={`ai-scope-btn ${crossScope === 'notebook' ? 'is-active' : ''}`}
            onClick={() => onChangeCrossScope('notebook')}
          >
            当前本 ({notebookPages.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={crossScope === 'manual'}
            className={`ai-scope-btn ${crossScope === 'manual' ? 'is-active' : ''}`}
            onClick={() => onChangeCrossScope('manual')}
          >
            手动选页 ({manualPageIds.length})
          </button>
        </div>

        {crossScope === 'manual' && (
          <div className="ai-page-picker">
            <div className="ai-page-picker-bar">
              <div className="ai-page-picker-search">
                <FluentIcon icon={Search20Regular} size={13} />
                <input
                  type="text"
                  value={pageFilter}
                  onChange={(e) => setPageFilter(e.target.value)}
                  placeholder="筛选要整理的笔记标题或分节…"
                />
              </div>
              <button
                type="button"
                className="btn compact ghost"
                onClick={() => {
                  const ids = filteredManualCandidates.map((p) => p.id);
                  const allOn = ids.length > 0 && ids.every((id) => manualSet.has(id));
                  onChangeManualPageIds(allOn ? [] : ids);
                }}
              >
                {filteredManualCandidates.length > 0 && filteredManualCandidates.every((p) => manualSet.has(p.id)) ? '清空' : '全选'}
              </button>
            </div>
            <div className="ai-page-picker-list">
              {visiblePickerPages.map((p) => {
                const checked = manualSet.has(p.id);
                const secName = sectionMap.get(p.sectionId)?.name ?? '';
                return (
                  <label key={p.id} className={`ai-page-picker-item ${checked ? 'is-checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleManualPage(p.id)}
                    />
                    <span className="ai-page-picker-title">{p.title || '无标题页面'}</span>
                    {secName && <span className="ai-page-picker-sec">{secName}</span>}
                  </label>
                );
              })}
              {filteredManualCandidates.length === 0 && (
                <div className="ai-page-picker-empty">没有匹配的未锁定页面</div>
              )}
            </div>
            {!pageFilter.trim() && filteredManualCandidates.length > 14 && (
              <button
                type="button"
                className="btn compact ghost"
                onClick={() => setShowAllPickerPages((v) => !v)}
              >
                {showAllPickerPages ? '收起列表' : `展开全部 ${filteredManualCandidates.length} 篇`}
              </button>
            )}
          </div>
        )}

        <input
          type="text"
          className="ai-topic-input"
          value={topicHint}
          onChange={(e) => onChangeTopicHint(e.target.value)}
          placeholder="可选：补充综述主题、融合侧重或周报要求…"
          aria-label="整理补充要求"
        />

        {crossImageNotice && (
          <div className={`ai-img-notice is-${crossImageNotice.tone}`} role="status">
            {crossImageNotice.text}
          </div>
        )}

        {!configured && (
          <div className="ai-unconfigured-banner">
            <p>跨页智能整理需要连接你在设置中配置的 AI 模型。</p>
            <button type="button" className="btn primary compact" onClick={onOpenAiSettings}>
              去配置 AI 模型
            </button>
          </div>
        )}

        <div className="ai-org-list">
          <button
            type="button"
            className="ai-org-row-btn"
            disabled={busy || !configured || targetPageIds.length === 0}
            onClick={() => onRunClassify(targetPageIds)}
          >
            <FluentIcon icon={Tag24Regular} size={15} />
            <div className="ai-org-row-text">
              <strong>智能归类、打标与命名</strong>
              <small>优先复用已有分节与标签，补齐标题；新建分节/新标签默认不勾选</small>
            </div>
          </button>

          <button
            type="button"
            className="ai-org-row-btn"
            disabled={busy || !configured || targetPageIds.length === 0}
            onClick={() => onRunStructureOrganize(targetPageIds)}
          >
            <FluentIcon icon={ArrowSort24Regular} size={15} />
            <div className="ai-org-row-text">
              <strong>目录与分区结构整理（不改正文）</strong>
              <small>重命名模糊分节、重排分节顺序、整理页面排序与父子层级（支持一键撤销）</small>
            </div>
          </button>

          <button
            type="button"
            className="ai-org-row-btn"
            disabled={busy || !configured || targetPageIds.length < 2}
            onClick={() => onRunMerge(targetPageIds)}
          >
            <FluentIcon icon={Merge24Regular} size={15} />
            <div className="ai-org-row-text">
              <strong>多页融合整理 / 去重合并</strong>
              <small>将选中的 {targetPageIds.length} 篇融合为 1 篇完整新页并附原页双链（可选归档旧页）</small>
            </div>
          </button>

          <button
            type="button"
            className="ai-org-row-btn"
            disabled={busy || !configured || targetPageIds.length === 0}
            onClick={() => onRunDeepOverview(targetPageIds)}
          >
            <FluentIcon icon={Sparkle24Regular} size={15} />
            <div className="ai-org-row-text">
              <strong>生成 AI 深度主题综述页</strong>
              <small>由大模型综合多篇笔记产出核心结论、对比表与可点击 [[双链]]</small>
            </div>
          </button>

          <button
            type="button"
            className="ai-org-row-btn"
            disabled={busy || !configured || targetPageIds.length === 0}
            onClick={() => onRunTodoDigest(targetPageIds)}
          >
            <FluentIcon icon={CheckmarkCircle24Regular} size={15} />
            <div className="ai-org-row-text">
              <strong>跨页待办与阶段周报汇总</strong>
              <small>汇总分散待办与近期进展，生成带原生待办框与来源双链的清单页</small>
            </div>
          </button>

          <button
            type="button"
            className="ai-org-row-btn"
            disabled={busy || !configured || targetPageIds.length < 2}
            onClick={() => onRunDiscoverLinks(targetPageIds)}
          >
            <FluentIcon icon={Link24Regular} size={15} />
            <div className="ai-org-row-text">
              <strong>发现跨页关联并推荐双链</strong>
              <small>挖掘尚未互链的强相关笔记，在页尾追加「相关阅读」丰富图谱</small>
            </div>
          </button>

          <button
            type="button"
            className="ai-org-row-btn"
            disabled={busy}
            onClick={onRunHealthCheck}
          >
            <FluentIcon icon={Organization24Regular} size={15} />
            <div className="ai-org-row-text">
              <strong>笔记库快速巡检（本地）</strong>
              <small>秒扫重复页、空白页、未命名与无标签页，可一键发起 AI 去重合并</small>
            </div>
          </button>
        </div>

        {healthReport && healthReport.duplicateGroups.length > 0 && (
          <div className="ai-dup-card">
            <div className="ai-dup-head">
              <FluentIcon icon={DocumentText24Regular} size={14} />
              <strong>检测到 {healthReport.duplicateGroups.length} 组疑似重复/高相似笔记</strong>
            </div>
            <div className="ai-dup-list">
              {healthReport.duplicateGroups.slice(0, 6).map((group, idx) => (
                <div key={idx} className="ai-dup-item">
                  <div className="ai-dup-item-info">
                    <span>{group.pages.map((p) => `《${p.title || '无标题'}》`).join(' / ')}</span>
                    <small>{group.reason} · 相似度 {Math.round(group.similarity * 100)}%</small>
                  </div>
                  <button
                    type="button"
                    className="btn compact"
                    disabled={busy || !configured}
                    onClick={() => onRunMerge(group.pages.map((p) => p.id))}
                  >
                    AI 融合
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
