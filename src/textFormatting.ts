import { FONT_OPTIONS } from './editor';

export interface TextFormatState {
  fontFamily: string;
  fontSize: string;
  color: string;
  isAutoColor?: boolean;
  bold: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  sup?: boolean;
  sub?: boolean;
  mixedFontFamily?: boolean;
  mixedFontSize?: boolean;
  mixedColor?: boolean;
  mixedBold?: boolean;
}

export function displayFontFamily(value: string): string {
  const normalized = value.toLowerCase().replace(/["']/g, '');
  const match = FONT_OPTIONS.find((option) => option.value && normalized.includes(option.value.split(',')[0].toLowerCase().replace(/["']/g, '').trim()));
  return match?.label ?? (value.split(',')[0].replace(/["']/g, '').trim() || '默认字体');
}

export function colorToHex(value: string): string {
  const rgb = value.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) return `#${rgb.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`;
  return /^#[0-9a-f]{6}$/i.test(value) ? value : '#242424';
}

function hasExplicitInlineColor(element: Element): boolean {
  for (let cur: Element | null = element; cur && !cur.matches('.block-editable, .cell-editable'); cur = cur.parentElement) {
    if ((cur instanceof HTMLElement && cur.style.color) || (cur.tagName === 'FONT' && cur.hasAttribute('color'))) {
      return true;
    }
  }
  return false;
}

export function normalizeFontSizeLabel(raw: string | undefined | null): string {
  if (!raw) return '15px';
  const trimmed = raw.trim();
  const num = Number.parseFloat(trimmed);
  if (!Number.isFinite(num) || num <= 0) return trimmed;
  // Round to nearest 0.5px so values like 18.6667px become clean 18.5px / 19px
  const rounded = Math.round(num * 2) / 2;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${formatted}px`;
}

export function readTextFormat(element: Element | null): TextFormatState | null {
  if (!element) return null;
  const style = getComputedStyle(element);
  const textDeco = style.textDecorationLine || style.textDecoration || '';
  return {
    fontFamily: displayFontFamily(style.fontFamily),
    fontSize: normalizeFontSizeLabel(style.fontSize),
    color: colorToHex(style.color),
    isAutoColor: !hasExplicitInlineColor(element),
    bold: Number.parseInt(style.fontWeight, 10) >= 600 || style.fontWeight === 'bold',
    italic: style.fontStyle === 'italic' || Boolean(element.querySelector('i, em')),
    underline: textDeco.includes('underline') || Boolean(element.querySelector('u')),
    strike: textDeco.includes('line-through') || Boolean(element.querySelector('s, strike, del')),
    sup: Boolean(element.closest('sup') || element.querySelector('sup')),
    sub: Boolean(element.closest('sub') || element.querySelector('sub')),
  };
}

export function combineTextFormats(formats: TextFormatState[]): TextFormatState | null {
  if (!formats.length) return null;
  const first = formats[0];
  const different = (key: keyof TextFormatState) => formats.some((format) => format[key] !== first[key]);
  return {
    fontFamily: first.fontFamily,
    fontSize: first.fontSize,
    color: first.color,
    isAutoColor: formats.every((format) => format.isAutoColor),
    bold: first.bold,
    italic: formats.every((format) => format.italic),
    underline: formats.every((format) => format.underline),
    strike: formats.every((format) => format.strike),
    sup: formats.every((format) => format.sup),
    sub: formats.every((format) => format.sub),
    mixedFontFamily: different('fontFamily'),
    mixedFontSize: different('fontSize'),
    mixedColor: different('color') || different('isAutoColor'),
    mixedBold: different('bold'),
  };
}
