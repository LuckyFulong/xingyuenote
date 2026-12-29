import { escapeHtml } from './editor.ts';

const UPPER_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER_ALPHA = 'abcdefghijklmnopqrstuvwxyz';

const MATH_GREEK_BLOCK = [
  'A', 'B', '\\Gamma', '\\Delta', 'E', 'Z', 'H', '\\Theta', 'I', 'K', '\\Lambda', 'M',
  'N', '\\Xi', 'O', '\\Pi', 'P', '\\Theta', '\\Sigma', 'T', '\\Upsilon', '\\Phi', 'X',
  '\\Psi', '\\Omega', '\\nabla', '\\alpha', '\\beta', '\\gamma', '\\delta',
  '\\varepsilon', '\\zeta', '\\eta', '\\theta', '\\iota', '\\kappa', '\\lambda',
  '\\mu', '\\nu', '\\xi', 'o', '\\pi', '\\rho', '\\varsigma', '\\sigma', '\\tau',
  '\\upsilon', '\\varphi', '\\chi', '\\psi', '\\omega', '\\partial', '\\epsilon',
  '\\vartheta', '\\varkappa', '\\phi', '\\varrho', '\\varpi',
];

const CHAR_MAP: Record<string, string> = {
  // Letterlike
  '\u210e': 'h',
  '\u2113': '\\ell',
  '\u210f': '\\hbar',
  '\u211d': '\\mathbb{R}',
  '\u2115': '\\mathbb{N}',
  '\u2124': '\\mathbb{Z}',
  '\u211a': '\\mathbb{Q}',
  '\u2102': '\\mathbb{C}',
  '\u2119': '\\mathbb{P}',
  '\u2130': '\\mathcal{E}',
  '\u2131': '\\mathcal{F}',
  '\u210b': '\\mathcal{H}',
  '\u2110': '\\mathcal{I}',
  '\u2112': '\\mathcal{L}',
  '\u2133': '\\mathcal{M}',
  '\u211b': '\\mathcal{R}',
  '\u212c': '\\mathcal{B}',
  '\u212f': 'e',
  '\u210a': 'g',
  '\u2134': 'o',
  '\u2111': '\\Im',
  '\u211c': '\\Re',
  '\u2135': '\\aleph',
  // Greek
  'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta', 'Λ': '\\Lambda', 'Ξ': '\\Xi',
  'Π': '\\Pi', 'Σ': '\\Sigma', 'Υ': '\\Upsilon', 'Φ': '\\Phi', 'Ψ': '\\Psi', 'Ω': '\\Omega',
  'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\varepsilon',
  'ϵ': '\\epsilon', 'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta', 'ϑ': '\\vartheta',
  'ι': '\\iota', 'κ': '\\kappa', 'ϰ': '\\varkappa', 'λ': '\\lambda', 'μ': '\\mu',
  'ν': '\\nu', 'ξ': '\\xi', 'π': '\\pi', 'ϖ': '\\varpi', 'ρ': '\\rho', 'ϱ': '\\varrho',
  'σ': '\\sigma', 'ς': '\\varsigma', 'τ': '\\tau', 'υ': '\\upsilon', 'φ': '\\varphi',
  'ϕ': '\\phi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
  // Operators & relations
  '−': '-', '–': '-', '×': '\\times', '÷': '\\div', '±': '\\pm', '∓': '\\mp',
  '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx', '≡': '\\equiv',
  '∝': '\\propto', '∼': '\\sim', '≃': '\\simeq', '≅': '\\cong', '∞': '\\infty',
  '→': '\\to', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow',
  '⇐': '\\Leftarrow', '⇔': '\\Leftrightarrow', '↦': '\\mapsto', '↑': '\\uparrow',
  '↓': '\\downarrow', '·': '\\cdot', '⋅': '\\cdot', '∙': '\\cdot', '∘': '\\circ',
  '∗': '*', '∂': '\\partial', '∇': '\\nabla', '∑': '\\sum', '∏': '\\prod',
  '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '√': '\\sqrt',
  '∈': '\\in', '∉': '\\notin', '∋': '\\ni', '⊂': '\\subset', '⊃': '\\supset',
  '⊆': '\\subseteq', '⊇': '\\supseteq', '⊈': '\\nsubseteq', '⊉': '\\nsupseteq',
  '∪': '\\cup', '∩': '\\cap', '⋃': '\\bigcup', '⋂': '\\bigcap', '∖': '\\setminus',
  '∅': '\\emptyset', '∀': '\\forall', '∃': '\\exists', '∄': '\\nexists',
  '¬': '\\neg', '∧': '\\land', '∨': '\\lor', '⊕': '\\oplus', '⊗': '\\otimes',
  '⊥': '\\perp', '∥': '\\parallel', '∠': '\\angle', '°': '^\\circ',
  '′': "'", '″': "''", '‴': "'''", '…': '\\ldots', '⋯': '\\cdots',
  '⋮': '\\vdots', '⋱': '\\ddots', '⟨': '\\langle', '〈': '\\langle',
  '⟩': '\\rangle', '〉': '\\rangle', '⌈': '\\lceil', '⌉': '\\rceil',
  '⌊': '\\lfloor', '⌋': '\\rfloor', '‖': '\\|',
  '{': '\\{', '}': '\\}', '%': '\\%', '#': '\\#', '&': '\\&', '\u00a0': ' ',
};

const SUPER_MAP: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁺': '+', '⁻': '-', '⁼': '=', '⁽': '(', '⁾': ')', 'ⁿ': 'n', 'ⁱ': 'i',
};

const SUB_MAP: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '₊': '+', '₋': '-', '₌': '=', '₍': '(', '₎': ')',
  'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o', 'ₓ': 'x', 'ₕ': 'h',
  'ₖ': 'k', 'ₗ': 'l', 'ₘ': 'm', 'ₙ': 'n', 'ₚ': 'p', 'ₛ': 's', 'ₜ': 't',
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  times: '×', divide: '÷', plusmn: '±', minus: '−', midast: '∗', cdot: '·',
  le: '≤', ge: '≥', ne: '≠', asymp: '≈', approx: '≈', equiv: '≡', prop: '∝',
  infin: '∞', rarr: '→', larr: '←', harr: '↔', rArr: '⇒', lArr: '⇐', hArr: '⇔',
  sum: '∑', prod: '∏', int: '∫', radic: '√', part: '∂', nabla: '∇',
  isin: '∈', notin: '∉', sub: '⊂', sup: '⊃', sube: '⊆', supe: '⊇',
  cup: '∪', cap: '∩', empty: '∅', forall: '∀', exist: '∃', deg: '°',
  prime: '′', Prime: '″', hellip: '…',
  Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Epsilon: 'Ε', Zeta: 'Ζ',
  Eta: 'Η', Theta: 'Θ', Iota: 'Ι', Kappa: 'Κ', Lambda: 'Λ', Mu: 'Μ',
  Nu: 'Ν', Xi: 'Ξ', Omicron: 'Ο', Pi: 'Π', Rho: 'Ρ', Sigma: 'Σ',
  Tau: 'Τ', Upsilon: 'Υ', Phi: 'Φ', Chi: 'Χ', Psi: 'Ψ', Omega: 'Ω',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
  eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ',
  nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', rho: 'ρ', sigmaf: 'ς', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  ApplyFunction: '', InvisibleTimes: '', InvisibleComma: '',
};

const KNOWN_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg',
]);

function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, ent: string) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (ent.startsWith('#')) {
      const cp = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return ent in NAMED_ENTITIES ? NAMED_ENTITIES[ent] : m;
  });
}

function mapMathAlnum(cp: number): string | null {
  const letter = (idx: number, upper: boolean) => (upper ? UPPER_ALPHA : LOWER_ALPHA)[idx % 26];
  if (cp >= 0x1d400 && cp <= 0x1d419) return `\\mathbf{${letter(cp - 0x1d400, true)}}`;
  if (cp >= 0x1d41a && cp <= 0x1d433) return `\\mathbf{${letter(cp - 0x1d41a, false)}}`;
  if (cp >= 0x1d434 && cp <= 0x1d44d) return letter(cp - 0x1d434, true);
  if (cp >= 0x1d44e && cp <= 0x1d467) return letter(cp - 0x1d44e, false);
  if (cp >= 0x1d468 && cp <= 0x1d481) return `\\boldsymbol{${letter(cp - 0x1d468, true)}}`;
  if (cp >= 0x1d482 && cp <= 0x1d49b) return `\\boldsymbol{${letter(cp - 0x1d482, false)}}`;
  if (cp >= 0x1d49c && cp <= 0x1d4b5) return `\\mathcal{${letter(cp - 0x1d49c, true)}}`;
  if (cp >= 0x1d4b6 && cp <= 0x1d4cf) return letter(cp - 0x1d4b6, false);
  if (cp >= 0x1d4d0 && cp <= 0x1d4e9) return `\\mathcal{${letter(cp - 0x1d4d0, true)}}`;
  if (cp >= 0x1d4ea && cp <= 0x1d503) return letter(cp - 0x1d4ea, false);
  if (cp >= 0x1d504 && cp <= 0x1d51d) return `\\mathfrak{${letter(cp - 0x1d504, true)}}`;
  if (cp >= 0x1d51e && cp <= 0x1d537) return `\\mathfrak{${letter(cp - 0x1d51e, false)}}`;
  if (cp >= 0x1d538 && cp <= 0x1d551) return `\\mathbb{${letter(cp - 0x1d538, true)}}`;
  if (cp >= 0x1d552 && cp <= 0x1d56b) return `\\mathbb{${letter(cp - 0x1d552, false)}}`;
  if (cp >= 0x1d56c && cp <= 0x1d585) return `\\mathfrak{${letter(cp - 0x1d56c, true)}}`;
  if (cp >= 0x1d586 && cp <= 0x1d59f) return `\\mathfrak{${letter(cp - 0x1d586, false)}}`;
  if (cp >= 0x1d5a0 && cp <= 0x1d5b9) return letter(cp - 0x1d5a0, true);
  if (cp >= 0x1d5ba && cp <= 0x1d5d3) return letter(cp - 0x1d5ba, false);
  if (cp >= 0x1d5d4 && cp <= 0x1d5ed) return `\\mathbf{${letter(cp - 0x1d5d4, true)}}`;
  if (cp >= 0x1d5ee && cp <= 0x1d607) return `\\mathbf{${letter(cp - 0x1d5ee, false)}}`;
  if (cp >= 0x1d608 && cp <= 0x1d621) return letter(cp - 0x1d608, true);
  if (cp >= 0x1d622 && cp <= 0x1d63b) return letter(cp - 0x1d622, false);
  if (cp >= 0x1d63c && cp <= 0x1d655) return `\\boldsymbol{${letter(cp - 0x1d63c, true)}}`;
  if (cp >= 0x1d656 && cp <= 0x1d66f) return `\\boldsymbol{${letter(cp - 0x1d656, false)}}`;
  if (cp >= 0x1d670 && cp <= 0x1d689) return `\\mathtt{${letter(cp - 0x1d670, true)}}`;
  if (cp >= 0x1d68a && cp <= 0x1d6a3) return `\\mathtt{${letter(cp - 0x1d68a, false)}}`;
  if (cp === 0x1d6a4) return '\\imath';
  if (cp === 0x1d6a5) return '\\jmath';
  if (cp >= 0x1d6a8 && cp <= 0x1d7cb) return MATH_GREEK_BLOCK[(cp - 0x1d6a8) % 58];
  if (cp >= 0x1d7ce && cp <= 0x1d7ff) return String((cp - 0x1d7ce) % 10);
  return null;
}

function appendLatexToken(base: string, tok: string): string {
  if (!tok) return base;
  if (/^[a-zA-Z]/.test(tok) && /\\[a-zA-Z]+$/.test(base)) {
    return `${base} ${tok}`;
  }
  return base + tok;
}

/** Normalize Unicode math italic/bold alphanumerics, Greek symbols, operators, and super/subscripts into LaTeX. */
export function normalizeUnicodeMathToLatex(raw: string): string {
  const chars = Array.from(raw);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (ch in SUPER_MAP) {
      let grp = SUPER_MAP[ch];
      i += 1;
      while (i < chars.length && chars[i] in SUPER_MAP) {
        grp += SUPER_MAP[chars[i]];
        i += 1;
      }
      out += `^{${grp}}`;
      continue;
    }
    if (ch in SUB_MAP) {
      let grp = SUB_MAP[ch];
      i += 1;
      while (i < chars.length && chars[i] in SUB_MAP) {
        grp += SUB_MAP[chars[i]];
        i += 1;
      }
      out += `_{${grp}}`;
      continue;
    }
    const cp = ch.codePointAt(0) ?? 0;
    if ((cp >= 0x2061 && cp <= 0x2064) || cp === 0xfddf || (cp >= 0xfdd0 && cp <= 0xfdef) || cp === 0xfffc || cp === 0xfeff || cp === 0x200b) {
      i += 1;
      continue;
    }
    const alnum = mapMathAlnum(cp);
    if (alnum !== null) {
      out = appendLatexToken(out, alnum);
    } else if (ch in CHAR_MAP) {
      out = appendLatexToken(out, CHAR_MAP[ch]);
    } else {
      out = appendLatexToken(out, ch);
    }
    i += 1;
  }
  return out;
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function stripNs(tag: string): string {
  const idx = tag.indexOf(':');
  return (idx >= 0 ? tag.slice(idx + 1) : tag).toLowerCase();
}

function parseMathMlNodes(xml: string): Array<XmlNode | string> {
  const root: XmlNode = { tag: 'root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z_:][\w:.-]*)\s*>|<([a-zA-Z_:][\w:.-]*)((?:\s+[^>"']*(?:"[^"]*"|'[^']*')?)*?)\s*(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(xml))) {
    if (m.index > last) {
      stack[stack.length - 1].children.push(decodeEntities(xml.slice(last, m.index)));
    }
    last = m.index + m[0].length;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const closeTag = stripNs(m[1]);
      for (let k = stack.length - 1; k >= 1; k -= 1) {
        if (stack[k].tag === closeTag) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const openTag = stripNs(m[2]);
    const node: XmlNode = {
      tag: openTag,
      attrs: parseXmlAttrs(m[3] ?? ''),
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!m[4] && openTag !== 'mspace') {
      stack.push(node);
    }
  }
  if (last < xml.length) {
    stack[stack.length - 1].children.push(decodeEntities(xml.slice(last)));
  }
  return root.children;
}

function nodeText(node: XmlNode | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(nodeText).join('');
}

function wrapVariant(latex: string, variant?: string): string {
  if (!variant || !latex.trim()) return latex;
  const v = variant.toLowerCase();
  if (v === 'bold' || v === 'bold-italic') return `\\mathbf{${latex}}`;
  if (v === 'double-struck') return `\\mathbb{${latex}}`;
  if (v === 'script' || v === 'bold-script') return `\\mathcal{${latex}}`;
  if (v === 'fraktur' || v === 'bold-fraktur') return `\\mathfrak{${latex}}`;
  if (v === 'monospace') return `\\mathtt{${latex}}`;
  if (v === 'normal' && /^[a-zA-Z]{2,}$/.test(latex.trim())) return `\\mathrm{${latex.trim()}}`;
  return latex;
}

function delimLatex(ch: string): string {
  const t = ch.trim();
  if (!t) return '.';
  if (t === '{') return '\\{';
  if (t === '}') return '\\}';
  if (t === '‖') return '\\|';
  if (t === '⟨' || t === '〈') return '\\langle';
  if (t === '⟩' || t === '〉') return '\\rangle';
  if (t === '⌈') return '\\lceil';
  if (t === '⌉') return '\\rceil';
  if (t === '⌊') return '\\lfloor';
  if (t === '⌋') return '\\rfloor';
  return t;
}

function accentFor(raw: string): string | null {
  const s = raw.trim();
  if (s === '^' || s === 'ˆ' || s === '\u0302') return '\\hat';
  if (s === '~' || s === '˜' || s === '\u0303') return '\\tilde';
  if (s === '¯' || s === 'ˉ' || s === '\u0304' || s === '−' || s === '-') return '\\bar';
  if (s === '⃗' || s === '\u20d7' || s === '→') return '\\vec';
  if (s === '˙' || s === '\u0307') return '\\dot';
  if (s === '¨' || s === '\u0308') return '\\ddot';
  if (s === '˘' || s === '\u0306') return '\\breve';
  if (s === 'ˇ' || s === '\u030c') return '\\check';
  return null;
}

function isLimitOp(latex: string): boolean {
  const t = latex.trim();
  return /^\\(sum|prod|coprod|int|iint|iiint|oint|bigcup|bigcap|bigvee|bigwedge|bigoplus|bigotimes|lim|max|min|sup|inf)$/.test(t);
}

function convertMathNode(node: XmlNode | string): string {
  if (typeof node === 'string') {
    const trimmed = node.replace(/\s+/g, ' ');
    return trimmed === ' ' ? '' : normalizeUnicodeMathToLatex(trimmed.trim());
  }
  const elChildren = node.children.filter((c): c is XmlNode => typeof c !== 'string');
  const joinAll = () => {
    let acc = '';
    for (const c of node.children) {
      acc = appendLatexToken(acc, convertMathNode(c));
    }
    return acc;
  };
  const arg = (i: number) => (elChildren[i] ? convertMathNode(elChildren[i]) : '');

  switch (node.tag) {
    case 'math':
    case 'mrow':
    case 'mstyle':
    case 'mpadded':
    case 'mphantom':
      return joinAll();
    case 'semantics': {
      const texAnn = elChildren.find(
        (c) => c.tag === 'annotation' && /x-tex|latex/i.test(c.attrs.encoding ?? ''),
      );
      if (texAnn) {
        const tex = nodeText(texAnn).trim();
        if (tex) return tex;
      }
      return elChildren[0] ? convertMathNode(elChildren[0]) : '';
    }
    case 'annotation':
    case 'annotation-xml':
      return '';
    case 'mi': {
      const text = nodeText(node).trim();
      if (!text) return '';
      if (KNOWN_FUNCTIONS.has(text)) return `\\${text}`;
      return wrapVariant(normalizeUnicodeMathToLatex(text), node.attrs.mathvariant);
    }
    case 'mn':
      return normalizeUnicodeMathToLatex(nodeText(node).trim());
    case 'mo': {
      const text = nodeText(node).trim();
      if (!text) return '';
      return normalizeUnicodeMathToLatex(text);
    }
    case 'mtext': {
      const text = nodeText(node).replace(/\s+/g, ' ').trim();
      if (!text) return '';
      return `\\text{${text.replace(/([{}%#&_])/g, '\\$1')}}`;
    }
    case 'mspace':
      return '\\;';
    case 'mfrac':
      return `\\frac{${arg(0)}}{${arg(1)}}`;
    case 'msqrt':
      return `\\sqrt{${joinAll()}}`;
    case 'mroot':
      return `\\sqrt[${arg(1)}]{${arg(0)}}`;
    case 'msup':
      return `{${arg(0)}}^{${arg(1)}}`;
    case 'msub':
      return `{${arg(0)}}_{${arg(1)}}`;
    case 'msubsup':
      return `{${arg(0)}}_{${arg(1)}}^{${arg(2)}}`;
    case 'munder': {
      const base = arg(0);
      const under = arg(1);
      if (isLimitOp(base)) return `${base}_{${under}}`;
      if (nodeText(elChildren[1] ?? '').trim() === '_' || nodeText(elChildren[1] ?? '').trim() === '―') {
        return `\\underline{${base}}`;
      }
      return `\\underset{${under}}{${base}}`;
    }
    case 'mover': {
      const base = arg(0);
      const overNode = elChildren[1];
      const rawOver = overNode ? nodeText(overNode).trim() : '';
      const acc = accentFor(rawOver);
      if (acc) return acc === '\\bar' && base.length > 1 ? `\\overline{${base}}` : `${acc}{${base}}`;
      if (isLimitOp(base)) return `${base}^{${arg(1)}}`;
      return `\\overset{${arg(1)}}{${base}}`;
    }
    case 'munderover': {
      const base = arg(0);
      const under = arg(1);
      const over = arg(2);
      if (isLimitOp(base)) return `${base}_{${under}}^{${over}}`;
      return `\\overset{${over}}{\\underset{${under}}{${base}}}`;
    }
    case 'mfenced': {
      const open = delimLatex(node.attrs.open ?? '(');
      const close = delimLatex(node.attrs.close ?? ')');
      const sepRaw = (node.attrs.separators ?? ',').trim();
      const body = elChildren.map((c, idx) => {
        const piece = convertMathNode(c);
        if (idx === elChildren.length - 1) return piece;
        const sep = sepRaw[Math.min(idx, Math.max(0, sepRaw.length - 1))] ?? ',';
        return `${piece}${sep}`;
      }).join(' ');
      return `\\left${open} ${body} \\right${close}`;
    }
    case 'mtable': {
      const rows = elChildren
        .filter((c) => c.tag === 'mtr' || c.tag === 'mlabeledtr')
        .map((r) => convertMathNode(r))
        .filter(Boolean);
      return `\\begin{matrix} ${rows.join(' \\\\ ')} \\end{matrix}`;
    }
    case 'mtr':
    case 'mlabeledtr':
      return elChildren.filter((c) => c.tag === 'mtd').map(convertMathNode).join(' & ');
    case 'mtd':
      return joinAll();
    case 'menclose':
      return node.attrs.notation === 'box' ? `\\boxed{${joinAll()}}` : joinAll();
    case 'mmultiscripts': {
      const base = elChildren[0] ? convertMathNode(elChildren[0]) : '';
      const presIdx = elChildren.findIndex((c) => c.tag === 'mprescripts');
      const post = presIdx >= 0 ? elChildren.slice(1, presIdx) : elChildren.slice(1);
      const pre = presIdx >= 0 ? elChildren.slice(presIdx + 1) : [];
      let out = '';
      if (pre.length >= 2) {
        const sub = pre[0].tag === 'none' ? '' : convertMathNode(pre[0]);
        const sup = pre[1].tag === 'none' ? '' : convertMathNode(pre[1]);
        out += `{}_${sub ? `{${sub}}` : '{}'}${sup ? `^{${sup}}` : ''}`;
      }
      out += base;
      if (post.length >= 2) {
        const sub = post[0].tag === 'none' ? '' : convertMathNode(post[0]);
        const sup = post[1].tag === 'none' ? '' : convertMathNode(post[1]);
        if (sub) out += `_{${sub}}`;
        if (sup) out += `^{${sup}}`;
      }
      return out;
    }
    default:
      return joinAll();
  }
}

/** Convert a MathML fragment string (`<math>...</math>`) to LaTeX. */
export function mathMlToLatex(mathMl: string): string {
  const nodes = parseMathMlNodes(mathMl);
  let out = '';
  for (const n of nodes) {
    out = appendLatexToken(out, convertMathNode(n));
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

function hasMathSignal(rawText: string, hasScriptTags: boolean): boolean {
  if (hasScriptTags) return true;
  if (/[\u{1D400}-\u{1D7FF}]/u.test(rawText)) return true;
  if (/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓₕₖₗₘₙₚₛₜ]/.test(rawText)) return true;
  if (/[=+−×÷±∓≤≥≠≈≡∑∏∫∬∭∮√∂∇∞∈∉⊂⊃⊆⊇∪∩∀∃→←↔⇒⇐⇔^_·⋅Α-Ωα-ω]/.test(rawText)) return true;
  return false;
}

/** Convert an inline Cambria Math HTML snippet (preserving `<sup>`/`<sub>` and `vertical-align:super/sub`) to LaTeX. */
export function cambriaMathHtmlToLatex(fragment: string): string {
  const tokenRe = /<(sup|sub)\b[^>]*>([\s\S]*?)<\/\1>|<span\b[^>]*style=(?:"[^"]*vertical-align\s*:\s*(super|sub)[^"]*"|'[^']*vertical-align\s*:\s*(super|sub)[^']*')[^>]*>([\s\S]*?)<\/span>|<[^>]+>|([^<]+)/gi;
  let out = '';
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(fragment))) {
    if (m[1]) {
      const inner = cambriaMathHtmlToLatex(m[2]).trim();
      if (inner) out += m[1].toLowerCase() === 'sup' ? `^{${inner}}` : `_{${inner}}`;
    } else if (m[3] || m[4]) {
      const kind = (m[3] || m[4]).toLowerCase();
      const inner = cambriaMathHtmlToLatex(m[5]).trim();
      if (inner) out += kind === 'super' ? `^{${inner}}` : `_{${inner}}`;
    } else if (m[6]) {
      const decoded = decodeEntities(m[6]);
      out = appendLatexToken(out, normalizeUnicodeMathToLatex(decoded));
    }
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

export function inlineEquationHtml(latex: string): string {
  const escaped = escapeHtml(latex.trim());
  return `<span class="inline-equation" data-latex="${escaped}" contenteditable="false" title="点击编辑公式">${escaped}</span>`;
}

const CAMBRIA_SPAN_SRC = `<span\\b[^>]*style=(?:"[^"]*font-family\\s*:\\s*[^"]*cambria\\s+math[^"]*"|'[^']*font-family\\s*:\\s*[^']*cambria\\s+math[^']*')[^>]*>[\\s\\S]*?<\\/span>`;
const V_ALIGN_SPAN_SRC = `<span\\b[^>]*style=(?:"[^"]*vertical-align\\s*:\\s*(?:super|sub)[^"]*"|'[^']*vertical-align\\s*:\\s*(?:super|sub)[^']*')[^>]*>[\\s\\S]*?<\\/span>`;
const SCRIPT_TAG_SRC = `<(?:sup|sub)\\b[^>]*>(?:(?!<\\/(?:sup|sub)>)[\\s\\S])*?<\\/(?:sup|sub)>`;
const CAMBRIA_SPAN_RE = new RegExp(CAMBRIA_SPAN_SRC, 'i');
const CAMBRIA_RUN_RE = new RegExp(
  `(${CAMBRIA_SPAN_SRC}(?:(?:\\s|&nbsp;|${SCRIPT_TAG_SRC}|${V_ALIGN_SPAN_SRC}|[0-9+\\-−=*/()[\\]{}.,^_])|${CAMBRIA_SPAN_SRC})*)`,
  'gi',
);
const CAMBRIA_PARA_RE = /<p\b([^>]*style=(?:"[^"]*font-family\s*:\s*[^"]*cambria\s+math[^"]*"|'[^']*font-family\s*:\s*[^']*cambria\s+math[^']*')[^>]*)>([\s\S]*?)<\/p>/gi;

const NOT_MATHML_FALLBACK_SRC =
  `(?:\\s*(?:<!--\\[if\\s+!mathML\\]>[\\s\\S]*?<!\\[endif\\]-->|<!--\\[if\\s+!mathML\\]-->[\\s\\S]*?<!--\\[endif\\]-->|<!\\[if\\s+!mathML\\]>[\\s\\S]*?<!\\[endif\\]>|\\{!--\\[if\\s+!mathML\\]\\}[\\s\\S]*?\\{!\\[endif\\]--\\}))?`;

function replaceMathMlInner(full: string, inner: string): string {
  const mathMatch = /<(?:[\w-]+:)?math\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?math>/i.exec(inner);
  if (!mathMatch) return full;
  const latex = mathMlToLatex(mathMatch[0]);
  return latex ? inlineEquationHtml(latex) : '';
}

/**
 * Convert OneNote Graph HTML equations (`<script type="math/mml">`, MathML conditional
 * comments in all OneNote/Office variants, bare `<math>`, and `Cambria Math` spans/paragraphs)
 * into native XingYueNote inline-equation spans.
 */
export function convertOneNoteEquationsInHtml(rawHtml: string): string {
  let html = rawHtml;

  // 0. `<script type="math/mml">...</script>` (OneNote web/Graph variant)
  html = html.replace(
    /<script\b[^>]*\btype\s*=\s*(?:"math\/mml"|'math\/mml'|math\/mml)[^>]*>([\s\S]*?)<\/script>/gi,
    (full, inner: string) => {
      const mathMatch = /<(?:[\w-]+:)?math\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?math>/i.exec(inner);
      const latex = mathMlToLatex(mathMatch ? mathMatch[0] : inner);
      return latex ? inlineEquationHtml(latex) : full;
    },
  );

  // 1a. Office/OneNote conditional MathML comments: `<!--[if mathML]>...<![endif]-->`
  html = html.replace(
    new RegExp(`<!--\\[if\\s+mathML\\]>([\\s\\S]*?)<!\\[endif\\]-->${NOT_MATHML_FALLBACK_SRC}`, 'gi'),
    replaceMathMlInner,
  );

  // 1b. Alternate comment-wrapped form: `<!--[if mathML]-->...<!--[endif]-->`
  html = html.replace(
    new RegExp(`<!--\\[if\\s+mathML\\]-->([\\s\\S]*?)<!--\\[endif\\]-->${NOT_MATHML_FALLBACK_SRC}`, 'gi'),
    replaceMathMlInner,
  );

  // 1c. Downlevel-revealed form: `<![if mathML]>...<![endif]>`
  html = html.replace(
    new RegExp(`<!\\[if\\s+mathML\\]>([\\s\\S]*?)<!\\[endif\\]>${NOT_MATHML_FALLBACK_SRC}`, 'gi'),
    replaceMathMlInner,
  );

  // 2. Alternate brace-encoded conditional comment syntax `{!--[if mathML]}...{![endif]--}`
  html = html.replace(
    new RegExp(`\\{!--\\[if\\s+mathML\\]\\}([\\s\\S]*?)\\{!\\[endif\\]--\\}${NOT_MATHML_FALLBACK_SRC}`, 'gi'),
    replaceMathMlInner,
  );

  // 3. Standalone `<math>` elements (skip anything already inside `<span class="inline-equation">`)
  html = html.replace(
    /<span\b[^>]*class=(?:"[^"]*\binline-equation\b[^"]*"|'[^']*\binline-equation\b[^']*')[^>]*>[\s\S]*?<\/span>|<(?:[\w-]+:)?math\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?math>/gi,
    (match) => {
      if (/^<span\b/i.test(match)) return match;
      const latex = mathMlToLatex(match);
      return latex ? inlineEquationHtml(latex) : '';
    },
  );

  // 4. Whole-paragraph `Cambria Math` blocks (skip plain CJK prose with no math signal)
  const hasCambriaHint = /cambria\s+math/i.test(html);
  if (hasCambriaHint) {
    html = html.replace(CAMBRIA_PARA_RE, (full, attrs: string, inner: string) => {
      if (inner.length > 16_000) return full;
      if (/class=(?:"[^"]*\binline-equation\b[^"]*"|'[^']*\binline-equation\b[^']*')|<img\b|<object\b/i.test(inner)) {
        return full;
      }
      const plain = decodeEntities(inner.replace(/<[^>]+>/g, ''));
      const hasScript = /<(?:sup|sub)\b|vertical-align\s*:\s*(?:super|sub)/i.test(inner);
      if (!hasMathSignal(plain, hasScript)) return full;
      const latex = cambriaMathHtmlToLatex(inner);
      return latex ? `<p${attrs}>${inlineEquationHtml(latex)}</p>` : full;
    });

    // 5. Inline merged `Cambria Math` span runs (bounded length per chunk to prevent catastrophic regex backtracking)
    const runChunk = (segment: string): string => {
      if (segment.length > 32_000 || !CAMBRIA_SPAN_RE.test(segment)) return segment;
      return segment.replace(CAMBRIA_RUN_RE, (run) => {
        if (/<img\b|<object\b/i.test(run)) return run;
        const lastCloseIdx = Math.max(
          run.toLowerCase().lastIndexOf('</span>'),
          run.toLowerCase().lastIndexOf('</sup>'),
          run.toLowerCase().lastIndexOf('</sub>'),
        );
        const closeEnd = lastCloseIdx >= 0 ? run.indexOf('>', lastCloseIdx) + 1 : run.length;
        const core = run.slice(0, closeEnd);
        const tail = run.slice(closeEnd);
        if (!CAMBRIA_SPAN_RE.test(core)) return run;
        const plain = decodeEntities(core.replace(/<[^>]+>/g, ''));
        const hasScript = /<(?:sup|sub)\b|vertical-align\s*:\s*(?:super|sub)/i.test(core);
        if (!hasMathSignal(plain, hasScript)) return run;
        const latex = cambriaMathHtmlToLatex(core);
        return latex ? `${inlineEquationHtml(latex)}${tail}` : run;
      });
    };
    if (html.length <= 32_000) {
      html = runChunk(html);
    } else {
      html = html.replace(/<(?:p|div|li|td|th)\b[^>]*>[\s\S]*?<\/(?:p|div|li|td|th)>/gi, (seg) => runChunk(seg));
    }
  }
  return html;
}
