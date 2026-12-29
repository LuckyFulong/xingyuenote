export interface EquationTool { label: string; symbol: string; latex: string }

export const EQUATION_OPERATORS: EquationTool[] = [
  { label: '加号', symbol: '+', latex: '+' },
  { label: '减号', symbol: '−', latex: '-' },
  { label: '乘号', symbol: '×', latex: '\\times' },
  { label: '除号', symbol: '÷', latex: '\\div' },
  { label: '等于', symbol: '=', latex: '=' },
  { label: '不等于', symbol: '≠', latex: '\\ne' },
  { label: '小于', symbol: '<', latex: '<' },
  { label: '大于', symbol: '>', latex: '>' },
  { label: '小于等于', symbol: '≤', latex: '\\le' },
  { label: '大于等于', symbol: '≥', latex: '\\ge' },
  { label: '约等于', symbol: '≈', latex: '\\approx' },
  { label: '正负号', symbol: '±', latex: '\\pm' },
  { label: '点乘', symbol: '⋅', latex: '\\cdot' },
  { label: '恒等于', symbol: '≡', latex: '\\equiv' },
  { label: '比例', symbol: '∝', latex: '\\propto' },
];

export const EQUATION_STRUCTURES: EquationTool[] = [
  { label: '分数', symbol: 'a⁄b', latex: '\\frac{#@}{#?}' },
  { label: '平方根', symbol: '√x', latex: '\\sqrt{#@}' },
  { label: 'n 次根', symbol: 'ⁿ√x', latex: '\\sqrt[#?]{#@}' },
  { label: '上标', symbol: 'xⁿ', latex: '{#@}^{#?}' },
  { label: '下标', symbol: 'xₙ', latex: '{#@}_{#?}' },
  { label: '上下标', symbol: 'xₙⁿ', latex: '{#@}_{#?}^{#?}' },
  { label: '求和', symbol: '∑', latex: '\\sum_{#?}^{#?}' },
  { label: '连乘', symbol: '∏', latex: '\\prod_{#?}^{#?}' },
  { label: '积分', symbol: '∫', latex: '\\int_{#?}^{#?}' },
  { label: '双重积分', symbol: '∬', latex: '\\iint_{#?}^{#?}' },
  { label: '极限', symbol: 'lim', latex: '\\lim_{#?}' },
  { label: '圆括号', symbol: '( )', latex: '\\left(#@\\right)' },
  { label: '方括号', symbol: '[ ]', latex: '\\left[#@\\right]' },
  { label: '绝对值', symbol: '|x|', latex: '\\left|#@\\right|' },
  { label: '矩阵', symbol: '▦', latex: '\\begin{pmatrix}#?&#?\\\\#?&#?\\end{pmatrix}' },
  { label: '分段函数', symbol: '{⋮', latex: '\\begin{cases}#?&#?\\\\#?&#?\\end{cases}' },
];

export const EQUATION_SYMBOLS: EquationTool[] = [
  ...[['α','alpha'], ['β','beta'], ['γ','gamma'], ['δ','delta'], ['ε','epsilon'], ['θ','theta'], ['λ','lambda'], ['μ','mu'], ['π','pi'], ['ρ','rho'], ['σ','sigma'], ['φ','phi'], ['ω','omega'], ['Δ','Delta'], ['Σ','Sigma'], ['Ω','Omega'], ['∞','infty'], ['∈','in'], ['∉','notin'], ['∂','partial'], ['∇','nabla'], ['→','rightarrow'], ['⇒','Rightarrow']].map(([symbol, command]) => ({ label: symbol, symbol, latex: `\\${command}` })),
];
