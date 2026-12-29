import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownload24Regular,
  BookmarkAdd24Regular,
  ChevronDown24Regular,
  ChevronUp24Regular,
  Copy24Regular,
  Edit24Regular,
  MoreVertical24Regular,
  Open24Regular,
  Pause24Filled,
  Play24Filled,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { acquireAssetUrl, releaseAssetUrl, resolveAssetBlob } from '../../assets';
import { extractExtFromName, inferAudioMime } from '../../attachmentVault';
import * as db from '../../db';
import { getMynoteNativePlugin, isCapacitorRuntime } from '../../platform';
import { useStore } from '../../store';
import type { AudioMarker, Block } from '../../types';
import { uid } from '../../utils';
import {
  formatAudioTime,
  registerActiveAudioPauser,
  registerActiveAudioPlayer,
  unregisterAudioPauser,
  unregisterAudioPlayer,
} from '../audio/audioRecorder';
import './AudioAttachmentCard.css';

const SPEED_STEPS = [1, 1.25, 1.5, 2] as const;
const AUDIO_EXT_RE = /(\.(m4a|webm|mp3|wav|ogg|aac|flac|opus|amr|3gp))$/i;

export function AudioAttachmentCard({
  block,
  onDownload,
  onOpenNative,
  showOpenNative,
  readOnly = false,
}: {
  block: Block;
  onDownload: () => void;
  onOpenNative: () => void;
  showOpenNative: boolean;
  readOnly?: boolean;
}) {
  const att = block.attachment;
  const updateBlock = useStore((s) => s.updateBlock);
  const storeReadMode = useStore((s) => s.readMode);
  const readMode = storeReadMode || readOnly;
  const audioRef = useRef<HTMLAudioElement>(null);
  const pendingSeekRef = useRef<{ sec: number; autoPlay: boolean } | null>(null);
  const acquiredAssetIdRef = useRef<string | null>(null);
  const dataUrlFallbackTriedRef = useRef(false);
  const nativePlayingRef = useRef(false);
  const webAudioCtxRef = useRef<AudioContext | null>(null);
  const webAudioBufRef = useRef<AudioBuffer | null>(null);
  const webAudioSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const webAudioPlayingRef = useRef(false);
  const webAudioStartCtxTimeRef = useRef(0);
  const webAudioOffsetRef = useRef(0);
  const webAudioSpeedRef = useRef(1);
  const webAudioTimerRef = useRef<number | null>(null);
  const useWebAudioRef = useRef(false);
  const pauseWebAudioFnRef = useRef<() => void>(() => {});

  const nativePlugin = isCapacitorRuntime() ? getMynoteNativePlugin() : null;
  const useNativePlayer = Boolean(nativePlugin?.audioPlayerPlay);
  const isMobileUi =
    isCapacitorRuntime() ||
    (typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell')));

  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(att?.audio?.durationSec ?? 0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notesExpanded, setNotesExpanded] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState(att?.audio?.note ?? '');

  useEffect(() => {
    setNoteDraft(att?.audio?.note ?? '');
  }, [att?.audio?.note]);

  useEffect(() => {
    if (att?.audio?.durationSec && duration === 0) {
      setDuration(att.audio.durationSec);
    }
  }, [att?.audio?.durationSec, duration]);

  // Eagerly preload blob URL on web/desktop (Android uses native MediaPlayer directly)
  useEffect(() => {
    const assetId = att?.assetId;
    if (!assetId || useNativePlayer) return;
    let cancelled = false;
    dataUrlFallbackTriedRef.current = false;
    useWebAudioRef.current = false;
    webAudioBufRef.current = null;
    webAudioOffsetRef.current = 0;
    void acquireAssetUrl(assetId).then((url) => {
      if (cancelled) {
        if (url) releaseAssetUrl(assetId);
        return;
      }
      if (url) {
        if (acquiredAssetIdRef.current && acquiredAssetIdRef.current !== assetId) {
          releaseAssetUrl(acquiredAssetIdRef.current);
        }
        acquiredAssetIdRef.current = assetId;
        setSrc(url);
      }
    });
    return () => {
      cancelled = true;
      unregisterAudioPlayer(audioRef.current);
      if (webAudioTimerRef.current !== null) {
        window.clearInterval(webAudioTimerRef.current);
        webAudioTimerRef.current = null;
      }
      if (webAudioSourceRef.current) {
        try {
          webAudioSourceRef.current.onended = null;
          webAudioSourceRef.current.stop();
          webAudioSourceRef.current.disconnect();
        } catch {
          /* ignore */
        }
        webAudioSourceRef.current = null;
      }
      webAudioPlayingRef.current = false;
      unregisterAudioPauser(pauseWebAudioFnRef.current);
      if (webAudioCtxRef.current) {
        void webAudioCtxRef.current.close().catch(() => {});
        webAudioCtxRef.current = null;
      }
      if (acquiredAssetIdRef.current) {
        releaseAssetUrl(acquiredAssetIdRef.current);
        acquiredAssetIdRef.current = null;
      }
    };
  }, [att?.assetId, useNativePlayer]);

  // Poll native Android MediaPlayer status while playing
  useEffect(() => {
    if (!useNativePlayer || !playing || !att?.assetId) return;
    nativePlayingRef.current = true;
    const timer = window.setInterval(() => {
      void nativePlugin?.audioPlayerStatus?.().then((st) => {
        if (!st?.ok) return;
        if (st.key && st.key !== att.assetId) {
          nativePlayingRef.current = false;
          setPlaying(false);
          return;
        }
        if (typeof st.durationMs === 'number' && st.durationMs > 0) {
          setDuration(st.durationMs / 1000);
        }
        if (typeof st.positionMs === 'number') {
          setCurrentTime(st.positionMs / 1000);
        }
        if (st.completed || !st.playing) {
          nativePlayingRef.current = false;
          setPlaying(false);
          if (st.completed && typeof st.durationMs === 'number' && st.durationMs > 0) {
            setCurrentTime(st.durationMs / 1000);
          }
        }
      }).catch(() => {});
    }, 250);
    return () => window.clearInterval(timer);
  }, [useNativePlayer, playing, att?.assetId, nativePlugin]);

  // Pause native player if this card unmounts while playing
  useEffect(() => {
    return () => {
      if (nativePlayingRef.current && useNativePlayer) {
        nativePlayingRef.current = false;
        void nativePlugin?.audioPlayerPause?.().catch(() => {});
      }
    };
  }, [useNativePlayer, nativePlugin]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(`.xy-audio-menu-${block.id}`)) setMenuOpen(false);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menuOpen, block.id]);

  if (!att) return null;

  const speed = SPEED_STEPS[speedIdx];
  const markers = att.audio?.markers ?? [];
  const extMatch = att.name.match(AUDIO_EXT_RE);
  const fileExt = extMatch ? extMatch[1] : '';
  const displayTitle = fileExt ? att.name.slice(0, -fileExt.length) : att.name;
  const hasNotesBody = markers.length > 0 || !readMode || Boolean(noteDraft);
  const clampedCurrent = duration > 0 ? Math.min(currentTime, duration) : currentTime;
  const pct = duration > 0 ? Math.min(100, Math.max(0, (clampedCurrent / duration) * 100)) : 0;

  let activeMarkerId: string | null = null;
  for (const m of markers) {
    if (m.timeSec <= clampedCurrent + 0.3) activeMarkerId = m.id;
  }

  const loadDataUrlFallback = async (): Promise<string | null> => {
    if (dataUrlFallbackTriedRef.current) return null;
    dataUrlFallbackTriedRef.current = true;
    try {
      const asset = await db.getAsset(att.assetId);
      const blob = await resolveAssetBlob(asset);
      if (!blob || blob.size === 0) return null;
      const resolvedMime = inferAudioMime(att.name, att.mime || blob.type);
      const typedBlob = blob.type === resolvedMime ? blob : new Blob([blob], { type: resolvedMime });
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error ?? new Error('读取音频失败'));
        reader.readAsDataURL(typedBlob);
      });
      if (!dataUrl) return null;
      setSrc(dataUrl);
      return dataUrl;
    } catch {
      return null;
    }
  };

  const ensureLoaded = async (): Promise<string | null> => {
    if (src) return src;
    setLoading(true);
    try {
      const url = await acquireAssetUrl(att.assetId);
      if (!url) {
        useStore.getState().notify('音频数据缺失或尚未从云端下载');
        return null;
      }
      acquiredAssetIdRef.current = att.assetId;
      setSrc(url);
      return url;
    } finally {
      setLoading(false);
    }
  };

  const stopWebAudioNode = () => {
    if (webAudioTimerRef.current !== null) {
      window.clearInterval(webAudioTimerRef.current);
      webAudioTimerRef.current = null;
    }
    const node = webAudioSourceRef.current;
    if (node) {
      try {
        node.onended = null;
        node.stop();
        node.disconnect();
      } catch {
        /* ignore */
      }
      webAudioSourceRef.current = null;
    }
    webAudioPlayingRef.current = false;
  };

  const pauseWebAudio = () => {
    if (!webAudioPlayingRef.current) {
      stopWebAudioNode();
      return;
    }
    const ctx = webAudioCtxRef.current;
    const buf = webAudioBufRef.current;
    const elapsed = ctx
      ? webAudioOffsetRef.current + (ctx.currentTime - webAudioStartCtxTimeRef.current) * webAudioSpeedRef.current
      : webAudioOffsetRef.current;
    const clamped = buf ? Math.max(0, Math.min(buf.duration, elapsed)) : Math.max(0, elapsed);
    webAudioOffsetRef.current = clamped;
    stopWebAudioNode();
    setCurrentTime(clamped);
    setPlaying(false);
  };
  pauseWebAudioFnRef.current = pauseWebAudio;

  const ensureWebAudioBuffer = async (): Promise<{ ctx: AudioContext; buf: AudioBuffer }> => {
    let ctx = webAudioCtxRef.current;
    if (!ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) throw new Error('当前环境不支持 AudioContext 解码');
      ctx = new AudioCtx();
      webAudioCtxRef.current = ctx;
    }
    if (webAudioBufRef.current) {
      return { ctx, buf: webAudioBufRef.current };
    }
    const asset = await db.getAsset(att.assetId);
    const blob = await resolveAssetBlob(asset);
    if (!blob || blob.size === 0) {
      throw new Error('音频文件数据为空或缺失');
    }
    const raw = await blob.arrayBuffer();
    const buf = await ctx.decodeAudioData(raw.slice(0));
    webAudioBufRef.current = buf;
    if (Number.isFinite(buf.duration) && buf.duration > 0) {
      setDuration(buf.duration);
      if (!att.audio?.durationSec) {
        commitAudioPatch({ durationSec: Math.round(buf.duration) });
      }
    }
    return { ctx, buf };
  };

  const playWithWebAudio = async (startOffsetSec?: number): Promise<boolean> => {
    setLoading(true);
    try {
      const { ctx, buf } = await ensureWebAudioBuffer();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      registerActiveAudioPauser(pauseWebAudioFnRef.current);
      stopWebAudioNode();
      let offset = typeof startOffsetSec === 'number' ? startOffsetSec : webAudioOffsetRef.current;
      if (!Number.isFinite(offset) || offset < 0 || offset >= buf.duration - 0.15) {
        offset = 0;
      }
      const source = ctx.createBufferSource();
      source.buffer = buf;
      source.playbackRate.value = speed;
      source.connect(ctx.destination);
      webAudioSourceRef.current = source;
      webAudioStartCtxTimeRef.current = ctx.currentTime;
      webAudioOffsetRef.current = offset;
      webAudioSpeedRef.current = speed;
      webAudioPlayingRef.current = true;
      useWebAudioRef.current = true;
      setCurrentTime(offset);
      setPlaying(true);

      source.onended = () => {
        if (webAudioSourceRef.current !== source) return;
        if (webAudioTimerRef.current !== null) {
          window.clearInterval(webAudioTimerRef.current);
          webAudioTimerRef.current = null;
        }
        webAudioSourceRef.current = null;
        webAudioPlayingRef.current = false;
        webAudioOffsetRef.current = 0;
        setCurrentTime(buf.duration);
        setPlaying(false);
      };

      source.start(0, offset);
      webAudioTimerRef.current = window.setInterval(() => {
        if (!webAudioPlayingRef.current || !webAudioCtxRef.current || !webAudioBufRef.current) return;
        const pos = webAudioOffsetRef.current + (webAudioCtxRef.current.currentTime - webAudioStartCtxTimeRef.current) * webAudioSpeedRef.current;
        setCurrentTime(Math.min(webAudioBufRef.current.duration, Math.max(0, pos)));
      }, 100);
      return true;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      useStore.getState().notify(`音频播放失败（${detail}），请尝试下载或用系统播放器打开`);
      setPlaying(false);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const applyPlay = (audio: HTMLAudioElement) => {
    if (useWebAudioRef.current) {
      void playWithWebAudio(currentTime);
      return;
    }
    registerActiveAudioPlayer(audio);
    audio.playbackRate = speed;
    void audio.play().then(() => setPlaying(true)).catch(async (err) => {
      if (err && typeof err === 'object' && 'name' in err && (err as Error).name === 'AbortError') return;
      // Seamless fallback to Web Audio API (bypasses blob:/data: URL & HTMLMediaElement limits)
      const ok = await playWithWebAudio(currentTime);
      if (ok) return;
    });
  };

  const startNativePlay = async (positionMs?: number) => {
    if (!nativePlugin?.audioPlayerPlay) return;
    setLoading(true);
    try {
      const asset = await db.getAsset(att.assetId);
      const ext = asset?.ext || extractExtFromName(att.name, att.mime);
      let base64Data: string | undefined;
      if (!asset?.sha256) {
        const blob = await resolveAssetBlob(asset);
        if (blob && blob.size > 0) {
          base64Data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const raw = typeof reader.result === 'string' ? reader.result : '';
              const idx = raw.indexOf(',');
              resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
            };
            reader.onerror = () => reject(reader.error ?? new Error('读取音频失败'));
            reader.readAsDataURL(blob);
          });
        }
      }
      const res = await nativePlugin.audioPlayerPlay({
        key: att.assetId,
        sha256: asset?.sha256,
        ext,
        base64Data,
        positionMs: typeof positionMs === 'number' ? Math.max(0, Math.round(positionMs)) : -1,
        speed,
      });
      if (!res?.ok) {
        useStore.getState().notify(res?.error || '音频播放失败，请尝试下载或用系统播放器打开');
        setPlaying(false);
        return;
      }
      if (typeof res.durationMs === 'number' && res.durationMs > 0) {
        const d = res.durationMs / 1000;
        setDuration(d);
        if (!att.audio?.durationSec) commitAudioPatch({ durationSec: Math.round(d) });
      }
      if (typeof res.positionMs === 'number') {
        setCurrentTime(res.positionMs / 1000);
      }
      nativePlayingRef.current = true;
      setPlaying(true);
    } catch (err) {
      useStore.getState().notify(`音频播放失败：${err instanceof Error ? err.message : String(err)}`);
      setPlaying(false);
    } finally {
      setLoading(false);
    }
  };

  const togglePlay = () => {
    if (useNativePlayer) {
      if (playing) {
        nativePlayingRef.current = false;
        setPlaying(false);
        void nativePlugin?.audioPlayerPause?.().catch(() => {});
        return;
      }
      const posMs = currentTime > 0 && duration > 0 && currentTime < duration - 0.5
        ? Math.round(currentTime * 1000)
        : -1;
      void startNativePlay(posMs);
      return;
    }
    if (useWebAudioRef.current) {
      if (playing) {
        pauseWebAudio();
      } else {
        void playWithWebAudio();
      }
      return;
    }
    const el = audioRef.current;
    if (playing && el) {
      el.pause();
      setPlaying(false);
      return;
    }
    // Synchronous play path when audio element is already preloaded
    if (src && el) {
      applyPlay(el);
      return;
    }
    void ensureLoaded().then((url) => {
      if (!url) {
        void playWithWebAudio();
        return;
      }
      requestAnimationFrame(() => {
        const audio = audioRef.current;
        if (!audio) {
          void playWithWebAudio();
          return;
        }
        applyPlay(audio);
      });
    });
  };

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_STEPS.length;
    const nextSpeed = SPEED_STEPS[nextIdx];
    setSpeedIdx(nextIdx);
    if (useNativePlayer) {
      void nativePlugin?.audioPlayerSetSpeed?.({ speed: nextSpeed }).catch(() => {});
      return;
    }
    if (useWebAudioRef.current && webAudioPlayingRef.current && webAudioSourceRef.current && webAudioCtxRef.current) {
      const ctx = webAudioCtxRef.current;
      webAudioOffsetRef.current += (ctx.currentTime - webAudioStartCtxTimeRef.current) * webAudioSpeedRef.current;
      webAudioStartCtxTimeRef.current = ctx.currentTime;
      webAudioSpeedRef.current = nextSpeed;
      webAudioSourceRef.current.playbackRate.value = nextSpeed;
      return;
    }
    if (audioRef.current) audioRef.current.playbackRate = nextSpeed;
  };

  const seekTo = (sec: number, autoPlay = false) => {
    const clamped = Math.max(0, duration > 0 ? Math.min(duration, sec) : sec);
    setCurrentTime(clamped);
    if (useNativePlayer) {
      const ms = Math.round(clamped * 1000);
      if (autoPlay) {
        void startNativePlay(ms);
      } else if (playing) {
        void nativePlugin?.audioPlayerSeek?.({ positionMs: ms }).catch(() => {});
      }
      return;
    }
    if (useWebAudioRef.current) {
      webAudioOffsetRef.current = clamped;
      if (autoPlay || webAudioPlayingRef.current) {
        void playWithWebAudio(clamped);
      }
      return;
    }
    const readyAudio = audioRef.current;
    if (src && readyAudio && readyAudio.readyState >= 1) {
      readyAudio.currentTime = clamped;
      if (autoPlay) applyPlay(readyAudio);
      return;
    }
    void ensureLoaded().then((url) => {
      if (!url) return;
      requestAnimationFrame(() => {
        const audio = audioRef.current;
        if (!audio) {
          pendingSeekRef.current = { sec: clamped, autoPlay };
          return;
        }
        if (audio.readyState < 1) {
          // Metadata not loaded yet: defer seek until onLoadedMetadata fires
          pendingSeekRef.current = { sec: clamped, autoPlay };
          audio.load();
          return;
        }
        audio.currentTime = clamped;
        if (autoPlay) applyPlay(audio);
      });
    });
  };

  const commitAudioPatch = (patch: Partial<NonNullable<typeof att.audio>>) => {
    updateBlock(block.id, {
      attachment: {
        ...att,
        audio: {
          ...(att.audio ?? {}),
          ...patch,
        },
      },
    });
  };

  const startRename = () => {
    setMenuOpen(false);
    setNameDraft(displayTitle);
    setRenaming(true);
  };

  const commitRename = () => {
    setRenaming(false);
    const trimmed = nameDraft.trim().replace(AUDIO_EXT_RE, '');
    if (!trimmed || trimmed === displayTitle) return;
    updateBlock(block.id, {
      attachment: {
        ...att,
        name: `${trimmed}${fileExt}`,
      },
    });
  };

  const saveNote = () => {
    const trimmed = noteDraft.trim();
    if (trimmed === (att.audio?.note ?? '')) return;
    commitAudioPatch({ note: trimmed });
  };

  const addMarkerAtCurrentTime = () => {
    const sec = Math.max(0, Math.round(audioRef.current?.currentTime ?? currentTime));
    const nextMarker: AudioMarker = { id: uid('mk'), timeSec: sec, label: `要点 ${markers.length + 1}` };
    const nextMarkers = [...markers, nextMarker].sort((a, b) => a.timeSec - b.timeSec);
    commitAudioPatch({ markers: nextMarkers });
    setNotesExpanded(true);
    setMenuOpen(false);
  };

  const updateMarkerLabel = (id: string, label: string) => {
    commitAudioPatch({
      markers: markers.map((m) => (m.id === id ? { ...m, label } : m)),
    });
  };

  const removeMarker = (id: string) => {
    commitAudioPatch({ markers: markers.filter((m) => m.id !== id) });
  };

  const copyAllNotes = async () => {
    setMenuOpen(false);
    const lines: string[] = [];
    for (const m of markers) {
      lines.push(`[${formatAudioTime(m.timeSec)}] ${m.label}`);
    }
    if (noteDraft.trim()) lines.push(noteDraft.trim());
    if (lines.length === 0) {
      useStore.getState().notify('暂无可复制的录音纪要');
      return;
    }
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      useStore.getState().notify(`已复制 ${lines.length} 条录音纪要`);
    } catch {
      useStore.getState().notify('复制失败，请手动选中复制');
    }
  };

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const target = e.currentTarget;
    const updateFromClientX = (clientX: number) => {
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      void seekTo(ratio * (duration || 0));
    };
    updateFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const isChip = att.variant === 'chip' || Boolean(att.audio?.compact);
  const toggleChipVariant = () => {
    setMenuOpen(false);
    const nextVariant = isChip ? 'card' : 'chip';
    const nextWidth = nextVariant === 'chip'
      ? Math.min(block.width, 250)
      : Math.max(block.width, 360);
    const nextAudio = att.audio ? { ...att.audio } : undefined;
    if (nextAudio) delete nextAudio.compact;
    updateBlock(block.id, {
      width: nextWidth,
      attachment: {
        ...att,
        variant: nextVariant,
        sizePreset: 'sm',
        ...(nextAudio ? { audio: nextAudio } : {}),
      },
    });
  };

  const copyAudioForInline = () => {
    setMenuOpen(false);
    const state = useStore.getState();
    state.selectBlock(block.id, false);
    state.copySelection();
    state.notify('已复制录音：点击文本框或表格单元格后按 Ctrl+V 即可嵌入胶囊');
  };

  const chipBadge = markers.length > 0 ? `${markers.length}标` : noteDraft.trim() ? '注' : '';

  return (
    <div
      className={`xy-audio-shell ${isChip ? 'is-chip' : ''}`}
      style={isChip ? ({ '--audio-prog': `${pct.toFixed(1)}%` } as React.CSSProperties) : undefined}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement | null)?.closest('button, input, textarea, .xy-audio-scrubber, .xy-audio-popover')) {
          e.stopPropagation();
        }
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {!useNativePlayer && src && (
        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          playsInline
          onLoadedMetadata={(e) => {
            const audio = e.currentTarget;
            const d = audio.duration;
            if (Number.isFinite(d) && d > 0) {
              setDuration(d);
              if (!att.audio?.durationSec) {
                commitAudioPatch({ durationSec: Math.round(d) });
              }
            }
            if (pendingSeekRef.current) {
              const { sec, autoPlay } = pendingSeekRef.current;
              pendingSeekRef.current = null;
              const targetSec = Number.isFinite(d) && d > 0 ? Math.min(d, sec) : sec;
              audio.currentTime = targetSec;
              setCurrentTime(targetSec);
              if (autoPlay) applyPlay(audio);
            }
          }}
          onError={() => {
            if (src.startsWith('blob:')) {
              useWebAudioRef.current = true;
            }
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onEnded={() => setPlaying(false)}
          onPause={() => setPlaying(false)}
          onPlay={(e) => {
            e.currentTarget.playbackRate = speed;
            registerActiveAudioPlayer(e.currentTarget);
            setPlaying(true);
          }}
        />
      )}

      {isChip ? (
        <div className={`xy-audio-chip-row ${playing ? 'is-playing' : ''}`}>
          <button
            type="button"
            className={`xy-audio-chip-play ${playing ? 'is-playing' : ''}`}
            title={playing ? '暂停' : '播放'}
            aria-label={playing ? '暂停录音' : '播放录音'}
            disabled={loading}
            onClick={() => { void togglePlay(); }}
          >
            <FluentIcon icon={playing ? Pause24Filled : Play24Filled} size={12} />
          </button>
          <span className="xy-audio-chip-title" title={att.name}>{displayTitle}</span>
          <span className="xy-audio-chip-time">
            {playing ? `${formatAudioTime(clampedCurrent)}/${formatAudioTime(duration)}` : formatAudioTime(duration)}
          </span>
          {chipBadge && (
            <span className="xy-audio-chip-badge" title={noteDraft.trim() || `包含 ${markers.length} 条时间标记`}>
              {chipBadge}
            </span>
          )}
          <div className="xy-audio-chip-actions">
            {!readMode && (
              <button
                type="button"
                className="xy-audio-chip-icon-btn"
                title="切回原版录音卡片"
                aria-label="切回原版录音卡片"
                onClick={toggleChipVariant}
              >
                <FluentIcon icon={ChevronDown24Regular} size={13} />
              </button>
            )}
            <div className={`xy-audio-menu-anchor xy-audio-menu-${block.id}`}>
              <button
                type="button"
                className="xy-audio-chip-icon-btn"
                title="更多操作"
                aria-label="录音胶囊更多操作"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <FluentIcon icon={MoreVertical24Regular} size={13} />
              </button>
              {menuOpen && (
                <div className="xy-audio-popover" role="menu">
                  {!readMode && (
                    <button type="button" className="xy-audio-popover-item" role="menuitem" onClick={toggleChipVariant}>
                      <FluentIcon icon={ChevronDown24Regular} size={isMobileUi ? 18 : 15} />
                      <span>切回原版卡片</span>
                    </button>
                  )}
                  {!readMode && (
                    <button type="button" className="xy-audio-popover-item" role="menuitem" onClick={copyAudioForInline}>
                      <FluentIcon icon={Copy24Regular} size={isMobileUi ? 18 : 15} />
                      <span>复制（可粘贴进文本/表格）</span>
                    </button>
                  )}
                  {showOpenNative && (
                    <button
                      type="button"
                      className="xy-audio-popover-item"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenNative();
                      }}
                    >
                      <FluentIcon icon={Open24Regular} size={isMobileUi ? 18 : 15} />
                      <span>系统程序打开</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="xy-audio-popover-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onDownload();
                    }}
                  >
                    <FluentIcon icon={ArrowDownload24Regular} size={isMobileUi ? 18 : 15} />
                    <span>下载音频</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="xy-audio-header">
          <div className="xy-audio-header-row">
            <div className="xy-audio-info">
              {renaming && !readMode ? (
                <input
                  type="text"
                  className="xy-audio-rename-input"
                  value={nameDraft}
                  autoFocus
                  aria-label="重命名录音"
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitRename();
                    } else if (e.key === 'Escape') {
                      setRenaming(false);
                    }
                  }}
                />
              ) : (
                <div className="xy-audio-title" title={att.name}>
                  {displayTitle}
                </div>
              )}
              <div className="xy-audio-sub">
                <span>
                  {formatAudioTime(clampedCurrent)} / {formatAudioTime(duration)}
                </span>
                <button
                  type="button"
                  className="xy-audio-speed-pill"
                  title="切换播放倍速"
                  aria-label={`当前倍速 ${speed}x，点击切换`}
                  onClick={cycleSpeed}
                >
                  {speed}x
                </button>
              </div>
            </div>

            <div className="xy-audio-actions">
              {hasNotesBody && (
                <button
                  type="button"
                  className="xy-audio-circle"
                  title={notesExpanded ? '收起录音笔记' : `展开录音笔记${markers.length > 0 ? `（${markers.length} 条）` : ''}`}
                  aria-label={notesExpanded ? '收起录音笔记' : '展开录音笔记'}
                  aria-expanded={notesExpanded}
                  onClick={() => setNotesExpanded((v) => !v)}
                >
                  <FluentIcon icon={notesExpanded ? ChevronUp24Regular : ChevronDown24Regular} size={15} />
                </button>
              )}
              <div className={`xy-audio-menu-anchor xy-audio-menu-${block.id}`}>
                <button
                  type="button"
                  className="xy-audio-circle"
                  title="更多操作"
                  aria-label="录音卡片更多操作"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <FluentIcon icon={MoreVertical24Regular} size={16} />
                </button>
                {menuOpen && (
                  <div className="xy-audio-popover" role="menu">
                    {!readMode && (
                      <button type="button" className="xy-audio-popover-item" role="menuitem" onClick={toggleChipVariant}>
                        <FluentIcon icon={ChevronUp24Regular} size={isMobileUi ? 18 : 15} />
                        <span>切换为胶囊形态</span>
                      </button>
                    )}
                    {!readMode && (
                      <button type="button" className="xy-audio-popover-item" role="menuitem" onClick={copyAudioForInline}>
                        <FluentIcon icon={Copy24Regular} size={isMobileUi ? 18 : 15} />
                        <span>复制（可粘贴进文本/表格）</span>
                      </button>
                    )}
                    {!readMode && (
                      <button type="button" className="xy-audio-popover-item" role="menuitem" onClick={addMarkerAtCurrentTime}>
                        <FluentIcon icon={BookmarkAdd24Regular} size={isMobileUi ? 18 : 15} />
                        <span>在当前时刻打标</span>
                      </button>
                    )}
                    {(markers.length > 0 || Boolean(noteDraft.trim())) && (
                      <button type="button" className="xy-audio-popover-item" role="menuitem" onClick={() => { void copyAllNotes(); }}>
                        <FluentIcon icon={Copy24Regular} size={isMobileUi ? 18 : 15} />
                        <span>复制全部纪要</span>
                      </button>
                    )}
                    {!readMode && (
                      <button type="button" className="xy-audio-popover-item" role="menuitem" onClick={startRename}>
                        <FluentIcon icon={Edit24Regular} size={isMobileUi ? 18 : 15} />
                        <span>重命名</span>
                      </button>
                    )}
                    {showOpenNative && (
                      <button
                        type="button"
                        className="xy-audio-popover-item"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenNative();
                        }}
                      >
                        <FluentIcon icon={Open24Regular} size={isMobileUi ? 18 : 15} />
                        <span>系统程序打开</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="xy-audio-popover-item"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onDownload();
                      }}
                    >
                      <FluentIcon icon={ArrowDownload24Regular} size={isMobileUi ? 18 : 15} />
                      <span>下载音频</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className={`xy-audio-circle is-play ${playing ? 'is-playing' : ''}`}
                title={playing ? '暂停' : '播放'}
                aria-label={playing ? '暂停音频' : '播放音频'}
                disabled={loading}
                onClick={() => { void togglePlay(); }}
              >
                <FluentIcon icon={playing ? Pause24Filled : Play24Filled} size={15} />
              </button>
            </div>
          </div>

          <div
            className="xy-audio-scrubber"
            role="slider"
            aria-label="音频播放进度（左右方向键快进/后退 5 秒，空格播放/暂停）"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration || 100)}
            aria-valuenow={Math.round(clampedCurrent)}
            tabIndex={0}
            onPointerDown={handleScrubPointerDown}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                void seekTo(clampedCurrent - 5);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                void seekTo(clampedCurrent + 5);
              } else if (e.key === ' ') {
                e.preventDefault();
                void togglePlay();
              }
            }}
          >
            <div className="xy-audio-scrubber-track">
              <div className="xy-audio-scrubber-fill" style={{ width: `${pct}%` }} />
              {markers.map((m) => {
                const mp = duration > 0 ? Math.min(100, Math.max(0, (m.timeSec / duration) * 100)) : 0;
                return (
                  <span
                    key={m.id}
                    className="xy-audio-scrubber-dot"
                    style={{ left: `${mp}%` }}
                    title={`${formatAudioTime(m.timeSec)} ${m.label}`}
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {!isChip && hasNotesBody && notesExpanded && (
        <div className="xy-audio-body">
          {markers.length > 0 && (
            <div className="xy-audio-markers-list">
              {markers.map((m) => (
                <div
                  key={m.id}
                  className={`xy-audio-marker-row ${m.id === activeMarkerId && playing ? 'is-active' : ''}`}
                >
                  <button
                    type="button"
                    className="xy-audio-ts-btn"
                    title="点击跳转到此时间点播放"
                    onClick={() => { void seekTo(m.timeSec, true); }}
                  >
                    {formatAudioTime(m.timeSec)}
                  </button>
                  {readMode ? (
                    <span className="xy-audio-marker-text">{m.label}</span>
                  ) : (
                    <textarea
                      rows={1}
                      ref={(el) => {
                        if (!el) return;
                        el.style.height = 'auto';
                        el.style.height = `${el.scrollHeight}px`;
                      }}
                      className="xy-audio-marker-input"
                      value={m.label}
                      aria-label={`时间点 ${formatAudioTime(m.timeSec)} 纪要`}
                      onChange={(e) => {
                        e.currentTarget.style.height = 'auto';
                        e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
                        updateMarkerLabel(m.id, e.target.value.replace(/\r?\n/g, ''));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                    />
                  )}
                  {!readMode && (
                    <button
                      type="button"
                      className="xy-audio-marker-del"
                      title="删除标记"
                      aria-label="删除时间点标记"
                      onClick={() => removeMarker(m.id)}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {(markers.length === 0 || Boolean(noteDraft)) && (
            <input
              type="text"
              className="xy-audio-note-input"
              value={noteDraft}
              readOnly={readMode}
              placeholder={readMode ? '' : '添加一句备注（可全局搜索）…'}
              aria-label="语音备注"
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={saveNote}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
