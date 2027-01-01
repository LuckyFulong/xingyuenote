import type { Block } from './types';
import { readTableDataStyle, writeInlineTableStyle } from './tableStyles.ts';

/** Present old standalone tables as editable document content. The original
 * table data stays on the block for compatibility with older backups. */
export function tableBlockToDocument(block: Block): Block {
  const data = block.table;
  if (block.type !== 'table' || !data) return block;

  const table = document.createElement('table');
  table.className = 'inline-table';
  writeInlineTableStyle(table, readTableDataStyle(data));
  const total = data.colWidths.reduce((sum, width) => sum + width, 0) || 520;
  table.style.width = `${total}px`;
  if (data.border) {
    table.style.setProperty('--inline-border-width', `${data.border.size}px`);
    table.style.setProperty('--inline-border-color', data.border.color);
    table.style.setProperty('--inline-border-style', data.border.dashed ? 'dashed' : 'solid');
  }
  const colgroup = document.createElement('colgroup');
  data.colWidths.forEach((width) => {
    const col = document.createElement('col');
    col.style.width = `${width / total * 100}%`;
    colgroup.appendChild(col);
  });
  table.appendChild(colgroup);
  const body = table.createTBody();
  const covered = new Set<string>();
  for (const [key, span] of Object.entries(data.spans ?? {})) {
    const [row, col] = key.split(':').map(Number);
    for (let r = row; r < row + span.rowSpan; r++) {
      for (let c = col; c < col + span.colSpan; c++) {
        if (r !== row || c !== col) covered.add(`${r}:${c}`);
      }
    }
  }
  data.rows.forEach((cells, r) => {
    const row = body.insertRow();
    if (data.rowHeights?.[r]) row.style.height = `${data.rowHeights[r]}px`;
    cells.forEach((html, c) => {
      const key = `${r}:${c}`;
      if (covered.has(key)) return;
      const cell = row.insertCell();
      cell.innerHTML = html || '<br>';
      const span = data.spans?.[key];
      if (span) { cell.rowSpan = span.rowSpan; cell.colSpan = span.colSpan; }
      if (data.cellBg?.[key]) cell.style.background = data.cellBg[key];
      if (data.cellAlign?.[key]?.h) cell.style.textAlign = data.cellAlign[key].h!;
      if (data.cellAlign?.[key]?.v) cell.style.verticalAlign = data.cellAlign[key].v!;
    });
  });
  return { ...block, type: 'text', html: `${table.outerHTML}<p><br></p>` };
}
