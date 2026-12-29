import { getMynoteNativePlugin, isCapacitorRuntime } from '../../platform';
import type { FlowInsertionAnchor } from '../../mobile/mobileFlow';
import type { AudioMarker } from '../../types';
import { uid } from '../../utils';

export interface DraftMarkerRow {
  id: string;
  timeSec: number | null;
  text: string;
}

export interface RecordedAudioResult {
  blob: Blob;
  name: string;
  mime: string;
  durationSec: number;
  markers: AudioMarker[];
}

export interface RecorderSnapshot {
  status: 'idle' | 'recording' | 'paused' | 'stopping';
  targetPageId: string | null;
  insertPos: { x: number; y: number } | null;
  insertAnchor: FlowInsertionAnchor | null;
  startedAt: number;
  elapsedSec: number;
  markers: AudioMarker[];
  draftRows: DraftMarkerRow[];
  backend: 'web' | 'android-native';
}

const AUDIO_EXTS = new Set(['m4a', 'mp3', 'wav', 'ogg', 'webm', 'aac', 'flac', 'opus', 'amr', '3gp']);

export function isAudioAttachment(name: string, mime: string): boolean {
  const lowerMime = (mime || '').toLowerCase();
  if (lowerMime.startsWith('audio/')) return true;
  const ext = (name || '').split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'webm' && lowerMime.startsWith('video/')) return false;
  return AUDIO_EXTS.has(ext);
}

export function formatAudioTime(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 0) return '00:00';
  const secs = Math.floor(totalSec);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function makeRecordingFilename(ext: string): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `语音笔记_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${ext}`;
}

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function pickWebAudioMime(): { mime: string; ext: string } {
  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    const candidates: Array<{ mime: string; ext: string }> = [
      { mime: 'audio/webm;codecs=opus', ext: 'webm' },
      { mime: 'audio/webm', ext: 'webm' },
      { mime: 'audio/ogg;codecs=opus', ext: 'ogg' },
      { mime: 'audio/mp4;codecs=mp4a.40.2', ext: 'm4a' },
      { mime: 'audio/mp4', ext: 'm4a' },
    ];
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mime)) return c;
    }
  }
  return { mime: 'audio/webm', ext: 'webm' };
}

/* Global single-active audio player coordinator:
 * Ensures playing one voice card pauses all other cards, and starting a recording pauses playback.
 */
const activePlayers = new Set<HTMLAudioElement>();
const activePauseCallbacks = new Set<() => void>();

export function registerActiveAudioPlayer(el: HTMLAudioElement): void {
  for (const other of activePlayers) {
    if (other !== el && !other.paused) {
      try {
        other.pause();
      } catch {
        /* ignore */
      }
    }
  }
  for (const pauseFn of activePauseCallbacks) {
    try {
      pauseFn();
    } catch {
      /* ignore */
    }
  }
  activePlayers.add(el);
}

export function unregisterAudioPlayer(el: HTMLAudioElement | null): void {
  if (el) activePlayers.delete(el);
}

export function registerActiveAudioPauser(pauseFn: () => void): void {
  for (const el of activePlayers) {
    if (!el.paused) {
      try {
        el.pause();
      } catch {
        /* ignore */
      }
    }
  }
  for (const other of activePauseCallbacks) {
    if (other !== pauseFn) {
      try {
        other();
      } catch {
        /* ignore */
      }
    }
  }
  activePauseCallbacks.add(pauseFn);
}

export function unregisterAudioPauser(pauseFn: () => void): void {
  activePauseCallbacks.delete(pauseFn);
}

export function pauseAllAudioPlayers(): void {
  for (const el of activePlayers) {
    if (!el.paused) {
      try {
        el.pause();
      } catch {
        /* ignore */
      }
    }
  }
  for (const pauseFn of activePauseCallbacks) {
    try {
      pauseFn();
    } catch {
      /* ignore */
    }
  }
  if (isCapacitorRuntime()) {
    void getMynoteNativePlugin()?.audioPlayerPause?.().catch(() => {});
  }
}

class AudioRecorderController {
  private snapshot: RecorderSnapshot = {
    status: 'idle',
    targetPageId: null,
    insertPos: null,
    insertAnchor: null,
    startedAt: 0,
    elapsedSec: 0,
    markers: [],
    draftRows: [],
    backend: 'web',
  };
  private listeners = new Set<(snap: RecorderSnapshot) => void>();
  private timer: number | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private mediaStream: MediaStream | null = null;
  private chunks: BlobPart[] = [];
  private chosenMime = 'audio/webm';
  private chosenExt = 'webm';
  private accumulatedMs = 0;
  private segmentStartedAt = 0;
  private unloadHandlerBound = false;

  private readonly onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (this.snapshot.status === 'recording' || this.snapshot.status === 'paused') {
      e.preventDefault();
      e.returnValue = '当前正在录制语音笔记，离开将丢失未保存的录音。';
    }
  };

  private setUnloadGuard(active: boolean) {
    if (typeof window === 'undefined') return;
    if (active && !this.unloadHandlerBound) {
      window.addEventListener('beforeunload', this.onBeforeUnload);
      this.unloadHandlerBound = true;
    } else if (!active && this.unloadHandlerBound) {
      window.removeEventListener('beforeunload', this.onBeforeUnload);
      this.unloadHandlerBound = false;
    }
  }

  getSnapshot(): RecorderSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: RecorderSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<RecorderSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener(this.snapshot);
  }

  private getCurrentElapsedMs(): number {
    if (this.snapshot.status === 'idle') return 0;
    if (this.snapshot.status === 'paused' || this.segmentStartedAt <= 0) {
      return this.accumulatedMs;
    }
    return this.accumulatedMs + Math.max(0, Date.now() - this.segmentStartedAt);
  }

  private startTimer() {
    this.stopTimer();
    this.timer = window.setInterval(() => {
      if (this.snapshot.status !== 'recording') return;
      const elapsedSec = Math.max(0, Math.floor(this.getCurrentElapsedMs() / 1000));
      if (elapsedSec !== this.snapshot.elapsedSec) {
        this.emit({ elapsedSec });
      }
    }, 250);
  }

  private stopTimer() {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private cleanupWebStream() {
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) track.stop();
      this.mediaStream = null;
    }
    this.mediaRecorder = null;
    this.chunks = [];
  }

  addLiveMarker(label?: string): AudioMarker | null {
    if (this.snapshot.status !== 'recording' && this.snapshot.status !== 'paused') return null;
    const timeSec = Math.max(0, Math.floor(this.getCurrentElapsedMs() / 1000));
    const trimmed = (label ?? '').trim() || `重点 ${this.snapshot.markers.length + 1}`;
    const marker: AudioMarker = { id: uid('mk'), timeSec, label: trimmed };
    this.emit({ markers: [...this.snapshot.markers, marker] });
    return marker;
  }

  removeLiveMarker(id: string): void {
    if (this.snapshot.status === 'idle') return;
    this.emit({ markers: this.snapshot.markers.filter((m) => m.id !== id) });
  }

  setInsertPos(pos: { x: number; y: number } | null): void {
    if (this.snapshot.status === 'idle') return;
    this.emit({ insertPos: pos ? { x: Math.max(12, Math.round(pos.x)), y: Math.max(8, Math.round(pos.y)) } : null });
  }

  setDraftRows(updater: DraftMarkerRow[] | ((prev: DraftMarkerRow[]) => DraftMarkerRow[])): void {
    if (this.snapshot.status === 'idle') return;
    const next = typeof updater === 'function' ? updater(this.snapshot.draftRows) : updater;
    this.emit({ draftRows: next });
  }

  hasUnsavedContent(): boolean {
    if (this.snapshot.elapsedSec >= 5) return true;
    if (this.snapshot.markers.length > 0) return true;
    return this.snapshot.draftRows.some((r) => r.text.trim().length > 0);
  }

  async start(targetPageId: string, insertPos?: { x: number; y: number } | null, insertAnchor?: FlowInsertionAnchor | null): Promise<void> {
    if (this.snapshot.status !== 'idle') {
      throw new Error('当前已有正在进行的录音');
    }

    // Pause any playing voice cards so audio doesn't bleed into the mic
    pauseAllAudioPlayers();

    const initialDraftRows: DraftMarkerRow[] = [{ id: uid('dm'), timeSec: null, text: '' }];

    // Scheme A: Android Capacitor uses native MediaRecorder + ForegroundService
    if (isCapacitorRuntime()) {
      const plugin = getMynoteNativePlugin();
      if (!plugin?.startAudioRecording) {
        throw new Error('当前 Android 安装包尚未包含原生录音插件，请重新构建 APK');
      }
      const res = await plugin.startAudioRecording();
      if (!res?.ok) {
        throw new Error(res?.error || '无法启动 Android 原生录音，请检查麦克风权限');
      }
      this.accumulatedMs = 0;
      this.segmentStartedAt = Date.now();
      this.setUnloadGuard(true);
      this.emit({
        status: 'recording',
        targetPageId,
        insertPos: insertPos ? { x: Math.max(12, Math.round(insertPos.x)), y: Math.max(8, Math.round(insertPos.y)) } : null,
        insertAnchor: insertAnchor ?? null,
        startedAt: this.segmentStartedAt,
        elapsedSec: 0,
        markers: [],
        draftRows: initialDraftRows,
        backend: 'android-native',
      });
      this.startTimer();
      return;
    }

    // Desktop / Web: MediaRecorder
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前环境不支持麦克风录音');
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : (err instanceof Error ? err.name : '');
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        throw new Error('未检测到可用麦克风设备，请检查麦克风连接');
      }
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw new Error('麦克风权限被系统阻止，请在 Windows「设置 → 隐私和安全性 → 麦克风」中允许桌面应用访问麦克风');
      }
      if (name === 'NotReadableError' || name === 'TrackStartError') {
        throw new Error('麦克风正被其他程序占用，请关闭后重试');
      }
      throw err;
    }
    const picked = pickWebAudioMime();
    this.chosenMime = picked.mime;
    this.chosenExt = picked.ext;
    this.mediaStream = stream;
    this.chunks = [];

    const recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported(picked.mime) ? { mimeType: picked.mime } : undefined);
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    recorder.start(500);
    this.mediaRecorder = recorder;

    this.accumulatedMs = 0;
    this.segmentStartedAt = Date.now();
    this.setUnloadGuard(true);
    this.emit({
      status: 'recording',
      targetPageId,
      insertPos: insertPos ? { x: Math.max(12, Math.round(insertPos.x)), y: Math.max(8, Math.round(insertPos.y)) } : null,
      insertAnchor: insertAnchor ?? null,
      startedAt: this.segmentStartedAt,
      elapsedSec: 0,
      markers: [],
      draftRows: initialDraftRows,
      backend: 'web',
    });
    this.startTimer();
  }

  async pause(): Promise<void> {
    if (this.snapshot.status !== 'recording') return;
    if (this.snapshot.backend === 'android-native') {
      const plugin = getMynoteNativePlugin();
      if (!plugin?.pauseAudioRecording) {
        throw new Error('当前 Android 安装包尚未支持暂停录音，请重新构建 APK');
      }
      const res = await plugin.pauseAudioRecording();
      if (!res?.ok) {
        throw new Error(res?.error || '暂停录音失败');
      }
    } else if (this.mediaRecorder && this.mediaRecorder.state === 'recording' && typeof this.mediaRecorder.pause === 'function') {
      this.mediaRecorder.pause();
    }
    this.accumulatedMs = this.getCurrentElapsedMs();
    this.segmentStartedAt = 0;
    this.stopTimer();
    this.emit({
      status: 'paused',
      elapsedSec: Math.max(0, Math.floor(this.accumulatedMs / 1000)),
    });
  }

  async resume(): Promise<void> {
    if (this.snapshot.status !== 'paused') return;
    pauseAllAudioPlayers();
    if (this.snapshot.backend === 'android-native') {
      const plugin = getMynoteNativePlugin();
      if (!plugin?.resumeAudioRecording) {
        throw new Error('当前 Android 安装包尚未支持继续录音，请重新构建 APK');
      }
      const res = await plugin.resumeAudioRecording();
      if (!res?.ok) {
        throw new Error(res?.error || '继续录音失败');
      }
    } else if (this.mediaRecorder && this.mediaRecorder.state === 'paused' && typeof this.mediaRecorder.resume === 'function') {
      this.mediaRecorder.resume();
    }
    this.segmentStartedAt = Date.now();
    this.emit({ status: 'recording' });
    this.startTimer();
  }

  async stop(overrideMarkers?: AudioMarker[]): Promise<RecordedAudioResult | null> {
    if (this.snapshot.status !== 'recording' && this.snapshot.status !== 'paused') return null;
    const { backend } = this.snapshot;
    const draftMarkers: AudioMarker[] = this.snapshot.draftRows
      .filter((r) => r.text.trim().length > 0)
      .map((r) => ({
        id: r.id,
        timeSec: r.timeSec === null ? this.snapshot.elapsedSec : r.timeSec,
        label: r.text.trim(),
      }));
    const rawMarkers = overrideMarkers ?? [...this.snapshot.markers, ...draftMarkers];
    const markers = rawMarkers
      .filter((m) => m.label.trim().length > 0)
      .sort((a, b) => a.timeSec - b.timeSec);
    const fallbackDuration = Math.max(1, Math.round(this.getCurrentElapsedMs() / 1000));
    this.stopTimer();
    this.emit({ status: 'stopping' });

    try {
      if (backend === 'android-native') {
        const plugin = getMynoteNativePlugin();
        if (!plugin?.stopAudioRecording) throw new Error('原生录音插件不可用');
        const res = await plugin.stopAudioRecording();
        if (!res?.ok || !res.base64) {
          throw new Error(res?.error || '停止原生录音失败');
        }
        const mime = res.mime || 'audio/mp4';
        const blob = base64ToBlob(res.base64, mime);
        return {
          blob,
          name: res.name || makeRecordingFilename('m4a'),
          mime,
          durationSec: res.durationSec && res.durationSec > 0 ? res.durationSec : fallbackDuration,
          markers,
        };
      }

      const recorder = this.mediaRecorder;
      if (!recorder) return null;
      const blob = await new Promise<Blob>((resolve, reject) => {
        recorder.onerror = () => reject(new Error('录音编码失败'));
        recorder.onstop = () => {
          const finalMime = recorder.mimeType || this.chosenMime || 'audio/webm';
          resolve(new Blob(this.chunks, { type: finalMime }));
        };
        if (recorder.state !== 'inactive') {
          recorder.stop();
        } else {
          resolve(new Blob(this.chunks, { type: this.chosenMime || 'audio/webm' }));
        }
      });

      const mime = blob.type || this.chosenMime || 'audio/webm';
      const resolvedExt = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : this.chosenExt;
      return {
        blob,
        name: makeRecordingFilename(resolvedExt),
        mime,
        durationSec: fallbackDuration,
        markers,
      };
    } finally {
      this.cleanupWebStream();
      this.setUnloadGuard(false);
      this.accumulatedMs = 0;
      this.segmentStartedAt = 0;
      this.emit({
        status: 'idle',
        targetPageId: null,
        insertPos: null,
        insertAnchor: null,
        startedAt: 0,
        elapsedSec: 0,
        markers: [],
        draftRows: [],
      });
    }
  }

  async cancel(): Promise<void> {
    if (this.snapshot.status === 'idle') return;
    const { backend } = this.snapshot;
    this.stopTimer();
    try {
      if (backend === 'android-native') {
        const plugin = getMynoteNativePlugin();
        await plugin?.cancelAudioRecording?.().catch(() => {});
      } else if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        this.mediaRecorder.onstop = null;
        this.mediaRecorder.stop();
      }
    } finally {
      this.cleanupWebStream();
      this.setUnloadGuard(false);
      this.accumulatedMs = 0;
      this.segmentStartedAt = 0;
      this.emit({
        status: 'idle',
        targetPageId: null,
        insertPos: null,
        insertAnchor: null,
        startedAt: 0,
        elapsedSec: 0,
        markers: [],
        draftRows: [],
      });
    }
  }

  /** Sync local UI state with Android foreground notification controls (pause/resume/stop). */
  async syncFromAndroidNative(): Promise<'none' | 'synced' | 'stopped_externally'> {
    if (!isCapacitorRuntime() || this.snapshot.backend !== 'android-native') return 'none';
    if (this.snapshot.status !== 'recording' && this.snapshot.status !== 'paused') return 'none';
    const plugin = getMynoteNativePlugin();
    if (!plugin?.getAudioRecordingStatus) return 'none';
    try {
      const st = await plugin.getAudioRecordingStatus();
      if (!st.recording) {
        this.stopTimer();
        this.setUnloadGuard(false);
        this.accumulatedMs = 0;
        this.segmentStartedAt = 0;
        this.emit({
          status: 'idle',
          targetPageId: null,
          insertPos: null,
          startedAt: 0,
          elapsedSec: 0,
          markers: [],
          draftRows: [],
        });
        return 'stopped_externally';
      }
      const nextStatus = st.paused ? 'paused' : 'recording';
      const nextElapsed = Math.max(0, st.elapsedSec || 0);
      if (nextStatus !== this.snapshot.status) {
        this.accumulatedMs = nextElapsed * 1000;
        this.segmentStartedAt = nextStatus === 'recording' ? Date.now() : 0;
        if (nextStatus === 'recording') this.startTimer();
        else this.stopTimer();
        this.emit({ status: nextStatus, elapsedSec: nextElapsed });
        return 'synced';
      }
      if (Math.abs(nextElapsed - this.snapshot.elapsedSec) >= 2) {
        this.accumulatedMs = nextElapsed * 1000;
        if (nextStatus === 'recording') this.segmentStartedAt = Date.now();
        this.emit({ elapsedSec: nextElapsed });
        return 'synced';
      }
      return 'none';
    } catch {
      return 'none';
    }
  }
}

export const audioRecorder = new AudioRecorderController();

export function base64AudioToBlob(base64: string, mime = 'audio/mp4'): Blob {
  return base64ToBlob(base64, mime);
}
