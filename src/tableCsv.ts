/** Minimal RFC-4180 CSV/TSV parser for importing spreadsheets as editable tables. */

/**
 * Decode raw CSV/TSV bytes with automatic encoding detection:
 * BOM (UTF-8 / UTF-16LE / UTF-16BE) -> strict UTF-8 -> GB18030 (covers GBK/GB2312 from Windows Excel/WPS).
 */
export function decodeCsvBytes(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

export async function decodeCsvFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  return decodeCsvBytes(buffer);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function detectDelimiter(text: string): ',' | '\t' | ';' {
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const semis = (firstLine.match(/;/g) ?? []).length;
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > commas) return ';';
  return ',';
}

export function parseCsvMatrix(raw: string, delimiter?: ',' | '\t' | ';'): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
  const sep = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Drop trailing completely empty line(s)
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell.trim() === '')) {
    rows.pop();
  }
  if (rows.length === 0) return [];

  const maxCols = Math.max(...rows.map((r) => r.length));
  return rows.map((r) => {
    const padded = r.slice();
    while (padded.length < maxCols) padded.push('');
    return padded;
  });
}

export function csvMatrixToTableData(matrix: string[][]): {
  rows: string[][];
  colWidths: number[];
  header: boolean;
} {
  const cols = matrix[0]?.length ?? 1;
  const colWidth = Math.max(96, Math.min(180, Math.floor(640 / Math.max(1, cols))));
  return {
    rows: matrix.map((r) => r.map((cell) => escapeHtml(cell.trim()).replace(/\r?\n/g, '<br>'))),
    colWidths: Array.from({ length: cols }, () => colWidth),
    header: matrix.length > 1,
  };
}
