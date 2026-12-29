import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareBackup } from './backup.ts';
import { normalizeSemanticTag } from './semanticTags.ts';

// The validator is isolated from IndexedDB; this minimal DOM implements the
// empty and deliberately unsafe fragments used in these structural tests.
class TestParser {
  parseFromString(html: string) {
    type MockEl = {
      tagName: string;
      namespaceURI: string;
      attributes: Array<{ name: string; value: string }>;
      matches: (sel: string) => boolean;
      closest: () => null;
      hasAttribute: (name: string) => boolean;
      getAttribute: (name: string) => string | null;
      setAttribute: (name: string, value: string) => void;
      removeAttribute: (name: string) => void;
    };
    const elements: MockEl[] = [];
    for (const m of html.matchAll(/<(script|mark|h5|h6|tfoot|span|a)\b([^>]*)>/gi)) {
      const tag = m[1].toUpperCase();
      const rawAttrs = m[2] ?? '';
      const attrs: Array<{ name: string; value: string }> = [];
      for (const a of rawAttrs.matchAll(/([a-z0-9_-]+)="([^"]*)"/gi)) {
        attrs.push({ name: a[1], value: a[2] });
      }
      const getAttr = (name: string) => attrs.find((a) => a.name.toLowerCase() === name.toLowerCase())?.value ?? null;
      const el: MockEl = {
        tagName: tag,
        namespaceURI: 'http://www.w3.org/1999/xhtml',
        attributes: attrs,
        matches: (sel: string) => {
          const cls = (getAttr('class') || '').split(/\s+/);
          if (sel === 'span.inline-attachment') return tag === 'SPAN' && cls.includes('inline-attachment');
          if (sel === 'span.inline-attachment[data-asset-id]') return tag === 'SPAN' && cls.includes('inline-attachment') && getAttr('data-asset-id') !== null;
          return false;
        },
        closest: () => null,
        hasAttribute: (name: string) => getAttr(name) !== null,
        getAttribute: getAttr,
        setAttribute: (name: string, value: string) => {
          const existing = attrs.find((a) => a.name.toLowerCase() === name.toLowerCase());
          if (existing) existing.value = value;
          else attrs.push({ name, value });
        },
        removeAttribute: (name: string) => {
          const idx = attrs.findIndex((a) => a.name.toLowerCase() === name.toLowerCase());
          if (idx >= 0) attrs.splice(idx, 1);
        },
      };
      elements.push(el);
    }
    const body = {
      querySelectorAll: (selector?: string) => {
        if (!selector || selector === '*') return elements;
        if (selector.includes('span.inline-attachment[data-asset-id]')) {
          return elements.filter((e) => e.matches('span.inline-attachment[data-asset-id]'));
        }
        return [];
      },
      get innerHTML() {
        let out = html;
        for (const el of elements) {
          const idAttr = el.getAttribute('data-asset-id');
          if (idAttr && el.matches('span.inline-attachment')) {
            out = out.replace(/data-asset-id="[^"]*"/, `data-asset-id="${idAttr}"`);
          }
        }
        return out;
      },
    };
    return { body };
  }
}
Object.assign(globalThis, { DOMParser: TestParser });

test('normalizes known semantic tags and rejects unknown or malformed markers', () => {
  const make = (value: string | null) => ({
    getAttribute: (name: string) => name === 'data-semantic-tag' ? value : null,
    attributes: [],
    setAttribute() {},
    set className(_value: string) {},
    set textContent(_value: string) {},
  }) as unknown as Element;
  assert.equal(normalizeSemanticTag(make('important')), true);
  assert.equal(normalizeSemanticTag(make('issue')), true);
  assert.equal(normalizeSemanticTag(make('unknown')), false);
});

const backup = () => ({
  app: 'mynote', version: 2,
  notebooks: [{ id: 'n', name: 'N', color: '#000', order: 1, createdAt: 1 }],
  sections: [{ id: 's', notebookId: 'n', name: 'S', color: '#000', order: 1 }],
  pages: [{ id: 'p', sectionId: 's', title: 'P', order: 1, createdAt: 1, updatedAt: 1 }],
  blocks: [{ id: 'b', pageId: 'p', type: 'text', x: 0, y: 0, width: 200, z: 1, updatedAt: 1, html: '', table: null, image: null, bg: null }],
  assets: {} as Record<string, string>,
});

test('valid backup is prepared without database access', async () => {
  const data = backup();
  const result = await prepareBackup(JSON.stringify(data));
  assert.deepEqual(result.snapshot, { notebooks: data.notebooks, sections: data.sections, pages: data.pages, blocks: data.blocks });
  assert.deepEqual(result.assets, []);
});

test('rejects broken structure and page cycles', async () => {
  const data = backup();
  data.pages[0] = { ...data.pages[0], parentId: 'p' } as typeof data.pages[0];
  await assert.rejects(prepareBackup(JSON.stringify(data)), /父子关系/);
  data.sections[0].notebookId = 'missing';
  await assert.rejects(prepareBackup(JSON.stringify(data)), /分节/);
});

test('rejects executable HTML and missing or corrupt image data', async () => {
  const data = backup();
  data.blocks[0].html = '<script>alert(1)</script>';
  await assert.rejects(prepareBackup(JSON.stringify(data)), /不安全元素/);
  data.blocks[0].html = '';
  data.blocks[0].image = { assetId: 'a', naturalWidth: 1, naturalHeight: 1, width: 1, caption: '' } as never;
  await assert.rejects(prepareBackup(JSON.stringify(data)), /缺少图片资源/);
  data.assets.a = 'data:image/png;base64,@@@@';
  await assert.rejects(prepareBackup(JSON.stringify(data)), /图片数据无效/);
});

test('assigns fresh IDs to decoded assets', async () => {
  const previous = globalThis.createImageBitmap;
  globalThis.createImageBitmap = (async () => ({ width: 1, height: 2, close() {} })) as typeof createImageBitmap;
  try {
    const data = backup();
    data.blocks[0].image = { assetId: 'a', naturalWidth: 1, naturalHeight: 2, width: 1, caption: '' } as never;
    data.assets.a = 'data:image/png;base64,AA==';
    const result = await prepareBackup(JSON.stringify(data));
    assert.notEqual(result.assets[0].id, 'a');
    assert.equal(result.snapshot.blocks[0].image?.assetId, result.assets[0].id);
  } finally { globalThis.createImageBitmap = previous; }
});

test('validates and preserves attachment and ink blocks in backup', async () => {
  const data = backup();
  const base64Pdf = btoa('%PDF-1.4 sample');
  data.blocks = [
    {
      id: 'att1', pageId: 'p', type: 'attachment', x: 10, y: 20, width: 340, z: 1, updatedAt: 1,
      html: '', table: null, image: null, bg: null,
      attachment: { assetId: 'att-a', name: 'spec.pdf', size: 15, mime: 'application/pdf' },
    } as never,
    {
      id: 'ink1', pageId: 'p', type: 'ink', x: 10, y: 80, width: 480, z: 2, updatedAt: 1,
      html: '', table: null, image: null, bg: null,
      ink: { width: 480, height: 260, strokes: [{ tool: 'pen', color: '#0078d4', width: 2, points: [[10, 10], [50, 40]] }] },
    } as never,
  ];
  data.assets = { 'att-a': `data:application/pdf;base64,${base64Pdf}` };
  const result = await prepareBackup(JSON.stringify(data));
  assert.equal(result.assets.length, 1);
  assert.equal(result.assets[0].mime, 'application/pdf');
  assert.equal(result.snapshot.blocks[0].attachment?.assetId, result.assets[0].id);
  assert.equal(result.snapshot.blocks[1].ink?.strokes.length, 1);
});

test('validates and preserves inline attachments and file:// links inside text blocks', async () => {
  const data = backup();
  const base64Pdf = btoa('%PDF-1.4 inline');
  data.blocks = [
    {
      id: 'txt-att',
      pageId: 'p',
      type: 'text',
      x: 10,
      y: 20,
      width: 400,
      z: 1,
      updatedAt: 1,
      html: '<p><span class="inline-attachment" contenteditable="false" data-asset-id="att-inline" data-name="guide.pdf" data-mime="application/pdf">guide.pdf</span> <a href="file:///D:/docs/ref.pdf">本地参考</a></p>',
      table: null,
      image: null,
      bg: null,
    } as never,
  ];
  data.assets = { 'att-inline': `data:application/pdf;base64,${base64Pdf}` };
  const result = await prepareBackup(JSON.stringify(data));
  assert.equal(result.assets.length, 1);
  assert.equal(result.assets[0].mime, 'application/pdf');
  assert.ok(result.snapshot.blocks[0].html.includes(result.assets[0].id));
  assert.ok(result.snapshot.blocks[0].html.includes('file:///D:/docs/ref.pdf'));
});

test('backup validation accepts <mark>, <h5>, <h6>, and <tfoot> tags allowed by editor', async () => {
  const data = backup();
  data.blocks[0].html = '<h5>标题5</h5><h6>标题6</h6><p><mark>高亮</mark></p><table><tfoot></tfoot></table>';
  const result = await prepareBackup(JSON.stringify(data));
  assert.equal(result.snapshot.blocks[0].html, data.blocks[0].html);
});
