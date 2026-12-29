import React, { Children, isValidElement, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Checkmark16Regular, ChevronDown16Regular } from '@fluentui/react-icons';
import { FluentIcon } from './FluentIcon';
import { Popover } from './Popover';
import './AppSelect.css';

interface SelectEntry {
  kind: 'option' | 'group';
  value: string;
  label: string;
  disabled?: boolean;
}

function extractText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement(node)) return extractText(node.props.children);
  return '';
}

function parseOptions(children: ReactNode): SelectEntry[] {
  const entries: SelectEntry[] = [];
  const visit = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === 'option') {
        const props = child.props as React.OptionHTMLAttributes<HTMLOptionElement>;
        const label = extractText(props.children) || String(props.label ?? props.value ?? '');
        const value = props.value !== undefined ? String(props.value) : label;
        entries.push({ kind: 'option', value, label, disabled: Boolean(props.disabled) });
      } else if (child.type === 'optgroup') {
        const props = child.props as React.OptgroupHTMLAttributes<HTMLOptGroupElement>;
        if (props.label) {
          entries.push({ kind: 'group', value: `__group_${props.label}`, label: props.label });
        }
        visit(props.children);
      } else if (child.type === React.Fragment) {
        visit((child.props as { children?: ReactNode }).children);
      }
    });
  };
  visit(children);
  return entries;
}

export interface AppSelectProps {
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  disabled?: boolean;
  id?: string;
  name?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  preserveFocus?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  children?: ReactNode;
}

export function AppSelect({
  value,
  defaultValue,
  onChange,
  disabled,
  id,
  name,
  className,
  style,
  title,
  preserveFocus = false,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-invalid': ariaInvalid,
  children,
}: AppSelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [uncontrolledValue, setUncontrolledValue] = useState(
    defaultValue !== undefined ? String(defaultValue) : '',
  );

  const entries = useMemo(() => parseOptions(children), [children]);
  const options = useMemo(
    () => entries.filter((entry) => entry.kind === 'option'),
    [entries],
  );

  const currentValue = value !== undefined ? String(value) : uncontrolledValue;
  const selectedOption = options.find((opt) => opt.value === currentValue) ?? options[0];
  const [highlightedIdx, setHighlightedIdx] = useState(-1);

  const isMobileShell =
    typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell'));

  useEffect(() => {
    if (!open) return;
    const idx = options.findIndex((opt) => opt.value === currentValue);
    setHighlightedIdx(idx >= 0 ? idx : 0);
  }, [open, currentValue, options]);

  const commitValue = (nextValue: string) => {
    if (value === undefined) setUncontrolledValue(nextValue);
    if (nextValue !== currentValue && onChange) {
      const syntheticEvent = {
        target: { value: nextValue, name: name ?? '' },
        currentTarget: { value: nextValue, name: name ?? '' },
      } as React.ChangeEvent<HTMLSelectElement>;
      onChange(syntheticEvent);
    }
    setOpen(false);
    if (!preserveFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      if (!preserveFocus) triggerRef.current?.focus({ preventScroll: true });
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      let next = highlightedIdx;
      for (let i = 0; i < options.length; i += 1) {
        next = (next + step + options.length) % options.length;
        if (!options[next].disabled) {
          setHighlightedIdx(next);
          break;
        }
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const target = options[highlightedIdx];
      if (target && !target.disabled) commitValue(target.value);
    }
  };

  const triggerWidth = triggerRef.current?.offsetWidth ?? 180;

  const renderOptionsList = () => {
    let optionCursor = -1;
    return entries.map((entry, idx) => {
      if (entry.kind === 'group') {
        return (
          <div key={`${entry.value}-${idx}`} className="app-select-group-label" role="presentation">
            {entry.label}
          </div>
        );
      }
      optionCursor += 1;
      const myIdx = optionCursor;
      const isSelected = entry.value === currentValue;
      const isHighlighted = myIdx === highlightedIdx;
      return (
        <button
          key={`${entry.value}-${idx}`}
          type="button"
          role="option"
          aria-selected={isSelected}
          disabled={entry.disabled}
          className={`app-select-option${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
          onMouseDown={(event) => {
            if (preserveFocus) event.preventDefault();
          }}
          onMouseEnter={() => setHighlightedIdx(myIdx)}
          onClick={() => {
            if (!entry.disabled) commitValue(entry.value);
          }}
        >
          <span className="app-select-option-text">{entry.label}</span>
          {isSelected && (
            <FluentIcon icon={Checkmark16Regular} size={14} className="app-select-check" />
          )}
        </button>
      );
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-invalid={ariaInvalid}
        disabled={disabled}
        title={title}
        style={style}
        className={`app-select-trigger${className ? ` ${className}` : ''}`}
        onMouseDown={(event) => {
          if (preserveFocus) event.preventDefault();
        }}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleKeyDown}
      >
        <span className="app-select-label">{selectedOption?.label ?? ''}</span>
        <FluentIcon icon={ChevronDown16Regular} size={13} className="app-select-chevron" />
      </button>

      {open && !isMobileShell && (
        <Popover
          anchorRef={triggerRef}
          onClose={() => setOpen(false)}
          width={Math.max(triggerWidth, 160)}
          ariaLabel={ariaLabel ?? '选择项'}
          preserveFocus={preserveFocus}
        >
          <div
            className="app-select-popover"
            role="listbox"
            aria-label={ariaLabel ?? '选择项'}
            onKeyDown={handleKeyDown}
          >
            {renderOptionsList()}
          </div>
        </Popover>
      )}

      {open && isMobileShell && createPortal(
        <div
          className="app-select-mobile-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            className="app-select-mobile-sheet"
            role="listbox"
            aria-label={ariaLabel ?? '选择项'}
          >
            <div className="app-select-mobile-handle" aria-hidden="true" />
            {ariaLabel && <div className="app-select-mobile-title">{ariaLabel}</div>}
            <div className="app-select-mobile-list">{renderOptionsList()}</div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
