import { useEffect, useRef, useState } from 'react';
import {
  ArrowUndo24Regular,
  Delete24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Grid24Regular,
  Organization24Regular,
  Send24Regular,
  Settings24Regular,
  Sparkle24Regular,
  Stop24Regular,
  Warning20Regular,
} from '@fluentui/react-icons';
import { AppSelect } from '../../shared/ui/AppSelect';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { blockToText } from '../../blocks';
import { buildInlineTableHtmlFromMatrix } from '../../editor';
import { DEFAULT_AI_THINKING, isAiConfigured, loadAiApiKey, loadAiConfig, saveAiConfig } from './config';
import { searchNotesForAi, type AiSearchScope } from './retriever';
import { askAiWithContext, type AiChatMessage, type AiCitation } from './provider';
import { buildOverviewPageBlocks, computeReflowLayout, getPageLayoutSummary, type ReflowMode } from './layout';
import { measureRenderedBlockHeights } from './layoutDom';
import { findDuplicatesAndOrphans } from './organizer';
import type { AiActionPlanCard, AiProposalAction, AiUndoBatchRecord } from './actionPlan';
import './AiPanel.css';

const SCOPE_OPTIONS: { value: AiSearchScope; label: string }[] = [
  { value: 'page', label: '当前页' },
  { value: 'section', label: '分节' },
  { value: 'notebook', label: '笔记本' },
  { value: 'all', label: '全部' },
];

const QUICK_PROMPTS = [
  '总结当前内容的核心要点',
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
  const currentPageId = useStore((s) => s.currentPageId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const notify = useStore((s) => s.notify);
  const pushSnapshot = useStore((s) => s.pushSnapshot);
  const updateBlock = useStore((s) => s.updateBlock);
  const createPage = useStore((s) => s.createPage);
  const addTextBlock = useStore((s) => s.addTextBlock);
  const updatePageTags = useStore((s) => s.updatePageTags);
  const movePagesToSection = useStore((s) => s.movePagesToSection);
  const setPagesPinned = useStore((s) => s.setPagesPinned);
  const setPagesFavorite = useStore((s) => s.setPagesFavorite);
  const deletePages = useStore((s) => s.deletePages);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const unlockedIds = useStore((s) => s.unlockedIds);

  const [scope, setScope] = useState<AiSearchScope>('all');
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [planCard, setPlanCard] = useState<AiActionPlanCard | null>(null);
  const [confirmStep, setConfirmStep] = useState(false);
  const [lastUndoBatch, setLastUndoBatch] = useState<AiUndoBatchRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setConfigTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, loading]);

  useEffect(() => {
    if (open) void ensureAllBlocksLoaded();
  }, [open, ensureAllBlocksLoaded]);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  if (!open) return null;

  const config = loadAiConfig();
  const apiKey = loadAiApiKey();
  const configured = isAiConfigured(config, apiKey);
  const selectedModels = (config.models && config.models.length > 0)
    ? config.models
    : (config.model ? [config.model] : []);
  const thinking = config.thinking ?? DEFAULT_AI_THINKING;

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

  const handleProposeOverview = async () => {
    await ensureAllBlocksLoaded();
    const latestBlocks = useStore.getState().blocks;
    const query = input.trim();
    const hits = searchNotesForAi({
      query,
      scope,
      notebooks,
      sections,
      pages,
      blocks: latestBlocks,
      currentPageId,
      currentSectionId,
      currentNotebookId,
      unlockedIds,
      topK: 8,
      blockToPlainText: blockToText,
    });
    if (!hits.length) {
      notify('当前范围内没有可汇总的未锁定页面');
      return;
    }
    const title = query ? `主题总览：${query}` : `笔记总览（${new Date().toLocaleDateString('zh-CN')}）`;
    const drafts = buildOverviewPageBlocks(title, hits);
    const scopeLabel = SCOPE_OPTIONS.find((o) => o.value === scope)?.label ?? scope;
    setConfirmStep(false);
    setPlanCard({
      id: `plan-overview-${Date.now()}`,
      title: '跨页生成总览页',
      summary: `将基于「${scopeLabel}」范围内的 ${hits.length} 篇相关页面新建一页总览，包含标题区、来源索引表与分组摘要卡片（不改动原笔记）。`,
      actions: [
        {
          id: 'overview-create',
          kind: 'create_overview_page',
          label: `新建《${title}》`,
          detail: `写入 ${drafts.length} 个结构化内容块（不改动原页面）`,
          checked: true,
          sectionId: currentSectionId ?? undefined,
          title,
          drafts,
        },
      ],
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
    if (actions.length === 0) {
      notify('笔记库状态良好，没有待处理的空页或无标签页');
    }
  };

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
    let executed = 0;

    for (const action of selected) {
      if (action.kind === 'reflow_layout') {
        if (action.updates.length > 0) {
          pushSnapshot(`AI 重排（${action.mode}）`);
          const prevPositions = action.updates
            .map((u) => {
              const b = blocks.find((cand) => cand.id === u.id);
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
      } else if (action.kind === 'update_tags') {
        const prevTags = action.pageIds
          .map((id) => {
            const p = pages.find((cand) => cand.id === id);
            return p ? { id: p.id, prevTags: p.tags ? [...p.tags] : undefined } : null;
          })
          .filter((item): item is { id: string; prevTags: string[] | undefined } => Boolean(item));
        const changed = updatePageTags(action.pageIds, action.tags, action.mode);
        if (changed > 0) {
          undoRecord.pageTags = [...(undoRecord.pageTags ?? []), ...prevTags];
          executed += 1;
        }
      } else if (action.kind === 'move_pages') {
        const prevSections = action.pageIds
          .map((id) => {
            const p = pages.find((cand) => cand.id === id);
            return p ? { id: p.id, prevSectionId: p.sectionId } : null;
          })
          .filter((item): item is { id: string; prevSectionId: string } => Boolean(item));
        const moved = movePagesToSection(action.pageIds, action.targetSectionId);
        if (moved > 0) {
          undoRecord.pageSections = [...(undoRecord.pageSections ?? []), ...prevSections];
          executed += 1;
        }
      } else if (action.kind === 'set_pin_or_favorite') {
        if (action.target === 'pin') {
          const prevPins = action.pageIds
            .map((id) => {
              const p = pages.find((cand) => cand.id === id);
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
      || undoRecord.pagePins?.length
      || undoRecord.pageFavorites?.length,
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
    const label = lastUndoBatch.label;
    setLastUndoBatch(null);
    notify(`已撤销「${label}」`);
  };

  const handleSend = async (overridePrompt?: string) => {
    const question = (overridePrompt ?? input).trim();
    if (!question || loading) return;
    setError(null);
    if (!overridePrompt) setInput('');

    const nextHistory: AiChatMessage[] = [...messages, { role: 'user', content: question }];
    setMessages(nextHistory);
    setLoading(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (scope !== 'page') {
        await ensureAllBlocksLoaded();
      }
      const latestBlocks = useStore.getState().blocks;
      const hits = searchNotesForAi({
        query: question,
        scope,
        notebooks,
        sections,
        pages,
        blocks: latestBlocks,
        currentPageId,
        currentSectionId,
        currentNotebookId,
        unlockedIds,
        topK: scope === 'page' ? 1 : 8,
        blockToPlainText: blockToText,
      });

      const result = await askAiWithContext({
        config,
        apiKey,
        question,
        hits,
        history: messages,
        signal: controller.signal,
      });

      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: result.answer,
          reasoning: result.reasoning,
          citations: result.citations,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败，请稍后重试。');
    } finally {
      abortRef.current = null;
      setLoading(false);
    }
  };

  const isReflowPlan = Boolean(planCard?.actions.length && planCard.actions.every((a) => a.kind === 'reflow_layout'));
  const selectedPlanActions = planCard ? planCard.actions.filter((a) => a.checked) : [];
  const planHasDanger = selectedPlanActions.some((a) => a.kind === 'trash_pages');

  return (
    <aside className="side-inspector ai-panel" aria-label="AI 助手">
      <div className="side-inspector-head">
        <div className="side-inspector-title">
          <FluentIcon icon={Sparkle24Regular} size={16} />
          <span>AI 助手</span>
        </div>
        <span className="search-count-badge" title="本地检索后直连你配置的模型，不经过星月云端">local · 隐私</span>
        {messages.length > 0 && (
          <button
            type="button"
            className="icon-btn xs"
            title="清空对话"
            aria-label="清空对话"
            onClick={() => {
              setMessages([]);
              setError(null);
            }}
          >
            <FluentIcon icon={Delete24Regular} size={15} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn xs"
          title="AI 配置"
          aria-label="AI 配置"
          onClick={() => toggleSettings(true)}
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

        <div className="ai-tool-bar" aria-label="画布与笔记库工具">
          <button type="button" className="ai-tool-btn" onClick={handleProposeReflow} title="检查重叠并生成单栏/双栏/瀑布网格重排提案">
            <FluentIcon icon={Grid24Regular} size={13} />
            <span>重排画布</span>
          </button>
          <button type="button" className="ai-tool-btn" onClick={handleProposeOverview} title="把当前范围的笔记汇总新建一页总览">
            <FluentIcon icon={DocumentText24Regular} size={13} />
            <span>生成总览</span>
          </button>
          <button type="button" className="ai-tool-btn" onClick={handleProposeHealthCheck} title="扫描重复页、空白页、未命名与无标签页">
            <FluentIcon icon={Organization24Regular} size={13} />
            <span>库巡检</span>
          </button>
        </div>
      </div>

      <div className="ai-panel-body">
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
                  下一步：确认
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
                : '确认后才会修改当前笔记数据，重排 / 标签等操作支持一键撤销。'}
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

        {!configured && (
          <div className="ai-unconfigured-banner">
            <p>尚未配置模型或 API Key。先前往设置完成 BYOK 配置，即可在本地检索后进行跨页问答。</p>
            <button type="button" className="btn primary compact" onClick={() => toggleSettings(true)}>
              去设置 AI 助手
            </button>
          </div>
        )}

        {messages.length === 0 && (
          <div className="ai-empty-state">
            <p className="ai-empty-hint">
              提问时会先在本地用 BM25 检索相关片段（跳过未解锁的加密页面），再交由模型回答并附上可点击的来源跳转。
            </p>
            <div className="ai-quick-prompts">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="ai-quick-btn"
                  disabled={loading}
                  onClick={() => void handleSend(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="ai-messages">
          {messages.map((msg, idx) => (
            <div key={idx} className={`ai-msg is-${msg.role}`}>
              {msg.role === 'assistant' && msg.reasoning && (
                <details className="ai-reasoning">
                  <summary>思考过程</summary>
                  <div className="ai-reasoning-body">{msg.reasoning}</div>
                </details>
              )}
              <div className="ai-msg-content">{msg.content}</div>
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
          ))}
          {loading && (
            <div className="ai-msg is-assistant is-loading">
              正在检索本地笔记并生成回答…
            </div>
          )}
          {error && (
            <div className="ai-error" role="alert">
              {error}
            </div>
          )}
          <div ref={listEndRef} />
        </div>
      </div>

      <div className="ai-panel-footer">
        <div className="ai-composer">
          <textarea
            className="ai-input"
            rows={2}
            placeholder="向你的笔记提问（Enter 发送，Shift+Enter 换行）"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void handleSend();
              }
            }}
          />
          <div className="ai-footer-bar">
            <div className="ai-footer-meta">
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
            </div>
            {loading ? (
              <button
                type="button"
                className="btn compact"
                onClick={() => abortRef.current?.abort()}
              >
                <FluentIcon icon={Stop24Regular} size={13} />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn primary compact"
                disabled={!input.trim()}
                onClick={() => void handleSend()}
              >
                <FluentIcon icon={Send24Regular} size={13} />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
