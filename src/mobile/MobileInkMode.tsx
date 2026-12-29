import { memo, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowUndo24Regular,
  Checkmark24Regular,
  Dismiss24Regular,
  Eraser24Filled,
  Eraser24Regular,
  HandRight24Filled,
  HandRight24Regular,
  Keyboard24Regular,
  Pen24Filled,
  Pen24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { INK_COLORS, renderInkStrokeElement } from '../features/blocks/InkBlock';
import type { InkData, InkStroke } from '../types';
import { eraseInkSweep, inkPointAt, prepareMobileInk, type InkPoint, type InkSize } from './mobileInkGeometry';
import './MobileInkMode.css';

interface MobileInkModeProps {
  initialInk?: InkData;
  onCommit: (ink: InkData) => void;
  onCancel: () => void;
  onReturnToText: (ink?: InkData) => void;
}

type MobileInkTool = 'pen' | 'eraser' | 'pan';
type InkPointer = ReactPointerEvent<SVGSVGElement>;
type Gesture = { id: number; pointerType: string } & (
  | { tool: 'pen'; stroke: InkStroke }
  | { tool: 'eraser'; remaining: InkStroke[]; lastPoint: InkPoint }
);

const colorLabels = ['曜石黑', '晴空蓝', '珊瑚红', '翡翠绿', '琥珀金', '鸢尾紫', '霓虹青', '蜜桃粉'];
const emptyStrokes: InkStroke[] = [];

const SavedInkStrokes = memo(function SavedInkStrokes({ strokes }: { strokes: InkStroke[] }) {
  return <>{strokes.map((stroke, index) => renderInkStrokeElement(stroke, index))}</>;
});

/** A mounted instance represents one draft; unmount on cancel/finish, and key by edited block. */
export function MobileInkMode({ initialInk, onCommit, onCancel, onReturnToText }: MobileInkModeProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [size, setSize] = useState<InkSize>(() => ({ width: initialInk?.width ?? 0, height: initialInk?.height ?? 0 }));
  const [tool, setTool] = useState<MobileInkTool>('pen');
  const [color, setColor] = useState(INK_COLORS[0]);
  const [strokes, setStrokes] = useState(() => initialInk?.strokes ?? emptyStrokes);
  const [canUndo, setCanUndo] = useState(false);
  const currentStrokes = useRef(strokes);
  const undoStack = useRef<InkStroke[][]>([]);
  const gestureRef = useRef<Gesture | null>(null);
  const frameRef = useRef<number | null>(null);
  const [liveStroke, setLiveStroke] = useState<InkStroke | null>(null);
  const [erasePreview, setErasePreview] = useState<InkStroke[] | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    if (!dialog || !scroller) return;
    dialog.showModal();
    const measure = () => {
      const { clientWidth, clientHeight } = scroller;
      if (!clientWidth || !clientHeight) return;
      setSize((previous) => {
        // Keep document units stable after rotation and across keyboard viewport changes.
        const width = previous.width || clientWidth;
        const height = Math.max(previous.height, Math.ceil(clientHeight * width / clientWidth));
        return width === previous.width && height === previous.height ? previous : { width, height };
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    measure();
    return () => {
      observer.disconnect();
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      gestureRef.current = null;
      dialog.close();
    };
  }, []);

  const changeStrokes = (next: InkStroke[]) => {
    if (next === currentStrokes.current) return;
    undoStack.current.push(currentStrokes.current);
    if (undoStack.current.length > 100) undoStack.current.shift();
    currentStrokes.current = next;
    setStrokes(next);
    setCanUndo(true);
  };

  const paintPreview = () => {
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      const gesture = gestureRef.current;
      if (gesture?.tool === 'pen') {
        const { stroke } = gesture;
        setLiveStroke({ ...stroke, points: [...stroke.points], pressures: stroke.pressures && [...stroke.pressures] });
      } else if (gesture?.tool === 'eraser') {
        setErasePreview(gesture.remaining);
      }
    });
  };

  const stopGesture = (save: boolean) => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    gestureRef.current = null;
    if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    setLiveStroke(null);
    setErasePreview(null);
    if (!save) return;
    if (gesture.tool === 'pen') changeStrokes([...currentStrokes.current, gesture.stroke]);
    else changeStrokes(gesture.remaining);
  };

  const startStroke = (event: InkPointer) => {
    if (tool === 'pan' || event.button !== 0 || !event.isPrimary) return;
    const active = gestureRef.current;
    // A stylus can take over from accidental palm contact; other pointers never join a stroke.
    if (active && (event.pointerType !== 'pen' || active.pointerType !== 'touch')) return;
    if (active) stopGesture(false);
    const canvas = event.currentTarget;
    const frame = canvas.getBoundingClientRect();
    if (!frame.width || !frame.height) return;
    event.preventDefault();
    const point = inkPointAt(event.clientX, event.clientY, frame, size);
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Native touch pointers already have implicit capture; synthetic events need not have one.
    }
    const pointer = { id: event.pointerId, pointerType: event.pointerType };
    const unitsPerPixel = size.width / frame.width;
    if (tool === 'eraser') {
      const remaining = eraseInkSweep(currentStrokes.current, point, point, 10 * unitsPerPixel);
      gestureRef.current = { ...pointer, tool, remaining, lastPoint: point };
    } else {
      const pressure = event.pointerType === 'pen' ? [event.pressure || 0.5] : undefined;
      gestureRef.current = { ...pointer, tool, stroke: { tool, color, width: 3 * unitsPerPixel, points: [point], pressures: pressure } };
    }
    paintPreview();
  };

  const samplePointer = (event: InkPointer, final = false) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const frame = event.currentTarget.getBoundingClientRect();
    if (!frame.width || !frame.height) return;
    const native = event.nativeEvent;
    const coalesced = !final && native.getCoalescedEvents?.();
    const samples = coalesced && coalesced.length > 0 ? coalesced : [native];
    const unitsPerPixel = size.width / frame.width;
    for (const sample of samples) {
      const point = inkPointAt(sample.clientX, sample.clientY, frame, size);
      if (gesture.tool === 'eraser') {
        gesture.remaining = eraseInkSweep(gesture.remaining, gesture.lastPoint, point, 10 * unitsPerPixel);
        gesture.lastPoint = point;
      } else {
        const { points, pressures } = gesture.stroke;
        const [previousX, previousY] = points[points.length - 1];
        // Ignore subpixel duplicates, but preserve the end of a short flick.
        if (Math.hypot(point[0] - previousX, point[1] - previousY) < (final ? 0.15 : 0.6) * unitsPerPixel) continue;
        points.push(point);
        if (pressures) pressures.push(sample.pressure || pressures[pressures.length - 1]);
      }
    }
    if (!final) paintPreview();
  };

  const finishStroke = (event: InkPointer) => {
    if (gestureRef.current?.id !== event.pointerId) return;
    samplePointer(event, true);
    stopGesture(true);
  };

  const cancelStroke = (event: InkPointer) => {
    if (gestureRef.current?.id === event.pointerId) stopGesture(false);
  };

  const undo = () => {
    stopGesture(false);
    const previous = undoStack.current.pop();
    if (!previous) return;
    currentStrokes.current = previous;
    setStrokes(previous);
    setCanUndo(undoStack.current.length > 0);
  };

  const close = (reason: 'cancel' | 'commit' | 'text') => {
    stopGesture(false);
    if (reason === 'cancel') {
      dialogRef.current?.close();
      onCancel();
      return;
    }
    const ink = prepareMobileInk(size, currentStrokes.current, initialInk);
    if (reason === 'commit' && !ink) return;
    // Remove the modal inertness before the host focuses the editor in this tap.
    dialogRef.current?.close();
    if (reason === 'text') onReturnToText(ink);
    else if (ink) onCommit(ink);
  };

  const pickTool = (next: MobileInkTool) => {
    stopGesture(false);
    setTool(next);
  };

  const visibleStrokes = erasePreview ?? strokes;

  return (
    <dialog
      ref={dialogRef}
      className="mobile-ink-mode"
      data-mobile-ink-layer
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close('cancel');
      }}
    >
      <header className="mobile-ink-header">
        <button type="button" className="mobile-ink-action" data-mobile-ink-cancel onClick={() => close('cancel')}>
          <FluentIcon icon={Dismiss24Regular} size={19} />取消
        </button>
        <h2 id={titleId}>{initialInk ? '编辑手写' : '手写'}</h2>
        <button type="button" className="mobile-ink-action mobile-ink-done" data-mobile-ink-confirm disabled={!strokes.some((stroke) => stroke.points.length > 0)} onClick={() => close('commit')}>
          <FluentIcon icon={Checkmark24Regular} size={19} />完成
        </button>
      </header>

      <div
        ref={scrollerRef}
        className="mobile-ink-scroller"
        role="region"
        aria-label="手写画布"
        tabIndex={tool === 'pan' ? 0 : -1}
      >
        {size.width > 0 && size.height > 0 && (
          <div className="mobile-ink-paper">
            <svg
              className={`mobile-ink-canvas is-${tool}`}
              data-mobile-ink-canvas
              viewBox={`0 0 ${size.width} ${size.height}`}
              preserveAspectRatio="none"
              style={{ aspectRatio: `${size.width} / ${size.height}` }}
              aria-hidden="true"
              onPointerDown={startStroke}
              onPointerMove={(event) => samplePointer(event)}
              onPointerUp={finishStroke}
              onPointerCancel={cancelStroke}
              onLostPointerCapture={cancelStroke}
              onContextMenu={(event) => event.preventDefault()}
            >
              <SavedInkStrokes strokes={visibleStrokes} />
              {liveStroke && renderInkStrokeElement(liveStroke, 'draft')}
            </svg>
            {visibleStrokes.length === 0 && !liveStroke && (
              <div className="mobile-ink-empty">
                <FluentIcon icon={Pen24Regular} size={22} />
                <strong>在这里写字或画图</strong>
                <span>{tool === 'pen' ? '可使用手指或触控笔' : '切回画笔即可书写'}</span>
              </div>
            )}
          </div>
        )}
      </div>

      <footer className="mobile-ink-footer">
        <div className="mobile-ink-palette" role="group" aria-label="选择笔色">
          {INK_COLORS.map((swatch, index) => (
            <button
              key={swatch}
              type="button"
              className="mobile-ink-color"
              aria-label={colorLabels[index]}
              aria-pressed={tool === 'pen' && color === swatch}
              onClick={() => { setColor(swatch); pickTool('pen'); }}
            >
              <span style={{ backgroundColor: swatch }} aria-hidden="true" />
            </button>
          ))}
        </div>
        <div className="mobile-ink-controls" role="group" aria-label="手写工具">
          <button type="button" className="mobile-ink-tool" aria-pressed={tool === 'pen'} onClick={() => pickTool('pen')}>
            <FluentIcon icon={Pen24Regular} filledIcon={Pen24Filled} active={tool === 'pen'} size={20} />画笔
          </button>
          <button type="button" className="mobile-ink-tool" aria-pressed={tool === 'eraser'} onClick={() => pickTool('eraser')}>
            <FluentIcon icon={Eraser24Regular} filledIcon={Eraser24Filled} active={tool === 'eraser'} size={20} />橡皮擦
          </button>
          <button type="button" className="mobile-ink-tool" aria-pressed={tool === 'pan'} aria-label="移动画布" onClick={() => pickTool('pan')}>
            <FluentIcon icon={HandRight24Regular} filledIcon={HandRight24Filled} active={tool === 'pan'} size={20} />移动
          </button>
          <span className="mobile-ink-divider" aria-hidden="true" />
          <button type="button" className="mobile-ink-tool" disabled={!canUndo} onClick={undo}>
            <FluentIcon icon={ArrowUndo24Regular} size={20} />撤销
          </button>
          <button type="button" className="mobile-ink-tool mobile-ink-keyboard" data-mobile-ink-text onClick={() => close('text')}>
            <FluentIcon icon={Keyboard24Regular} size={20} />键盘
          </button>
        </div>
      </footer>
    </dialog>
  );
}
