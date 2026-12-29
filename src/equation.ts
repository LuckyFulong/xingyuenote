export type EquationAlignment = 'inline' | 'left' | 'center' | 'right';
type LatexToMathMlFn = (latex: string) => string;

const SAFE_MATHML_TAGS = new Set([
  'math',
  'mrow',
  'mi',
  'mn',
  'mo',
  'msup',
  'msub',
  'msubsup',
  'mfrac',
  'msqrt',
  'mroot',
  'mtable',
  'mtr',
  'mtd',
  'mtext',
  'mspace',
  'mover',
  'munder',
  'munderover',
  'mfenced',
  'menclose',
  'mpadded',
  'mphantom',
  'mstyle',
  'semantics',
  'annotation',
]);

const SAFE_MATHML_ATTRS = new Set([
  'xmlns',
  'display',
  'mathvariant',
  'mathcolor',
  'mathbackground',
  'mathsize',
  'stretchy',
  'fence',
  'separator',
  'lspace',
  'rspace',
  'width',
  'height',
  'depth',
  'linethickness',
  'columnalign',
  'rowalign',
  'columnspacing',
  'rowspacing',
  'columnspan',
  'rowspan',
  'accent',
  'accentunder',
  'notation',
  'encoding',
  'hidden',
]);

let latexConverter: LatexToMathMlFn | null = null;
let converterPromise: Promise<LatexToMathMlFn> | null = null;

/** Register the synchronous LaTeX->MathML converter once mathlive is loaded. */
export function registerMathConverter(fn: LatexToMathMlFn): void {
  latexConverter = fn;
}

export function hasMathConverter(): boolean {
  return latexConverter !== null;
}

/**
 * Resolve `mathlive-fonts` against the document URL so MathLive never rebases a
 * relative `./mathlive-fonts` path under `dist/assets/vendor-mathlive-*.js`.
 */
export function resolveMathliveFontsUrl(baseUrl = './', docBase?: string): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const relativePath = `${normalizedBase}mathlive-fonts`;
  const anchor = docBase
    ?? (typeof document !== 'undefined' && document.baseURI ? document.baseURI : undefined)
    ?? (typeof window !== 'undefined' && window.location?.href ? window.location.href : undefined);
  if (anchor) {
    try {
      return new URL(relativePath, anchor).href;
    } catch {
      /* fall back below */
    }
  }
  return relativePath;
}

export async function ensureMathConverter(): Promise<LatexToMathMlFn> {
  if (latexConverter) return latexConverter;
  if (!converterPromise) {
    converterPromise = import('mathlive').then((mod) => {
      const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? './';
      mod.MathfieldElement.fontsDirectory = resolveMathliveFontsUrl(base);
      mod.MathfieldElement.soundsDirectory = null;
      latexConverter = mod.convertLatexToMathMl;
      return latexConverter;
    });
  }
  return converterPromise;
}

function escapeLatexText(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => (
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  ));
}

function sanitizeMathNode(node: Element): void {
  for (const attr of Array.from(node.attributes)) {
    if (!SAFE_MATHML_ATTRS.has(attr.name.toLowerCase())) {
      node.removeAttribute(attr.name);
    }
  }
  for (const child of Array.from(node.children)) {
    const tag = child.tagName.toLowerCase();
    if (!SAFE_MATHML_TAGS.has(tag)) {
      child.remove();
    } else {
      sanitizeMathNode(child);
    }
  }
}

export function equationAlignment(value: string | undefined | null): EquationAlignment {
  return value === 'left' || value === 'center' || value === 'right' ? value : 'inline';
}

export function setEquationAlignment(equation: HTMLElement, alignment: EquationAlignment): void {
  if (alignment === 'inline') {
    delete equation.dataset.align;
    for (const property of ['display', 'width', 'max-width', 'margin-left', 'margin-right']) {
      equation.style.removeProperty(property);
    }
    return;
  }
  equation.dataset.align = alignment;
  equation.style.display = 'block';
  equation.style.width = 'fit-content';
  equation.style.maxWidth = '100%';
  equation.style.marginLeft = alignment === 'left' ? '0' : 'auto';
  equation.style.marginRight = alignment === 'right' ? '0' : 'auto';
}

export function equationMath(latex: string): string {
  if (latexConverter) {
    return `<math xmlns="http://www.w3.org/1998/Math/MathML">${latexConverter(latex)}</math>`;
  }
  return `<span class="math-latex-fallback">${escapeLatexText(latex)}</span>`;
}

/** Hydrate or safely sanitize an inline equation element without forcing mathlive into initial boot. */
export function renderStaticEquationElement(equation: HTMLElement, latex: string): void {
  if (latexConverter) {
    equation.innerHTML = equationMath(latex);
    const convertedMath = equation.querySelector('math');
    if (convertedMath) {
      sanitizeMathNode(convertedMath);
      equation.replaceChildren(convertedMath);
    }
    return;
  }
  const existingMath = equation.querySelector('math');
  if (existingMath) {
    sanitizeMathNode(existingMath);
    existingMath.removeAttribute('hidden');
    equation.replaceChildren(existingMath);
    return;
  }
  equation.innerHTML = equationMath(latex);
}

/** Remove the live editor from a cloned document before saving or exporting. */
export function makeEquationsStatic(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('.inline-equation').forEach((equation) => {
    if (equation.dataset.editing === 'true') {
      renderStaticEquationElement(equation, equation.dataset.latex ?? '');
    } else {
      equation.querySelectorAll('math-field').forEach((field) => field.remove());
    }
    equation.querySelector('math')?.removeAttribute('hidden');
    delete equation.dataset.editing;
  });
}
