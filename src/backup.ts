import type { NotebookArchive, Snapshot } from './db';
import type { Asset, Block, EncryptedAssetEnvelope, Page, TrashItem } from './types';
import type { PageRevision } from './pageRevisions';
import type { PageTemplate, TemplateBlockBlueprint } from './pageTemplates';
import { isSemanticTag } from './semanticTags.ts';
import { safeRandomId, sha256BlobHex } from './cryptoHash.ts';
import { isAllowedCustomAppUrl } from './editor.ts';

const fail: (message: string) => never = (message) => { throw new Error(`备份无效：${message}`); };
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (v: unknown): v is string => typeof v === 'string';
const id = (v: unknown): v is string => str(v) && v.length > 0;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

async function blobHash(blob: Blob): Promise<string> {
  return sha256BlobHex(blob);
}

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  if (limit < 5) return false;
  for (let i = 0; i <= limit - 5; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

function rows(value: unknown, label: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some((v) => !record(v))) return fail(`${label} 不是有效列表`);
  const seen = new Set<string>();
  for (const item of value) {
    if (!id(item.id) || seen.has(item.id)) fail(`${label} 存在空或重复 ID`);
    seen.add(item.id as string);
  }
  return value;
}

function validateHtml(
  html: string,
  references: Set<string>,
  inlineAttachmentRefs?: Set<string>,
  pdfAttachmentRefs?: Set<string>,
): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (doc.head?.children.length) fail('HTML 包含不安全元素');
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase();
    const htmlTags = ['p', 'div', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'sub', 'sup', 'mark', 'a', 'img', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code', 'kbd', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'col', 'font'];
    const mathTags = ['math', 'mrow', 'mi', 'mn', 'mo', 'mtext', 'mspace', 'ms', 'mfrac', 'msqrt', 'mroot', 'mstyle', 'merror', 'mpadded', 'mphantom', 'mfenced', 'menclose', 'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover', 'mmultiscripts', 'mprescripts', 'none', 'mtable', 'mtr', 'mtd', 'semantics', 'annotation'];
    if (el.namespaceURI === 'http://www.w3.org/1999/xhtml' ? !htmlTags.includes(tag) : el.namespaceURI !== 'http://www.w3.org/1998/Math/MathML' || !mathTags.includes(tag) || !el.closest('span.inline-equation[data-latex]')) fail('HTML 包含不安全元素');
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim();
      if (name.startsWith('on') || name.includes(':') || ['srcdoc', 'srcset', 'formaction', 'action', 'poster', 'background'].includes(name) || name === 'xmlns' && el.namespaceURI !== 'http://www.w3.org/1999/xhtml' && el.tagName !== 'math') fail('HTML 包含不安全属性');
      if (name === 'data-semantic-tag' && (!el.matches('span.semantic-tag') || !isSemanticTag(value))) fail('语义标签无效');
      if (name === 'data-lang' && (el.tagName !== 'PRE' || !/^[a-z0-9_+#-]{1,24}$/i.test(value))) fail('代码块语言无效');
      if (name === 'data-line-numbers' && (el.tagName !== 'PRE' || !/^(true|false)$/.test(value))) fail('代码块行号属性无效');
      if (name === 'data-callout' && (!el.matches('div.callout-box') || !/^(info|tip|warn|important)$/.test(value))) fail('提示框类型无效');
      if (name === 'data-toggle' && (!el.matches('div.toggle-box') || value !== 'true')) fail('折叠容器属性无效');
      if (name === 'data-collapsed' && (!el.matches('div.toggle-box') || !/^(true|false)$/.test(value))) fail('折叠状态属性无效');
      if (name === 'data-outline-collapsed' && value !== 'true') fail('大纲折叠属性无效');
      if (name === 'contenteditable' && !(el.getAttribute('contenteditable') === 'false' && (el.matches('span.semantic-tag[data-semantic-tag]') || el.matches('span.inline-equation[data-latex]') || el.matches('span.todo[data-checked]') || el.matches('span.inline-attachment[data-asset-id]')))) fail('HTML 包含不安全属性');
      if (name === 'style' && /(?:url|expression|@import|behavior|-moz-binding|\\)/i.test(value)) fail('HTML 包含不安全样式');
      if (name === 'href' && !/^(?:https?:|mailto:|file:\/\/|#[a-z0-9_-]*)/i.test(value) && !isAllowedCustomAppUrl(value)) fail('HTML 包含不安全链接');
      if (name === 'src') {
        if (el.tagName !== 'IMG' || !el.hasAttribute('data-asset-id') || !/^(?:blob:|data:image\/[a-z0-9.+-]+;base64,)/i.test(value)) fail('HTML 包含外链或不安全图片');
      }
    }
    if (el.hasAttribute('data-asset-id')) {
      const assetId = el.getAttribute('data-asset-id');
      if ((el.tagName !== 'IMG' && !el.matches('span.inline-attachment')) || !id(assetId)) fail('附件或图片引用无效');
      references.add(assetId!);
      if (el.matches('span.inline-attachment')) {
        inlineAttachmentRefs?.add(assetId!);
        const mime = (el.getAttribute('data-mime') || '').toLowerCase();
        const attName = (el.getAttribute('data-name') || '').toLowerCase();
        if (mime === 'application/pdf' || attName.endsWith('.pdf')) {
          pdfAttachmentRefs?.add(assetId!);
        }
      }
    }
    if (el.tagName === 'IMG' && !el.hasAttribute('data-asset-id')) fail('图片未包含备份资源，无法导入外链图片');
  }
}

function rewriteHtml(html: string, ids: Map<string, string>): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.body.querySelectorAll('img[data-asset-id], span.inline-attachment[data-asset-id]').forEach((node) => {
    const mapped = ids.get(node.getAttribute('data-asset-id')!);
    if (mapped) node.setAttribute('data-asset-id', mapped);
    if (node.tagName === 'IMG') node.removeAttribute('src');
  });
  return doc.body.innerHTML;
}

/** Fully validate and decode a backup before any persistent state is changed. */
export interface BackupImportProgress {
  phase: 'parsing' | 'decoding' | 'saving' | 'reloading';
  label: string;
  current?: number;
  total?: number;
  percent: number;
}

export interface PreparedBackup {
  snapshot: Snapshot;
  assets: Asset[];
  trash?: TrashItem[];
  pageRevisions?: (PageRevision & { epoch?: number })[];
  customTemplates?: PageTemplate[];
  archives?: NotebookArchive[];
  currentHistoryEpoch?: number;
}

export async function prepareBackup(
  raw: string,
  existingAssets: readonly Asset[] = [],
  onProgress?: (progress: BackupImportProgress) => void,
): Promise<PreparedBackup> {
  onProgress?.({ phase: 'parsing', label: '正在解析与校验备份结构…', percent: 5 });
  const data: unknown = JSON.parse(raw);
  if (!record(data)) return fail('应用标识或版本不支持');
  if ((data.app !== 'mynote' && data.app !== 'xingyuenote') || (data.version !== 1 && data.version !== 2 && data.version !== 3)) fail('应用标识或版本不支持');
  const notebooks = rows(data.notebooks, '笔记本');
  const sections = rows(data.sections, '分节');
  const pages = rows(data.pages, '页面');
  const blocks = rows(data.blocks, '内容块');
  if (!notebooks.length && (sections.length || pages.length || blocks.length)) fail('至少需要一个笔记本');
  const notebookIds = new Set(notebooks.map((v) => v.id));
  const sectionIds = new Set(sections.map((v) => v.id));
  const pageMap = new Map(pages.map((v) => [v.id, v]));
  for (const n of notebooks) if (!str(n.name) || !str(n.color) || !num(n.order) || !num(n.createdAt)) fail('笔记本字段不完整');
  for (const s of sections) if (!notebookIds.has(s.notebookId) || !str(s.name) || !str(s.color) || !num(s.order) || (s.lockHash !== undefined && !str(s.lockHash)) || (s.lockSalt !== undefined && !str(s.lockSalt)) || (s.lockHint !== undefined && !str(s.lockHint)) || (s.defaultTemplateId !== undefined && !str(s.defaultTemplateId))) fail('分节字段或所属笔记本无效');
  for (const p of pages) {
    if (!sectionIds.has(p.sectionId) || !str(p.title) || !num(p.order) || !num(p.createdAt) || !num(p.updatedAt) || (p.collapsed !== undefined && typeof p.collapsed !== 'boolean') || (p.pinned !== undefined && typeof p.pinned !== 'boolean') || (p.pinnedAt !== undefined && !num(p.pinnedAt)) || (p.tags !== undefined && (!Array.isArray(p.tags) || p.tags.some((t) => !str(t)))) || (p.lockHash !== undefined && !str(p.lockHash)) || (p.lockSalt !== undefined && !str(p.lockSalt)) || (p.lockHint !== undefined && !str(p.lockHint)) || (p.overlayStrokes !== undefined && !Array.isArray(p.overlayStrokes)) || (p.connectors !== undefined && !Array.isArray(p.connectors))) fail('页面字段或所属分节无效');
    const visited = new Set<unknown>([p.id]);
    let parent = p.parentId;
    while (parent != null) {
      const ancestor = pageMap.get(parent);
      if (!id(parent) || !ancestor || ancestor.sectionId !== p.sectionId || visited.has(parent)) fail('页面父子关系无效');
      visited.add(parent);
      parent = ancestor!.parentId;
    }
  }
  const references = new Set<string>();
  const attachmentRefs = new Set<string>();
  const imageRefs = new Set<string>();
  const pdfAttachmentRefs = new Set<string>();
  const validateBlockRecord = (b: Record<string, unknown>, validPages: Set<unknown> | null, requirePageId = true) => {
    if ((requirePageId && validPages && !validPages.has(b.pageId)) || !['text', 'table', 'image', 'attachment', 'ink'].includes(b.type as string) || !num(b.x) || !num(b.y) || !num(b.width) || b.width <= 0 || !num(b.z) || !str(b.html) || !(b.bg === null || str(b.bg)) || !(b.height == null || num(b.height)) || !(b.positionLocked === undefined || typeof b.positionLocked === 'boolean') || (requirePageId && !num(b.updatedAt))) fail('内容块字段或所属页面无效');
    const enc = b.encrypted;
    if (enc !== undefined) {
      if (!record(enc) || enc.v !== 1 || enc.alg !== 'AES-256-GCM' || !id(enc.lockTargetId) || !id(enc.iv) || !id(enc.ct)) {
        fail('加密内容块字段无效');
      }
      if (enc.assetIds !== undefined) {
        if (!Array.isArray(enc.assetIds) || enc.assetIds.some((v) => !id(v))) fail('加密内容块资源引用无效');
        for (const ref of enc.assetIds as string[]) references.add(ref);
      }
      return;
    }
    const prevRefs = new Set(references);
    validateHtml(b.html as string, references, attachmentRefs, pdfAttachmentRefs);
    if (b.table != null) {
      if (!record(b.table) || !Array.isArray(b.table.rows) || !b.table.rows.length || !Array.isArray(b.table.colWidths) || !b.table.colWidths.length || b.table.colWidths.some((v: unknown) => !num(v) || v <= 0) || typeof b.table.header !== 'boolean') fail('表格无效');
      const table = b.table as Record<string, unknown>;
      for (const row of table.rows as unknown[]) {
        if (!Array.isArray(row) || row.length !== (table.colWidths as unknown[]).length || row.some((cell) => !str(cell))) fail('表格行无效');
        for (const cell of row as string[]) validateHtml(cell, references, attachmentRefs, pdfAttachmentRefs);
      }
    } else if (b.type === 'table') fail('缺少表格');
    if (references.size > prevRefs.size) {
      for (const ref of references) if (!prevRefs.has(ref) && !attachmentRefs.has(ref)) imageRefs.add(ref);
    }
    if (b.image != null) {
      if (!record(b.image) || !id(b.image.assetId) || !num(b.image.naturalWidth) || b.image.naturalWidth <= 0 || !num(b.image.naturalHeight) || b.image.naturalHeight <= 0 || !num(b.image.width) || b.image.width <= 0 || !str(b.image.caption)) fail('图片字段无效');
      const assetId = (b.image as Record<string, string>).assetId;
      references.add(assetId);
      imageRefs.add(assetId);
    } else if (b.type === 'image') fail('缺少图片');
    if (b.attachment != null) {
      if (!record(b.attachment) || !id(b.attachment.assetId) || !str(b.attachment.name) || !num(b.attachment.size) || b.attachment.size < 0 || !str(b.attachment.mime)) fail('附件字段无效');
      const att = b.attachment as Record<string, string>;
      const assetId = att.assetId;
      references.add(assetId);
      attachmentRefs.add(assetId);
      if (att.mime.toLowerCase() === 'application/pdf' || att.name.toLowerCase().endsWith('.pdf')) {
        pdfAttachmentRefs.add(assetId);
      }
    } else if (b.type === 'attachment') fail('缺少附件');
    if (b.ink != null) {
      if (!record(b.ink) || !num(b.ink.width) || b.ink.width <= 0 || !num(b.ink.height) || b.ink.height <= 0 || !Array.isArray(b.ink.strokes)) fail('墨迹数据无效');
    } else if (b.type === 'ink') fail('缺少墨迹数据');
  };
  for (const b of blocks) validateBlockRecord(b, pageMap as unknown as Set<unknown>);

  let rawTrash: Record<string, unknown>[] | undefined;
  if (data.trash !== undefined) {
    rawTrash = rows(data.trash, '回收站');
    for (const t of rawTrash) {
      if (!num(t.deletedAt)) fail('回收站字段无效');
      if (t.kind === 'page' || t.kind === 'section' || t.kind === 'notebook') {
        if (!id(t.rootId) || !str(t.title) || !Array.isArray(t.notebooks) || !Array.isArray(t.sections) || !Array.isArray(t.pages) || !Array.isArray(t.blocks)) fail('回收站结构记录无效');
        for (const tb of t.blocks as unknown[]) {
          if (!record(tb) || !id(tb.id)) return fail('回收站内容块无效');
          validateBlockRecord(tb, null);
        }
      } else if (record(t.block)) {
        if (!id(t.pageId) || !str(t.pageTitle) || !str(t.sectionName)) fail('回收站块记录无效');
        validateBlockRecord(t.block, null);
      } else {
        fail('回收站记录类型无效');
      }
    }
  }

  let rawRevisions: Record<string, unknown>[] | undefined;
  if (data.pageRevisions !== undefined) {
    rawRevisions = rows(data.pageRevisions, '页面历史');
    for (const r of rawRevisions) {
      if (!id(r.pageId) || !num(r.createdAt) || !record(r.snapshot) || !record(r.snapshot.page) || !Array.isArray(r.snapshot.blocks)) fail('页面历史记录无效');
      const snap = r.snapshot as Record<string, unknown>;
      for (const rb of snap.blocks as unknown[]) {
        if (!record(rb) || !id(rb.id)) return fail('页面历史内容块无效');
        validateBlockRecord(rb, null);
      }
    }
  }

  let rawTemplates: Record<string, unknown>[] | undefined;
  if (data.customTemplates !== undefined) {
    rawTemplates = rows(data.customTemplates, '自定义模板');
    for (const tpl of rawTemplates) {
      if (!str(tpl.label) || (tpl.title !== undefined && !str(tpl.title))) fail('自定义模板字段无效');
      if (tpl.html !== undefined) {
        if (!str(tpl.html)) return fail('自定义模板正文无效');
        const prevRefs = new Set(references);
        validateHtml(tpl.html, references);
        for (const ref of references) if (!prevRefs.has(ref) && !attachmentRefs.has(ref)) imageRefs.add(ref);
      }
      if (tpl.blocks !== undefined) {
        if (!Array.isArray(tpl.blocks)) return fail('自定义模板内容块无效');
        for (const tb of tpl.blocks as unknown[]) {
          if (!record(tb)) return fail('自定义模板内容块无效');
          validateBlockRecord(tb, null, false);
        }
      }
      if (tpl.overlayStrokes !== undefined && !Array.isArray(tpl.overlayStrokes)) fail('自定义模板墨迹无效');
    }
  }

  let rawArchives: Record<string, unknown>[] | undefined;
  if (data.archives !== undefined) {
    rawArchives = rows(data.archives, '替换前归档');
    for (const arch of rawArchives) {
      if (!num(arch.createdAt) || !num(arch.epoch) || !record(arch.snapshot)) fail('归档记录无效');
      const snap = arch.snapshot as Record<string, unknown>;
      rows(snap.notebooks, '归档笔记本');
      rows(snap.sections, '归档分节');
      rows(snap.pages, '归档页面');
      const archBlocks = rows(snap.blocks, '归档内容块');
      for (const ab of archBlocks) validateBlockRecord(ab, null);
      if (arch.trash !== undefined) {
        const archTrash = rows(arch.trash, '归档回收站');
        for (const t of archTrash) {
          if (!num(t.deletedAt)) fail('归档回收站字段无效');
          if (t.kind === 'page' || t.kind === 'section' || t.kind === 'notebook') {
            if (!id(t.rootId) || !str(t.title) || !Array.isArray(t.notebooks) || !Array.isArray(t.sections) || !Array.isArray(t.pages) || !Array.isArray(t.blocks)) fail('归档回收站结构无效');
            for (const tb of t.blocks as unknown[]) {
              if (!record(tb) || !id(tb.id)) return fail('归档回收站内容块无效');
              validateBlockRecord(tb, null);
            }
          } else if (record(t.block)) {
            if (!id(t.pageId) || !str(t.pageTitle) || !str(t.sectionName)) fail('归档回收站块记录无效');
            validateBlockRecord(t.block, null);
          } else {
            fail('归档回收站记录类型无效');
          }
        }
      }
    }
  }
  const currentHistoryEpoch = num(data.currentHistoryEpoch) ? data.currentHistoryEpoch : undefined;
  const encoded = data.assets ?? {};
  if (!record(encoded)) fail('图片资源列表无效');
  const rawAssetMeta = data.assetMeta;
  if (rawAssetMeta !== undefined && !record(rawAssetMeta)) fail('附件元数据列表无效');
  const assetMetaMap = (rawAssetMeta ?? {}) as Record<string, unknown>;
  for (const ref of references) if (!Object.prototype.hasOwnProperty.call(encoded, ref)) fail(`缺少图片资源：${ref}`);
  const ids = new Map<string, string>();
  const assets: Asset[] = [];
  // Re-importing the same backup used to duplicate every picture. Reuse an
  // existing asset with identical bytes (or an identical asset earlier in
  // this import) instead of storing another copy.
  const existingByHash = new Map<string, string>();
  for (const asset of existingAssets) {
    const hash = asset.sha256 ?? await blobHash(asset.blob);
    if (hash && !existingByHash.has(hash)) existingByHash.set(hash, asset.id);
  }
  const importedByHash = new Map<string, string>();
  const assetEntries = Object.entries(encoded);
  const totalAssets = assetEntries.length;
  let processedAssets = 0;
  const reportAssetProgress = async () => {
    processedAssets += 1;
    if (totalAssets > 0 && (processedAssets % 6 === 0 || processedAssets === totalAssets)) {
      onProgress?.({
        phase: 'decoding',
        label: `正在解码图片与附件 (${processedAssets}/${totalAssets})…`,
        current: processedAssets,
        total: totalAssets,
        percent: 10 + Math.round((processedAssets / totalAssets) * 45),
      });
      // Yield to browser/WebView so progress bar repaints and GC can reclaim temp buffers
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  };
  for (const [oldId, url] of assetEntries) {
    if (!id(oldId) || !str(url)) fail('图片资源无效');
    const metaEntry = assetMetaMap[oldId];
    if (record(metaEntry) && record(metaEntry.encrypted)) {
      const env = metaEntry.encrypted;
      if (env.v !== 1 || env.alg !== 'AES-256-GCM' || !id(env.lockTargetId) || !id(env.iv)) fail(`加密附件元数据无效：${oldId}`);
      const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[a-z0-9_.+-]+=[^;,]+)*;base64,([A-Za-z0-9+/]*={0,2})$/i.exec(url as string);
      if (!match || match[2] === undefined || match[2].length % 4 !== 0) return fail(`加密附件数据无效：${oldId}`);
      let binary = '';
      if (match[2].length > 0) {
        try { binary = atob(match[2]); } catch { return fail(`加密附件数据无效：${oldId}`); }
      }
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const cipherBlob = new Blob([bytes], { type: 'application/octet-stream' });
      const hash = await blobHash(cipherBlob);
      ids.set(oldId, oldId);
      assets.push({
        id: oldId,
        blob: cipherBlob,
        mime: str(metaEntry.mime) ? metaEntry.mime : 'application/octet-stream',
        name: str(metaEntry.name) ? metaEntry.name : 'encrypted-attachment',
        naturalWidth: num(metaEntry.naturalWidth) ? metaEntry.naturalWidth : 0,
        naturalHeight: num(metaEntry.naturalHeight) ? metaEntry.naturalHeight : 0,
        createdAt: Date.now(),
        sha256: hash,
        size: num(metaEntry.size) ? metaEntry.size : bytes.byteLength,
        ext: 'enc',
        encrypted: env as unknown as EncryptedAssetEnvelope,
      });
      await reportAssetProgress();
      continue;
    }
    const isAttachmentOnly = attachmentRefs.has(oldId) && !imageRefs.has(oldId);
    if (isAttachmentOnly) {
      const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[a-z0-9_.+-]+=[^;,]+)*;base64,([A-Za-z0-9+/]*={0,2})$/i.exec(url as string);
      if (!match || match[2] === undefined || match[2].length % 4 !== 0) return fail(`附件数据无效：${oldId}`);
      const mime = match[1].toLowerCase();
      let binary = '';
      if (match[2].length > 0) {
        try { binary = atob(match[2]); } catch { return fail(`附件数据无效：${oldId}`); }
      }
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      if (pdfAttachmentRefs.has(oldId)) {
        if (mime === 'text/html' || mime === 'application/xhtml+xml' || mime === 'image/svg+xml' || !hasPdfMagicHeader(bytes)) {
          return fail(`PDF 附件格式与内容不匹配：${oldId}`);
        }
      }
      const safeMime = (mime === 'text/html' || mime === 'application/xhtml+xml' || mime === 'image/svg+xml')
        ? 'application/octet-stream'
        : mime;
      const blob = new Blob([bytes], { type: safeMime });
      const hash = await blobHash(blob);
      const reused = existingByHash.get(hash) ?? importedByHash.get(hash);
      if (reused) { ids.set(oldId, reused); await reportAssetProgress(); continue; }
      const newId = `asset-import-${safeRandomId()}`;
      ids.set(oldId, newId);
      importedByHash.set(hash, newId);
      assets.push({ id: newId, blob, mime: safeMime, name: 'attachment', naturalWidth: 0, naturalHeight: 0, createdAt: Date.now(), sha256: hash });
      await reportAssetProgress();
      continue;
    }
    const match = /^data:(image\/(?!svg\+xml)[a-z0-9.+-]+);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(url as string);
    if (!match || !match[2] || match[2].length % 4 !== 0) fail(`图片数据无效：${oldId}`);
    let binary: string;
    try { binary = atob(match![2]); } catch { return fail(`图片数据无效：${oldId}`); }
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: match![1].toLowerCase() });
    let bitmap: ImageBitmap;
    try { bitmap = await createImageBitmap(blob); } catch { return fail(`图片无法解码：${oldId}`); }
    const hash = await blobHash(blob);
    const reused = existingByHash.get(hash) ?? importedByHash.get(hash);
    if (reused) {
      ids.set(oldId, reused);
      bitmap.close();
      await reportAssetProgress();
      continue;
    }
    const newId = `asset-import-${safeRandomId()}`;
    ids.set(oldId, newId);
    importedByHash.set(hash, newId);
    assets.push({ id: newId, blob, mime: blob.type, name: 'imported', naturalWidth: bitmap.width, naturalHeight: bitmap.height, createdAt: Date.now(), sha256: hash });
    bitmap.close();
    await reportAssetProgress();
  }
  const remapBlock = (block: Block): Block => ({
    ...block,
    html: rewriteHtml(block.html, ids),
    table: block.table ? { ...block.table, rows: block.table.rows.map((row) => row.map((cell) => rewriteHtml(cell, ids))) } : block.table,
    image: block.image ? { ...block.image, assetId: ids.get(block.image.assetId)! } : block.image,
    ...(block.attachment ? { attachment: { ...block.attachment, assetId: ids.get(block.attachment.assetId)! } } : {}),
  });
  const remapTemplateBlueprint = (tb: TemplateBlockBlueprint): TemplateBlockBlueprint => ({
    ...tb,
    html: rewriteHtml(tb.html, ids),
    table: tb.table ? { ...tb.table, rows: tb.table.rows.map((row) => row.map((cell) => rewriteHtml(cell, ids))) } : tb.table,
    image: tb.image ? { ...tb.image, assetId: ids.get(tb.image.assetId)! } : tb.image,
    ...(tb.attachment ? { attachment: { ...tb.attachment, assetId: ids.get(tb.attachment.assetId)! } } : {}),
  });
  const mappedBlocks = (blocks as unknown as Block[]).map(remapBlock);
  const mappedTrash = rawTrash
    ? (rawTrash as unknown as TrashItem[]).map((item) => (
        'blocks' in item
          ? { ...item, blocks: item.blocks.map(remapBlock) }
          : { ...item, block: remapBlock(item.block) }
      ))
    : undefined;
  const mappedRevisions = rawRevisions
    ? (rawRevisions as unknown as (PageRevision & { epoch?: number })[]).map((rev) => ({
        ...rev,
        snapshot: {
          ...rev.snapshot,
          blocks: rev.snapshot.blocks.map(remapBlock),
        },
      }))
    : undefined;
  const customTemplates = rawTemplates
    ? (rawTemplates as unknown as PageTemplate[]).map((tpl) => ({
        ...tpl,
        ...(tpl.html !== undefined ? { html: rewriteHtml(tpl.html, ids) } : {}),
        ...(tpl.blocks ? { blocks: tpl.blocks.map(remapTemplateBlueprint) } : {}),
        custom: true,
      }))
    : undefined;
  const mappedArchives = rawArchives
    ? (rawArchives as unknown as NotebookArchive[]).map((arch) => ({
        ...arch,
        snapshot: {
          ...arch.snapshot,
          blocks: arch.snapshot.blocks.map(remapBlock),
        },
        ...(arch.trash ? {
          trash: arch.trash.map((item) => (
            'blocks' in item
              ? { ...item, blocks: item.blocks.map(remapBlock) }
              : { ...item, block: remapBlock(item.block) }
          )),
        } : {}),
      }))
    : undefined;
  return {
    snapshot: { notebooks: notebooks as unknown as Snapshot['notebooks'], sections: sections as unknown as Snapshot['sections'], pages: pages as unknown as Page[], blocks: mappedBlocks },
    assets,
    ...(mappedTrash ? { trash: mappedTrash } : {}),
    ...(mappedRevisions ? { pageRevisions: mappedRevisions } : {}),
    ...(customTemplates ? { customTemplates } : {}),
    ...(mappedArchives ? { archives: mappedArchives } : {}),
    ...(currentHistoryEpoch !== undefined ? { currentHistoryEpoch } : {}),
  };
}
