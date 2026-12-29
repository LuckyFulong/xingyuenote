import { acquireAssetUrl, releaseAssetUrl, resolveAssetBlob } from '../../assets';
import { extractExtFromName, inferAudioMime } from '../../attachmentVault';
import * as db from '../../db';
import {
  formatInlineAudioDuration,
  formatInlineFileSize,
  type InlineAttachmentPayload,
} from '../../inlineAttachmentDom';
import { getMynoteNativePlugin, isCapacitorRuntime } from '../../platform';
import { useStore } from '../../store';
import { registerActiveAudioPauser, unregisterAudioPauser } from './audioRecorder';

type StateListener = () => void;

const listeners = new Set<StateListener>();

let activeEl: HTMLElement | null = null;
let activePayload: InlineAttachmentPayload | null = null;
let activeAssetId: string | null = null;
let audioEl: HTMLAudioElement | null = null;
let webAudioCtx: AudioContext | null = null;
let webAudioSource: AudioBufferSourceNode | null = null;
let webAudioStartCtxTime = 0;
let webAudioDuration = 0;
let nativePlaying = false;
let pollTimer: number | null = null;
let playing = false;

function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeInlineAudioState(listener: StateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isInlineAudioPlaying(el: HTMLElement | null): boolean {
  return Boolean(playing && el && activeEl === el);
}

export function getActiveInlineAudioElement(): HTMLElement | null {
  return playing ? activeEl : null;
}

function defaultStaticLabel(payload: InlineAttachmentPayload): string {
  const dur = formatInlineAudioDuration(payload.audio?.durationSec);
  if (dur) return dur;
  const sz = formatInlineFileSize(payload.size);
  return sz || '音频';
}

function updateElementProgressUI(el: HTMLElement | null, payload: InlineAttachmentPayload | null, curSec: number, durSec: number, isPlayingNow: boolean) {
  if (!el || !el.isConnected) return;
  el.classList.toggle('is-playing', isPlayingNow);
  const playIcon = el.querySelector<HTMLElement>('.att-audio-play');
  if (playIcon) {
    playIcon.setAttribute('aria-label', isPlayingNow ? '暂停录音' : '播放录音');
  }
  const timeEl = el.querySelector<HTMLElement>('.att-audio-time');
  if (isPlayingNow) {
    const pct = durSec > 0 ? Math.min(100, Math.max(0, (curSec / durSec) * 100)) : 0;
    el.style.setProperty('--audio-prog', `${pct.toFixed(1)}%`);
    if (timeEl) {
      const curLabel = formatInlineAudioDuration(curSec) || '00:00';
      const durLabel = formatInlineAudioDuration(durSec);
      timeEl.textContent = durLabel ? `${curLabel} / ${durLabel}` : curLabel;
    }
  } else {
    el.style.removeProperty('--audio-prog');
    if (timeEl && payload) {
      timeEl.textContent = defaultStaticLabel(payload);
    }
  }
}

function clearPollTimer() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function stopWebAudio() {
  if (webAudioSource) {
    try {
      webAudioSource.onended = null;
      webAudioSource.stop();
      webAudioSource.disconnect();
    } catch {
      // ignore
    }
    webAudioSource = null;
  }
  if (webAudioCtx) {
    void webAudioCtx.close().catch(() => {});
    webAudioCtx = null;
  }
  webAudioDuration = 0;
}

const pauseCallback = () => {
  stopInlineAudioPlayback();
};

export function stopInlineAudioPlayback(): void {
  clearPollTimer();
  unregisterAudioPauser(pauseCallback);

  if (audioEl) {
    try {
      audioEl.onended = null;
      audioEl.onerror = null;
      audioEl.ontimeupdate = null;
      audioEl.pause();
      audioEl.src = '';
    } catch {
      // ignore
    }
    audioEl = null;
  }

  stopWebAudio();

  if (nativePlaying) {
    nativePlaying = false;
    const nativePlugin = isCapacitorRuntime() ? getMynoteNativePlugin() : null;
    if (nativePlugin?.audioPlayerPause) {
      void nativePlugin.audioPlayerPause().catch(() => {});
    }
  }

  if (activeAssetId) {
    releaseAssetUrl(activeAssetId);
    activeAssetId = null;
  }

  const prevEl = activeEl;
  const prevPayload = activePayload;
  activeEl = null;
  activePayload = null;
  playing = false;

  updateElementProgressUI(prevEl, prevPayload, 0, 0, false);
  emit();
}

async function tryPlayViaWebAudio(el: HTMLElement, payload: InlineAttachmentPayload): Promise<boolean> {
  const asset = await db.getAsset(payload.assetId);
  if (!asset) return false;
  const blob = await resolveAssetBlob(asset);
  if (!blob || blob.size === 0) return false;
  const AudioCtxCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtxCtor) return false;

  const ctx = new AudioCtxCtor();
  const ab = await blob.arrayBuffer();
  const decoded = await ctx.decodeAudioData(ab.slice(0));
  if (activeEl !== el) {
    void ctx.close().catch(() => {});
    return false;
  }
  const source = ctx.createBufferSource();
  source.buffer = decoded;
  source.connect(ctx.destination);
  webAudioCtx = ctx;
  webAudioSource = source;
  webAudioDuration = decoded.duration || payload.audio?.durationSec || 0;
  webAudioStartCtxTime = ctx.currentTime;
  playing = true;
  registerActiveAudioPauser(pauseCallback);
  updateElementProgressUI(el, payload, 0, webAudioDuration, true);
  emit();

  source.onended = () => {
    if (activeEl === el) {
      stopInlineAudioPlayback();
    }
  };
  source.start(0);

  clearPollTimer();
  pollTimer = window.setInterval(() => {
    if (!activeEl || !activeEl.isConnected || !webAudioCtx) {
      stopInlineAudioPlayback();
      return;
    }
    const elapsed = Math.max(0, webAudioCtx.currentTime - webAudioStartCtxTime);
    updateElementProgressUI(activeEl, activePayload, elapsed, webAudioDuration, true);
  }, 200);
  return true;
}

async function tryPlayViaNativeCapacitor(el: HTMLElement, payload: InlineAttachmentPayload): Promise<boolean> {
  const nativePlugin = isCapacitorRuntime() ? getMynoteNativePlugin() : null;
  if (!nativePlugin?.audioPlayerPlay) return false;
  const asset = await db.getAsset(payload.assetId);
  if (!asset) return false;
  const blob = await resolveAssetBlob(asset);
  if (!blob || blob.size === 0) return false;

  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const base64 = btoa(binary);
  const ext = extractExtFromName(payload.name, inferAudioMime(payload.name, payload.mime));
  const res = await nativePlugin.audioPlayerPlay({
    key: payload.assetId,
    sha256: asset.sha256,
    ext,
    base64Data: base64,
    positionMs: 0,
    speed: 1,
  });
  if (!res?.ok) return false;
  if (activeEl !== el) return false;
  nativePlaying = true;
  playing = true;
  registerActiveAudioPauser(pauseCallback);
  const durSec = payload.audio?.durationSec ?? 0;
  updateElementProgressUI(el, payload, 0, durSec, true);
  emit();

  clearPollTimer();
  pollTimer = window.setInterval(async () => {
    if (!activeEl || !activeEl.isConnected || !nativePlugin.audioPlayerStatus) {
      stopInlineAudioPlayback();
      return;
    }
    try {
      const st = await nativePlugin.audioPlayerStatus();
      if (!st.playing) {
        stopInlineAudioPlayback();
        return;
      }
      const cur = (st.positionMs ?? 0) / 1000;
      const dur = (st.durationMs ?? 0) / 1000 || durSec;
      updateElementProgressUI(activeEl, activePayload, cur, dur, true);
    } catch {
      stopInlineAudioPlayback();
    }
  }, 250);
  return true;
}

export async function toggleInlineAudioPlayback(el: HTMLElement, payload: InlineAttachmentPayload): Promise<void> {
  if (playing && activeEl === el) {
    stopInlineAudioPlayback();
    return;
  }

  // Stop any previous inline audio or standalone audio card
  stopInlineAudioPlayback();
  activeEl = el;
  activePayload = payload;

  try {
    if (isCapacitorRuntime() && getMynoteNativePlugin()?.audioPlayerPlay) {
      const ok = await tryPlayViaNativeCapacitor(el, payload);
      if (ok) return;
    }

    const url = await acquireAssetUrl(payload.assetId);
    if (!url || activeEl !== el) {
      if (url) releaseAssetUrl(payload.assetId);
      stopInlineAudioPlayback();
      return;
    }
    activeAssetId = payload.assetId;

    const audio = new Audio(url);
    audio.preload = 'auto';
    audioEl = audio;

    const durHint = payload.audio?.durationSec ?? 0;
    const getDur = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durHint);

    audio.ontimeupdate = () => {
      if (!activeEl || !activeEl.isConnected) {
        stopInlineAudioPlayback();
        return;
      }
      updateElementProgressUI(activeEl, activePayload, audio.currentTime, getDur(), true);
    };
    audio.onended = () => {
      if (activeEl === el) stopInlineAudioPlayback();
    };
    audio.onerror = async () => {
      if (activeEl !== el) return;
      audioEl = null;
      const fallbackOk = await tryPlayViaWebAudio(el, payload).catch(() => false);
      if (!fallbackOk && activeEl === el) {
        stopInlineAudioPlayback();
        useStore.getState().notify('该音频格式暂不支持直接播放，请尝试下载或用系统程序打开');
      }
    };

    registerActiveAudioPauser(pauseCallback);
    playing = true;
    updateElementProgressUI(el, payload, 0, durHint, true);
    emit();

    await audio.play();

    clearPollTimer();
    pollTimer = window.setInterval(() => {
      if (!activeEl || !activeEl.isConnected) {
        stopInlineAudioPlayback();
      }
    }, 500);
  } catch {
    if (activeEl !== el) return;
    audioEl = null;
    const fallbackOk = await tryPlayViaWebAudio(el, payload).catch(() => false);
    if (!fallbackOk && activeEl === el) {
      stopInlineAudioPlayback();
      useStore.getState().notify('无法播放此音频，请检查文件是否完整');
    }
  }
}
