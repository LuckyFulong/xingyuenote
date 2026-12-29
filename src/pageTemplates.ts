import type { AttachmentData, Block, BlockType, ImageData, InkData, InkStroke, Page, TableData } from './types';
import { buildInlineTableHtml } from './editor.ts';
import { safeId } from './utils.ts';

export interface TemplateBlockBlueprint {
  type: BlockType;
  x: number;
  y: number;
  width: number;
  height?: number | null;
  positionLocked?: boolean;
  html: string;
  table: TableData | null;
  image?: ImageData | null;
  attachment?: AttachmentData | null;
  ink?: InkData | null;
  z: number;
  bg: string | null;
}

export interface PageTemplate {
  id: string;
  label: string;
  description?: string;
  title?: string;
  html?: string;
  table?: { rows: number; cols: number };
  /** Rich multi-block template payload (text, tables with content, images, attachments, ink). */
  blocks?: TemplateBlockBlueprint[];
  /** Full-canvas overlay drawing strokes saved with the template. */
  overlayStrokes?: InkStroke[];
  updatedAt?: number;
  custom?: boolean;
}

const CUSTOM_TEMPLATES_KEY = 'mynote.customTemplates.v1';
const INLINE_ASSET_ATTR_RE = /data-asset-id="([^"]+)"/g;
const VOLATILE_IMG_SRC_RE = /(<img\b[^>]*?)\s+src="blob:[^"]*"/gi;

let cachedCustomTemplates: PageTemplate[] | null = null;
let idbPersistHook: ((templates: PageTemplate[]) => Promise<void>) | null = null;

export function setCustomTemplatesPersistHook(hook: ((templates: PageTemplate[]) => Promise<void>) | null): void {
  idbPersistHook = hook;
}

function stripBlobSrc(html: string): string {
  return html ? html.replace(VOLATILE_IMG_SRC_RE, '$1') : html;
}

function cloneTableData(table: TableData | null): TableData | null {
  if (!table) return null;
  return {
    ...table,
    rows: table.rows.map((row) => row.map(stripBlobSrc)),
    colWidths: table.colWidths.slice(),
    ...(table.spans ? { spans: structuredClone(table.spans) } : {}),
    ...(table.cellBg ? { cellBg: { ...table.cellBg } } : {}),
    ...(table.rowHeights ? { rowHeights: table.rowHeights.slice() } : {}),
    ...(table.cellAlign ? { cellAlign: structuredClone(table.cellAlign) } : {}),
    ...(table.border ? { border: { ...table.border } } : {}),
  };
}

function cloneBlueprint(b: TemplateBlockBlueprint): TemplateBlockBlueprint {
  return {
    type: b.type,
    x: b.x,
    y: b.y,
    width: b.width,
    ...(b.height !== undefined ? { height: b.height } : {}),
    ...(b.positionLocked !== undefined ? { positionLocked: b.positionLocked } : {}),
    html: stripBlobSrc(b.html),
    table: cloneTableData(b.table),
    ...(b.image ? { image: structuredClone(b.image) } : {}),
    ...(b.attachment ? { attachment: structuredClone(b.attachment) } : {}),
    ...(b.ink ? { ink: structuredClone(b.ink) } : {}),
    z: b.z,
    bg: b.bg,
  };
}

function normalizeCustomTemplate(t: PageTemplate): PageTemplate {
  return {
    ...t,
    ...(t.html !== undefined ? { html: stripBlobSrc(t.html) } : {}),
    ...(t.blocks ? { blocks: t.blocks.map(cloneBlueprint) } : {}),
    ...(t.overlayStrokes ? { overlayStrokes: structuredClone(t.overlayStrokes) } : {}),
    custom: true,
  };
}

function isValidTemplateRecord(t: unknown): t is PageTemplate {
  return Boolean(t && typeof t === 'object' && typeof (t as PageTemplate).id === 'string' && typeof (t as PageTemplate).label === 'string');
}

function readFromLocalStorage(): PageTemplate[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidTemplateRecord).map(normalizeCustomTemplate);
  } catch {
    return [];
  }
}

function writeToLocalStorage(list: PageTemplate[]): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** Hydrate custom templates from IndexedDB (migrating legacy localStorage entries if needed). */
export function hydrateCustomTemplatesFromStore(idbTemplates: readonly PageTemplate[] | null | undefined): PageTemplate[] {
  const fromLocal = readFromLocalStorage();
  const fromIdb = Array.isArray(idbTemplates) ? idbTemplates.filter(isValidTemplateRecord).map(normalizeCustomTemplate) : [];
  if (fromIdb.length > 0) {
    cachedCustomTemplates = fromIdb;
    writeToLocalStorage(fromIdb);
    return fromIdb.slice();
  }
  if (fromLocal.length > 0) {
    cachedCustomTemplates = fromLocal;
    if (idbPersistHook) void idbPersistHook(fromLocal).catch(() => {});
    return fromLocal.slice();
  }
  cachedCustomTemplates = [];
  return [];
}

export function loadCustomTemplates(): PageTemplate[] {
  if (cachedCustomTemplates !== null) return cachedCustomTemplates.slice();
  const fromLocal = readFromLocalStorage();
  cachedCustomTemplates = fromLocal;
  return fromLocal.slice();
}

function commitCustomTemplates(next: PageTemplate[]): void {
  cachedCustomTemplates = next;
  const savedLocal = writeToLocalStorage(next);
  if (idbPersistHook) {
    void idbPersistHook(next).catch((err) => {
      console.error('[mynote] failed to persist templates to IndexedDB', err);
    });
  } else if (!savedLocal && typeof localStorage !== 'undefined') {
    throw new Error('无法保存自定义模板：本地存储不可用或空间已满');
  }
}

export async function saveCustomTemplateAsync(template: Omit<PageTemplate, 'id' | 'custom'>): Promise<PageTemplate> {
  const list = loadCustomTemplates();
  const next: PageTemplate = normalizeCustomTemplate({
    ...template,
    id: safeId('tpl'),
    updatedAt: Date.now(),
    custom: true,
  });
  const updated = [...list, next];
  cachedCustomTemplates = updated;
  const savedLocal = writeToLocalStorage(updated);
  if (idbPersistHook) {
    await idbPersistHook(updated);
  } else if (!savedLocal && typeof localStorage !== 'undefined') {
    cachedCustomTemplates = list;
    throw new Error('无法保存自定义模板：本地存储不可用或空间已满');
  }
  return next;
}

export function saveCustomTemplate(template: Omit<PageTemplate, 'id' | 'custom'>): PageTemplate {
  const list = loadCustomTemplates();
  const next: PageTemplate = normalizeCustomTemplate({
    ...template,
    id: safeId('tpl'),
    updatedAt: Date.now(),
    custom: true,
  });
  commitCustomTemplates([...list, next]);
  return next;
}

export function deleteCustomTemplate(id: string): PageTemplate[] {
  const next = loadCustomTemplates().filter((t) => t.id !== id);
  commitCustomTemplates(next);
  return next;
}

export function replaceCustomTemplates(templates: readonly PageTemplate[]): void {
  const cleaned = templates.filter(isValidTemplateRecord).map(normalizeCustomTemplate);
  commitCustomTemplates(cleaned);
}

export function getAllPageTemplates(): PageTemplate[] {
  return [...pageTemplates, ...loadCustomTemplates()];
}

export function collectTemplateAssetIds(templates: readonly PageTemplate[]): string[] {
  const ids = new Set<string>();
  const scanHtml = (html?: string) => {
    if (!html || !html.includes('data-asset-id')) return;
    INLINE_ASSET_ATTR_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_ASSET_ATTR_RE.exec(html))) ids.add(m[1]);
  };
  for (const tpl of templates) {
    scanHtml(tpl.html);
    for (const block of tpl.blocks ?? []) {
      if (block.image?.assetId) ids.add(block.image.assetId);
      if (block.attachment?.assetId) ids.add(block.attachment.assetId);
      scanHtml(block.html);
      for (const row of block.table?.rows ?? []) {
        for (const cell of row) scanHtml(cell);
      }
    }
  }
  return [...ids];
}

export function extractTemplateFromPage(page: Page, blocks: Block[]): Omit<PageTemplate, 'id' | 'custom'> {
  const sorted = blocks.filter((b) => b.pageId === page.id).sort((a, b) => a.y - b.y || a.x - b.x);
  const blueprints: TemplateBlockBlueprint[] = sorted.map((b) =>
    cloneBlueprint({
      type: b.type,
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height ?? null,
      positionLocked: b.positionLocked,
      html: b.html,
      table: b.table,
      image: b.image ?? null,
      attachment: b.attachment ?? null,
      ink: b.ink ?? null,
      z: b.z,
      bg: b.bg,
    }),
  );
  return {
    label: page.title || '自定义模板',
    description: blueprints.length > 0 ? `完整页面模板（${blueprints.length} 个内容块）` : '自定义空白模板',
    title: page.title || '未命名页面',
    ...(blueprints.length > 0 ? { blocks: blueprints } : {}),
    ...(page.overlayStrokes?.length ? { overlayStrokes: structuredClone(page.overlayStrokes) } : {}),
  };
}

export const pageTemplates: readonly PageTemplate[] = [
  { id: 'blank', label: '空白页面' },
  {
    id: 'meeting',
    label: '会议记录',
    title: '会议记录',
    html: '<h2>会议记录</h2><p>日期：</p><p>参会人员：</p><h3>会议议题</h3><p><br></p><h3>讨论要点</h3><p><br></p><h3>决议与待办</h3><ul><li>事项：　负责人：　截止日期：</li></ul>',
  },
  {
    id: 'knowledge',
    label: '知识整理',
    title: '知识整理',
    html: '<h2>知识整理</h2><p>主题：</p><p>来源：</p><h3>核心概念</h3><p><br></p><h3>要点与示例</h3><p><br></p><h3>总结与疑问</h3><p><br></p>',
  },
  {
    id: 'todo',
    label: '待办清单',
    description: '可勾选的任务列表',
    title: '待办清单',
    html: '<h2>待办清单</h2><p><span class="todo" data-checked="false"></span>今天要完成的第一件事</p><p><span class="todo" data-checked="false"></span>第二件事</p><p><span class="todo" data-checked="false"></span>第三件事</p><h3>备注</h3><p><br></p>',
  },
  {
    id: 'data-table',
    label: '数据表格',
    description: '4×4 可编辑表格',
    title: '数据表格',
    html: '<h2>数据表格</h2><p>把表格当作清单、对比或实验记录。</p>',
    table: { rows: 4, cols: 4 },
  },
  {
    id: 'formula',
    label: '公式推导',
    description: '定义、步骤与结论',
    title: '公式推导',
    html: '<h2>公式推导</h2><h3>已知条件</h3><p><br></p><h3>推导步骤</h3><p><br></p><h3>结论</h3><p><br></p>',
  },
  {
    id: 'weekly',
    label: '周计划',
    description: '目标、安排与复盘',
    title: '周计划',
    html: '<h2>周计划</h2><h3>本周目标</h3><ul><li>目标一</li><li>目标二</li></ul><h3>每日安排</h3><p>周一：</p><p>周二：</p><p>周三：</p><p>周四：</p><p>周五：</p><h3>周末复盘</h3><p><br></p>',
  },
  {
    id: 'cornell',
    label: '康奈尔笔记',
    description: '线索、笔记与总结',
    title: '康奈尔笔记',
    html: '<h2>康奈尔笔记</h2><h3>线索与问题</h3><p><br></p><h3>笔记</h3><p><br></p><h3>总结</h3><p><br></p>',
  },
];

export interface TemplateActions {
  createPage: (sectionId?: string, title?: string) => string;
  addTextBlock: (pageId: string, x: number, y: number) => string;
  updateBlock: (id: string, patch: { html: string }) => void;
  addTableBlock?: (pageId: string, x: number, y: number, rows: number, cols: number) => string;
  applyRichTemplate?: (pageId: string, template: PageTemplate, baseY: number) => string;
}

/** Insert a template's blocks into an existing page, below `y`. */
export function insertTemplateIntoPage(
  template: PageTemplate,
  pageId: string,
  y: number,
  actions: TemplateActions,
): string {
  if ((template.blocks?.length || template.overlayStrokes?.length) && actions.applyRichTemplate) {
    return actions.applyRichTemplate(pageId, template, y);
  }
  let firstId = '';
  let nextY = y;
  const inlineTableHtml = template.table && !actions.addTableBlock
    ? buildInlineTableHtml(template.table.rows, template.table.cols)
    : '';
  const combinedHtml = `${template.html ?? ''}${inlineTableHtml}`;
  if (combinedHtml) {
    const blockId = actions.addTextBlock(pageId, 80, nextY);
    if (blockId) {
      actions.updateBlock(blockId, { html: combinedHtml });
      firstId = blockId;
      nextY += 180;
    }
  }
  if (template.table && actions.addTableBlock) {
    const tableId = actions.addTableBlock(pageId, 80, nextY, template.table.rows, template.table.cols);
    if (!firstId) firstId = tableId;
  }
  return firstId;
}

export function createPageFromTemplate(
  template: PageTemplate,
  actions: TemplateActions,
): string {
  const pageId = actions.createPage(undefined, template.title);
  if (pageId) insertTemplateIntoPage(template, pageId, 80, actions);
  return pageId;
}
