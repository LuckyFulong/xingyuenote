import {
  TextAlignCenter20Regular,
  TextAlignLeft20Regular,
  TextAlignRight20Regular,
  TextWrap20Regular,
} from '@fluentui/react-icons';
import { AppSelect } from '../../shared/ui/AppSelect';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import type { EquationAlignment } from '../../equation';
import { EQUATION_OPERATORS, EQUATION_STRUCTURES, EQUATION_SYMBOLS } from '../../equationTools';
import { Group, IconButton } from './RibbonPrimitives';

interface RibbonEquationTabProps {
  equationAlign: EquationAlignment;
  setEquationAlign: (align: EquationAlignment) => void;
  equationSize: number;
  setEquationSize: (size: number) => void;
  equationCommand: (detail: { latex?: string; size?: number; align?: EquationAlignment }) => void;
}

export function RibbonEquationTab({
  equationAlign,
  setEquationAlign,
  equationSize,
  setEquationSize,
  equationCommand,
}: RibbonEquationTabProps) {
  return (
    <>
      <Group label="公式位置">
        {([
          { value: 'inline', title: '行内公式', icon: TextWrap20Regular },
          { value: 'left', title: '公式左对齐', icon: TextAlignLeft20Regular },
          { value: 'center', title: '公式居中', icon: TextAlignCenter20Regular },
          { value: 'right', title: '公式右对齐', icon: TextAlignRight20Regular },
        ] as const).map(({ value, title, icon: Icon }) => (
          <IconButton key={value} active={equationAlign === value} title={title} onClick={() => {
            setEquationAlign(value);
            equationCommand({ align: value });
          }}><FluentIcon icon={Icon} size={20} /></IconButton>
        ))}
      </Group>
      <Group label="字号">
        <AppSelect preserveFocus className="equation-size-select" aria-label="公式字号" title="公式字号"
          value={equationSize} onChange={(event) => {
            const size = Number(event.target.value);
            setEquationSize(size);
            equationCommand({ size });
          }}>
          {![12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 56, 64, 72].includes(equationSize) && <option value={equationSize}>{equationSize}</option>}
          {[12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 56, 64, 72].map((size) => <option key={size} value={size}>{size}</option>)}
        </AppSelect>
      </Group>
      <Group label="运算符">
        <div className="equation-ribbon-grid">
          {EQUATION_OPERATORS.map((item) => <button key={item.label} title={item.label} aria-label={item.label}
            onMouseDown={(event) => event.preventDefault()} onClick={() => equationCommand({ latex: item.latex })}>{item.symbol}</button>)}
        </div>
      </Group>
      <Group label="特殊符号">
        <div className="equation-ribbon-grid equation-symbols">
          {EQUATION_SYMBOLS.map((item) => <button key={item.latex} title={item.label} aria-label={`符号 ${item.label}`}
            onMouseDown={(event) => event.preventDefault()} onClick={() => equationCommand({ latex: item.latex })}>{item.symbol}</button>)}
        </div>
      </Group>
      <Group label="结构">
        <div className="equation-ribbon-grid equation-structures">
          {EQUATION_STRUCTURES.map((item) => <button key={item.label} title={item.label} aria-label={item.label}
            onMouseDown={(event) => event.preventDefault()} onClick={() => equationCommand({ latex: item.latex })}>{item.symbol}</button>)}
        </div>
      </Group>
    </>
  );
}
