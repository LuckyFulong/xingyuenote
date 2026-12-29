import { useEffect } from 'react';
import { convertLatexToMathMl, MathfieldElement } from 'mathlive';
import { equationAlignment, equationMath, registerMathConverter, resolveMathliveFontsUrl, setEquationAlignment } from '../../equation';
import type { EquationAlignment } from '../../equation';
import { useStore } from '../../store';

registerMathConverter(convertLatexToMathMl);
MathfieldElement.fontsDirectory = resolveMathliveFontsUrl(import.meta.env.BASE_URL);
MathfieldElement.soundsDirectory = null;

interface ActiveEquation {
  host: HTMLElement;
  element: HTMLElement;
  field: MathfieldElement;
  size: number;
}

export function EquationEditor({ onReady }: { onReady?: () => void } = {}) {
  useEffect(() => {
    let active: ActiveEquation | null = null;

    const save = (current: ActiveEquation) => {
      if (!current.host.isConnected || !current.element.isConnected) return;
      const latex = current.field.getValue('latex-without-placeholders').trim();
      current.element.dataset.latex = latex;
      current.element.style.fontSize = `${current.size}px`;
      current.host.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const finish = (focusAfter = false) => {
      const current = active;
      if (!current) return;
      active = null;
      const latex = current.field.getValue('latex-without-placeholders').trim();
      if (current.host.isConnected && current.element.isConnected) {
        const caret = document.createRange();
        if (focusAfter) {
          if (latex) caret.setStartAfter(current.element);
          else caret.setStartBefore(current.element);
          caret.collapse(true);
        }
        if (latex) {
          current.element.dataset.latex = latex;
          current.element.style.fontSize = `${current.size}px`;
          current.element.innerHTML = equationMath(latex);
          delete current.element.dataset.editing;
          if (focusAfter && equationAlignment(current.element.dataset.align) !== 'inline') {
            const anchor = document.createTextNode('\u200b');
            current.element.after(anchor);
            caret.setStart(anchor, 1);
            caret.collapse(true);
          }
        } else {
          current.element.remove();
        }
        if (focusAfter) {
          current.host.focus();
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(caret);
        }
        current.host.dispatchEvent(new Event('input', { bubbles: true }));
        if (!latex && !focusAfter) current.host.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      }
      delete current.host.dataset.equationEditing;
      window.dispatchEvent(new CustomEvent('mynote:equation-context', { detail: { active: false, size: current.size } }));
    };

    const open = (event: Event) => {
      const existing = (event as CustomEvent<{ equation?: HTMLElement }>).detail?.equation ?? null;
      if (active?.element === existing && existing) { active.field.focus(); return; }
      const selection = window.getSelection();
      const range = !existing && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      const node = existing ?? range?.startContainer;
      const element = node instanceof Element ? node : node?.parentElement;
      const host = element?.closest<HTMLElement>('.block-editable');
      if (!host || (range && !host.contains(range.endContainer))) {
        useStore.getState().notify('请先在内容框中放置光标');
        return;
      }
      finish();
      const equation = existing ?? document.createElement('span');
      if (!existing && range) {
        equation.className = 'inline-equation';
        equation.contentEditable = 'false';
        equation.dataset.latex = '';
        equation.title = '点击编辑公式';
        range.deleteContents();
        range.insertNode(equation);
      }
      const size = Number.parseFloat(equation.style.fontSize) || Math.round(Number.parseFloat(getComputedStyle(host).fontSize)) || 18;
      const field = new MathfieldElement();
      field.mathVirtualKeyboardPolicy = 'manual';
      field.tabIndex = 0;
      field.setAttribute('aria-label', '公式内容');
      field.value = equation.dataset.latex ?? '';
      field.style.fontSize = `${size}px`;
      equation.dataset.editing = 'true';
      if (Boolean(document.querySelector('.mobile-app-shell'))) {
        const doneBtn = document.createElement('button');
        doneBtn.type = 'button';
        doneBtn.className = 'mobile-equation-done-btn';
        doneBtn.textContent = '完成';
        doneBtn.setAttribute('aria-label', '完成公式编辑');
        doneBtn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        doneBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          finish(true);
        });
        equation.replaceChildren(field, doneBtn);
      } else {
        equation.replaceChildren(field);
      }
      host.dataset.equationEditing = 'true';
      const current = { host, element: equation, field, size };
      active = current;
      field.addEventListener('input', (inputEvent) => { inputEvent.stopPropagation(); if (active === current) save(current); });
      for (const type of ['copy', 'cut', 'paste']) field.addEventListener(type, (clipboardEvent) => clipboardEvent.stopPropagation());
      field.addEventListener('keydown', (keyEvent) => {
        keyEvent.stopPropagation();
        if (keyEvent.key === 'Escape') { keyEvent.preventDefault(); finish(true); }
      });
      window.dispatchEvent(new CustomEvent('mynote:equation-context', { detail: { active: true, size, align: equationAlignment(equation.dataset.align) } }));
      if (!existing) save(current);
      field.focus();
    };

    const command = (event: Event) => {
      if (!active || !active.element.isConnected) return;
      const detail = (event as CustomEvent<{ latex?: string; size?: number; align?: EquationAlignment }>).detail;
      if (detail.size) {
        active.size = detail.size;
        active.field.style.fontSize = `${detail.size}px`;
        save(active);
      }
      if (detail.latex) active.field.insert(detail.latex, { selectionMode: 'placeholder' });
      if (detail.align) {
        setEquationAlignment(active.element, detail.align);
        save(active);
      }
      active.field.focus();
    };

    const outside = (event: PointerEvent) => {
      if (!active) return;
      const target = event.target as Element | null;
      if (target?.closest('.ribbon') || (target && active.element.contains(target))) return;
      finish();
    };
    const focusOutside = (event: FocusEvent) => {
      if (!active) return;
      const target = event.target as Element | null;
      if (target?.closest('.ribbon') || (target && active.element.contains(target))) return;
      finish();
    };

    window.addEventListener('mynote:equation', open);
    window.addEventListener('mynote:equation-command', command);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', focusOutside);
    const readyTimer = window.setTimeout(() => onReady?.(), 0);
    return () => {
      window.clearTimeout(readyTimer);
      finish();
      window.removeEventListener('mynote:equation', open);
      window.removeEventListener('mynote:equation-command', command);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', focusOutside);
    };
  }, []);

  return null;
}
