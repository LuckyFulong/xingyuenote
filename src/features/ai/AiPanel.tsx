import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Add24Regular,
  ArrowSwap24Regular,
  ArrowUndo24Regular,
  Copy24Regular,
  Dismiss24Regular,
  DocumentAdd24Regular,
  DocumentText24Regular,
  Image24Regular,
  Send24Regular,
  Settings24Regular,
  Sparkle24Regular,
  Stop24Regular,
  Warning20Regular,
} from '@fluentui/react-icons';
import { AppSelect } from '../../shared/ui/AppSelect';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { acquireAssetPreviewUrl, releaseAssetPreviewUrl } from '../../assets';
import { blockToText } from '../../blocks';
import { buildInlineTableHtmlFromMatrix, escapeHtml } from '../../editor';
import * as db from '../../db';
import { DEFAULT_AI_THINKING, isAiConfigured, loadAiApiKey, loadAiConfig, saveAiConfig } from './config';
import { searchNotesForAi, type AiSearchHit, type AiSearchScope } from './retriever';
import { askAiWithContext, isVisionUnsupportedError, type AiChatMessage, type AiCitation } from './provider';
import { computeReflowLayout, getPageLayoutSummary, type ReflowMode } from './layout';
import { measureRenderedBlockHeights } from './layoutDom';
import { findDuplicatesAndOrphans, type LibraryHealthReport } from './organizer';
import type { AiActionPlanCard, AiProposalAction, AiUndoBatchRecord } from './actionPlan';
import {
  AI_VISION_MAX_IMAGES,
  buildImageModeNotice,
  buildPageContextWithImages,
  countImagesInBlocks,
  createAiImageRegistry,
  type AiImageAnchor,
  type AiImageRegistry,
  type AiVisionImageInput,
} from './imageContext';
import { prepareVisionImagesForAi, runFallbackOfflineOcrForAnchors } from './imageVision';
import {
  aiMarkdownToNoteHtmlWithImages,
  extractAiDraftTitle,
  planAppendToPage,
  planSafeReplaceOnPage,
} from './writeback';
import {
  runCrossPageTodoDigestWorkflow,
  runDeepOverviewWorkflow,
  runDiscoverLinksWorkflow,
  runMergePagesWorkflow,
  runSmartClassifyWorkflow,
  runStructureOrganizeWorkflow,
  type SinglePagePreset,
  type WorkflowProgress,
} from './workflows';
import { AiOrganizeTab, type CrossPageTargetMode } from './AiOrganizeTab';
import './AiPanel.css';

const SCOPE_OPTIONS: { value: AiSearchScope; label: string }[] = [
  { value: 'page', label: '当前页' },
  { value: 'section', label: '分节' },
  { value: 'notebook', label: '笔记本' },
  { value: 'all', label: '全部' },
];

const QUICK_PROMPTS = [
  '把当前页面整理为结构清晰的要点与结论',
  '汇总还没完成的待办事项',
  '列出提到同一主题但可整合的页面',
];

export function AiPanel() {
  const open = useStore((s) => s.aiPanelOpen);
  const toggleAiPanel = useStore((s) => s.toggleAiPanel);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const selectPage = useStore((s) => s.selectPage);
  const setSearchJumpBlockId = useStore((s) => s.setSearchJumpBlockId);
  const ensureAllBlocksLoaded = useStore((s) => s.ensureAllBlocksLoaded);
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const blocks = useStore((s) => s.blocks);
  const selection = useStore((s) => s.selection);
  const currentPageId = useStore((s) => s.currentPageId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const notify = useStore((s) => s.notify);
  const pushSnapshot = useStore((s) => s.pushSnapshot);
  const updateBlock = useStore((s) => s.updateBlock);
  const deleteBlock = useStore((s) => s.deleteBlock);
  const createPage = useStore((s) => s.createPage);
  const createSection = useStore((s) => s.createSection);
  const renameSection = useStore((s) => s.renameSection);
  const reorderSections = useStore((s) => s.reorderSections);
  const applySectionPageStructure = useStore((s) => s.applySectionPageStructure);
  const renamePage = useStore((s) => s.renamePage);
  const addTextBlock = useStore((s) => s.addTextBlock);
  const updatePageTags = useStore((s) => s.updatePageTags);
  const movePagesToSection = useStore((s) => s.movePagesToSection);
  const setPagesPinned = useStore((s) => s.setPagesPinned);
  const setPagesFavorite = useStore((s) => s.setPagesFavorite);
  const deletePages = useStore((s) => s.deletePages);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const unlockedIds = useStore((s) => s.unlockedIds);

  const [activeMode, setActiveMode] = useState<'chat' | 'organize'>('chat');
  const [scope, setScope] = useState<AiSearchScope>('page');
  const [visionEnabled, setVisionEnabled] = useState(false);
  const [useCanvasSelection, setUseCanvasSelection] = useState(true);
  const [mentionedPageIds, setMentionedPageIds] = useState<string[]>([]);
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [streamingMsg, setStreamingMsg] = useState<{
    content: string;
    reasoning?: string;
    imageAnchors?: AiImageAnchor[];
    imageNotice?: string;
  } | null>(null);
  const [previewUrlMap, setPreviewUrlMap] = useState<Map<string, string>>(() => new Map());
  const acquiredPreviewIdsRef = useRef<Set<string>>(new Set());
  const [workflowNotice, setWorkflowNotice] = useState<string | null>(null);
  const [pendingReplaceIdx, setPendingReplaceIdx] = useState<number | null>(null);
  const [planCard, setPlanCard] = useState<AiActionPlanCard | null>(null);
  const [confirmStep, setConfirmStep] = useState(false);
  const [lastUndoBatch, setLastUndoBatch] = useState<AiUndoBatchRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [workflowProgress, setWorkflowProgress] = useState<WorkflowProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [crossScope, setCrossScope] = useState<CrossPageTargetMode>('section');
  const [manualPageIds, setManualPageIds] = useState<string[]>([]);
  const [topicHint, setTopicHint] = useState('');
  const [healthReport, setHealthReport] = useState<LibraryHealthReport | null>(null);
  const [, setConfigTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (activeMode === 'chat') {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages, streamingMsg, loading, activeMode]);

  useEffect(() => {
    if (open) void ensureAllBlocksLoaded();
  }, [open, ensureAllBlocksLoaded]);

  useEffect(() => {
    setPendingReplaceIdx(null);
  }, [currentPageId]);

  useEffect(() => () => {
    abortRef.current?.abort();
    for (const aid of acquiredPreviewIdsRef.current) {
      releaseAssetPreviewUrl(aid, 'thumb');
    }
    acquiredPreviewIdsRef.current.clear();
  }, []);

  // Load thumbnail preview URLs for any image anchors referenced in sidebar chat bubbles
  const referencedAssetIdsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const m of messages) {
      for (const a of m.imageAnchors ?? []) {
        if (a.isVaultAsset) ids.add(a.assetId);
      }
    }
    for (const a of streamingMsg?.imageAnchors ?? []) {
      if (a.isVaultAsset) ids.add(a.assetId);
    }
    return Array.from(ids).sort().join('|');
  }, [messages, streamingMsg]);

  useEffect(() => {
    const neededIds = referencedAssetIdsKey ? referencedAssetIdsKey.split('|') : [];
    const neededSet = new Set(neededIds);
    // Release preview URLs no longer referenced by any sidebar message
    for (const oldId of Array.from(acquiredPreviewIdsRef.current)) {
      if (!neededSet.has(oldId)) {
        releaseAssetPreviewUrl(oldId, 'thumb');
        acquiredPreviewIdsRef.current.delete(oldId);
        setPreviewUrlMap((prev) => {
          if (!prev.has(oldId)) return prev;
          const next = new Map(prev);
          next.delete(oldId);
          return next;
        });
      }
    }

    let alive = true;
    for (const aid of neededIds) {
      if (acquiredPreviewIdsRef.current.has(aid)) continue;
      acquiredPreviewIdsRef.current.add(aid);
      void acquireAssetPreviewUrl(aid, 'thumb').then((url) => {
        if (!alive) return;
        if (url) {
          setPreviewUrlMap((prev) => {
            if (prev.get(aid) === url) return prev;
            const next = new Map(prev);
            next.set(aid, url);
            return next;
          });
        } else {
          acquiredPreviewIdsRef.current.delete(aid);
        }
      });
    }
    return () => {
      alive = false;
    };
  }, [referencedAssetIdsKey]);

  const currentPage = useMemo(
    () => pages.find((p) => p.id === currentPageId),
    [pages, currentPageId],
  );

  const unlockedPages = useMemo(() => {
    const unlockedSet = new Set(unlockedIds);
    const secMap = new Map(sections.map((s) => [s.id, s]));
    return pages.filter((p) => {
      const sec = secMap.get(p.sectionId);
      const locked = Boolean((sec?.lockHash && !unlockedSet.has(sec.id)) || (p.lockHash && !unlockedSet.has(p.id)));
      return !locked;
    });
  }, [pages, sections, unlockedIds]);

  const currentPageSelectedIds = useMemo(() => {
    if (!currentPageId || selection.length === 0) return [];
    const onPage = new Set(blocks.filter((b) => b.pageId === currentPageId).map((b) => b.id));
    return selection.filter((id) => onPage.has(id));
  }, [blocks, currentPageId, selection]);

  const currentChatContextImageCount = useMemo(() => {
    if (mentionedPageIds.length > 0) {
      const mSet = new Set(mentionedPageIds);
      return countImagesInBlocks(blocks.filter((b) => mSet.has(b.pageId))).totalImages;
    }
    if (!currentPageId) return 0;
    const pBlocks = blocks.filter((b) => b.pageId === currentPageId);
    const scoped = useCanvasSelection && currentPageSelectedIds.length > 0 && scope === 'page'
      ? pBlocks.filter((b) => currentPageSelectedIds.includes(b.id))
      : pBlocks;
    return countImagesInBlocks(scoped).totalImages;
  }, [blocks, currentPageId, currentPageSelectedIds, useCanvasSelection, scope, mentionedPageIds]);

  const currentPageTotalImageCount = useMemo(() => {
    if (!currentPageId) return 0;
    return countImagesInBlocks(blocks.filter((b) => b.pageId === currentPageId)).totalImages;
  }, [blocks, currentPageId]);

  const anchorsToRegistry = (anchors?: readonly AiImageAnchor[]): AiImageRegistry | null => {
    if (!anchors || anchors.length === 0) return null;
    const reg = createAiImageRegistry();
    for (const a of anchors) {
      reg.anchors.push(a);
      reg.byIndex.set(a.index, a);
    }
    return reg;
  };

  const mentionCandidates = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase();
    const chosen = new Set(mentionedPageIds);
    return unlockedPages
      .filter((p) => !chosen.has(p.id))
      .filter((p) => !q || p.title.toLowerCase().includes(q))
      .slice(0, 12);
  }, [unlockedPages, mentionedPageIds, mentionQuery]);

  if (!open) return null;

  const config = loadAiConfig();
  const apiKey = loadAiApiKey();
  const configured = isAiConfigured(config, apiKey);
  const selectedModels = (config.models && config.models.length > 0)
    ? config.models
    : (config.model ? [config.model] : []);
  const thinking = config.thinking ?? DEFAULT_AI_THINKING;

  const openAiSettings = () => {
    toggleSettings(true);
    window.dispatchEvent(new CustomEvent('xingyuenote:open-settings-tab', { detail: 'ai' }));
  };

  const handleQuickModelChange = (nextModel: string) => {
    saveAiConfig({ ...config, model: nextModel });
    setConfigTick((t) => t + 1);
  };

  const handleToggleThinking = () => {
    saveAiConfig({
      ...config,
      thinking: {
        ...thinking,
        enabled: !thinking.enabled,
      },
    });
    setConfigTick((t) => t + 1);
  };

  const handleJump = (citation: AiCitation) => {
    selectPage(citation.pageId);
    if (citation.blockId) {
      setSearchJumpBlockId(citation.blockId);
    }
  };

  const handleRichMsgClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a.internal-link');
    if (link) {
      const targetId = link.getAttribute('data-page-id');
      if (targetId) {
        event.preventDefault();
        selectPage(targetId);
      }
    }
  };

  // ---------- Write-Back Actions on Assistant Messages ----------
  const handleCopyMessage = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      notify('已复制 AI 回复（Markdown）');
    } catch {
      notify('复制失败，请手动选中复制');
    }
  };

  const handleAppendMessageToPage = (msg: AiChatMessage) => {
    if (!currentPageId) {
      notify('请先打开一页笔记');
      return;
    }
    const pageBlocks = useStore.getState().blocks.filter((b) => b.pageId === currentPageId);
    const measured = measureRenderedBlockHeights(pageBlocks.map((b) => b.id));
    const msgRegistry = anchorsToRegistry(msg.imageAnchors);
    const resolved = aiMarkdownToNoteHtmlWithImages(msg.content, unlockedPages, msgRegistry);
    const plan = planAppendToPage(pageBlocks, resolved.html, measured);
    pushSnapshot('AI 追加内容');
    const newId = addTextBlock(currentPageId, plan.x, plan.y, plan.html, {
      focus: false,
      precisePosition: true,
      history: false,
      width: plan.width,
    });
    if (newId) {
      setLastUndoBatch({ label: '追加 AI 回复到当前页', addedBlockIds: [newId] });
      const imgTip = resolved.usedImageIndices.length > 0 ? `（含 ${resolved.usedImageIndices.length} 张原位图片）` : '';
      notify(`已将整理内容追加到当前页面底部${imgTip}（Ctrl+Z 可撤销）`);
    }
  };

  const handleConfirmReplaceOnPage = async (msg: AiChatMessage) => {
    setPendingReplaceIdx(null);
    if (!currentPageId) {
      notify('请先打开一页笔记');
      return;
    }
    const state = useStore.getState();
    const pageBlocks = state.blocks.filter((b) => b.pageId === currentPageId);
    const measured = measureRenderedBlockHeights(pageBlocks.map((b) => b.id));
    const msgRegistry = anchorsToRegistry(msg.imageAnchors);
    const resolved = aiMarkdownToNoteHtmlWithImages(msg.content, unlockedPages, msgRegistry);
    const activeSel = useCanvasSelection ? currentPageSelectedIds : [];
    const plan = planSafeReplaceOnPage(pageBlocks, activeSel, resolved.html, measured, {
      imageRegistry: msgRegistry,
      usedImageIndices: resolved.usedImageIndices,
      pageConnectors: currentPage?.connectors,
    });

    // Flush current page first so version history preserves the pre-replace state
    await db.flush().catch(() => {});
    pushSnapshot(plan.scope === 'selection' ? 'AI 替换选中内容块' : 'AI 整理替换本页内容');

    if (plan.updatePrimaryBlock) {
      updateBlock(
        plan.updatePrimaryBlock.id,
        {
          html: plan.updatePrimaryBlock.html,
          x: plan.updatePrimaryBlock.x,
          y: plan.updatePrimaryBlock.y,
          width: plan.updatePrimaryBlock.width,
        },
        { history: false },
      );
    } else if (plan.createPrimaryBlock) {
      addTextBlock(
        currentPageId,
        plan.createPrimaryBlock.x,
        plan.createPrimaryBlock.y,
        plan.createPrimaryBlock.html,
        {
          focus: false,
          precisePosition: true,
          history: false,
          width: plan.createPrimaryBlock.width,
        },
      );
    }

    for (const delId of plan.deleteBlockIds) {
      deleteBlock(delId, { toast: false });
    }
    for (const move of plan.repositionBlocks) {
      updateBlock(move.id, { x: move.x, y: move.y }, { history: false });
    }

    const detailParts: string[] = [];
    if (plan.restoredImageCount > 0) detailParts.push(`原位还原 ${plan.restoredImageCount} 张图`);
    if (plan.missingImageCount > 0) detailParts.push(`${plan.missingImageCount} 张未归位图已保留在文末`);
    if (plan.preservedBlockCount > 0 && plan.scope === 'page-text') {
      detailParts.push(`保留 ${plan.preservedBlockCount} 个受保护块`);
    } else if (plan.preservedInlineMedia && plan.missingImageCount === 0) {
      detailParts.push('保留原块附件/图片');
    }
    const mediaNote = detailParts.length > 0 ? `（${detailParts.join('，')}）` : '';
    notify(
      plan.scope === 'selection'
        ? `已替换选中内容块${mediaNote}，按 Ctrl+Z 可撤销`
        : `已替换本页内容${mediaNote}，按 Ctrl+Z 或版本历史可还原`,
    );
  };

  const handleSaveMessageAsNewPage = (msg: AiChatMessage) => {
    const fallback = currentPage
      ? `${currentPage.title || '笔记'}（AI整理版）`
      : `AI 整理笔记（${new Date().toLocaleDateString('zh-CN')}）`;
    const { title, bodyMarkdown } = extractAiDraftTitle(msg.content, fallback);
    const msgRegistry = anchorsToRegistry(msg.imageAnchors);
    const resolved = aiMarkdownToNoteHtmlWithImages(bodyMarkdown, unlockedPages, msgRegistry);
    const pageId = createPage(currentSectionId ?? undefined, title);
    if (pageId) {
      addTextBlock(pageId, 64, 48, resolved.html, {
        focus: false,
        precisePosition: true,
        history: false,
        width: 760,
      });
      const imgTip = resolved.usedImageIndices.length > 0 ? `（含 ${resolved.usedImageIndices.length} 张原位图片）` : '';
      notify(`已另存为新页面《${title}》${imgTip}`);
    }
  };

  // ---------- Canvas Reflow & Health Check ----------
  const handleProposeReflow = () => {
    if (!currentPageId) {
      notify('请先打开一页笔记');
      return;
    }
    const pageBlocks = blocks.filter((b) => b.pageId === currentPageId);
    if (pageBlocks.length === 0) {
      notify('当前页面没有可重排的内容块');
      return;
    }
    const measured = measureRenderedBlockHeights(pageBlocks.map((b) => b.id));
    const summary = getPageLayoutSummary(pageBlocks, measured);
    const modes: { mode: ReflowMode; label: string }[] = [
      { mode: 'single-column', label: '重排为单栏（统一 760px 宽）' },
      { mode: 'two-column', label: '重排为双栏（统一 390px 宽）' },
      { mode: 'masonry', label: '重排为瀑布网格（自动填充最短列）' },
    ];
    const actions: AiProposalAction[] = modes.map(({ mode, label }, idx) => {
      const plan = computeReflowLayout(pageBlocks, mode, measured);
      return {
        id: `reflow-${mode}`,
        kind: 'reflow_layout',
        label,
        detail: `调整 ${plan.updates.length} 个块${plan.skippedLockedIds.length ? `，跳过 ${plan.skippedLockedIds.length} 个锁定块` : ''}${plan.resolvedOverlaps ? `，消除 ${plan.resolvedOverlaps} 处重叠` : ''}`,
        checked: idx === 1,
        pageId: currentPageId,
        mode,
        updates: plan.updates,
        skippedLockedCount: plan.skippedLockedIds.length,
      };
    });
    setConfirmStep(false);
    setPlanCard({
      id: `plan-reflow-${Date.now()}`,
      title: '画布重排提案',
      summary: `当前页共 ${summary.boxes.length} 个内容块，检测到 ${summary.overlaps.length} 处重叠（单选互斥）：`,
      actions,
    });
  };

  const handleProposeHealthCheck = async () => {
    await ensureAllBlocksLoaded();
    const latestBlocks = useStore.getState().blocks;
    const report = findDuplicatesAndOrphans({
      sections,
      pages,
      blocks: latestBlocks,
      unlockedIds,
      blockToPlainText: blockToText,
    });
    setHealthReport(report);
    const actions: AiProposalAction[] = [];
    if (report.untaggedPages.length > 0) {
      actions.push({
        id: 'health-tag-untagged',
        kind: 'update_tags',
        label: `为 ${report.untaggedPages.length} 篇无标签页添加 #待整理`,
        detail: report.untaggedPages.slice(0, 5).map((p) => p.title).join('、') + (report.untaggedPages.length > 5 ? ' 等' : ''),
        checked: false,
        pageIds: report.untaggedPages.map((p) => p.id),
        tags: ['待整理'],
        mode: 'add',
      });
    }
    if (report.emptyPages.length > 0) {
      actions.push({
        id: 'health-trash-empty',
        kind: 'trash_pages',
        label: `将 ${report.emptyPages.length} 篇空白页移入回收站`,
        detail: `仅移入回收站，可随时恢复：${report.emptyPages.slice(0, 4).map((p) => p.title).join('、')}${report.emptyPages.length > 4 ? ' 等' : ''}`,
        checked: false,
        pageIds: report.emptyPages.map((p) => p.id),
      });
    }
    const summaryParts = [
      `已扫描 ${report.scannedCount} 页${report.skippedLockedCount ? `（跳过 ${report.skippedLockedCount} 页加密内容）` : ''}`,
      `未命名 ${report.untitledPages.length}`,
      `空白 ${report.emptyPages.length}`,
      `无标签 ${report.untaggedPages.length}`,
      `疑似重复 ${report.duplicateGroups.length} 组`,
      `长页面 ${report.longPages.length}`,
    ];
    setConfirmStep(false);
    setPlanCard({
      id: `plan-health-${Date.now()}`,
      title: '笔记库健康巡检',
      summary: summaryParts.join(' · '),
      actions,
    });
    if (actions.length === 0 && report.duplicateGroups.length === 0) {
      notify('笔记库状态良好，没有待处理的空页、无标签页或重复页');
    }
  };

  // ---------- Cross-Page AI Workflows ----------
  const runCrossWorkflow = async (
    runner: (base: {
      config: ReturnType<typeof loadAiConfig>;
      apiKey: string;
      notebooks: typeof notebooks;
      sections: typeof sections;
      pages: typeof pages;
      blocks: typeof blocks;
      unlockedIds: typeof unlockedIds;
      targetPageIds: string[];
      currentSectionId: string | null;
      currentNotebookId: string | null;
      blockToPlainText: typeof blockToText;
      includeImages: boolean;
      updateBlock: typeof updateBlock;
      onNotice: (msg: string) => void;
      signal: AbortSignal;
      onProgress: (p: WorkflowProgress) => void;
    }) => Promise<AiActionPlanCard>,
    targetIds: string[],
  ) => {
    if (loading) return;
    setError(null);
    setWorkflowNotice(null);
    setLoading(true);
    setConfirmStep(false);
    setPlanCard(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await ensureAllBlocksLoaded();
      const latest = useStore.getState();
      const card = await runner({
        config,
        apiKey,
        notebooks: latest.notebooks,
        sections: latest.sections,
        pages: latest.pages,
        blocks: latest.blocks,
        unlockedIds: latest.unlockedIds,
        targetPageIds: targetIds,
        currentSectionId: latest.currentSectionId,
        currentNotebookId: latest.currentNotebookId,
        blockToPlainText: blockToText,
        includeImages: visionEnabled,
        updateBlock,
        onNotice: (msg) => setWorkflowNotice(msg),
        signal: controller.signal,
        onProgress: setWorkflowProgress,
      });
      setPlanCard(card);
    } catch (err) {
      setError(err instanceof Error ? err.message : '整理任务执行失败，请稍后重试。');
    } finally {
      abortRef.current = null;
      setLoading(false);
      setWorkflowProgress(null);
    }
  };

  // ---------- Plan Execution & 1-Click Undo ----------
  const handleTogglePlanAction = (actionId: string) => {
    setConfirmStep(false);
    setPlanCard((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        actions: prev.actions.map((a) => (a.id === actionId ? { ...a, checked: !a.checked } : a)),
      };
    });
  };

  const handleSelectExclusiveAction = (actionId: string) => {
    setConfirmStep(false);
    setPlanCard((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        actions: prev.actions.map((a) => ({ ...a, checked: a.id === actionId })),
      };
    });
  };

  const closePlanCard = () => {
    setConfirmStep(false);
    setPlanCard(null);
  };

  const handleApplyPlan = async () => {
    if (!planCard) return;
    const selected = planCard.actions.filter((a) => a.checked);
    if (!selected.length) {
      notify('请先勾选至少一条要执行的操作');
      return;
    }

    const undoRecord: AiUndoBatchRecord = { label: planCard.title };
    const createdSectionsByKey = new Map<string, string>();
    let executed = 0;

    // 1. Run create_section actions first so subsequent move_pages can target them
    const ordered = [
      ...selected.filter((a) => a.kind === 'create_section'),
      ...selected.filter((a) => a.kind !== 'create_section'),
    ];

    for (const action of ordered) {
      if (action.kind === 'create_section') {
        const secId = createSection(action.name, { silent: true, skipDefaultPage: true });
        if (secId) {
          createdSectionsByKey.set(action.tempKey, secId);
          executed += 1;
        }
      } else if (action.kind === 'rename_section') {
        const prevSec = useStore.getState().sections.find((s) => s.id === action.sectionId);
        if (prevSec) {
          undoRecord.sectionNames = [...(undoRecord.sectionNames ?? []), { id: prevSec.id, prevName: prevSec.name }];
          renameSection(action.sectionId, action.newName);
          executed += 1;
        }
      } else if (action.kind === 'reorder_sections') {
        const prevIds = useStore.getState().sections
          .filter((s) => s.notebookId === action.notebookId)
          .sort((a, b) => a.order - b.order)
          .map((s) => s.id);
        if (reorderSections(action.notebookId, action.orderedSectionIds)) {
          undoRecord.sectionOrders = [...(undoRecord.sectionOrders ?? []), { notebookId: action.notebookId, prevOrderedIds: prevIds }];
          executed += 1;
        }
      } else if (action.kind === 'organize_section_tree') {
        const prevEntries = useStore.getState().pages
          .filter((p) => p.sectionId === action.sectionId)
          .map((p) => ({ pageId: p.id, parentId: p.parentId ?? null, order: p.order }));
        if (applySectionPageStructure(action.sectionId, action.entries)) {
          undoRecord.pageTrees = [...(undoRecord.pageTrees ?? []), { sectionId: action.sectionId, prevEntries }];
          executed += 1;
        }
      } else if (action.kind === 'reflow_layout') {
        if (action.updates.length > 0) {
          pushSnapshot(`AI 重排（${action.mode}）`);
          const prevPositions = action.updates
            .map((u) => {
              const b = useStore.getState().blocks.find((cand) => cand.id === u.id);
              return b ? { id: b.id, x: b.x, y: b.y, width: b.width } : null;
            })
            .filter((item): item is { id: string; x: number; y: number; width: number } => Boolean(item));
          undoRecord.blockPositions = [...(undoRecord.blockPositions ?? []), ...prevPositions];
          for (const u of action.updates) {
            updateBlock(u.id, { x: u.x, y: u.y, width: u.width }, { history: false });
          }
          executed += 1;
        }
      } else if (action.kind === 'create_overview_page') {
        const pageId = createPage(action.sectionId, action.title);
        if (pageId) {
          for (const draft of action.drafts) {
            if (draft.type === 'text') {
              const bid = addTextBlock(pageId, draft.x, draft.y, draft.html ?? '', {
                focus: false,
                precisePosition: true,
                history: false,
                width: draft.width,
              });
              if (bid && draft.bg) {
                updateBlock(bid, { bg: draft.bg }, { history: false });
              }
            } else if (draft.type === 'table' && draft.tableRows?.length) {
              const tableHtml = buildInlineTableHtmlFromMatrix(draft.tableRows, {
                header: true,
                width: Math.max(360, draft.width - 36),
              });
              addTextBlock(pageId, draft.x, draft.y, tableHtml, {
                width: draft.width,
                focus: false,
                precisePosition: true,
                history: false,
              });
            }
          }
          executed += 1;
        }
      } else if (action.kind === 'create_ai_page') {
        const pageId = createPage(action.sectionId, action.title);
        if (pageId) {
          addTextBlock(pageId, 64, 48, action.html, {
            focus: false,
            precisePosition: true,
            history: false,
            width: 760,
          });
          if (action.tags?.length) {
            updatePageTags([pageId], action.tags, 'add');
          }
          executed += 1;
        }
      } else if (action.kind === 'rename_page') {
        const prev = useStore.getState().pages.find((p) => p.id === action.pageId);
        if (prev) {
          undoRecord.pageTitles = [...(undoRecord.pageTitles ?? []), { id: prev.id, prevTitle: prev.title }];
          renamePage(action.pageId, action.newTitle);
          executed += 1;
        }
      } else if (action.kind === 'update_tags') {
        const livePages = useStore.getState().pages;
        const prevTags = action.pageIds
          .map((id) => {
            const p = livePages.find((cand) => cand.id === id);
            return p ? { id: p.id, prevTags: p.tags ? [...p.tags] : undefined } : null;
          })
          .filter((item): item is { id: string; prevTags: string[] | undefined } => Boolean(item));
        const changed = updatePageTags(action.pageIds, action.tags, action.mode);
        if (changed > 0) {
          undoRecord.pageTags = [...(undoRecord.pageTags ?? []), ...prevTags];
          executed += 1;
        }
      } else if (action.kind === 'move_pages') {
        const resolvedSecId = action.targetSectionTempKey
          ? createdSectionsByKey.get(action.targetSectionTempKey)
          : action.targetSectionId;
        if (!resolvedSecId) continue;
        const livePages = useStore.getState().pages;
        const prevSections = action.pageIds
          .map((id) => {
            const p = livePages.find((cand) => cand.id === id);
            return p ? { id: p.id, prevSectionId: p.sectionId } : null;
          })
          .filter((item): item is { id: string; prevSectionId: string } => Boolean(item));
        const moved = movePagesToSection(action.pageIds, resolvedSecId);
        if (moved > 0) {
          undoRecord.pageSections = [...(undoRecord.pageSections ?? []), ...prevSections];
          executed += 1;
        }
      } else if (action.kind === 'append_related_links') {
        const pageBlocks = useStore.getState().blocks.filter((b) => b.pageId === action.pageId);
        const listItems = action.links
          .map((l) => `<li><a class="internal-link" data-page-id="${escapeHtml(l.pageId)}" href="#page/${encodeURIComponent(l.pageId)}">${escapeHtml(l.title)}</a>${l.reason ? ` — ${escapeHtml(l.reason)}` : ''}</li>`)
          .join('');
        const linkCardHtml = `<h3>相关笔记</h3><ul>${listItems}</ul>`;
        const appendPlan = planAppendToPage(pageBlocks, linkCardHtml);
        const bid = addTextBlock(action.pageId, appendPlan.x, appendPlan.y, appendPlan.html, {
          focus: false,
          precisePosition: true,
          history: false,
          width: 680,
        });
        if (bid) {
          undoRecord.addedBlockIds = [...(undoRecord.addedBlockIds ?? []), bid];
          executed += 1;
        }
      } else if (action.kind === 'set_pin_or_favorite') {
        const livePages = useStore.getState().pages;
        if (action.target === 'pin') {
          const prevPins = action.pageIds
            .map((id) => {
              const p = livePages.find((cand) => cand.id === id);
              return p ? { id: p.id, prevPinned: Boolean(p.pinned) } : null;
            })
            .filter((item): item is { id: string; prevPinned: boolean } => Boolean(item));
          setPagesPinned(action.pageIds, action.value);
          undoRecord.pagePins = [...(undoRecord.pagePins ?? []), ...prevPins];
        } else {
          const favSet = new Set(favoritePageIds);
          undoRecord.pageFavorites = action.pageIds.map((id) => ({ id, prevFavorite: favSet.has(id) }));
          setPagesFavorite(action.pageIds, action.value);
        }
        executed += 1;
      } else if (action.kind === 'trash_pages') {
        await deletePages(action.pageIds);
        undoRecord.trashedNote = true;
        executed += 1;
      }
    }

    setConfirmStep(false);
    setPlanCard(null);
    const hasUndoData = Boolean(
      undoRecord.blockPositions?.length
      || undoRecord.pageTags?.length
      || undoRecord.pageSections?.length
      || undoRecord.pageTitles?.length
      || undoRecord.sectionNames?.length
      || undoRecord.sectionOrders?.length
      || undoRecord.pageTrees?.length
      || undoRecord.pagePins?.length
      || undoRecord.pageFavorites?.length
      || undoRecord.addedBlockIds?.length,
    );
    if (hasUndoData) setLastUndoBatch(undoRecord);
    notify(executed > 0 ? `已应用 ${executed} 项操作${hasUndoData ? '，可一键撤销' : ''}` : '没有可应用的变更');
  };

  const handleUndoBatch = () => {
    if (!lastUndoBatch) return;
    if (lastUndoBatch.blockPositions?.length) {
      for (const prev of lastUndoBatch.blockPositions) {
        updateBlock(prev.id, { x: prev.x, y: prev.y, width: prev.width }, { history: false });
      }
    }
    if (lastUndoBatch.sectionNames?.length) {
      for (const prev of lastUndoBatch.sectionNames) {
        renameSection(prev.id, prev.prevName);
      }
    }
    if (lastUndoBatch.sectionOrders?.length) {
      for (const prev of lastUndoBatch.sectionOrders) {
        reorderSections(prev.notebookId, prev.prevOrderedIds);
      }
    }
    if (lastUndoBatch.pageTrees?.length) {
      for (const prev of lastUndoBatch.pageTrees) {
        applySectionPageStructure(prev.sectionId, prev.prevEntries);
      }
    }
    if (lastUndoBatch.pageTags?.length) {
      for (const prev of lastUndoBatch.pageTags) {
        updatePageTags([prev.id], prev.prevTags ?? [], 'set');
      }
    }
    if (lastUndoBatch.pageSections?.length) {
      for (const prev of lastUndoBatch.pageSections) {
        movePagesToSection([prev.id], prev.prevSectionId);
      }
    }
    if (lastUndoBatch.pageTitles?.length) {
      for (const prev of lastUndoBatch.pageTitles) {
        renamePage(prev.id, prev.prevTitle);
      }
    }
    if (lastUndoBatch.pagePins?.length) {
      for (const prev of lastUndoBatch.pagePins) {
        setPagesPinned([prev.id], prev.prevPinned);
      }
    }
    if (lastUndoBatch.pageFavorites?.length) {
      for (const prev of lastUndoBatch.pageFavorites) {
        setPagesFavorite([prev.id], prev.prevFavorite);
      }
    }
    if (lastUndoBatch.addedBlockIds?.length) {
      for (const bid of lastUndoBatch.addedBlockIds) {
        deleteBlock(bid, { toast: false });
      }
    }
    const label = lastUndoBatch.label;
    setLastUndoBatch(null);
    notify(`已撤销「${label}」`);
  };

  // ---------- Chat Send (with Canvas Selection Awareness, @Mentions, Streaming SSE) ----------
  const handleSend = async (options?: {
    overridePrompt?: string;
    systemAddendum?: string;
    forcePageScope?: boolean;
    contextLabel?: string;
  }) => {
    const question = (options?.overridePrompt ?? input).trim();
    if (!question || loading) return;
    setActiveMode('chat');
    setError(null);
    setPendingReplaceIdx(null);
    if (!options?.overridePrompt) setInput('');
    setMentionPickerOpen(false);
    setMentionQuery('');

    const effectiveScope: AiSearchScope = options?.forcePageScope ? 'page' : scope;
    const focusSel = useCanvasSelection && currentPageSelectedIds.length > 0 && effectiveScope === 'page';
    const badgeLabel = options?.contextLabel
      ?? (mentionedPageIds.length > 0
        ? `引用 ${mentionedPageIds.length} 篇指定笔记`
        : focusSel
          ? `聚焦 ${currentPageSelectedIds.length} 个选中块`
          : undefined);

    const nextHistory: AiChatMessage[] = [
      ...messages,
      { role: 'user', content: question, ...(badgeLabel ? { contextLabel: badgeLabel } : {}) },
    ];
    setMessages(nextHistory);
    setLoading(true);
    setStreamingMsg({ content: '' });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (effectiveScope !== 'page' || mentionedPageIds.length > 0) {
        await ensureAllBlocksLoaded();
      }
      const latest = useStore.getState();
      const unlockedSet = new Set(latest.unlockedIds);
      const secMap = new Map(latest.sections.map((s) => [s.id, s]));
      const nbMap = new Map(latest.notebooks.map((n) => [n.id, n]));

      const isPageLocked = (pg: typeof latest.pages[number]) => {
        const sec = secMap.get(pg.sectionId);
        return Boolean((sec?.lockHash && !unlockedSet.has(sec.id)) || (pg.lockHash && !unlockedSet.has(pg.id)));
      };

      const buildContextHitsAndRegistry = (currentBlocks: typeof latest.blocks) => {
        const reg = createAiImageRegistry();
        const builtHits: AiSearchHit[] = [];
        const seenIds = new Set<string>();

        // 1. Explicit @mentioned pages take top priority with image placeholder preservation
        if (mentionedPageIds.length > 0 && !options?.forcePageScope) {
          const perBudget = Math.max(2400, Math.floor(18000 / mentionedPageIds.length));
          const totalImgHint = countImagesInBlocks(
            currentBlocks.filter((b) => mentionedPageIds.includes(b.pageId)),
          ).totalImages;
          for (const pid of mentionedPageIds) {
            const pg = latest.pages.find((p) => p.id === pid);
            if (!pg || isPageLocked(pg)) continue;
            const sec = secMap.get(pg.sectionId);
            const ctx = buildPageContextWithImages({
              page: pg,
              blocks: currentBlocks,
              registry: reg,
              maxChars: perBudget,
              totalImageHint: totalImgHint,
            });
            seenIds.add(pg.id);
            builtHits.push({
              pageId: pg.id,
              pageTitle: pg.title,
              sectionId: pg.sectionId,
              sectionName: sec?.name ?? '',
              notebookId: sec?.notebookId ?? '',
              notebookName: sec ? (nbMap.get(sec.notebookId)?.name ?? '') : '',
              blockId: ctx.blockIds[0] ?? null,
              tags: pg.tags ?? [],
              snippet: ctx.text || '（空页）',
              score: 100,
            });
          }
        }

        // 2. Current page (either focused selection or full current page) with in-place {{IMG:k}} anchors
        if (builtHits.length === 0 && effectiveScope === 'page' && currentPage && !isPageLocked(currentPage)) {
          const sec = secMap.get(currentPage.sectionId);
          const ctx = buildPageContextWithImages({
            page: currentPage,
            blocks: currentBlocks,
            selectedBlockIds: focusSel ? currentPageSelectedIds : undefined,
            registry: reg,
            maxChars: 16000,
          });
          seenIds.add(currentPage.id);
          builtHits.push({
            pageId: currentPage.id,
            pageTitle: focusSel
              ? `${currentPage.title}（选中 ${currentPageSelectedIds.length} 块）`
              : currentPage.title,
            sectionId: currentPage.sectionId,
            sectionName: sec?.name ?? '',
            notebookId: sec?.notebookId ?? '',
            notebookName: sec ? (nbMap.get(sec.notebookId)?.name ?? '') : '',
            blockId: ctx.blockIds[0] ?? null,
            tags: currentPage.tags ?? [],
            snippet: ctx.text || (focusSel ? '（选中块为空）' : '（空页）'),
            score: 99,
          });
        }

        // 3. Standard BM25 scoped retrieval (section / notebook / all)
        if (builtHits.length === 0) {
          const searched = searchNotesForAi({
            query: question,
            scope: effectiveScope,
            notebooks: latest.notebooks,
            sections: latest.sections,
            pages: latest.pages,
            blocks: currentBlocks,
            currentPageId: latest.currentPageId,
            currentSectionId: latest.currentSectionId,
            currentNotebookId: latest.currentNotebookId,
            unlockedIds: latest.unlockedIds,
            topK: effectiveScope === 'page' ? 1 : 8,
            maxSnippetChars: effectiveScope === 'page' ? 14000 : 1200,
            blockToPlainText: blockToText,
          });
          for (const h of searched) {
            if (!seenIds.has(h.pageId)) {
              seenIds.add(h.pageId);
              builtHits.push(h);
            }
          }
        }
        return { hits: builtHits, registry: reg };
      };

      const initialBuilt = buildContextHitsAndRegistry(latest.blocks);
      let activeRegistry = initialBuilt.registry;
      let activeHits = initialBuilt.hits;
      let visionImages: AiVisionImageInput[] = [];
      const notices: string[] = [];

      if (visionEnabled && activeRegistry.anchors.length > 0) {
        const prep = await prepareVisionImagesForAi(activeRegistry, { signal: controller.signal });
        visionImages = prep.visionImages;
        if (prep.notice) {
          notices.push(prep.notice);
          setWorkflowNotice(prep.notice);
        }
      }

      const anchorsSnapshot = activeRegistry.anchors.length > 0
        ? activeRegistry.anchors.map((a) => ({ ...a }))
        : undefined;

      if (anchorsSnapshot) {
        setStreamingMsg({
          content: '',
          imageAnchors: anchorsSnapshot,
          ...(notices.length > 0 ? { imageNotice: notices.join(' ') } : {}),
        });
      }

      let result;
      try {
        result = await askAiWithContext({
          config,
          apiKey,
          question,
          hits: activeHits,
          history: messages,
          systemAddendum: options?.systemAddendum,
          imageCount: activeRegistry.anchors.length,
          visionImages,
          signal: controller.signal,
          onDelta: (snap) => {
            setStreamingMsg({
              content: snap.answer,
              reasoning: snap.reasoning,
              imageAnchors: anchorsSnapshot,
              ...(notices.length > 0 ? { imageNotice: notices.join(' ') } : {}),
            });
          },
        });
      } catch (err) {
        if (visionImages.length > 0 && isVisionUnsupportedError(err)) {
          const fb = await runFallbackOfflineOcrForAnchors(
            activeRegistry,
            useStore.getState().blocks,
            updateBlock,
            { signal: controller.signal },
          );
          notices.push(fb.notice);
          setWorkflowNotice(fb.notice);
          // Rebuild hits with newly cached OCR text while preserving exact anchor numbering
          const refreshed = buildContextHitsAndRegistry(useStore.getState().blocks);
          activeRegistry = refreshed.registry;
          activeHits = refreshed.hits;
          const refreshedAnchors = activeRegistry.anchors.map((a) => ({ ...a }));
          result = await askAiWithContext({
            config,
            apiKey,
            question,
            hits: activeHits,
            history: messages,
            systemAddendum: options?.systemAddendum,
            imageCount: activeRegistry.anchors.length,
            signal: controller.signal,
            onDelta: (snap) => {
              setStreamingMsg({
                content: snap.answer,
                reasoning: snap.reasoning,
                imageAnchors: refreshedAnchors,
                imageNotice: notices.join(' '),
              });
            },
          });
        } else {
          throw err;
        }
      }

      const finalAnchors = activeRegistry.anchors.length > 0
        ? activeRegistry.anchors.map((a) => ({ ...a }))
        : undefined;
      const finalNotice = notices.length > 0 ? notices.join(' ') : undefined;

      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: result.answer,
          reasoning: result.reasoning,
          citations: result.citations,
          ...(finalAnchors ? { imageAnchors: finalAnchors } : {}),
          ...(finalNotice ? { imageNotice: finalNotice } : {}),
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败，请稍后重试。');
    } finally {
      abortRef.current = null;
      setStreamingMsg(null);
      setLoading(false);
    }
  };

  const handleRunSinglePreset = (preset: SinglePagePreset) => {
    void handleSend({
      overridePrompt: preset.prompt,
      systemAddendum: preset.systemAddendum,
      forcePageScope: true,
      contextLabel: currentPageSelectedIds.length > 0 && useCanvasSelection
        ? `${preset.label} · ${currentPageSelectedIds.length} 个选中块`
        : `${preset.label} · 当前页`,
    });
  };

  const handleInputChange = (val: string) => {
    setInput(val);
    const tail = /(?:^|\s)@([^\s@]*)$/.exec(val);
    if (tail) {
      setMentionPickerOpen(true);
      setMentionQuery(tail[1]);
    } else if (mentionPickerOpen && !val.includes('@')) {
      setMentionPickerOpen(false);
      setMentionQuery('');
    }
  };

  const handlePickMention = (pageId: string) => {
    if (!mentionedPageIds.includes(pageId)) {
      setMentionedPageIds((prev) => [...prev, pageId]);
    }
    setInput((prev) => prev.replace(/(?:^|\s)@[^\s@]*$/, (m) => (m.startsWith(' ') ? ' ' : '')));
    setMentionPickerOpen(false);
    setMentionQuery('');
    inputRef.current?.focus();
  };

  const isReflowPlan = Boolean(planCard?.actions.length && planCard.actions.every((a) => a.kind === 'reflow_layout'));
  const selectedPlanActions = planCard ? planCard.actions.filter((a) => a.checked) : [];
  const planHasDanger = selectedPlanActions.some((a) => a.kind === 'trash_pages');

  const currentPageBlocks = currentPageId ? blocks.filter((b) => b.pageId === currentPageId) : [];
  const replacePreviewPlan = (() => {
    if (pendingReplaceIdx === null || !messages[pendingReplaceIdx]) return null;
    const pendingMsg = messages[pendingReplaceIdx];
    const msgRegistry = anchorsToRegistry(pendingMsg.imageAnchors);
    const resolved = aiMarkdownToNoteHtmlWithImages(pendingMsg.content, unlockedPages, msgRegistry);
    return planSafeReplaceOnPage(
      currentPageBlocks,
      useCanvasSelection ? currentPageSelectedIds : [],
      resolved.html,
      undefined,
      {
        imageRegistry: msgRegistry,
        usedImageIndices: resolved.usedImageIndices,
        pageConnectors: currentPage?.connectors,
      },
    );
  })();

  const chatImageModeNotice = (scope === 'page' || mentionedPageIds.length > 0)
    ? buildImageModeNotice({
      totalImages: currentChatContextImageCount,
      visionEnabled,
      maxVision: AI_VISION_MAX_IMAGES,
    })
    : null;

  const handleNewChat = () => {
    const hadSession =
      messages.length > 0
      || Boolean(streamingMsg)
      || loading
      || Boolean(error)
      || Boolean(workflowNotice)
      || mentionedPageIds.length > 0
      || Boolean(input.trim());
    abortRef.current?.abort();
    abortRef.current = null;
    setActiveMode('chat');
    setMessages([]);
    setStreamingMsg(null);
    setLoading(false);
    setError(null);
    setWorkflowNotice(null);
    setWorkflowProgress(null);
    setPendingReplaceIdx(null);
    setMentionedPageIds([]);
    setMentionPickerOpen(false);
    setMentionQuery('');
    setInput('');
    if (hadSession) notify('已开启新对话');
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <aside className="side-inspector ai-panel" aria-label="AI 助手">
      <div className="side-inspector-head">
        <div className="side-inspector-title">
          <FluentIcon icon={Sparkle24Regular} size={16} />
          <span>AI 助手</span>
        </div>
        <div className="ai-mode-switch" role="tablist" aria-label="AI 工作模式">
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'chat'}
            className={`ai-mode-tab ${activeMode === 'chat' ? 'is-active' : ''}`}
            onClick={() => setActiveMode('chat')}
          >
            对话
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'organize'}
            className={`ai-mode-tab ${activeMode === 'organize' ? 'is-active' : ''}`}
            onClick={() => setActiveMode('organize')}
          >
            整理
          </button>
        </div>
        <button
          type="button"
          className="icon-btn xs"
          title="新建对话"
          aria-label="新建对话"
          onClick={handleNewChat}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5" />
            <path d="M16 5h6" />
            <path d="M19 2v6" />
          </svg>
        </button>
        <button
          type="button"
          className="icon-btn xs"
          title="AI 配置"
          aria-label="AI 配置"
          onClick={openAiSettings}
        >
          <FluentIcon icon={Settings24Regular} size={15} />
        </button>
        <button
          type="button"
          className="icon-btn xs"
          title="关闭"
          aria-label="关闭 AI 助手"
          onClick={() => toggleAiPanel(false)}
        >
          <FluentIcon icon={Dismiss24Regular} size={15} />
        </button>
      </div>

      {activeMode === 'chat' && (
        <div className="ai-top-controls">
          <div className="ai-scope-seg" role="tablist" aria-label="检索范围">
            {SCOPE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={scope === opt.value}
                className={`ai-scope-btn ${scope === opt.value ? 'is-active' : ''}`}
                onClick={() => setScope(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {currentPageSelectedIds.length > 0 && scope === 'page' && (
            <div className="ai-selection-pill">
              <span>
                {useCanvasSelection
                  ? `已聚焦画布选中的 ${currentPageSelectedIds.length} 个内容块`
                  : '当前已切回整页上下文'}
              </span>
              <button
                type="button"
                className="ai-pill-link"
                onClick={() => setUseCanvasSelection((v) => !v)}
              >
                {useCanvasSelection ? '改读整页' : '只读选中块'}
              </button>
            </div>
          )}
          {chatImageModeNotice && (
            <div className={`ai-img-notice is-${chatImageModeNotice.tone}`} role="status">
              <span>{chatImageModeNotice.text}</span>
              <button
                type="button"
                className="ai-pill-link"
                onClick={() => setVisionEnabled((v) => !v)}
              >
                {visionEnabled ? '改极速保位' : '开启看图'}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="ai-panel-body">
        {workflowNotice && (
          <div className="ai-img-notice is-warn ai-dismissible-notice" role="status">
            <span>{workflowNotice}</span>
            <button
              type="button"
              className="icon-btn xs"
              aria-label="关闭提示"
              onClick={() => setWorkflowNotice(null)}
            >
              <FluentIcon icon={Dismiss24Regular} size={13} />
            </button>
          </div>
        )}
        {lastUndoBatch && (
          <div className="ai-undo-banner">
            <span className="ai-undo-label">已应用：{lastUndoBatch.label}</span>
            <button type="button" className="btn compact" onClick={handleUndoBatch}>
              <FluentIcon icon={ArrowUndo24Regular} size={13} />
              <span>一键撤销</span>
            </button>
          </div>
        )}

        {planCard && !confirmStep && (
          <div className="ai-plan-card" role="region" aria-label={planCard.title}>
            <div className="ai-plan-header">
              <strong>{planCard.title}</strong>
              <button type="button" className="icon-btn xs" aria-label="关闭提案" onClick={closePlanCard}>
                <FluentIcon icon={Dismiss24Regular} size={14} />
              </button>
            </div>
            <p className="ai-plan-summary">{planCard.summary}</p>
            {planCard.actions.length > 0 && (
              <div className="ai-plan-items">
                {planCard.actions.map((action) => {
                  const isDanger = action.kind === 'trash_pages';
                  const isNewTaxonomy = action.kind === 'create_section' || (action.kind === 'update_tags' && action.isNewTag);
                  return (
                    <label
                      key={action.id}
                      className={`ai-plan-item ${action.checked ? 'is-selected' : ''} ${isDanger ? 'is-danger' : ''}`}
                    >
                      <input
                        type={isReflowPlan ? 'radio' : 'checkbox'}
                        name={isReflowPlan ? 'ai-reflow-mode' : undefined}
                        checked={action.checked}
                        onChange={() => {
                          if (isReflowPlan) handleSelectExclusiveAction(action.id);
                          else handleTogglePlanAction(action.id);
                        }}
                      />
                      <div className="ai-plan-item-body">
                        <span className="ai-plan-item-title">
                          <span>{action.label}</span>
                          {isDanger && <span className="ai-risk-badge">高影响</span>}
                          {isNewTaxonomy && <span className="ai-new-badge">新增建议</span>}
                        </span>
                        <small>{action.detail}</small>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
            <div className="ai-plan-footer">
              <button type="button" className="btn compact" onClick={closePlanCard}>
                放弃
              </button>
              {planCard.actions.length > 0 && (
                <button
                  type="button"
                  className="btn primary compact"
                  disabled={selectedPlanActions.length === 0}
                  onClick={() => setConfirmStep(true)}
                >
                  下一步：确认 ({selectedPlanActions.length})
                </button>
              )}
            </div>
          </div>
        )}

        {planCard && confirmStep && (
          <div className={`ai-confirm-card ${planHasDanger ? 'is-danger' : ''}`} role="alertdialog" aria-label={`二次确认：${planCard.title}`}>
            <div className="ai-plan-header">
              <strong className="ai-confirm-title">
                <FluentIcon icon={Warning20Regular} size={15} />
                <span>请二次确认：{planCard.title}</span>
              </strong>
              <button type="button" className="icon-btn xs" aria-label="关闭确认" onClick={closePlanCard}>
                <FluentIcon icon={Dismiss24Regular} size={14} />
              </button>
            </div>
            <ul className="ai-confirm-list">
              {selectedPlanActions.map((action) => (
                <li key={action.id}>
                  <span>{action.label}</span>
                  <small>{action.detail}</small>
                </li>
              ))}
            </ul>
            <p className="ai-confirm-note">
              {planHasDanger
                ? '包含移入回收站操作；确认后仍可前往回收站恢复，其余变更支持一键撤销。'
                : '确认后才会修改当前笔记数据，重排 / 标签 / 移动 / 重命名 / 追加双链均支持一键撤销。'}
            </p>
            <div className="ai-plan-footer">
              <button type="button" className="btn compact" onClick={() => setConfirmStep(false)}>
                返回修改
              </button>
              <button
                type="button"
                className={`btn compact ${planHasDanger ? 'danger' : 'primary'}`}
                onClick={() => void handleApplyPlan()}
              >
                确认执行
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="ai-error" role="alert">
            {error}
          </div>
        )}

        {activeMode === 'organize' ? (
          <AiOrganizeTab
            configured={configured}
            busy={loading}
            progress={workflowProgress}
            currentPage={currentPage}
            currentSectionId={currentSectionId}
            currentNotebookId={currentNotebookId}
            sections={sections}
            unlockedPages={unlockedPages}
            blocks={blocks}
            selectedBlockCount={useCanvasSelection ? currentPageSelectedIds.length : 0}
            currentPageImageCount={currentPageTotalImageCount}
            visionEnabled={visionEnabled}
            onToggleVision={() => setVisionEnabled((v) => !v)}
            crossScope={crossScope}
            onChangeCrossScope={setCrossScope}
            manualPageIds={manualPageIds}
            onChangeManualPageIds={setManualPageIds}
            topicHint={topicHint}
            onChangeTopicHint={setTopicHint}
            healthReport={healthReport}
            onRunSinglePreset={handleRunSinglePreset}
            onProposeReflow={handleProposeReflow}
            onRunClassify={(ids) => void runCrossWorkflow(runSmartClassifyWorkflow, ids)}
            onRunStructureOrganize={(ids) => void runCrossWorkflow((base) => runStructureOrganizeWorkflow({ ...base, instruction: topicHint }), ids)}
            onRunMerge={(ids) => void runCrossWorkflow((base) => runMergePagesWorkflow({ ...base, instruction: topicHint }), ids)}
            onRunDeepOverview={(ids) => void runCrossWorkflow((base) => runDeepOverviewWorkflow({ ...base, topic: topicHint }), ids)}
            onRunTodoDigest={(ids) => void runCrossWorkflow((base) => runCrossPageTodoDigestWorkflow({ ...base, focusNote: topicHint }), ids)}
            onRunDiscoverLinks={(ids) => void runCrossWorkflow(runDiscoverLinksWorkflow, ids)}
            onRunHealthCheck={() => void handleProposeHealthCheck()}
            onCancelWorkflow={() => abortRef.current?.abort()}
            onOpenAiSettings={openAiSettings}
          />
        ) : (
          <>
            {!configured && (
              <div className="ai-unconfigured-banner">
                <p>尚未配置模型或 API Key。先前往设置完成 BYOK 配置，即可流式问答、整理笔记并一键写回页面。</p>
                <button type="button" className="btn primary compact" onClick={openAiSettings}>
                  去设置 AI 助手
                </button>
              </div>
            )}

            {messages.length === 0 && !streamingMsg && (
              <div className="ai-empty-state">
                <p className="ai-empty-hint">
                  输入 <code>@</code> 可指定多篇笔记作为上下文，在画布选中内容块会自动聚焦；AI 回复支持一键追加、安全替换或另存为新页（加密页自动屏蔽）。
                </p>
                <div className="ai-quick-prompts">
                  {QUICK_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="ai-quick-btn"
                      disabled={loading || !configured}
                      onClick={() => void handleSend({ overridePrompt: prompt })}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="ai-messages">
              {messages.map((msg, idx) => {
                const msgRegistry = msg.role === 'assistant' ? anchorsToRegistry(msg.imageAnchors) : null;
                const renderedPreviewHtml = msg.role === 'assistant'
                  ? aiMarkdownToNoteHtmlWithImages(msg.content, unlockedPages, msgRegistry, {
                    previewMode: true,
                    previewUrlMap,
                  }).html
                  : '';
                const hasInlineImages = Boolean(msgRegistry && msgRegistry.anchors.length > 0);
                return (
                <div key={idx} className={`ai-msg is-${msg.role}`}>
                  {msg.contextLabel && (
                    <div className="ai-msg-context-tag">{msg.contextLabel}</div>
                  )}
                  {msg.role === 'assistant' && msg.imageNotice && (
                    <div className="ai-msg-img-notice">{msg.imageNotice}</div>
                  )}
                  {msg.role === 'assistant' && msg.reasoning && (
                    <details className="ai-reasoning">
                      <summary>思考过程</summary>
                      <div className="ai-reasoning-body">{msg.reasoning}</div>
                    </details>
                  )}
                  {msg.role === 'assistant' ? (
                    <div
                      className="ai-msg-rich prose"
                      onClick={handleRichMsgClick}
                      dangerouslySetInnerHTML={{ __html: renderedPreviewHtml }}
                    />
                  ) : (
                    <div className="ai-msg-content">{msg.content}</div>
                  )}
                  {msg.role === 'assistant' && (
                    <div className="ai-msg-actions" aria-label="写回笔记操作">
                      <button
                        type="button"
                        className="ai-msg-act-btn"
                        title="复制 Markdown"
                        onClick={() => void handleCopyMessage(msg.content)}
                      >
                        <FluentIcon icon={Copy24Regular} size={13} />
                        <span>复制</span>
                      </button>
                      <button
                        type="button"
                        className="ai-msg-act-btn"
                        disabled={!currentPageId}
                        title="在当前页面底部新增一个整理块（不改动原有内容）"
                        onClick={() => handleAppendMessageToPage(msg)}
                      >
                        <FluentIcon icon={Add24Regular} size={13} />
                        <span>追加本页</span>
                      </button>
                      <button
                        type="button"
                        className="ai-msg-act-btn"
                        disabled={!currentPageId}
                        title={useCanvasSelection && currentPageSelectedIds.length > 0
                          ? '替换画布中选中的内容块（原位还原图片并保留附件）'
                          : hasInlineImages
                            ? '替换本页内容并按段落原位还原图片（保护表格、附件、裁剪图与锁定块）'
                            : '替换本页纯文字（完整保留图片、附件、表格与手写）'}
                        onClick={() => setPendingReplaceIdx((cur) => (cur === idx ? null : idx))}
                      >
                        <FluentIcon icon={ArrowSwap24Regular} size={13} />
                        <span>
                          {useCanvasSelection && currentPageSelectedIds.length > 0
                            ? '替换选中块'
                            : hasInlineImages
                              ? '替换本页'
                              : '替换文字'}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ai-msg-act-btn"
                        title="以整理结果新建一页笔记（含原位图片，不改动原页）"
                        onClick={() => handleSaveMessageAsNewPage(msg)}
                      >
                        <FluentIcon icon={DocumentAdd24Regular} size={13} />
                        <span>另存新页</span>
                      </button>
                    </div>
                  )}
                  {msg.role === 'assistant' && pendingReplaceIdx === idx && replacePreviewPlan && (
                    <div className="ai-replace-confirm" role="alertdialog" aria-label="确认写回替换">
                      <p>
                        {replacePreviewPlan.scope === 'selection'
                          ? `将替换画布选中的 ${currentPageSelectedIds.length} 个内容块${
                            replacePreviewPlan.restoredImageCount > 0 ? `，原位还原 ${replacePreviewPlan.restoredImageCount} 张图片` : ''
                          }${
                            replacePreviewPlan.missingImageCount > 0 ? `（另有 ${replacePreviewPlan.missingImageCount} 张未归位图片将自动保留在文末）` : ''
                          }${
                            replacePreviewPlan.preservedInlineMedia && replacePreviewPlan.missingImageCount === 0 ? '（块内附件/图片会自动保留）' : ''
                          }。`
                          : `将整理替换本页内容${
                            replacePreviewPlan.restoredImageCount > 0 ? `，按段落原位还原 ${replacePreviewPlan.restoredImageCount} 张图片` : ''
                          }${
                            replacePreviewPlan.missingImageCount > 0 ? `（另有 ${replacePreviewPlan.missingImageCount} 张 AI 未标注位置的图片将自动保留在文末）` : ''
                          }${
                            replacePreviewPlan.preservedBlockCount > 0 ? `，并完整保留 ${replacePreviewPlan.preservedBlockCount} 个受保护块（表格/附件/裁剪图/锁定块）在下方` : ''
                          }。`}
                        替换前会自动保存版本快照，随时可用 Ctrl+Z 撤销。
                      </p>
                      <div className="ai-plan-footer">
                        <button type="button" className="btn compact" onClick={() => setPendingReplaceIdx(null)}>
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn primary compact"
                          onClick={() => void handleConfirmReplaceOnPage(msg)}
                        >
                          确认替换
                        </button>
                      </div>
                    </div>
                  )}
                  {msg.role === 'assistant' && msg.citations && msg.citations.length > 0 && (
                    <div className="ai-citations" aria-label="引用来源">
                      {msg.citations.map((c) => (
                        <button
                          key={`${idx}-${c.pageId}`}
                          type="button"
                          className="ai-citation-chip"
                          title={`跳转到《${c.pageTitle}》`}
                          onClick={() => handleJump(c)}
                        >
                          <FluentIcon icon={DocumentText24Regular} size={13} />
                          <span>{c.pageTitle}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                );
              })}

              {streamingMsg && (
                <div className="ai-msg is-assistant is-streaming">
                  {streamingMsg.imageNotice && (
                    <div className="ai-msg-img-notice">{streamingMsg.imageNotice}</div>
                  )}
                  {streamingMsg.reasoning && (
                    <details className="ai-reasoning" open>
                      <summary>思考中…</summary>
                      <div className="ai-reasoning-body">{streamingMsg.reasoning}</div>
                    </details>
                  )}
                  {streamingMsg.content ? (
                    <div
                      className="ai-msg-rich prose"
                      dangerouslySetInnerHTML={{
                        __html: aiMarkdownToNoteHtmlWithImages(
                          streamingMsg.content,
                          unlockedPages,
                          anchorsToRegistry(streamingMsg.imageAnchors),
                          { previewMode: true, previewUrlMap },
                        ).html,
                      }}
                    />
                  ) : (
                    <div className="ai-msg-loading-text">正在检索笔记并流式生成回答…</div>
                  )}
                </div>
              )}

              <div ref={listEndRef} />
            </div>
          </>
        )}
      </div>

      {activeMode === 'chat' && (
        <div className="ai-panel-footer">
          {mentionPickerOpen && (
            <div className="ai-mention-popover" role="listbox" aria-label="选择要引用的笔记">
              <div className="ai-mention-head">
                <span>选择要引用的笔记{mentionQuery ? `（筛选：${mentionQuery}）` : ''}</span>
                <button type="button" className="icon-btn xs" onClick={() => setMentionPickerOpen(false)}>
                  <FluentIcon icon={Dismiss24Regular} size={13} />
                </button>
              </div>
              {mentionCandidates.length > 0 ? (
                mentionCandidates.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="option"
                    className="ai-mention-item"
                    onClick={() => handlePickMention(p.id)}
                  >
                    <FluentIcon icon={DocumentText24Regular} size={13} />
                    <span>{p.title || '无标题页面'}</span>
                  </button>
                ))
              ) : (
                <div className="ai-mention-empty">无匹配未锁定页面</div>
              )}
            </div>
          )}

          {mentionedPageIds.length > 0 && (
            <div className="ai-mentioned-chips" aria-label="已引用笔记">
              {mentionedPageIds.map((pid) => {
                const pg = pages.find((p) => p.id === pid);
                return (
                  <span key={pid} className="ai-mentioned-chip">
                    <span>@{pg?.title || '无标题'}</span>
                    <button
                      type="button"
                      aria-label={`移除引用 ${pg?.title ?? ''}`}
                      onClick={() => setMentionedPageIds((prev) => prev.filter((id) => id !== pid))}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div className="ai-composer">
            <textarea
              ref={inputRef}
              className="ai-input"
              rows={2}
              placeholder="输入问题或整理指令（输入 @ 引用指定笔记，Enter 发送）"
              value={input}
              onChange={(event) => handleInputChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape' && mentionPickerOpen) {
                  event.preventDefault();
                  setMentionPickerOpen(false);
                  return;
                }
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void handleSend();
                }
              }}
            />
            <div className="ai-footer-bar">
              <div className="ai-footer-meta">
                <button
                  type="button"
                  className="ai-mention-trigger"
                  title="引用指定笔记到本次对话上下文"
                  onClick={() => {
                    setMentionPickerOpen((v) => !v);
                    setMentionQuery('');
                  }}
                >
                  @引用
                </button>
                {selectedModels.length > 1 ? (
                  <AppSelect
                    className="ai-model-select"
                    aria-label="切换模型"
                    title={config.baseUrl}
                    value={config.model}
                    onChange={(event) => handleQuickModelChange(event.target.value)}
                  >
                    {selectedModels.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </AppSelect>
                ) : (
                  <span className="ai-model-tag" title={config.baseUrl}>
                    {config.model || '未配置模型'}
                  </span>
                )}
                <button
                  type="button"
                  className={`ai-thinking-toggle ${thinking.enabled ? 'is-active' : ''}`}
                  title={thinking.enabled ? `思考模式已开启（深度：${thinking.effort}），点击关闭` : '点击开启思考模式'}
                  onClick={handleToggleThinking}
                >
                  {thinking.enabled ? `思考·${thinking.effort === 'high' ? '高' : thinking.effort === 'low' ? '低' : '中'}` : '思考·关'}
                </button>
                <button
                  type="button"
                  className={`ai-thinking-toggle ai-vision-toggle ${visionEnabled ? 'is-active' : ''}`}
                  title={visionEnabled
                    ? `看图模式已开启：单次最多压缩直传前 ${AI_VISION_MAX_IMAGES} 张图给多模态模型，若模型不支持自动降级为本地 OCR`
                    : `极速保位模式（默认）：零等待原位还原全部图片，点击开启多模态看图（上限 ${AI_VISION_MAX_IMAGES} 张）`}
                  onClick={() => setVisionEnabled((v) => !v)}
                >
                  <FluentIcon icon={Image24Regular} size={12} />
                  <span>{visionEnabled ? '看图·开' : '看图·关'}</span>
                </button>
              </div>
              {loading ? (
                <button
                  type="button"
                  className="btn compact"
                  title="停止生成"
                  onClick={() => abortRef.current?.abort()}
                >
                  <FluentIcon icon={Stop24Regular} size={14} />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary compact"
                  disabled={!input.trim() || !configured}
                  onClick={() => void handleSend()}
                >
                  <FluentIcon icon={Send24Regular} size={14} />
                  <span>发送</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
