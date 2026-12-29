import type { Page } from './types.ts';

export interface ParsedFrontmatter {
  title?: string;
  tags: string[];
  aliases: string[];
  createdAt?: number;
  body: string;
}

export interface HtmlTreeIndexNode {
  notebookName: string;
  sections: Array<{
    sectionName: string;
    pages: Array<{ title: string; href: string; updatedAt: number }>;
  }>;
}

export function safeExportName(raw: string, fallback = '未命名'): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  return (cleaned || fallback).slice(0, 80);
}

export function formatOrderPrefix(index: number, total: number, enabled: boolean): string {
  if (!enabled) return '';
  const digits = total >= 100 ? 3 : 2;
  return `${String(index + 1).padStart(digits, '0')}_`;
}

export function dedupeExportName(stem: string, ext: string, used: Set<string>): string {
  const suffix = ext ? `.${ext}` : '';
  let candidate = `${stem}${suffix}`;
  let key = candidate.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return candidate;
  }
  let n = 2;
  while (true) {
    candidate = `${stem} (${n})${suffix}`;
    key = candidate.toLowerCase();
    if (!used.has(key)) {
      used.add(key);
      return candidate;
    }
    n += 1;
  }
}

function yamlEscape(val: string): string {
  if (/[:#[\]{}&*!|>'"%@`\n\r]/.test(val) || /^\s|\s$/.test(val)) {
    return JSON.stringify(val);
  }
  return val;
}

export function buildYamlFrontmatter(page: Page, sectionName?: string, notebookName?: string): string {
  const lines = [
    '---',
    `title: ${yamlEscape(page.title || '未命名页面')}`,
  ];
  if (notebookName) lines.push(`notebook: ${yamlEscape(notebookName)}`);
  if (sectionName) lines.push(`section: ${yamlEscape(sectionName)}`);
  lines.push(`created: ${new Date(page.createdAt).toISOString()}`);
  lines.push(`updated: ${new Date(page.updatedAt).toISOString()}`);
  if (page.tags && page.tags.length > 0) {
    lines.push(`tags: [${page.tags.map((t) => yamlEscape(t)).join(', ')}]`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

/** Parse optional YAML frontmatter (`--- ... ---`) at the top of a Markdown file. */
export function parseYamlFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return { tags: [], aliases: [], body: normalized };

  const yaml = match[1];
  const body = normalized.slice(match[0].length);
  let title: string | undefined;
  let createdAt: number | undefined;
  const tags: string[] = [];
  const aliases: string[] = [];

  const parseDateMs = (rawVal: string): number | undefined => {
    const cleaned = rawVal.trim().replace(/^["']|["']$/g, '').trim();
    if (!cleaned) return undefined;
    // Support `YYYY-MM-DD HH:mm` / `YYYY-MM-DD HH:mm:ss` as ISO-like local timestamp
    const isoLike = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)$/.test(cleaned)
      ? cleaned.replace(/\s+/, 'T')
      : cleaned;
    const ms = Date.parse(isoLike);
    return Number.isFinite(ms) && ms > 0 ? ms : undefined;
  };

  const lines = yaml.split('\n');
  let activeList: 'tags' | 'aliases' | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (activeList && trimmed.startsWith('- ')) {
      const val = trimmed.slice(2).trim().replace(/^["']|["']$/g, '').replace(/^#/, '');
      if (val) {
        if (activeList === 'tags') tags.push(val);
        else aliases.push(val);
      }
      continue;
    }
    activeList = null;

    const titleMatch = /^title\s*:\s*(.+)$/i.exec(trimmed);
    if (titleMatch) {
      title = titleMatch[1].trim().replace(/^["']|["']$/g, '') || undefined;
      continue;
    }
    const createdMatch = /^(?:created|created_at|date|ctime)\s*:\s*(.+)$/i.exec(trimmed);
    if (createdMatch && createdAt === undefined) {
      createdAt = parseDateMs(createdMatch[1]);
      continue;
    }
    const tagsMatch = /^tags?\s*:\s*(.*)$/i.exec(trimmed);
    if (tagsMatch) {
      const rest = tagsMatch[1].trim();
      if (!rest) {
        activeList = 'tags';
      } else if (rest.startsWith('[') && rest.endsWith(']')) {
        const inner = rest.slice(1, -1);
        for (const item of inner.split(',')) {
          const val = item.trim().replace(/^["']|["']$/g, '').replace(/^#/, '');
          if (val) tags.push(val);
        }
      } else {
        for (const item of rest.split(/[,\s]+/)) {
          const val = item.trim().replace(/^#/, '').replace(/^["']|["']$/g, '');
          if (val) tags.push(val);
        }
      }
      continue;
    }
    const aliasesMatch = /^alias(?:es)?\s*:\s*(.*)$/i.exec(trimmed);
    if (aliasesMatch) {
      const rest = aliasesMatch[1].trim();
      if (!rest) {
        activeList = 'aliases';
      } else if (rest.startsWith('[') && rest.endsWith(']')) {
        const inner = rest.slice(1, -1);
        for (const item of inner.split(',')) {
          const val = item.trim().replace(/^["']|["']$/g, '');
          if (val) aliases.push(val);
        }
      } else {
        const val = rest.replace(/^["']|["']$/g, '');
        if (val) aliases.push(val);
      }
    }
  }

  return { title, tags: Array.from(new Set(tags)), aliases: Array.from(new Set(aliases)), createdAt, body };
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildStaticHtmlIndex(title: string, tree: HtmlTreeIndexNode[]): string {
  const firstHref = tree[0]?.sections[0]?.pages[0]?.href ?? '';
  const navHtml = tree.map((nb) => {
    const secHtml = nb.sections.map((sec) => {
      const pageItems = sec.pages.map((p) => (
        `<a class="nav-page" href="${escapeHtmlAttr(p.href)}" target="viewer" data-href="${escapeHtmlAttr(p.href)}">${escapeHtmlAttr(p.title)}</a>`
      )).join('');
      return `<details class="nav-sec" open><summary>${escapeHtmlAttr(sec.sectionName)} <span class="cnt">${sec.pages.length}</span></summary><div class="nav-pages">${pageItems}</div></details>`;
    }).join('');
    return `<div class="nav-nb"><div class="nav-nb-title">${escapeHtmlAttr(nb.notebookName)}</div>${secHtml}</div>`;
  }).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtmlAttr(title)} - 星月笔记离线索引</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f7f9; --panel: #ffffff; --text: #1b1f24; --muted: #656d76; --border: #e1e4e8; --accent: #0f6cbd; --hover: rgba(15,108,189,.08); }
  @media (prefers-color-scheme: dark) { :root { --bg: #16181d; --panel: #1f232b; --text: #e6edf3; --muted: #8b949e; --border: #30363d; --accent: #58a6ff; --hover: rgba(88,166,255,.12); } }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; background: var(--bg); color: var(--text); }
  .shell { display: flex; height: 100%; }
  .sidebar { width: 280px; min-width: 220px; border-right: 1px solid var(--border); background: var(--panel); display: flex; flex-direction: column; overflow: hidden; }
  .brand { padding: 14px 16px 10px; border-bottom: 1px solid var(--border); }
  .brand h1 { margin: 0; font-size: 15px; font-weight: 600; }
  .brand p { margin: 4px 0 0; font-size: 12px; color: var(--muted); }
  .search { padding: 8px 12px; border-bottom: 1px solid var(--border); }
  .search input { width: 100%; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: 13px; }
  .tree { flex: 1; overflow-y: auto; padding: 10px 8px 20px; }
  .nav-nb { margin-bottom: 12px; }
  .nav-nb-title { font-size: 12px; font-weight: 700; color: var(--muted); padding: 4px 8px; text-transform: uppercase; letter-spacing: .04em; }
  .nav-sec { margin: 2px 0; }
  .nav-sec > summary { cursor: pointer; font-size: 13px; font-weight: 600; padding: 6px 8px; border-radius: 6px; list-style: none; display: flex; justify-content: space-between; align-items: center; }
  .nav-sec > summary:hover { background: var(--hover); }
  .cnt { font-size: 11px; color: var(--muted); font-weight: 400; }
  .nav-pages { padding-left: 10px; display: flex; flex-direction: column; gap: 2px; margin-top: 2px; }
  .nav-page { display: block; padding: 6px 10px; border-radius: 6px; font-size: 13px; color: var(--text); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nav-page:hover { background: var(--hover); }
  .nav-page.is-active { background: var(--hover); color: var(--accent); font-weight: 600; }
  .main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  iframe { flex: 1; width: 100%; border: 0; background: #fff; }
</style>
</head>
<body>
<div class="shell">
  <aside class="sidebar">
    <div class="brand">
      <h1>${escapeHtmlAttr(title)}</h1>
      <p>星月笔记 · 离线知识库</p>
    </div>
    <div class="search">
      <input id="q" type="search" placeholder="筛选页面标题…" />
    </div>
    <nav class="tree" id="tree">${navHtml}</nav>
  </aside>
  <main class="main">
    <iframe name="viewer" id="viewer" src="${escapeHtmlAttr(firstHref)}"></iframe>
  </main>
</div>
<script>
  const links = Array.from(document.querySelectorAll('.nav-page'));
  const setActive = (el) => {
    links.forEach((a) => a.classList.toggle('is-active', a === el));
  };
  if (links[0]) setActive(links[0]);
  links.forEach((a) => a.addEventListener('click', () => setActive(a)));
  document.getElementById('q').addEventListener('input', (e) => {
    const kw = (e.target.value || '').trim().toLowerCase();
    links.forEach((a) => {
      a.style.display = !kw || (a.textContent || '').toLowerCase().includes(kw) ? 'block' : 'none';
    });
  });
</script>
</body>
</html>`;
}
