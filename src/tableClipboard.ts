export interface ClipboardCellMatrix {
  rows: string[][];
  fromHtml: boolean;
}

function normalizeCell(raw: string): string {
  return raw.replace(/\u200b/g, '').replace(/\r\n?/g, '\n').trim();
}

function splitPipeRow(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map((cell) => cell.trim());
}

function parseTextMatrix(text: string): ClipboardCellMatrix | null {
  const normalized = text.replace(/\u200b/g, '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return null;
  const lines = normalized.replace(/\n+$/, '').split('\n');

  if (lines.length >= 2 && lines.every((line) => line.includes('|'))) {
    const header = splitPipeRow(lines[0]);
    const separator = splitPipeRow(lines[1]);
    if (separator.length >= 2 && separator.every((cell) => /^:?-{2,}:?$/.test(cell))) {
      const rows = [header, ...lines.slice(2).map(splitPipeRow)];
      return { rows, fromHtml: false };
    }
  }

  if (lines.some((line) => line.includes('\t'))) {
    return { rows: lines.map((line) => line.split('\t')), fromHtml: false };
  }
  if (lines.length > 1 && lines.every((line) => line.includes(','))) {
    return { rows: lines.map((line) => line.split(',')), fromHtml: false };
  }
  if (lines.length > 1 && lines.every((line) => line.includes('，'))) {
    return { rows: lines.map((line) => line.split('，')), fromHtml: false };
  }

  return { rows: lines.map((line) => [line]), fromHtml: false };
}

/**
 * Parse clipboard HTML/text into a plain-text cell matrix. HTML tables win over
 * plain text so pasting copied spreadsheet/table content keeps its shape.
 */
export function parseClipboardMatrix(html: string, text: string): ClipboardCellMatrix | null {
  if (html && /<table\b/i.test(html) && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const table = doc.querySelector('table');
      if (table) {
        const rows = Array.from(table.querySelectorAll('tr'))
          .filter((tr) => tr.closest('table') === table)
          .map((tr) =>
            Array.from(tr.querySelectorAll('th, td'))
              .filter((cell) => cell.closest('table') === table)
              .map((cell) => normalizeCell(cell.textContent ?? '')),
          )
          .filter((row) => row.length > 0);
        if (rows.length > 0) return { rows, fromHtml: true };
      }
    } catch {
      /* fall through to plain text */
    }
  }
  return parseTextMatrix(text ?? '');
}

export function isMultiCellMatrix(matrix: ClipboardCellMatrix | null): boolean {
  if (!matrix || matrix.rows.length === 0) return false;
  return matrix.rows.length > 1 || matrix.rows.some((row) => row.length > 1);
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Convert a plain-text cell into safe editable HTML. */
export function matrixCellHtml(value: string): string {
  const normalized = value.replace(/\r\n?/g, '\n');
  if (!normalized) return '<br>';
  return escapeHtmlText(normalized).replace(/\n/g, '<br>');
}
