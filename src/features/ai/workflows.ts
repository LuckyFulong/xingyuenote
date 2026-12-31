import type { Block, Notebook, Page, Section } from '../../types.ts';
import type { AiActionPlanCard, AiProposalAction } from './actionPlan.ts';
import {
  buildImagePromptGuidelines,
  buildMissingImagesFooterHtml,
  buildPageContextWithImages,
  countImagesInBlocks,
  createAiImageRegistry,
  type AiImageRegistry,
  type AiVisionImageInput,
} from './imageContext.ts';
import {
  buildMultimodalUserContent,
  callAiCompletion,
  extractJsonFromAiText,
  isVisionUnsupportedError,
} from './provider.ts';
import { tokenizeForBm25 } from './retriever.ts';
import type { AiProviderConfig } from './types.ts';
import { aiMarkdownToNoteHtml, aiMarkdownToNoteHtmlWithImages, extractAiDraftTitle } from './writeback.ts';

export type SinglePagePresetId = 'structure' | 'summary' | 'todos' | 'table';

export interface SinglePagePreset {
  id: SinglePagePresetId;
  label: string;
  shortDesc: string;
  prompt: string;
  systemAddendum: string;
}

export const SINGLE_PAGE_PRESETS: SinglePagePreset[] = [
  {
    id: 'structure',
    label: '结构化整理',
    shortDesc: '理清层级、标题、要点与逻辑，原位保留全部图片与细节',
    prompt: '请将当前笔记整理为结构清晰的 Markdown 文档：梳理逻辑层级、使用恰当的标题（## / ###）和列表、加粗关键结论，完整保留原始数据、参数与事实细节，不要编造。如果资料中包含 `{{IMG:k}}` 图片占位符，请务必将每张图保留在对应段落的正下方。',
    systemAddendum: '请直接输出整理后的 Markdown 正文（首行可用 `# 标题`），不要添加多余寒暄开场白，方便用户直接写回笔记。',
  },
  {
    id: 'summary',
    label: '提炼摘要',
    shortDesc: '提炼核心结论、3-5 条要点与关键词',
    prompt: '请提炼当前笔记的核心摘要，按以下结构输出 Markdown：\n1. **一句话结论**\n2. **核心要点**（3-5 条）\n3. **关键词与待确认问题**（如有）',
    systemAddendum: '请直接输出结构清晰的 Markdown 摘要，言简意赅，忠实于原文。',
  },
  {
    id: 'todos',
    label: '提取待办',
    shortDesc: '识别行动项并输出可勾选待办清单',
    prompt: '请从当前笔记中提取所有需要跟进的行动项、未完成任务与后续计划，使用标准 Markdown 待办列表格式（`- [ ] 任务内容`）输出，如有负责人、时间节点或优先级请一并标注。',
    systemAddendum: '每条待办必须以 `- [ ] ` 开头（已完成的用 `- [x] `），方便一键写回转为星月笔记原生可勾选待办框。',
  },
  {
    id: 'table',
    label: '整理为表格',
    shortDesc: '提炼对比维度并生成原生 Markdown 表格',
    prompt: '请将当前笔记中的信息、参数、方案或条目提炼出清晰维度，整理为规范的 Markdown 表格（并在表格下方用简短要点补充不适合入表的备注）。',
    systemAddendum: '务必使用标准 GFM Markdown 表格语法（`| 列1 | 列2 |` + 分隔行），以便一键写回生成星月原生表格。',
  },
];

export interface WorkflowProgress {
  done: number;
  total: number;
  label: string;
}

export interface WorkflowBaseInput {
  config: AiProviderConfig;
  apiKey: string;
  notebooks: readonly Notebook[];
  sections: readonly Section[];
  pages: readonly Page[];
  blocks: readonly Block[];
  unlockedIds: readonly string[];
  targetPageIds: readonly string[];
  currentSectionId: string | null;
  currentNotebookId: string | null;
  blockToPlainText: (block: Block) => string;
  /** When true, attach up to 8 compressed images for multimodal models (auto-fallback to OCR if unsupported). */
  includeImages?: boolean;
  /** Optional store updater so fallback offline OCR results are cached back onto source blocks. */
  updateBlock?: (id: string, patch: Partial<Block>, options?: { history?: boolean }) => void;
  /** Optional callback for transparent notices (e.g. 8-image vision cap or OCR fallback). */
  onNotice?: (message: string) => void;
  signal?: AbortSignal;
  onProgress?: (p: WorkflowProgress) => void;
}

const UNTITLED_RE = /^(无标题页面?|未命名(页面)?|new page|untitled)$/i;

function isLocked(page: Page, section: Section | undefined, unlocked: Set<string>): boolean {
  return Boolean((section?.lockHash && !unlocked.has(section.id)) || (page.lockHash && !unlocked.has(page.id)));
}

function getUnlockedTargetPages(input: {
  sections: readonly Section[];
  pages: readonly Page[];
  unlockedIds: readonly string[];
  targetPageIds: readonly string[];
}): { unlockedPages: Page[]; skippedLocked: number; sectionMap: Map<string, Section> } {
  const unlocked = new Set(input.unlockedIds);
  const sectionMap = new Map(input.sections.map((s) => [s.id, s]));
  const targetSet = new Set(input.targetPageIds);
  const unlockedPages: Page[] = [];
  let skippedLocked = 0;
  for (const p of input.pages) {
    if (!targetSet.has(p.id)) continue;
    if (isLocked(p, sectionMap.get(p.sectionId), unlocked)) {
      skippedLocked += 1;
      continue;
    }
    unlockedPages.push(p);
  }
  return { unlockedPages, skippedLocked, sectionMap };
}

function collectPageText(
  pageId: string,
  blocksByPage: Map<string, Block[]>,
  blockToPlainText: (b: Block) => string,
  maxChars: number,
): string {
  const list = (blocksByPage.get(pageId) ?? []).slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const parts: string[] = [];
  let len = 0;
  for (const blk of list) {
    const txt = blockToPlainText(blk).trim();
    if (!txt) continue;
    if (len + txt.length > maxChars) {
      const rem = maxChars - len;
      if (rem > 20) parts.push(`${txt.slice(0, rem)}…`);
      break;
    }
    parts.push(txt);
    len += txt.length + 1;
  }
  return parts.join('\n');
}

function groupBlocksByPage(blocks: readonly Block[]): Map<string, Block[]> {
  const map = new Map<string, Block[]>();
  for (const b of blocks) {
    const arr = map.get(b.pageId);
    if (arr) arr.push(b);
    else map.set(b.pageId, [b]);
  }
  return map;
}

// ============================================================================
// 1. Smart Classify, Tag & Rename (Strong preference for existing taxonomy)
// ============================================================================

export interface RawClassifyBatchResult {
  newSections?: Array<{ tempKey?: string; name?: string; reason?: string }>;
  pages?: Array<{
    pageId?: string;
    suggestedTitle?: string | null;
    addTags?: string[];
    moveToSectionId?: string | null;
    moveToNewSectionKey?: string | null;
    reason?: string;
  }>;
}

/**
 * Pure transformer from parsed LLM classify responses into an undoable `AiActionPlanCard`.
 * Enforces the user-approved rules:
 * - Reuse existing sections & tags first (checked by default)
 * - Proposed new sections & brand-new tags default to `checked: false`
 */
export function buildClassifyPlanFromResults(params: {
  batchResults: readonly RawClassifyBatchResult[];
  pages: readonly Page[];
  sections: readonly Section[];
  existingTagPool: ReadonlySet<string>;
  scannedCount: number;
  skippedLocked: number;
}): AiActionPlanCard {
  const pageMap = new Map(params.pages.map((p) => [p.id, p]));
  const sectionMap = new Map(params.sections.map((s) => [s.id, s]));
  const existingSectionNames = new Set(params.sections.map((s) => s.name.trim().toLowerCase()));
  const existingTagLower = new Map<string, string>();
  for (const t of params.existingTagPool) {
    const clean = t.trim();
    if (clean) existingTagLower.set(clean.toLowerCase(), clean);
  }

  const actions: AiProposalAction[] = [];
  const createdSectionKeys = new Map<string, { name: string; reason: string }>();

  // First pass: collect proposed new sections (deduped by name, skip if already exists)
  for (const batch of params.batchResults) {
    for (const sec of batch.newSections ?? []) {
      const name = (sec.name ?? '').trim().slice(0, 32);
      const tempKey = (sec.tempKey ?? '').trim();
      if (!name || !tempKey) continue;
      if (existingSectionNames.has(name.toLowerCase())) continue;
      if (!createdSectionKeys.has(tempKey)) {
        createdSectionKeys.set(tempKey, { name, reason: (sec.reason ?? '').trim() });
      }
    }
  }

  for (const [tempKey, info] of createdSectionKeys.entries()) {
    actions.push({
      id: `create-sec-${tempKey}`,
      kind: 'create_section',
      label: `建议新建分节「${info.name}」（默认不勾选）`,
      detail: info.reason || '现有分节均不适合归类该类笔记，勾选后才会新建',
      checked: false,
      name: info.name,
      tempKey,
    });
  }

  // Group moves & tags cleanly
  const seenRenames = new Set<string>();
  const movesByExistingSec = new Map<string, { pageIds: string[]; titles: string[]; reasons: string[] }>();
  const movesByNewSec = new Map<string, { pageIds: string[]; titles: string[] }>();
  const existingTagGroups = new Map<string, { pageIds: string[]; titles: string[] }>();
  const newTagGroups = new Map<string, { pageIds: string[]; titles: string[] }>();

  for (const batch of params.batchResults) {
    for (const item of batch.pages ?? []) {
      const pid = (item.pageId ?? '').trim();
      const page = pageMap.get(pid);
      if (!page) continue;

      // 1) Rename untitled or unclear page
      const newTitle = typeof item.suggestedTitle === 'string' ? item.suggestedTitle.trim().slice(0, 64) : '';
      if (newTitle && newTitle !== page.title.trim() && !seenRenames.has(pid)) {
        seenRenames.add(pid);
        const wasUntitled = !page.title.trim() || UNTITLED_RE.test(page.title.trim());
        actions.push({
          id: `rename-${pid}`,
          kind: 'rename_page',
          label: `重命名《${page.title || '无标题页面'}》→《${newTitle}》`,
          detail: item.reason?.trim() || (wasUntitled ? '为无标题页面补充清晰标题' : '优化标题以便检索'),
          checked: wasUntitled,
          pageId: pid,
          oldTitle: page.title,
          newTitle,
        });
      }

      // 2) Tags (separate reused existing tags vs brand-new tags)
      const currentTagsLower = new Set((page.tags ?? []).map((t) => t.trim().toLowerCase()));
      for (const rawTag of item.addTags ?? []) {
        const cleaned = String(rawTag).replace(/^#+/, '').trim().slice(0, 24);
        if (!cleaned) continue;
        const lower = cleaned.toLowerCase();
        if (currentTagsLower.has(lower)) continue;
        currentTagsLower.add(lower);
        const canonicalExisting = existingTagLower.get(lower);
        if (canonicalExisting) {
          const bucket = existingTagGroups.get(canonicalExisting) ?? { pageIds: [], titles: [] };
          bucket.pageIds.push(pid);
          bucket.titles.push(page.title || '无标题页面');
          existingTagGroups.set(canonicalExisting, bucket);
        } else {
          const bucket = newTagGroups.get(cleaned) ?? { pageIds: [], titles: [] };
          bucket.pageIds.push(pid);
          bucket.titles.push(page.title || '无标题页面');
          newTagGroups.set(cleaned, bucket);
        }
      }

      // 3) Move to existing section or proposed new section
      const targetSecId = typeof item.moveToSectionId === 'string' ? item.moveToSectionId.trim() : '';
      const targetNewKey = typeof item.moveToNewSectionKey === 'string' ? item.moveToNewSectionKey.trim() : '';
      if (targetSecId && sectionMap.has(targetSecId) && targetSecId !== page.sectionId) {
        const bucket = movesByExistingSec.get(targetSecId) ?? { pageIds: [], titles: [], reasons: [] };
        if (!bucket.pageIds.includes(pid)) {
          bucket.pageIds.push(pid);
          bucket.titles.push(page.title || '无标题页面');
          if (item.reason?.trim()) bucket.reasons.push(item.reason.trim());
        }
        movesByExistingSec.set(targetSecId, bucket);
      } else if (targetNewKey && createdSectionKeys.has(targetNewKey)) {
        const bucket = movesByNewSec.get(targetNewKey) ?? { pageIds: [], titles: [] };
        if (!bucket.pageIds.includes(pid)) {
          bucket.pageIds.push(pid);
          bucket.titles.push(page.title || '无标题页面');
        }
        movesByNewSec.set(targetNewKey, bucket);
      }
    }
  }

  for (const [secId, bucket] of movesByExistingSec.entries()) {
    const sec = sectionMap.get(secId)!;
    actions.push({
      id: `move-sec-${secId}`,
      kind: 'move_pages',
      label: `移动 ${bucket.pageIds.length} 篇笔记到已有分节「${sec.name}」`,
      detail: `${bucket.titles.slice(0, 4).join('、')}${bucket.titles.length > 4 ? ' 等' : ''}`,
      checked: true,
      pageIds: bucket.pageIds,
      targetSectionId: secId,
    });
  }

  for (const [tempKey, bucket] of movesByNewSec.entries()) {
    const info = createdSectionKeys.get(tempKey)!;
    actions.push({
      id: `move-newsec-${tempKey}`,
      kind: 'move_pages',
      label: `移动 ${bucket.pageIds.length} 篇笔记到新建分节「${info.name}」（需同时勾选新建分节）`,
      detail: `${bucket.titles.slice(0, 4).join('、')}${bucket.titles.length > 4 ? ' 等' : ''}`,
      checked: false,
      pageIds: bucket.pageIds,
      targetSectionId: '',
      targetSectionTempKey: tempKey,
    });
  }

  for (const [tag, bucket] of existingTagGroups.entries()) {
    actions.push({
      id: `tag-reuse-${tag}`,
      kind: 'update_tags',
      label: `为 ${bucket.pageIds.length} 篇笔记打上已有标签 #${tag}`,
      detail: `${bucket.titles.slice(0, 4).join('、')}${bucket.titles.length > 4 ? ' 等' : ''}`,
      checked: true,
      pageIds: bucket.pageIds,
      tags: [tag],
      mode: 'add',
      isNewTag: false,
    });
  }

  for (const [tag, bucket] of newTagGroups.entries()) {
    actions.push({
      id: `tag-new-${tag}`,
      kind: 'update_tags',
      label: `建议新增标签 #${tag}（应用于 ${bucket.pageIds.length} 篇，默认不勾选）`,
      detail: `${bucket.titles.slice(0, 4).join('、')}${bucket.titles.length > 4 ? ' 等' : ''}`,
      checked: false,
      pageIds: bucket.pageIds,
      tags: [tag],
      mode: 'add',
      isNewTag: true,
    });
  }

  return {
    id: `plan-classify-${Date.now()}`,
    title: 'AI 智能归类、打标与命名提案',
    summary: actions.length > 0
      ? `已分析 ${params.scannedCount} 篇笔记${params.skippedLocked ? `（跳过 ${params.skippedLocked} 篇加密页）` : ''}，生成 ${actions.length} 条建议（新建分节与新标签默认不勾选，可按需勾选）：`
      : `已分析 ${params.scannedCount} 篇笔记${params.skippedLocked ? `（跳过 ${params.skippedLocked} 篇加密页）` : ''}，当前分节与标签已很规范，暂无需要调整的建议。`,
    actions,
  };
}

export async function runSmartClassifyWorkflow(input: WorkflowBaseInput): Promise<AiActionPlanCard> {
  const { unlockedPages, skippedLocked, sectionMap } = getUnlockedTargetPages(input);
  if (unlockedPages.length === 0) {
    throw new Error('所选范围内没有可分析的未锁定页面。');
  }

  const notebookSections = input.currentNotebookId
    ? input.sections.filter((s) => s.notebookId === input.currentNotebookId && (!s.lockHash || input.unlockedIds.includes(s.id)))
    : input.sections.filter((s) => !s.lockHash || input.unlockedIds.includes(s.id));

  const existingTagPool = new Set<string>();
  for (const p of input.pages) {
    for (const t of p.tags ?? []) {
      if (t.trim()) existingTagPool.add(t.trim());
    }
  }

  const blocksByPage = groupBlocksByPage(input.blocks);
  const BATCH_SIZE = 22;
  const totalBatches = Math.ceil(unlockedPages.length / BATCH_SIZE);
  const batchResults: RawClassifyBatchResult[] = [];

  const sectionsListText = notebookSections
    .map((s) => `- id="${s.id}" 名称="「${s.name}」"`)
    .join('\n') || '（暂无其他分节）';
  const tagsListText = existingTagPool.size > 0
    ? Array.from(existingTagPool).slice(0, 80).join('、')
    : '（当前笔记库暂无已有标签）';

  for (let b = 0; b < totalBatches; b += 1) {
    if (input.signal?.aborted) throw new Error('已取消智能归类。');
    const slice = unlockedPages.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
    input.onProgress?.({
      done: b * BATCH_SIZE,
      total: unlockedPages.length,
      label: `正在智能分析第 ${b + 1}/${totalBatches} 批（${slice.length} 篇笔记）…`,
    });

    const pageCards = slice.map((p) => {
      const secName = sectionMap.get(p.sectionId)?.name ?? '未知分节';
      const excerpt = collectPageText(p.id, blocksByPage, input.blockToPlainText, 260);
      return {
        pageId: p.id,
        title: p.title || '无标题页面',
        currentSectionId: p.sectionId,
        currentSectionName: secName,
        existingTags: p.tags ?? [],
        excerpt: excerpt || '（空页）',
      };
    });

    const systemPrompt = [
      '你是「星月笔记」的专业知识库整理顾问。请分析用户提供的笔记卡片，输出严格的 JSON 整理建议。',
      '',
      '【必须遵守的强约束】',
      '1. 优先复用下方「已有分节」和「库内已有标签」，避免造近义词标签或乱建分节。',
      '2. 仅当某几篇笔记确实放不进任何已有分节时，才在 newSections 中建议新建分节；绝大多数情况 newSections 应为空数组 []。',
      '3. 每篇笔记最多建议 1-3 个最核心标签；已有合适标签的页面无需重复添加。',
      '4. 仅对「无标题页面 / 未命名 / 明显无意义标题」的页面填写 suggestedTitle，原本标题清晰的页请填 null。',
      '5. 若页面当前所在分节已经合适，moveToSectionId 与 moveToNewSectionKey 均填 null。',
      '6. 只输出一个 ```json ... ``` 代码块，严格符合 Schema，不要输出任何额外文字。',
      '',
      '=== 当前笔记本已有分节 ===',
      sectionsListText,
      '',
      '=== 库内已有标签词表（优先复用）===',
      tagsListText,
      '',
      '=== 返回 JSON Schema ===',
      '{"newSections":[{"tempKey":"sec_new_1","name":"分节名","reason":"简短理由"}],"pages":[{"pageId":"原pageId","suggestedTitle":null,"addTags":["标签"],"moveToSectionId":null,"moveToNewSectionKey":null,"reason":"简短理由"}]}',
    ].join('\n');

    const res = await callAiCompletion({
      config: input.config,
      apiKey: input.apiKey,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `请分析以下 ${pageCards.length} 篇笔记：\n${JSON.stringify(pageCards)}` },
      ],
      temperature: 0.2,
      signal: input.signal,
    });

    const parsed = extractJsonFromAiText<RawClassifyBatchResult>(res.content);
    if (parsed && typeof parsed === 'object') {
      batchResults.push(parsed);
    }
  }

  input.onProgress?.({
    done: unlockedPages.length,
    total: unlockedPages.length,
    label: '分析完成，正在生成提案…',
  });

  return buildClassifyPlanFromResults({
    batchResults,
    pages: input.pages,
    sections: input.sections,
    existingTagPool,
    scannedCount: unlockedPages.length,
    skippedLocked,
  });
}

// ============================================================================
// 2. Multi-Page Merge & Deduplicate (with In-Place Image Preservation)
// ============================================================================

async function buildCrossPageDocsAndVision(params: {
  pages: readonly Page[];
  blocks: readonly Block[];
  sectionMap: Map<string, Section>;
  perPageBudget: number;
  headerPrefix: string;
  includeTags: boolean;
  includeImages?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: WorkflowProgress) => void;
  onNotice?: (msg: string) => void;
}): Promise<{
  registry: AiImageRegistry;
  docsText: string;
  visionImages: AiVisionImageInput[];
  rebuildDocsText: () => string;
}> {
  const totalImgHint = countImagesInBlocks(
    params.blocks.filter((b) => params.pages.some((p) => p.id === b.pageId)),
  ).totalImages;

  const buildDocs = (reg: AiImageRegistry): string =>
    params.pages.map((p, idx) => {
      const secName = params.sectionMap.get(p.sectionId)?.name ?? '';
      const ctx = buildPageContextWithImages({
        page: p,
        blocks: params.blocks,
        registry: reg,
        maxChars: params.perPageBudget,
        totalImageHint: totalImgHint,
      });
      const tagPart = params.includeTags ? `，标签：${(p.tags ?? []).join(', ') || '无'}` : '';
      return `### [${params.headerPrefix} ${idx + 1}] 《${p.title || '无标题页面'}》（分节：${secName}${tagPart}）\n${ctx.text || '（空页）'}`;
    }).join('\n\n---\n\n');

  const registry = createAiImageRegistry();
  const docsText = buildDocs(registry);

  let visionImages: AiVisionImageInput[] = [];
  if (params.includeImages && registry.anchors.length > 0) {
    params.onProgress?.({
      done: 0,
      total: params.pages.length,
      label: `正在压缩准备多模态图片（最多 8 张）…`,
    });
    const { prepareVisionImagesForAi } = await import('./imageVision.ts');
    const prep = await prepareVisionImagesForAi(registry, { signal: params.signal });
    visionImages = prep.visionImages;
    if (prep.notice) {
      params.onNotice?.(prep.notice);
    }
  }

  return {
    registry,
    docsText,
    visionImages,
    rebuildDocsText: () => {
      // Rebuild text while reusing the exact same anchor indices & updated OCR text
      const fresh = createAiImageRegistry();
      const ocrByAsset = new Map(registry.anchors.map((a) => [a.assetId, a.ocrText]));
      const rebuilt = buildDocs(fresh);
      for (const a of fresh.anchors) {
        const updatedOcr = ocrByAsset.get(a.assetId);
        if (updatedOcr && !a.ocrText) a.ocrText = updatedOcr;
      }
      return rebuilt;
    },
  };
}

export async function runMergePagesWorkflow(
  input: WorkflowBaseInput & { instruction?: string },
): Promise<AiActionPlanCard> {
  const { unlockedPages, skippedLocked, sectionMap } = getUnlockedTargetPages(input);
  if (unlockedPages.length < 2) {
    throw new Error('多页融合合并至少需要勾选 2 篇未锁定笔记。');
  }

  const perPageBudget = Math.max(1200, Math.floor(24000 / unlockedPages.length));
  const prepared = await buildCrossPageDocsAndVision({
    pages: unlockedPages,
    blocks: input.blocks,
    sectionMap,
    perPageBudget,
    headerPrefix: '来源',
    includeTags: true,
    includeImages: input.includeImages,
    signal: input.signal,
    onProgress: input.onProgress,
    onNotice: input.onNotice,
  });

  input.onProgress?.({
    done: 0,
    total: unlockedPages.length,
    label: `正在融合去重 ${unlockedPages.length} 篇笔记${prepared.registry.anchors.length ? `（含 ${prepared.registry.anchors.length} 张图）` : ''}…`,
  });

  const buildPrompts = (docsText: string, withVision: boolean) => {
    const imgGuide = buildImagePromptGuidelines(prepared.registry.anchors.length, withVision);
    const systemPrompt = [
      '你是「星月笔记」的深度笔记融合专家。请将用户提供的多篇零散/重复笔记融合整理为一篇结构完整、不丢事实的 Markdown 文档。',
      '要求：',
      '1. 第一行用 `# 合并后的清晰标题` 命名。',
      '2. 自动合并重复内容，按逻辑主题重新分节组织，必要时使用表格对比不同来源的细节或数据差异。',
      '3. 引用某篇来源笔记的关键信息时，用双链语法 `[[原页面标题]]` 标注出处。',
      '4. 忠实保留全部事实、数字、代码与关键观点，不要编造。',
      '5. 直接输出整理后的 Markdown，不要添加客套话。',
      ...(imgGuide ? ['', imgGuide] : []),
    ].join('\n');

    const userPrompt = [
      input.instruction?.trim() ? `额外要求：${input.instruction.trim()}\n` : '',
      `以下是需要融合整理的 ${unlockedPages.length} 篇笔记：\n\n${docsText}`,
    ].join('');
    return { systemPrompt, userPrompt };
  };

  let res;
  const initialPrompts = buildPrompts(prepared.docsText, prepared.visionImages.length > 0);
  try {
    res = await callAiCompletion({
      config: input.config,
      apiKey: input.apiKey,
      messages: [
        { role: 'system', content: initialPrompts.systemPrompt },
        { role: 'user', content: buildMultimodalUserContent(initialPrompts.userPrompt, prepared.visionImages) },
      ],
      temperature: 0.25,
      signal: input.signal,
    });
  } catch (err) {
    if (prepared.visionImages.length > 0 && isVisionUnsupportedError(err)) {
      input.onProgress?.({
        done: 0,
        total: unlockedPages.length,
        label: '当前模型不支持看图，正在降级为本地 OCR + 占位符重试…',
      });
      const { runFallbackOfflineOcrForAnchors } = await import('./imageVision.ts');
      const fb = await runFallbackOfflineOcrForAnchors(
        prepared.registry,
        input.blocks,
        input.updateBlock ?? (() => {}),
        { signal: input.signal },
      );
      input.onNotice?.(fb.notice);
      const fallbackPrompts = buildPrompts(prepared.rebuildDocsText(), false);
      res = await callAiCompletion({
        config: input.config,
        apiKey: input.apiKey,
        messages: [
          { role: 'system', content: fallbackPrompts.systemPrompt },
          { role: 'user', content: fallbackPrompts.userPrompt },
        ],
        temperature: 0.25,
        signal: input.signal,
      });
    } else {
      throw err;
    }
  }

  const fallbackTitle = `整合：${unlockedPages[0].title || '多页笔记'} 等 ${unlockedPages.length} 篇`;
  const { title, bodyMarkdown } = extractAiDraftTitle(res.content, fallbackTitle);
  const bodyResolved = aiMarkdownToNoteHtmlWithImages(bodyMarkdown, input.pages, prepared.registry);
  const missingFooter = buildMissingImagesFooterHtml(bodyResolved.missingAnchors, '来自原页的补充图片（已自动保留）');
  const sourcesHtml = aiMarkdownToNoteHtml(
    `\n\n---\n\n### 来源笔记\n${unlockedPages.map((p) => `- [[${p.title || '无标题页面'}]]`).join('\n')}`,
    input.pages,
  );
  const html = `${bodyResolved.html}${missingFooter}${sourcesHtml}`;

  const mergedTags = Array.from(new Set(unlockedPages.flatMap((p) => p.tags ?? []))).slice(0, 8);
  const targetSecId = input.currentSectionId ?? unlockedPages[0].sectionId;
  const imgDetail = prepared.registry.anchors.length > 0
    ? `，还原 ${bodyResolved.usedImageIndices.length} 张原位图片${bodyResolved.missingAnchors.length ? `（另有 ${bodyResolved.missingAnchors.length} 张已自动附于文末）` : ''}`
    : '';

  const actions: AiProposalAction[] = [
    {
      id: `merge-create-${Date.now()}`,
      kind: 'create_ai_page',
      label: `新建融合整理页《${title}》`,
      detail: `已融合 ${unlockedPages.length} 篇笔记内容${imgDetail}，文末附全部原页可点击 [[双链]]（绝不直接修改原页）`,
      checked: true,
      sectionId: targetSecId,
      title,
      html,
      tags: mergedTags,
    },
    {
      id: `merge-trash-${Date.now()}`,
      kind: 'trash_pages',
      label: `可选：将原 ${unlockedPages.length} 篇零散笔记移入回收站（默认不勾选）`,
      detail: `可随时从回收站恢复：${unlockedPages.slice(0, 4).map((p) => p.title || '无标题').join('、')}${unlockedPages.length > 4 ? ' 等' : ''}`,
      checked: false,
      pageIds: unlockedPages.map((p) => p.id),
    },
  ];

  return {
    id: `plan-merge-${Date.now()}`,
    title: '多页融合整理 / 去重合并提案',
    summary: `已完成 ${unlockedPages.length} 篇笔记的融合去重${skippedLocked ? `（跳过 ${skippedLocked} 篇加密页）` : ''}，确认后将创建新页面：`,
    actions,
  };
}

// ============================================================================
// 3. AI Deep Thematic Overview Page (with In-Place Image Preservation)
// ============================================================================

export async function runDeepOverviewWorkflow(
  input: WorkflowBaseInput & { topic?: string },
): Promise<AiActionPlanCard> {
  const { unlockedPages, skippedLocked, sectionMap } = getUnlockedTargetPages(input);
  if (unlockedPages.length === 0) {
    throw new Error('所选范围内没有可用于生成综述的未锁定笔记。');
  }

  const capped = unlockedPages.slice(0, 14);
  const perPageBudget = Math.max(1000, Math.floor(24000 / capped.length));
  const prepared = await buildCrossPageDocsAndVision({
    pages: capped,
    blocks: input.blocks,
    sectionMap,
    perPageBudget,
    headerPrefix: '资料',
    includeTags: false,
    includeImages: input.includeImages,
    signal: input.signal,
    onProgress: input.onProgress,
    onNotice: input.onNotice,
  });

  input.onProgress?.({
    done: 0,
    total: capped.length,
    label: `正在深度综合 ${capped.length} 篇笔记撰写综述${prepared.registry.anchors.length ? `（含 ${prepared.registry.anchors.length} 张图）` : ''}…`,
  });

  const topic = input.topic?.trim() ?? '';
  const buildPrompts = (docsText: string, withVision: boolean) => {
    const imgGuide = buildImagePromptGuidelines(prepared.registry.anchors.length, withVision);
    const systemPrompt = [
      '你是「星月笔记」的学术与知识管理综述助手。请综合提供的多篇笔记，撰写一篇高质量、结构清晰的专题综述页（Markdown 格式）。',
      '建议包含：',
      '1. 第一行 `# 专题综述标题`',
      '2. `## 核心结论与脉络总览`',
      '3. `## 关键维度对比表`（使用 Markdown 表格横向比较不同笔记的方法/观点/参数）',
      '4. `## 分主题深度梳理`（引用出处时使用双链语法 `[[原页面标题]]`，若某段对应关键示意图/实验图请在其下方保留对应 `{{IMG:k}}` 占位符）',
      '5. `## 知识空白与后续探索建议`',
      '严格基于提供的笔记内容，不得编造不存在的数据或文献；直接输出 Markdown 正文。',
      ...(imgGuide ? ['', imgGuide] : []),
    ].join('\n');

    const userPrompt = `${topic ? `综述主题聚焦：「${topic}」\n\n` : ''}请基于以下 ${capped.length} 篇笔记生成深度综述：\n\n${docsText}`;
    return { systemPrompt, userPrompt };
  };

  let res;
  const initialPrompts = buildPrompts(prepared.docsText, prepared.visionImages.length > 0);
  try {
    res = await callAiCompletion({
      config: input.config,
      apiKey: input.apiKey,
      messages: [
        { role: 'system', content: initialPrompts.systemPrompt },
        { role: 'user', content: buildMultimodalUserContent(initialPrompts.userPrompt, prepared.visionImages) },
      ],
      temperature: 0.3,
      signal: input.signal,
    });
  } catch (err) {
    if (prepared.visionImages.length > 0 && isVisionUnsupportedError(err)) {
      input.onProgress?.({
        done: 0,
        total: capped.length,
        label: '当前模型不支持看图，正在降级为本地 OCR + 占位符重试…',
      });
      const { runFallbackOfflineOcrForAnchors } = await import('./imageVision.ts');
      const fb = await runFallbackOfflineOcrForAnchors(
        prepared.registry,
        input.blocks,
        input.updateBlock ?? (() => {}),
        { signal: input.signal },
      );
      input.onNotice?.(fb.notice);
      const fallbackPrompts = buildPrompts(prepared.rebuildDocsText(), false);
      res = await callAiCompletion({
        config: input.config,
        apiKey: input.apiKey,
        messages: [
          { role: 'system', content: fallbackPrompts.systemPrompt },
          { role: 'user', content: fallbackPrompts.userPrompt },
        ],
        temperature: 0.3,
        signal: input.signal,
      });
    } else {
      throw err;
    }
  }

  const fallbackTitle = topic
    ? `AI 深度综述：${topic}`
    : `AI 深度综述（${new Date().toLocaleDateString('zh-CN')}）`;
  const { title, bodyMarkdown } = extractAiDraftTitle(res.content, fallbackTitle);
  const bodyResolved = aiMarkdownToNoteHtmlWithImages(bodyMarkdown, input.pages, prepared.registry);
  const sourcesHtml = aiMarkdownToNoteHtml(
    `\n\n---\n\n### 参考笔记索引（${capped.length} 篇）\n${capped.map((p) => `- [[${p.title || '无标题页面'}]]`).join('\n')}`,
    input.pages,
  );
  // For deep overview, keep images explicitly referenced by AI inline (don't dump every irrelevant screenshot)
  const html = `${bodyResolved.html}${sourcesHtml}`;
  const imgDetail = bodyResolved.usedImageIndices.length > 0
    ? `与 ${bodyResolved.usedImageIndices.length} 张关键配图`
    : '';

  return {
    id: `plan-deep-overview-${Date.now()}`,
    title: 'AI 深度主题综述页提案',
    summary: `已由大模型深度综合 ${capped.length} 篇笔记${unlockedPages.length > capped.length ? `（从 ${unlockedPages.length} 篇中选取前 ${capped.length} 篇）` : ''}${skippedLocked ? `，跳过 ${skippedLocked} 篇加密页` : ''}：`,
    actions: [
      {
        id: `deep-overview-create-${Date.now()}`,
        kind: 'create_ai_page',
        label: `新建综述页《${title}》`,
        detail: `包含核心结论、对比表、分主题梳理${imgDetail}与 ${capped.length} 条可点击 [[双链]]（不改动原笔记）`,
        checked: true,
        sectionId: input.currentSectionId ?? capped[0].sectionId,
        title,
        html,
        tags: ['AI综述'],
      },
    ],
  };
}

// ============================================================================
// 4. Cross-Page Todo & Weekly Digest
// ============================================================================

export function extractPageTodos(pageBlocks: readonly Block[]): { open: string[]; done: string[] } {
  const open: string[] = [];
  const done: string[] = [];
  const todoRe = /<span\b[^>]*class="[^"]*\btodo\b[^"]*"[^>]*data-checked="(true|false)"[^>]*><\/span>([^<\n]*)/gi;
  for (const blk of pageBlocks) {
    if (blk.type !== 'text' || !blk.html) continue;
    let m: RegExpExecArray | null;
    while ((m = todoRe.exec(blk.html))) {
      const checked = m[1] === 'true';
      const label = m[2].replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
      if (!label) continue;
      if (checked) done.push(label);
      else open.push(label);
    }
  }
  return { open, done };
}

export async function runCrossPageTodoDigestWorkflow(
  input: WorkflowBaseInput & { focusNote?: string },
): Promise<AiActionPlanCard> {
  const { unlockedPages, skippedLocked, sectionMap } = getUnlockedTargetPages(input);
  if (unlockedPages.length === 0) {
    throw new Error('所选范围内没有可汇总待办的未锁定笔记。');
  }

  const blocksByPage = groupBlocksByPage(input.blocks);
  const recentSorted = unlockedPages.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20);

  input.onProgress?.({
    done: 0,
    total: recentSorted.length,
    label: `正在汇总 ${recentSorted.length} 篇笔记的待办与阶段进展…`,
  });

  const digestCards = recentSorted.map((p) => {
    const pBlocks = blocksByPage.get(p.id) ?? [];
    const todos = extractPageTodos(pBlocks);
    const excerpt = collectPageText(p.id, blocksByPage, input.blockToPlainText, 600);
    return {
      title: p.title || '无标题页面',
      section: sectionMap.get(p.sectionId)?.name ?? '',
      updatedAt: new Date(p.updatedAt).toLocaleDateString('zh-CN'),
      openTodos: todos.open,
      doneTodos: todos.done,
      excerpt,
    };
  });

  const systemPrompt = [
    '你是「星月笔记」的行动清单与周报总结助手。请综合提供的多篇笔记及其中提取的待办项，生成一份清晰的行动清单与阶段进展汇总（Markdown 格式）。',
    '结构要求：',
    '1. 第一行 `# 阶段待办与进展汇总（日期）`',
    '2. `## 待完成行动清单`：按优先级或主题分组，每条用标准 `- [ ] 任务描述（来源：[[原页面标题]]）` 格式（方便转为可勾选待办框与可点击双链）',
    '3. `## 已完成进展与阶段小结`：简要归纳近期完成的工作/学习/实验进展，附 `[[原页面标题]]`',
    '4. `## 风险与下一步建议`（简短 2-3 条）',
    '只基于真实笔记内容汇总，直接输出 Markdown。',
  ].join('\n');

  const res = await callAiCompletion({
    config: input.config,
    apiKey: input.apiKey,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `${input.focusNote?.trim() ? `补充侧重：${input.focusNote.trim()}\n\n` : ''}以下是最近 ${digestCards.length} 篇笔记的数据：\n${JSON.stringify(digestCards, null, 2)}`,
      },
    ],
    temperature: 0.25,
    signal: input.signal,
  });

  const fallbackTitle = `行动清单与进展汇总（${new Date().toLocaleDateString('zh-CN')}）`;
  const { title, bodyMarkdown } = extractAiDraftTitle(res.content, fallbackTitle);
  const html = aiMarkdownToNoteHtml(bodyMarkdown, input.pages);

  return {
    id: `plan-todo-digest-${Date.now()}`,
    title: '跨页待办与周报汇总提案',
    summary: `已汇总 ${recentSorted.length} 篇笔记中的待办与近期进展${skippedLocked ? `（跳过 ${skippedLocked} 篇加密页）` : ''}：`,
    actions: [
      {
        id: `todo-digest-create-${Date.now()}`,
        kind: 'create_ai_page',
        label: `新建汇总页《${title}》`,
        detail: '含原生可勾选待办清单、阶段小结与来源 [[双链]]（不改动原笔记）',
        checked: true,
        sectionId: input.currentSectionId ?? recentSorted[0].sectionId,
        title,
        html,
        tags: ['待办汇总'],
      },
    ],
  };
}

// ============================================================================
// 5. Cross-Page Related Link Discovery (Graph Enrichment)
// ============================================================================

export interface CandidateLinkPair {
  aId: string;
  aTitle: string;
  aExcerpt: string;
  bId: string;
  bTitle: string;
  bExcerpt: string;
  score: number;
}

function existingLinkedPageIds(pageBlocks: readonly Block[]): Set<string> {
  const out = new Set<string>();
  const re = /data-page-id="([^"]+)"/gi;
  for (const blk of pageBlocks) {
    if (!blk.html) continue;
    let m: RegExpExecArray | null;
    while ((m = re.exec(blk.html))) {
      out.add(m[1]);
    }
  }
  return out;
}

/**
 * Pure local pre-filter that finds top unlinked page pairs with meaningful lexical overlap
 * so the LLM only validates high-signal candidates instead of O(N^2) prompt explosion.
 */
export function findCandidateLinkPairs(params: {
  pages: readonly Page[];
  blocks: readonly Block[];
  blockToPlainText: (b: Block) => string;
  maxPairs?: number;
}): CandidateLinkPair[] {
  const blocksByPage = groupBlocksByPage(params.blocks);
  const docs = params.pages.map((p) => {
    const pBlocks = blocksByPage.get(p.id) ?? [];
    const text = collectPageText(p.id, blocksByPage, params.blockToPlainText, 400);
    const tokens = new Set(tokenizeForBm25(`${p.title} ${(p.tags ?? []).join(' ')} ${text}`));
    const linked = existingLinkedPageIds(pBlocks);
    return { page: p, text, tokens, linked };
  }).filter((d) => d.tokens.size >= 3);

  const pairs: CandidateLinkPair[] = [];
  for (let i = 0; i < docs.length; i += 1) {
    for (let j = i + 1; j < docs.length; j += 1) {
      const a = docs[i];
      const b = docs[j];
      if (a.linked.has(b.page.id) && b.linked.has(a.page.id)) continue;
      let inter = 0;
      for (const t of a.tokens) {
        if (b.tokens.has(t)) inter += 1;
      }
      if (inter < 3) continue;
      const union = a.tokens.size + b.tokens.size - inter;
      const jaccard = union > 0 ? inter / union : 0;
      if (jaccard >= 0.08) {
        pairs.push({
          aId: a.page.id,
          aTitle: a.page.title || '无标题页面',
          aExcerpt: a.text.slice(0, 180),
          bId: b.page.id,
          bTitle: b.page.title || '无标题页面',
          bExcerpt: b.text.slice(0, 180),
          score: Number(jaccard.toFixed(3)),
        });
      }
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  return pairs.slice(0, params.maxPairs ?? 18);
}

export async function runDiscoverLinksWorkflow(input: WorkflowBaseInput): Promise<AiActionPlanCard> {
  const { unlockedPages, skippedLocked } = getUnlockedTargetPages(input);
  if (unlockedPages.length < 2) {
    throw new Error('发现跨页关联至少需要 2 篇未锁定笔记。');
  }

  input.onProgress?.({
    done: 0,
    total: unlockedPages.length,
    label: '正在筛选潜在关联笔记对…',
  });

  const candidates = findCandidateLinkPairs({
    pages: unlockedPages,
    blocks: input.blocks,
    blockToPlainText: input.blockToPlainText,
    maxPairs: 18,
  });

  if (candidates.length === 0) {
    return {
      id: `plan-links-${Date.now()}`,
      title: '跨页关联发现与双链推荐',
      summary: `已扫描 ${unlockedPages.length} 篇笔记，未发现尚未互链的强相关页面对。`,
      actions: [],
    };
  }

  input.onProgress?.({
    done: Math.floor(unlockedPages.length / 2),
    total: unlockedPages.length,
    label: `正在由 AI 验证 ${candidates.length} 组候选主题关联…`,
  });

  const systemPrompt = [
    '你是「星月笔记」的知识图谱关联分析助手。请评估以下候选笔记对，只保留真正存在知识/项目/主题互补关联的组合，过滤掉仅因巧合撞词的无关组合。',
    '只输出一个 ```json ... ``` 代码块，格式：',
    '{"links":[{"fromId":"aId","toId":"bId","reason":"一句话说明关联点（15字以内）"}]}',
    '如果确实没有值得建立双链的组合，返回 {"links":[]}。',
  ].join('\n');

  const res = await callAiCompletion({
    config: input.config,
    apiKey: input.apiKey,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify(candidates) },
    ],
    temperature: 0.2,
    signal: input.signal,
  });

  const parsed = extractJsonFromAiText<{ links?: Array<{ fromId?: string; toId?: string; reason?: string }> }>(res.content);
  const pageMap = new Map(unlockedPages.map((p) => [p.id, p]));
  const blocksByPage = groupBlocksByPage(input.blocks);
  const grouped = new Map<string, { pageId: string; pageTitle: string; links: { pageId: string; title: string; reason?: string }[] }>();

  for (const item of parsed?.links ?? []) {
    const fromId = (item.fromId ?? '').trim();
    const toId = (item.toId ?? '').trim();
    if (!fromId || !toId || fromId === toId) continue;
    const fromPage = pageMap.get(fromId);
    const toPage = pageMap.get(toId);
    if (!fromPage || !toPage) continue;
    const existing = existingLinkedPageIds(blocksByPage.get(fromId) ?? []);
    if (existing.has(toId)) continue;
    const bucket = grouped.get(fromId) ?? {
      pageId: fromId,
      pageTitle: fromPage.title || '无标题页面',
      links: [],
    };
    if (!bucket.links.some((l) => l.pageId === toId)) {
      bucket.links.push({
        pageId: toId,
        title: toPage.title || '无标题页面',
        reason: item.reason?.trim() || undefined,
      });
    }
    grouped.set(fromId, bucket);
  }

  const actions: AiProposalAction[] = Array.from(grouped.values()).map((entry) => ({
    id: `append-links-${entry.pageId}`,
    kind: 'append_related_links',
    label: `在《${entry.pageTitle}》底部追加 ${entry.links.length} 条相关笔记双链`,
    detail: entry.links.map((l) => `[[${l.title}]]${l.reason ? `（${l.reason}）` : ''}`).join('；'),
    checked: true,
    pageId: entry.pageId,
    pageTitle: entry.pageTitle,
    links: entry.links,
  }));

  return {
    id: `plan-links-${Date.now()}`,
    title: '跨页关联发现与双链推荐',
    summary: actions.length > 0
      ? `已分析 ${unlockedPages.length} 篇笔记${skippedLocked ? `（跳过 ${skippedLocked} 篇加密页）` : ''}，发现 ${actions.length} 篇页面可补充相关阅读双链（丰富关系图谱）：`
      : `已分析 ${unlockedPages.length} 篇笔记，暂无需要新增的跨页双链推荐。`,
    actions,
  };
}

// ============================================================================
// 6. Structure-Only Organize (Section Rename/Order + Page Order & Subpage Tree)
//    Never modifies any note body content.
// ============================================================================

const VAGUE_SECTION_RE = /^(?:新分区|新建分节|未命名分节?|临时分区|分区|分节|section|new\s*section|untitled)[\s\d_-]*$/i;

export interface RawStructureOrganizeResult {
  renameSections?: Array<{ sectionId?: string; newName?: string; reason?: string }>;
  sectionOrder?: string[];
  sectionOrderReason?: string;
  sectionTrees?: Array<{
    sectionId?: string;
    reason?: string;
    pages?: Array<{ pageId?: string; parentId?: string | null }>;
  }>;
  pinPageIds?: string[];
  pinReason?: string;
}

/**
 * Pure validator & builder turning parsed LLM structure-only JSON into an undoable `AiActionPlanCard`.
 * Guarantees:
 * - Never touches locked sections/pages or note body content
 * - Vague section names (e.g. 新分区 1) default checked; meaningful section renames default unchecked
 * - Breaks any cyclic parentId chains and appends omitted siblings cleanly
 */
export function buildStructurePlanFromResult(params: {
  result: RawStructureOrganizeResult | null;
  notebookId: string | null;
  sections: readonly Section[];
  pages: readonly Page[];
  unlockedIds: readonly string[];
  targetSectionIds: ReadonlySet<string>;
  includeSectionOrder: boolean;
  scannedPages: number;
  skippedLocked: number;
}): AiActionPlanCard {
  const unlocked = new Set(params.unlockedIds);
  const sectionMap = new Map(params.sections.map((s) => [s.id, s]));
  const pageMap = new Map(params.pages.map((p) => [p.id, p]));
  const actions: AiProposalAction[] = [];

  if (!params.result || typeof params.result !== 'object') {
    return {
      id: `plan-structure-${Date.now()}`,
      title: '目录与分区结构整理提案（不改正文）',
      summary: `已分析 ${params.scannedPages} 篇笔记，当前分区命名、排序与目录层级已很清晰，暂无建议调整。`,
      actions: [],
    };
  }

  // 1) Section renames
  const existingNamesLower = new Set(
    params.sections
      .filter((s) => !params.notebookId || s.notebookId === params.notebookId)
      .map((s) => s.name.trim().toLowerCase()),
  );
  const seenRenameSec = new Set<string>();
  const renamedDisplayMap = new Map<string, string>();
  for (const item of params.result.renameSections ?? []) {
    const sid = (item.sectionId ?? '').trim();
    const newName = (item.newName ?? '').trim().slice(0, 32);
    const sec = sectionMap.get(sid);
    if (!sec || !newName || seenRenameSec.has(sid)) continue;
    if (sec.lockHash && !unlocked.has(sec.id)) continue;
    if (newName === sec.name.trim()) continue;
    if (existingNamesLower.has(newName.toLowerCase())) continue;
    seenRenameSec.add(sid);
    existingNamesLower.add(newName.toLowerCase());
    renamedDisplayMap.set(sid, newName);
    const isVague = VAGUE_SECTION_RE.test(sec.name.trim());
    actions.push({
      id: `rename-sec-${sid}`,
      kind: 'rename_section',
      label: `重命名分节「${sec.name}」→「${newName}」${isVague ? '' : '（默认不勾选）'}`,
      detail: item.reason?.trim() || (isVague ? '替换默认占位分节名，贴合该分节笔记主题' : '优化分节命名表述'),
      checked: isVague,
      sectionId: sid,
      oldName: sec.name,
      newName,
    });
  }

  // 2) Notebook section reordering
  if (params.includeSectionOrder && params.notebookId && Array.isArray(params.result.sectionOrder)) {
    const nbSections = params.sections
      .filter((s) => s.notebookId === params.notebookId)
      .sort((a, b) => a.order - b.order);
    if (nbSections.length >= 2) {
      const nbSecMap = new Map(nbSections.map((s) => [s.id, s]));
      const seen = new Set<string>();
      const orderedIds: string[] = [];
      for (const rawId of params.result.sectionOrder) {
        const sid = String(rawId ?? '').trim();
        if (nbSecMap.has(sid) && !seen.has(sid)) {
          seen.add(sid);
          orderedIds.push(sid);
        }
      }
      for (const s of nbSections) {
        if (!seen.has(s.id)) orderedIds.push(s.id);
      }
      const currentIds = nbSections.map((s) => s.id);
      const changed = orderedIds.some((id, idx) => id !== currentIds[idx]);
      if (changed) {
        const previewNames = orderedIds.map((id) => renamedDisplayMap.get(id) ?? nbSecMap.get(id)!.name);
        actions.push({
          id: `reorder-secs-${params.notebookId}`,
          kind: 'reorder_sections',
          label: `调整当前笔记本 ${orderedIds.length} 个分节的排列顺序`,
          detail: `${params.result.sectionOrderReason?.trim() ? `${params.result.sectionOrderReason.trim()}：` : ''}${previewNames.slice(0, 6).join(' → ')}${previewNames.length > 6 ? ' …' : ''}`,
          checked: true,
          notebookId: params.notebookId,
          orderedSectionIds: orderedIds,
          previewNames,
        });
      }
    }
  }

  // 3) Per-section page ordering & parent/subpage tree grouping
  const seenTreeSec = new Set<string>();
  for (const tree of params.result.sectionTrees ?? []) {
    const sid = (tree.sectionId ?? '').trim();
    const sec = sectionMap.get(sid);
    if (!sec || !params.targetSectionIds.has(sid) || seenTreeSec.has(sid)) continue;
    if (sec.lockHash && !unlocked.has(sec.id)) continue;
    seenTreeSec.add(sid);

    const secPages = params.pages
      .filter((p) => p.sectionId === sid)
      .sort((a, b) => a.order - b.order);
    const editablePages = secPages.filter((p) => !(p.lockHash && !unlocked.has(p.id)));
    if (editablePages.length < 2) continue;

    const editableMap = new Map(editablePages.map((p) => [p.id, p]));
    const rawOrdered: Array<{ pageId: string; parentId: string | null }> = [];
    const seenPid = new Set<string>();
    for (const item of tree.pages ?? []) {
      const pid = (item.pageId ?? '').trim();
      if (!editableMap.has(pid) || seenPid.has(pid)) continue;
      seenPid.add(pid);
      const rawParent = typeof item.parentId === 'string' ? item.parentId.trim() : '';
      const validParent = rawParent && rawParent !== pid && editableMap.has(rawParent) ? rawParent : null;
      rawOrdered.push({ pageId: pid, parentId: validParent });
    }
    // Keep any pages the LLM omitted in their relative original order
    for (const p of editablePages) {
      if (!seenPid.has(p.id)) {
        rawOrdered.push({ pageId: p.id, parentId: p.parentId && editableMap.has(p.parentId) ? p.parentId : null });
      }
    }

    // Cycle breaker
    const parentLookup = new Map(rawOrdered.map((r) => [r.pageId, r.parentId]));
    for (const entry of rawOrdered) {
      if (!entry.parentId) continue;
      const visited = new Set<string>([entry.pageId]);
      let cur: string | null = entry.parentId;
      while (cur) {
        if (visited.has(cur)) {
          entry.parentId = null;
          parentLookup.set(entry.pageId, null);
          break;
        }
        visited.add(cur);
        cur = parentLookup.get(cur) ?? null;
      }
    }

    // Assign clean 1-based sibling order per parent group
    const siblingCounters = new Map<string, number>();
    const entries = rawOrdered.map((r) => {
      const key = r.parentId ?? '__root__';
      const nextOrd = (siblingCounters.get(key) ?? 0) + 1;
      siblingCounters.set(key, nextOrd);
      return { pageId: r.pageId, parentId: r.parentId, order: nextOrd };
    });

    // Compare against current structure (parent changes or relative order changes)
    let parentChanges = 0;
    let orderChanges = 0;
    const childExamples: string[] = [];
    for (const e of entries) {
      const orig = editableMap.get(e.pageId)!;
      const origParent = orig.parentId ?? null;
      if (origParent !== e.parentId) {
        parentChanges += 1;
        if (e.parentId && childExamples.length < 3) {
          const pTitle = editableMap.get(e.parentId)?.title || '父页';
          childExamples.push(`《${orig.title || '无标题'}》→《${pTitle}》下`);
        }
      }
      if (orig.order !== e.order) orderChanges += 1;
    }

    if (parentChanges === 0 && orderChanges === 0) continue;

    const secDisplayName = renamedDisplayMap.get(sid) ?? sec.name;
    const parts: string[] = [];
    if (orderChanges > 0) parts.push('优化页面先后排序');
    if (parentChanges > 0) parts.push(`归拢 ${parentChanges} 处父子层级`);
    const topOrderPreview = entries
      .filter((e) => !e.parentId)
      .slice(0, 4)
      .map((e) => `《${editableMap.get(e.pageId)?.title || '无标题'}》`)
      .join(' → ');
    const detailBits = [
      tree.reason?.trim(),
      childExamples.length > 0 ? `子页归拢：${childExamples.join('、')}` : '',
      topOrderPreview ? `顶层顺序：${topOrderPreview}${entries.filter((e) => !e.parentId).length > 4 ? ' …' : ''}` : '',
    ].filter(Boolean);

    actions.push({
      id: `org-tree-${sid}`,
      kind: 'organize_section_tree',
      label: `整理分节「${secDisplayName}」目录（${parts.join(' + ')}）`,
      detail: detailBits.join('；'),
      checked: true,
      sectionId: sid,
      sectionName: secDisplayName,
      entries,
    });
  }

  // 4) Optional pin suggestions for hub / overview pages (default unchecked so it's opt-in)
  const validPins = Array.from(new Set((params.result.pinPageIds ?? []).map((id) => String(id ?? '').trim())))
    .filter((pid) => {
      const p = pageMap.get(pid);
      if (!p || p.pinned) return false;
      const sec = sectionMap.get(p.sectionId);
      if (isLocked(p, sec, unlocked)) return false;
      return params.targetSectionIds.has(p.sectionId);
    })
    .slice(0, 3);
  if (validPins.length > 0) {
    const titles = validPins.map((pid) => `《${pageMap.get(pid)?.title || '无标题'}》`).join('、');
    actions.push({
      id: `pin-hub-${Date.now()}`,
      kind: 'set_pin_or_favorite',
      label: `可选：置顶 ${validPins.length} 篇核心/总览页面（默认不勾选）`,
      detail: `${params.result.pinReason?.trim() ? `${params.result.pinReason.trim()}：` : ''}${titles}`,
      checked: false,
      pageIds: validPins,
      target: 'pin',
      value: true,
    });
  }

  return {
    id: `plan-structure-${Date.now()}`,
    title: '目录与分区结构整理提案（不改正文）',
    summary: actions.length > 0
      ? `已分析 ${params.scannedPages} 篇笔记${params.skippedLocked ? `（跳过 ${params.skippedLocked} 篇加密页）` : ''}，生成 ${actions.length} 条纯结构整理建议（绝不改动正文，全部支持一键撤销）：`
      : `已分析 ${params.scannedPages} 篇笔记${params.skippedLocked ? `（跳过 ${params.skippedLocked} 篇加密页）` : ''}，当前分区名称、顺序与页面层级已很清晰，无需调整。`,
    actions,
  };
}

export async function runStructureOrganizeWorkflow(
  input: WorkflowBaseInput & { instruction?: string; includeSectionOrder?: boolean },
): Promise<AiActionPlanCard> {
  const { unlockedPages, skippedLocked, sectionMap } = getUnlockedTargetPages(input);
  const unlockedSet = new Set(input.unlockedIds);

  const nbSections = (input.currentNotebookId
    ? input.sections.filter((s) => s.notebookId === input.currentNotebookId)
    : input.sections.slice()
  ).sort((a, b) => a.order - b.order);

  const targetSectionIds = new Set<string>();
  for (const p of unlockedPages) targetSectionIds.add(p.sectionId);
  if (targetSectionIds.size === 0 && input.currentSectionId) {
    targetSectionIds.add(input.currentSectionId);
  }
  if (targetSectionIds.size === 0) {
    throw new Error('所选范围内没有可整理的未锁定分节或页面。');
  }

  input.onProgress?.({
    done: 0,
    total: Math.max(1, unlockedPages.length),
    label: `正在分析 ${targetSectionIds.size} 个分节、${unlockedPages.length} 篇笔记的目录与层级结构…`,
  });

  const blocksByPage = groupBlocksByPage(input.blocks);
  const sectionOverview = nbSections.map((s, idx) => {
    const lockedSec = Boolean(s.lockHash && !unlockedSet.has(s.id));
    const secPages = input.pages.filter((p) => p.sectionId === s.id);
    const sampleTitles = lockedSec
      ? ['（加密分节，已屏蔽）']
      : secPages.slice(0, 8).map((p) => p.title || '无标题页面');
    return {
      sectionId: s.id,
      name: s.name,
      currentOrder: idx + 1,
      locked: lockedSec,
      pageCount: secPages.length,
      samplePageTitles: sampleTitles,
    };
  });

  const targetSectionsPayload = Array.from(targetSectionIds)
    .map((sid) => sectionMap.get(sid))
    .filter((s): s is Section => Boolean(s && !(s.lockHash && !unlockedSet.has(s.id))))
    .slice(0, 8)
    .map((sec) => {
      const secPages = unlockedPages
        .filter((p) => p.sectionId === sec.id)
        .sort((a, b) => a.order - b.order)
        .slice(0, 40);
      return {
        sectionId: sec.id,
        sectionName: sec.name,
        pages: secPages.map((p) => ({
          pageId: p.id,
          title: p.title || '无标题页面',
          parentId: p.parentId ?? null,
          pinned: Boolean(p.pinned),
          tags: p.tags ?? [],
          excerpt: collectPageText(p.id, blocksByPage, input.blockToPlainText, 140),
        })),
      };
    });

  const systemPrompt = [
    '你是「星月笔记」的知识库目录与信息架构整理专家。你的任务是**仅优化分区命名、分节顺序、分节内页面排序与父子页面层级**，绝不修改任何笔记正文。',
    '',
    '【必须遵守的规则】',
    '1. 分节重命名（renameSections）：重点为明显模糊的默认名（如「新分区 1」「临时分区」「未命名」）根据其中笔记主题起一个简洁专业的新名字（2-8 字）；对本身已经清晰的分节不要随意改名。加密分节（locked: true）绝不改名。',
    '2. 分节顺序（sectionOrder）：如果当前笔记本有多个分节，按工作流/逻辑顺序（例如：快速入口 → 核心学习/实验 → 资料文献 → 总结归档）给出全部 sectionId 的有序数组；若原顺序已经合理可返回空数组 []。',
    '3. 分节内页面目录树（sectionTrees）：对每个待整理分节，按逻辑先后/主题聚拢重排 pages 数组顺序；若某几篇笔记明显是另一篇主笔记的细分补充/子步骤，可将它们的 parentId 设为该主笔记的 pageId（最多 1-2 层，宁缺毋滥，不要强行乱嵌套，不要产生循环）。',
    '4. 置顶推荐（pinPageIds）：如发现明显的目录页/总览页/长期参考页，最多推荐 1-2 篇置顶；没有则填 []。',
    '5. 严禁编造不存在的 sectionId 或 pageId。只输出一个 ```json ... ``` 代码块，不要输出额外解释文字。',
    '',
    '=== 返回 JSON Schema ===',
    '{"renameSections":[{"sectionId":"...","newName":"新分节名","reason":"简短理由"}],"sectionOrder":["secId1","secId2"],"sectionOrderReason":"排序逻辑简述","sectionTrees":[{"sectionId":"...","reason":"排序与层级整理理由","pages":[{"pageId":"...","parentId":null}]}],"pinPageIds":[],"pinReason":""}',
  ].join('\n');

  const userPrompt = [
    input.instruction?.trim() ? `用户特别要求：${input.instruction.trim()}\n\n` : '',
    `当前笔记本全部 ${sectionOverview.length} 个分节概览：\n${JSON.stringify(sectionOverview)}\n\n`,
    `需要整理页面排序与父子层级的分节详情：\n${JSON.stringify(targetSectionsPayload)}`,
  ].join('');

  const res = await callAiCompletion({
    config: input.config,
    apiKey: input.apiKey,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.2,
    signal: input.signal,
  });

  const parsed = extractJsonFromAiText<RawStructureOrganizeResult>(res.content);
  return buildStructurePlanFromResult({
    result: parsed,
    notebookId: input.currentNotebookId,
    sections: input.sections,
    pages: input.pages,
    unlockedIds: input.unlockedIds,
    targetSectionIds,
    includeSectionOrder: input.includeSectionOrder !== false,
    scannedPages: unlockedPages.length,
    skippedLocked,
  });
}
