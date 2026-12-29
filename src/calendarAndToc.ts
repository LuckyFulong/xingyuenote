import { escapeHtml } from './editor.ts';
import { makeInternalLink } from './links.ts';
import type { Page } from './types';

export interface MonthlyCalendarOptions {
  year: number;
  month: number; // 1..12
  weekStartsOnMonday?: boolean;
}

/**
 * Generate a clean, editable 7-column inline table representing a monthly calendar
 * for freeform todo planning on the canvas.
 */
export function buildMonthlyCalendarHtml(options: MonthlyCalendarOptions): string {
  const year = Math.max(1970, Math.min(2100, Math.floor(options.year)));
  const month = Math.max(1, Math.min(12, Math.floor(options.month)));
  const mondayFirst = options.weekStartsOnMonday !== false;

  const headers = mondayFirst
    ? ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
    : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const firstDay = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();
  const rawFirstDow = firstDay.getDay(); // 0=Sun..6=Sat
  const leadBlanks = mondayFirst ? (rawFirstDow === 0 ? 6 : rawFirstDow - 1) : rawFirstDow;

  const now = new Date();
  const isCurrentMonth = now.getFullYear() === year && now.getMonth() + 1 === month;
  const todayDate = now.getDate();

  const totalCells = Math.ceil((leadBlanks + daysInMonth) / 7) * 7;
  const rowsHtml: string[] = [];

  // Header row
  const headerCells = headers
    .map((label, idx) => {
      const isWeekend = mondayFirst ? idx >= 5 : idx === 0 || idx === 6;
      const bg = isWeekend ? 'background-color:#f4f6f8;' : 'background-color:#f8fafc;';
      return `<th style="${bg}text-align:center;font-weight:600;padding:6px 4px;">${label}</th>`;
    })
    .join('');
  rowsHtml.push(`<tr>${headerCells}</tr>`);

  // Day rows
  for (let offset = 0; offset < totalCells; offset += 7) {
    const cells: string[] = [];
    for (let col = 0; col < 7; col += 1) {
      const dayNum = offset + col - leadBlanks + 1;
      const isWeekend = mondayFirst ? col >= 5 : col === 0 || col === 6;
      if (dayNum < 1 || dayNum > daysInMonth) {
        cells.push(`<td style="${isWeekend ? 'background-color:#fafbfc;' : ''}"><br></td>`);
      } else {
        const isToday = isCurrentMonth && dayNum === todayDate;
        const cellStyle = isToday
          ? 'background-color:#ecfdf5;vertical-align:top;min-height:64px;'
          : isWeekend
            ? 'background-color:#fafbfc;vertical-align:top;min-height:64px;'
            : 'vertical-align:top;min-height:64px;';
        const numMarkup = isToday
          ? `<strong style="color:#0f766e;">${dayNum}（今）</strong>`
          : `<strong>${dayNum}</strong>`;
        cells.push(`<td style="${cellStyle}"><p>${numMarkup}</p><p><br></p></td>`);
      }
    }
    rowsHtml.push(`<tr>${cells.join('')}</tr>`);
  }

  return `<h3>${year} 年 ${month} 月计划</h3><table class="inline-table has-header" style="width: 740px"><tbody>${rowsHtml.join('')}</tbody></table><p><br></p>`;
}

/**
 * Generate a hierarchical clickable Table of Contents HTML for all pages in a section,
 * reusing standard `internal-link` anchors so clicking any item jumps directly to that page.
 */
export function buildSectionTocHtml(
  sectionName: string,
  sectionPages: readonly Page[],
  options?: { excludePageId?: string },
): string {
  const filtered = sectionPages
    .filter((p) => !options?.excludePageId || p.id !== options.excludePageId)
    .slice()
    .sort((a, b) => a.order - b.order);

  const byParent = new Map<string | null, Page[]>();
  const idSet = new Set(filtered.map((p) => p.id));
  for (const page of filtered) {
    const parentKey = page.parentId && idSet.has(page.parentId) ? page.parentId : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(page);
    byParent.set(parentKey, list);
  }

  const visited = new Set<string>();
  const renderBranch = (parentId: string | null): string => {
    const children = byParent.get(parentId);
    if (!children || children.length === 0) return '';
    const items: string[] = [];
    for (const page of children) {
      if (visited.has(page.id)) continue;
      visited.add(page.id);
      const link = makeInternalLink(page.id, page.title.trim() || '无标题页面');
      const sub = renderBranch(page.id);
      items.push(`<li>${link}${sub}</li>`);
    }
    return items.length > 0 ? `<ul>${items.join('')}</ul>` : '';
  };

  const title = escapeHtml(sectionName.trim() || '当前分区');
  if (filtered.length === 0) {
    return `<h3>${title} · 目录</h3><p>当前分区暂无其他页面。</p>`;
  }

  const listHtml = renderBranch(null);
  return `<h3>${title} · 目录（共 ${filtered.length} 篇）</h3>${listHtml}`;
}
