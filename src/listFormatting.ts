export const LIST_FORMATS = {
  ul: [
    { value: 'disc', label: '实心圆点' },
    { value: 'circle', label: '空心圆点' },
    { value: 'square', label: '方块' },
  ],
  ol: [
    { value: 'decimal', label: '数字' },
    { value: 'lower-alpha', label: '小写字母' },
    { value: 'upper-alpha', label: '大写字母' },
    { value: 'lower-roman', label: '小写罗马数字' },
    { value: 'upper-roman', label: '大写罗马数字' },
  ],
} as const;

export type ListKind = keyof typeof LIST_FORMATS;

export function listsInSelection(root: HTMLElement, range: Range): Set<HTMLElement> {
  const result = new Set<HTMLElement>();
  const node = range.startContainer;
  const start = node instanceof Element ? node : node.parentElement;
  const startList = start?.closest<HTMLElement>('ul, ol');
  if (range.collapsed || startList?.contains(range.endContainer)) {
    if (startList && root.contains(startList)) result.add(startList);
    return result;
  }
  for (const li of root.querySelectorAll('li')) {
    const list = li.parentElement;
    if (!list?.matches('ul, ol') || !range.intersectsNode(li)) continue;
    if ([...li.childNodes].some((node) => !(node instanceof Element && node.matches('ul, ol')) && range.intersectsNode(node))) {
      result.add(list);
    }
  }
  return result;
}

export function listMarkerStyle(list: HTMLElement): string {
  if (list.style.listStyleType) return list.style.listStyleType;
  if (list.tagName === 'OL') {
    const type = list.getAttribute('type') ?? '';
    return ({ a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' } as Record<string, string>)[type] ?? 'decimal';
  }
  return ['circle', 'square'].includes(list.getAttribute('type') ?? '') ? list.getAttribute('type')! : 'disc';
}
