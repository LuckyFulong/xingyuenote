import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Checkmark24Regular } from '@fluentui/react-icons';
import { FONT_SIZES, FONT_SIZE_MAX, FONT_SIZE_MIN } from '../../editor';
import { FluentIcon } from './FluentIcon';

interface FontSizeMenuProps {
  currentSize?: string | null;
  mixed?: boolean;
  onSelect: (size: number) => void;
  unit?: 'px' | '';
  className?: string;
}

function parseFontSizeValue(raw?: string | null): number | null {
  if (!raw) return null;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed * 10) / 10;
}

export function normalizeCustomFontSize(raw: string): number | null {
  const cleaned = raw.trim().replace(/px$/i, '').trim();
  if (!cleaned) return null;
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed)) return null;
  const rounded = Math.round(parsed * 10) / 10;
  return Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, rounded));
}

export function FontSizeMenu({
  currentSize,
  mixed = false,
  onSelect,
  unit = 'px',
  className,
}: FontSizeMenuProps) {
  const parsedCurrent = mixed ? null : parseFontSizeValue(currentSize);
  const [inputValue, setInputValue] = useState(() => (parsedCurrent !== null ? String(parsedCurrent) : ''));
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setInputValue(parsedCurrent !== null ? String(parsedCurrent) : '');
  }, [parsedCurrent]);

  useEffect(() => {
    activeOptionRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const options = useMemo(() => {
    const values = new Set<number>(FONT_SIZES);
    if (parsedCurrent !== null) values.add(parsedCurrent);
    return [...values].sort((a, b) => a - b);
  }, [parsedCurrent]);

  const submitCustom = (event: FormEvent) => {
    event.preventDefault();
    const next = normalizeCustomFontSize(inputValue);
    if (next === null) return;
    onSelect(next);
  };

  return (
    <div className={className ? `size-popover ${className}` : 'size-popover'}>
      <form className="size-popover-input-row" onSubmit={submitCustom}>
        <input
          type="text"
          inputMode="decimal"
          className="size-popover-input"
          value={inputValue}
          placeholder="输入字号"
          aria-label="自定义字号"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            const next = event.target.value;
            if (/^\d*\.?\d*$/.test(next)) setInputValue(next);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.stopPropagation();
            }
          }}
        />
        <button
          type="submit"
          className="size-popover-apply"
          title="应用自定义字号"
          aria-label="应用自定义字号"
          disabled={normalizeCustomFontSize(inputValue) === null}
        >
          <FluentIcon icon={Checkmark24Regular} size={14} />
        </button>
      </form>

      <div className="size-popover-list" role="listbox" aria-label="字号列表">
        {options.map((size) => {
          const isSelected = parsedCurrent !== null && Math.abs(parsedCurrent - size) < 0.05;
          return (
            <button
              key={size}
              ref={isSelected ? activeOptionRef : undefined}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`size-popover-option ${isSelected ? 'is-selected' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(size)}
            >
              <span className="size-popover-option-value">
                {size}
                {unit}
              </span>
              {isSelected && <FluentIcon icon={Checkmark24Regular} size={14} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
