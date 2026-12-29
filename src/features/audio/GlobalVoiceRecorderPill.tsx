import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUndo24Regular,
  BookmarkAdd24Regular,
  Pause24Filled,
  Play24Filled,
  Stop24Filled,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { getMynoteNativePlugin, isCapacitorRuntime } from '../../platform';
import { useStore } from '../../store';
import {
  audioRecorder,
  base64AudioToBlob,
  formatAudioTime,
  type RecorderSnapshot,
} from './audioRecorder';
import './VoiceRecorderBar.css';

export async function stopAndSaveActiveRecording(fallbackPageId?: string | null): Promise<string | null> {
  const snap = audioRecorder.getSnapshot();
  if (snap.status !== 'recording' && snap.status !== 'paused') return null;
  const targetPageId = snap.targetPageId ?? fallbackPageId ?? useStore.getState().currentPageId;
  const savedInsertPos = snap.insertPos;
  const result = await audioRecorder.stop();
  if (!result || !targetPageId) return null;
  const state = useStore.getState();
  const pageBlocks = state.blocks.filter((b) => b.pageId === targetPageId);
  const fallbackY = pageBlocks.length > 0
    ? pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 140)), 24) + 18
    : 24;
  const targetX = savedInsertPos ? Math.round(savedInsertPos.x) : 48;
  const targetY = savedInsertPos ? Math.round(savedInsertPos.y) : fallbackY;
  const id = await state.addAttachmentBlock(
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
  if (id) {
    const markerHint = result.markers.length > 0 ? `，含 ${result.markers.length} 条标记` : '';
    state.notify(`录音已保存（${formatAudioTime(result.durationSec)}${markerHint}）`);
  }
  return id || null;
}

export async function consumePendingAndroidRecording(
  mode: 'auto-save' | 'prompt-recover',
  preferredPageId?: string | null,
): Promise<boolean> {
  if (!isCapacitorRuntime()) return false;
  const plugin = getMynoteNativePlugin();
  if (!plugin?.consumePendingAudioRecording) return false;
  try {
    const res = await plugin.consumePendingAudioRecording();
    if (!res?.found || !res.base64) return false;
    const state = useStore.getState();
    const targetPageId = preferredPageId || state.currentPageId || state.pages[0]?.id || null;
    if (!targetPageId) return false;
    const durationSec = Math.max(1, res.durationSec || 1);
    if (mode === 'prompt-recover' && res.reason !== 'notification') {
      const ok = await confirmDialog({
        title: '检测到上次未保存的录音',
        message: `上次应用退出前已自动抢救一段 ${formatAudioTime(durationSec)} 的录音（${res.name || '语音笔记.m4a'}），是否恢复到当前页面？`,
        confirmLabel: '恢复到当前页',
        cancelLabel: '丢弃',
      });
      if (!ok) return false;
    }
    const blob = base64AudioToBlob(res.base64, res.mime || 'audio/mp4');
    const pageBlocks = state.blocks.filter((b) => b.pageId === targetPageId);
    const nextY = pageBlocks.length > 0
      ? pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 140)), 24) + 18
      : 24;
    const id = await state.addAttachmentBlock(
      targetPageId,
      48,
      nextY,
      blob,
      res.name || '语音笔记_恢复.m4a',
      res.mime || 'audio/mp4',
      { durationSec, note: '', markers: [] },
    );
    if (id) {
      state.notify(
        res.reason === 'notification'
          ? `已从通知栏保存录音（${formatAudioTime(durationSec)}）`
          : `已恢复上次未保存的录音（${formatAudioTime(durationSec)}）`,
      );
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function GlobalVoiceRecorderPill({
  variant,
  currentPageId,
  forceShow = false,
  onReturnToRecordingPage,
}: {
  variant: 'desktop' | 'mobile';
  currentPageId: string | null;
  forceShow?: boolean;
  onReturnToRecordingPage: (targetPageId: string) => void;
}) {
  const [snap, setSnap] = useState<RecorderSnapshot>(() => audioRecorder.getSnapshot());
  const ready = useStore((s) => s.ready);

  useEffect(() => audioRecorder.subscribe(setSnap), []);

  // On Android startup, check if a previous recording was auto-rescued when the app was swiped away
  useEffect(() => {
    if (!ready || !isCapacitorRuntime()) return;
    void consumePendingAndroidRecording('prompt-recover');
  }, [ready]);

  // Sync with Android foreground notification bar actions (pause / resume / stop & save)
  useEffect(() => {
    if (!isCapacitorRuntime()) return;
    const syncNow = async () => {
      const targetBefore = audioRecorder.getSnapshot().targetPageId;
      const result = await audioRecorder.syncFromAndroidNative();
      if (result === 'stopped_externally') {
        await consumePendingAndroidRecording('auto-save', targetBefore);
      } else if (audioRecorder.getSnapshot().status === 'idle') {
        await consumePendingAndroidRecording('auto-save');
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') void syncNow();
    };
    document.addEventListener('visibilitychange', onVis);
    let timer: number | null = null;
    if (snap.status === 'recording' || snap.status === 'paused') {
      timer = window.setInterval(() => {
        void syncNow();
      }, 2000);
    }
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [snap.status]);

  const shouldShow = Boolean(
    forceShow
    || !currentPageId
    || (snap.targetPageId && snap.targetPageId !== currentPageId),
  );
  if (!shouldShow || snap.status === 'idle') return null;

  const isPaused = snap.status === 'paused';
  const isStopping = snap.status === 'stopping';
  const targetPage = snap.targetPageId
    ? useStore.getState().pages.find((p) => p.id === snap.targetPageId)
    : undefined;

  const handleTogglePause = async () => {
    try {
      if (isPaused) await audioRecorder.resume();
      else await audioRecorder.pause();
    } catch (error) {
      useStore.getState().notify(error instanceof Error ? error.message : '切换暂停状态失败');
    }
  };

  const handleFinish = async () => {
    try {
      await stopAndSaveActiveRecording();
    } catch (error) {
      useStore.getState().notify(`保存录音失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleMobileMarker = () => {
    const marker = audioRecorder.addLiveMarker();
    if (marker) {
      useStore.getState().notify(`已打时间点 ${formatAudioTime(marker.timeSec)}`);
    }
  };

  const pill = (
    <div
      className={`xy-rec-crosspage-pill ${variant === 'mobile' ? 'is-mobile' : ''} ${isPaused ? 'is-paused' : ''}`}
      role="region"
      aria-label="后台录音控制胶囊"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="xy-rec-crosspage-dot" aria-hidden="true" />
      <span className="xy-rec-crosspage-time">{formatAudioTime(snap.elapsedSec)}</span>
      {snap.targetPageId && (
        <button
          type="button"
          className="xy-rec-crosspage-jump"
          title={`返回「${targetPage?.title || '录音页'}」`}
          onClick={() => onReturnToRecordingPage(snap.targetPageId!)}
        >
          <FluentIcon icon={ArrowUndo24Regular} size={13} />
          <span>返回录音页</span>
        </button>
      )}
      {variant === 'mobile' && (
        <button
          type="button"
          className="xy-circle-btn is-sm is-marker"
          title="打一个时间标记"
          aria-label="打一个时间标记"
          disabled={isStopping}
          onClick={handleMobileMarker}
        >
          <FluentIcon icon={BookmarkAdd24Regular} size={13} />
        </button>
      )}
      <button
        type="button"
        className={`xy-circle-btn is-sm ${isPaused ? 'is-pause-active' : ''}`}
        title={isPaused ? '继续录音' : '暂停录音'}
        aria-label={isPaused ? '继续录音' : '暂停录音'}
        disabled={isStopping}
        onClick={() => { void handleTogglePause(); }}
      >
        <FluentIcon icon={isPaused ? Play24Filled : Pause24Filled} size={13} />
      </button>
      <button
        type="button"
        className="xy-circle-btn is-sm is-stop"
        title="停止并保存"
        aria-label="停止并保存录音"
        disabled={isStopping}
        onClick={() => { void handleFinish(); }}
      >
        <FluentIcon icon={Stop24Filled} size={12} />
      </button>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(pill, document.body) : pill;
}
