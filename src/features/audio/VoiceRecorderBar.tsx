import { useEffect, useRef, useState } from 'react';
import {
  BookmarkAdd24Regular,
  Dismiss24Regular,
  MoreVertical24Regular,
  Pause24Filled,
  Play24Filled,
  Stop24Filled,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { locateFlowInsertion, planFlowInsertion } from '../../mobile/mobileFlow';
import { useStore } from '../../store';
import type { AudioMarker } from '../../types';
import { uid } from '../../utils';
import { audioRecorder, formatAudioTime, type RecorderSnapshot } from './audioRecorder';
import './VoiceRecorderBar.css';

export function VoiceRecorderBar({
  variant = 'desktop-inline',
  currentPageId,
  desktopTop,
  desktopBlockY,
  desktopMaxX,
}: {
  variant?: 'mobile-inline' | 'desktop-inline';
  currentPageId?: string | null;
  desktopTop?: number;
  desktopBlockY?: number;
  desktopMaxX?: number;
}) {
  const [snap, setSnap] = useState<RecorderSnapshot>(() => audioRecorder.getSnapshot());
  const [menuOpen, setMenuOpen] = useState(false);
  const [focusRowId, setFocusRowId] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());

  const autoSizeTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  };
  const dockRef = useRef<HTMLDivElement>(null);
  const prevStatusRef = useRef(snap.status);

  useEffect(() => audioRecorder.subscribe(setSnap), []);

  const clampDesktopPos = (pos: { x: number; y: number }) => {
    const maxX = typeof desktopMaxX === 'number' ? Math.max(16, desktopMaxX) : Infinity;
    return {
      x: Math.max(12, Math.min(Math.round(pos.x), maxX)),
      y: Math.max(8, Math.round(pos.y)),
    };
  };

  // Initialize desktop position from clicked canvas coordinates & auto-focus first input
  useEffect(() => {
    if (prevStatusRef.current === 'idle' && snap.status === 'recording') {
      setMenuOpen(false);
      if (variant === 'desktop-inline') {
        const initialPos = snap.insertPos
          ? clampDesktopPos(snap.insertPos)
          : { x: 48, y: typeof desktopBlockY === 'number' ? desktopBlockY : 24 };
        setDragPos(initialPos);
        audioRecorder.setInsertPos(initialPos);
        const firstId = snap.draftRows[0]?.id ?? null;
        if (firstId) setFocusRowId(firstId);
        requestAnimationFrame(() => {
          dockRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }
    } else if (snap.status === 'idle') {
      setDragPos(null);
      setDragging(false);
    }
    prevStatusRef.current = snap.status;
  }, [snap.status, snap.draftRows, snap.insertPos, variant, desktopBlockY, desktopMaxX]);

  useEffect(() => {
    if (!focusRowId) return;
    const el = inputRefs.current.get(focusRowId);
    if (el) {
      el.focus();
      setFocusRowId(null);
    }
  }, [focusRowId, snap.draftRows]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('.xy-rec-menu-anchor')) setMenuOpen(false);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menuOpen]);

  if (snap.status === 'idle') return null;

  const isPaused = snap.status === 'paused';
  const isStopping = snap.status === 'stopping';
  const draftRows = snap.draftRows.length > 0 ? snap.draftRows : [{ id: uid('dm'), timeSec: null, text: '' }];

  const handleTogglePause = async () => {
    try {
      if (isPaused) {
        await audioRecorder.resume();
      } else {
        await audioRecorder.pause();
      }
    } catch (error) {
      useStore.getState().notify(error instanceof Error ? error.message : '切换暂停状态失败');
    }
  };

  const handleMobileAddMarker = () => {
    const marker = audioRecorder.addLiveMarker();
    setMenuOpen(false);
    if (marker) {
      useStore.getState().notify(`已打时间点 ${formatAudioTime(marker.timeSec)}`);
    }
  };

  const handleFinish = async () => {
    const targetPageId = snap.targetPageId ?? currentPageId ?? useStore.getState().currentPageId;
    setMenuOpen(false);
    try {
      let overrideMarkers: AudioMarker[] | undefined;
      if (variant === 'desktop-inline') {
        overrideMarkers = draftRows
          .filter((r) => r.text.trim().length > 0)
          .map((r) => ({
            id: r.id,
            timeSec: r.timeSec === null ? snap.elapsedSec : r.timeSec,
            label: r.text.trim(),
          }));
      }
      const capturedAnchor = snap.insertAnchor;
      const result = await audioRecorder.stop(overrideMarkers);
      if (!result || !targetPageId) return;
      const state = useStore.getState();
      const pageBlocks = state.blocks.filter((b) => b.pageId === targetPageId);
      const resolvedPos = dragPos ?? snap.insertPos;
      let id = '';
      if (variant === 'mobile-inline' && !resolvedPos) {
        const { prior, next, split, position } = locateFlowInsertion(pageBlocks, capturedAnchor ?? undefined);
        const priorHtmlBeforeSplit = split && prior ? prior.html : null;
        state.pushSnapshot('insert');
        if (split && prior) state.updateBlock(prior.id, { html: split.head }, { history: false });
        id = await state.addAttachmentBlock(
          targetPageId,
          position.x,
          position.y,
          result.blob,
          result.name,
          result.mime,
          {
            durationSec: result.durationSec,
            note: '',
            markers: result.markers,
          },
          { precisePosition: true, history: false },
        );
        if (!id && split && prior && priorHtmlBeforeSplit !== null) {
          useStore.getState().updateBlock(prior.id, { html: priorHtmlBeforeSplit }, { history: false });
        }
        if (id && split) {
          const inserted = useStore.getState().blocks.find((item) => item.id === id);
          const tail = planFlowInsertion(inserted, next);
          state.addTextBlock(targetPageId, tail.x, tail.y, split.tail, { focus: false, precisePosition: true, history: false });
        }
      } else {
        const fallbackY = pageBlocks.length > 0
          ? pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 140)), 24) + 18
          : 24;
        const targetX = resolvedPos ? Math.round(resolvedPos.x) : 48;
        const targetY = resolvedPos ? Math.round(resolvedPos.y) : (typeof desktopBlockY === 'number' ? desktopBlockY : fallbackY);
        id = await state.addAttachmentBlock(
          targetPageId,
          targetX,
          targetY,
          result.blob,
          result.name,
          result.mime,
          {
            durationSec: result.durationSec,
            note: '',
            markers: result.markers,
          },
        );
      }
      if (id) {
        const markerHint = result.markers.length > 0 ? `，含 ${result.markers.length} 条标记` : '';
        state.notify(`录音已保存（${formatAudioTime(result.durationSec)}${markerHint}）`);
      }
    } catch (error) {
      useStore.getState().notify(`保存录音失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleCancel = async () => {
    setMenuOpen(false);
    if (audioRecorder.hasUnsavedContent()) {
      const ok = await confirmDialog({
        title: '放弃本次录音？',
        message: `已录制 ${formatAudioTime(snap.elapsedSec)}，放弃后音频与未保存的实时纪要将无法恢复。`,
        confirmLabel: '确认放弃',
        cancelLabel: '继续录音',
        danger: true,
      });
      if (!ok) return;
    }
    await audioRecorder.cancel();
    useStore.getState().notify('已取消录音');
  };

  // When browsing a different page, the top-level GlobalVoiceRecorderPill handles cross-page controls
  if (snap.targetPageId && currentPageId && snap.targetPageId !== currentPageId) {
    return null;
  }

  // Mobile inline card inside page flow
  if (variant === 'mobile-inline') {
    return (
      <div
        className={`xy-rec-inline-card is-mobile ${isPaused ? 'is-paused' : ''}`}
        role="region"
        aria-label="页内录音卡片"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="xy-rec-row">
          <div className="xy-rec-left">
            <span className="xy-rec-timer">{formatAudioTime(snap.elapsedSec)}</span>
            <div className="xy-rec-wave" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
            </div>
            {isPaused && <span className="xy-rec-paused-pill">已暂停</span>}
          </div>

          <div className="xy-rec-btns">
            <button
              type="button"
              className="xy-circle-btn is-marker"
              title="打一个时间标记"
              aria-label="打一个时间标记"
              disabled={isStopping}
              onClick={handleMobileAddMarker}
            >
              <FluentIcon icon={BookmarkAdd24Regular} size={15} />
            </button>
            <button
              type="button"
              className={`xy-circle-btn ${isPaused ? 'is-pause-active' : ''}`}
              title={isPaused ? '继续录音' : '暂停录音'}
              aria-label={isPaused ? '继续录音' : '暂停录音'}
              disabled={isStopping}
              onClick={() => { void handleTogglePause(); }}
            >
              <FluentIcon icon={isPaused ? Play24Filled : Pause24Filled} size={15} />
            </button>
            <button
              type="button"
              className="xy-circle-btn is-stop"
              title="停止并保存"
              aria-label="停止并保存录音"
              disabled={isStopping}
              onClick={() => { void handleFinish(); }}
            >
              <FluentIcon icon={Stop24Filled} size={14} />
            </button>
            <div className="xy-rec-menu-anchor">
              <button
                type="button"
                className="xy-circle-btn"
                title="更多"
                aria-label="录音更多操作"
                aria-expanded={menuOpen}
                disabled={isStopping}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <FluentIcon icon={MoreVertical24Regular} size={16} />
              </button>
              {menuOpen && (
                <div className="xy-rec-popover" role="menu">
                  <button type="button" className="xy-rec-popover-item is-danger" role="menuitem" onClick={() => { void handleCancel(); }}>
                    <FluentIcon icon={Dismiss24Regular} size={18} />
                    <span>放弃本次录音</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {snap.markers.length > 0 && (
          <div className="xy-rec-marker-chips">
            {snap.markers.map((m) => (
              <span key={m.id} className="xy-ts-chip is-removable">
                <span>{formatAudioTime(m.timeSec)} {m.label}</span>
                <button
                  type="button"
                  className="xy-ts-chip-del"
                  aria-label={`移除标记 ${m.label}`}
                  onClick={() => audioRecorder.removeLiveMarker(m.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="xy-mobile-rec-notes">
          {draftRows.map((row, idx) => (
            <div key={row.id} className="xy-mobile-rec-note-row">
              <span
                className={`xy-ts-chip ${row.timeSec === null ? 'is-preview' : ''}`}
                title={row.timeSec === null ? '输入首字后自动锁定此时刻' : '已锁定时间戳'}
              >
                {formatAudioTime(row.timeSec === null ? snap.elapsedSec : row.timeSec)}
              </span>
              <textarea
                ref={(el) => {
                  if (el) {
                    inputRefs.current.set(row.id, el);
                    autoSizeTextarea(el);
                  } else {
                    inputRefs.current.delete(row.id);
                  }
                }}
                rows={1}
                className="xy-mobile-rec-input"
                value={row.text}
                placeholder={
                  idx === draftRows.length - 1
                    ? '记一句要点，自动锁时间戳…'
                    : '编辑此条要点…'
                }
                aria-label={`录音要点第 ${idx + 1} 条`}
                disabled={isStopping}
                enterKeyHint="next"
                onChange={(e) => {
                  autoSizeTextarea(e.currentTarget);
                  const val = e.target.value.replace(/\r?\n/g, '');
                  audioRecorder.setDraftRows((prev) =>
                    prev.map((item) => {
                      if (item.id !== row.id) return item;
                      const stamped = item.timeSec === null && val.trim().length > 0 ? snap.elapsedSec : item.timeSec;
                      return { ...item, text: val, timeSec: stamped };
                    }),
                  );
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    const newId = uid('dm');
                    audioRecorder.setDraftRows((prev) => {
                      const next = prev.map((item) =>
                        item.id === row.id && item.timeSec === null && item.text.trim().length > 0
                          ? { ...item, timeSec: snap.elapsedSec }
                          : item,
                      );
                      next.splice(idx + 1, 0, { id: newId, timeSec: null, text: '' });
                      return next;
                    });
                    setFocusRowId(newId);
                  } else if (e.key === 'Backspace' && row.text === '' && draftRows.length > 1) {
                    e.preventDefault();
                    const prevId = draftRows[Math.max(0, idx - 1)].id;
                    audioRecorder.setDraftRows((prev) => prev.filter((item) => item.id !== row.id));
                    setFocusRowId(prevId);
                  }
                }}
              />
              {(draftRows.length > 1 || row.text.length > 0) && (
                <button
                  type="button"
                  className="xy-mobile-rec-del"
                  aria-label="删除此条要点"
                  onClick={() => {
                    if (draftRows.length === 1) {
                      audioRecorder.setDraftRows([{ id: uid('dm'), timeSec: null, text: '' }]);
                    } else {
                      audioRecorder.setDraftRows((prev) => prev.filter((item) => item.id !== row.id));
                    }
                  }}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const titleBandOffset = typeof desktopTop === 'number' && typeof desktopBlockY === 'number'
    ? desktopTop - desktopBlockY
    : 132;
  const activeDesktopPos = dragPos ?? (snap.insertPos ? clampDesktopPos(snap.insertPos) : null);
  const resolvedX = activeDesktopPos ? activeDesktopPos.x : 48;
  const resolvedTop = activeDesktopPos ? titleBandOffset + activeDesktopPos.y : desktopTop;

  const handleHeaderDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('button, input')) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = activeDesktopPos ? activeDesktopPos.x : 48;
    const origY = activeDesktopPos ? activeDesktopPos.y : (typeof desktopBlockY === 'number' ? desktopBlockY : 24);
    const scale = useStore.getState().zoom || 1;
    let latestPos = { x: origX, y: origY };
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / scale;
      const dy = (ev.clientY - startY) / scale;
      latestPos = {
        x: Math.max(12, Math.round(origX + dx)),
        y: Math.max(8, Math.round(origY + dy)),
      };
      setDragPos(latestPos);
    };
    const onUp = () => {
      setDragging(false);
      audioRecorder.setInsertPos(latestPos);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Desktop inline block (Positioned inside .canvas-surface like a real draggable block)
  return (
    <div
      ref={dockRef}
      className={`xy-desktop-rec-dock ${isPaused ? 'is-paused' : ''} ${dragging ? 'is-dragging' : ''}`}
      style={typeof resolvedTop === 'number' ? { left: resolvedX, top: resolvedTop } : undefined}
      role="region"
      aria-label="桌面端录音与实时纪要"
      contentEditable={false}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        className={`xy-rec-inline-card is-desktop-head ${isPaused ? 'is-paused' : ''}`}
        title="按住顶部可拖动录音卡片位置"
        onPointerDown={handleHeaderDragStart}
      >
        <div className="xy-rec-row">
          <div className="xy-rec-left">
            <span className="xy-rec-timer">{formatAudioTime(snap.elapsedSec)}</span>
            <div className="xy-rec-wave is-wide" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
            </div>
            {isPaused && <span className="xy-rec-paused-pill">已暂停</span>}
          </div>

          <div className="xy-rec-btns">
            <button
              type="button"
              className={`xy-circle-btn ${isPaused ? 'is-pause-active' : ''}`}
              title={isPaused ? '继续录音' : '暂停录音'}
              aria-label={isPaused ? '继续录音' : '暂停录音'}
              disabled={isStopping}
              onClick={() => { void handleTogglePause(); }}
            >
              <FluentIcon icon={isPaused ? Play24Filled : Pause24Filled} size={15} />
            </button>
            <button
              type="button"
              className="xy-circle-btn is-stop"
              title="停止并保存为语音卡片"
              aria-label="停止并保存"
              disabled={isStopping}
              onClick={() => { void handleFinish(); }}
            >
              <FluentIcon icon={Stop24Filled} size={14} />
            </button>
            <button
              type="button"
              className="xy-circle-btn"
              title="取消本次录音"
              aria-label="取消本次录音"
              disabled={isStopping}
              onClick={() => { void handleCancel(); }}
            >
              <FluentIcon icon={Dismiss24Regular} size={15} />
            </button>
          </div>
        </div>
      </div>

      <div className="xy-desktop-rec-notes">
        <div className="xy-desktop-rec-list">
          {draftRows.map((row, idx) => (
            <div key={row.id} className="xy-desktop-rec-row">
              <span
                className={`xy-ts-chip ${row.timeSec === null ? 'is-preview' : ''}`}
                title={row.timeSec === null ? '输入首字后自动锁定此时刻' : '已锁定时间戳'}
              >
                {formatAudioTime(row.timeSec === null ? snap.elapsedSec : row.timeSec)}
              </span>
              <textarea
                ref={(el) => {
                  if (el) {
                    inputRefs.current.set(row.id, el);
                    autoSizeTextarea(el);
                  } else {
                    inputRefs.current.delete(row.id);
                  }
                }}
                rows={1}
                className="xy-desktop-rec-input"
                value={row.text}
                placeholder={
                  idx === draftRows.length - 1
                    ? '输入纪要自动打标；按 Enter 开下一条…'
                    : '编辑此条标记…'
                }
                aria-label={`录音时间戳纪要第 ${idx + 1} 行`}
                disabled={isStopping}
                onChange={(e) => {
                  autoSizeTextarea(e.currentTarget);
                  const val = e.target.value.replace(/\r?\n/g, '');
                  audioRecorder.setDraftRows((prev) =>
                    prev.map((item) => {
                      if (item.id !== row.id) return item;
                      const stamped = item.timeSec === null && val.trim().length > 0 ? snap.elapsedSec : item.timeSec;
                      return { ...item, text: val, timeSec: stamped };
                    }),
                  );
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    const newId = uid('dm');
                    audioRecorder.setDraftRows((prev) => {
                      const next = prev.map((item) =>
                        item.id === row.id && item.timeSec === null && item.text.trim().length > 0
                          ? { ...item, timeSec: snap.elapsedSec }
                          : item,
                      );
                      next.splice(idx + 1, 0, { id: newId, timeSec: null, text: '' });
                      return next;
                    });
                    setFocusRowId(newId);
                  } else if (e.key === 'Backspace' && row.text === '' && draftRows.length > 1) {
                    e.preventDefault();
                    const prevId = draftRows[Math.max(0, idx - 1)].id;
                    audioRecorder.setDraftRows((prev) => prev.filter((item) => item.id !== row.id));
                    setFocusRowId(prevId);
                  }
                }}
              />
              <button
                type="button"
                className="xy-desktop-rec-del"
                title="删除此行"
                aria-label="删除此行"
                onClick={() => {
                  if (draftRows.length === 1) {
                    audioRecorder.setDraftRows([{ id: row.id, timeSec: null, text: '' }]);
                    return;
                  }
                  audioRecorder.setDraftRows((prev) => prev.filter((item) => item.id !== row.id));
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
