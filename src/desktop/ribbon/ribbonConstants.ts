import { Diamond20Regular, ErrorCircle20Regular, Star20Regular } from '@fluentui/react-icons';
import { currentEditorRange, queryCmdState } from '../../editor';
import type { ListKind } from '../../listFormatting';
import { getActiveTagFlagsAtSelection } from '../../semanticTags';

export type Tab = 'home' | 'insert' | 'draw' | 'view' | 'table' | 'equation';

export type RibbonPanel =
  | null
  | 'size'
  | 'color'
  | 'highlight'
  | 'style'
  | 'script'
  | 'align'
  | 'tags'
  | 'linkMenu'
  | 'link'
  | 'font'
  | 'fill'
  | 'border'
  | 'tableStyle'
  | 'tableSize'
  | 'calendar'
  | 'callout'
  | 'templates'
  | 'space'
  | 'shapes'
  | 'paper'
  | 'import'
  | ListKind;

export interface CmdState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  ul: boolean;
  ol: boolean;
  alignLeft: boolean;
  alignCenter: boolean;
  alignRight: boolean;
  sup: boolean;
  sub: boolean;
  inlineCode: boolean;
  inCodeBlock: boolean;
  quote: boolean;
  todo: boolean;
  tagImportant: boolean;
  tagIssue: boolean;
  tagDefinition: boolean;
}

export const INITIAL_STATE: CmdState = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  ul: false,
  ol: false,
  alignLeft: false,
  alignCenter: false,
  alignRight: false,
  sup: false,
  sub: false,
  inlineCode: false,
  inCodeBlock: false,
  quote: false,
  todo: false,
  tagImportant: false,
  tagIssue: false,
  tagDefinition: false,
};

export interface CaretContext {
  inTable: boolean;
  inText: boolean;
}

export const STYLE_OPTIONS: { tag: string; label: string }[] = [
  { tag: 'p', label: '正文' },
  { tag: 'h1', label: '标题 1' },
  { tag: 'h2', label: '标题 2' },
  { tag: 'h3', label: '标题 3' },
  { tag: 'h4', label: '标题 4' },
  { tag: 'h5', label: '标题 5' },
  { tag: 'h6', label: '标题 6' },
  { tag: 'blockquote', label: '引用' },
];

export const SEMANTIC_TAG_ICONS = {
  important: Star20Regular,
  issue: ErrorCircle20Regular,
  definition: Diamond20Regular,
};

export const SEMANTIC_TAG_CLASSES = {
  important: 'toolbar-icon--important',
  issue: 'toolbar-icon--issue',
  definition: 'toolbar-icon--definition',
};

export const COLOR_NAMES: Record<string, string> = {
  '#000000': '黑色', '#3B3B3B': '深灰', '#6E6E6E': '灰色', '#9A9A9A': '中灰',
  '#C8C8C8': '浅灰', '#FFFFFF': '白色', '#C42B1C': '深红', '#E81123': '红色',
  '#EF6950': '珊瑚红', '#FF8C00': '橙色', '#F5C518': '金黄', '#498205': '深绿',
  '#00B294': '青绿', '#00A4EF': '天蓝', '#0078D4': '蓝色', '#0067C0': '深蓝',
  '#3A4EE0': '靛蓝', '#6B69D6': '蓝紫', '#8764B8': '紫色', '#C239B3': '洋红',
  '#E3008C': '品红', '#FFF3B0': '淡黄', '#FFE08A': '暖黄', '#FFD8B1': '杏色',
  '#FFCFE3': '粉色', '#E7D3FF': '淡紫', '#CFE4FF': '淡蓝', '#C9F0E4': '薄荷',
  '#D8F5C8': '淡绿', '#E9E9E9': '浅灰', '#FFC7CE': '浅红', '#BFE0FF': '浅天蓝',
};

export function colorName(color: string): string {
  if (color === 'transparent') return '无高亮';
  return COLOR_NAMES[color.toUpperCase()] ?? color;
}

export function readCmdState(range?: Range | null): CmdState {
  const activeRange = range ?? currentEditorRange();
  const node = activeRange?.startContainer;
  const el = node ? (node instanceof Element ? node : node.parentElement) : null;
  const inPre = Boolean(el?.closest('pre'));
  const tagFlags = getActiveTagFlagsAtSelection(activeRange);
  return {
    bold: queryCmdState('bold'),
    italic: queryCmdState('italic'),
    underline: queryCmdState('underline'),
    strike: queryCmdState('strikeThrough'),
    ul: queryCmdState('insertUnorderedList'),
    ol: queryCmdState('insertOrderedList'),
    alignLeft: queryCmdState('justifyLeft'),
    alignCenter: queryCmdState('justifyCenter'),
    alignRight: queryCmdState('justifyRight'),
    sup: queryCmdState('superscript'),
    sub: queryCmdState('subscript'),
    inlineCode: Boolean(el?.closest('code') && !inPre),
    inCodeBlock: inPre,
    quote: Boolean(el?.closest('blockquote')),
    todo: tagFlags.todo,
    tagImportant: tagFlags.important,
    tagIssue: tagFlags.issue,
    tagDefinition: tagFlags.definition,
  };
}
