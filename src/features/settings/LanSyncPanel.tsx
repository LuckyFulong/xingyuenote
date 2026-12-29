import { useEffect, useMemo, useRef, useState } from 'react';
import {
  clearLanPairedDevices,
  clearLanSyncConfig,
  formatLanPairingString,
  getLanServerStatus,
  getLanSyncStageDir,
  isLanSyncConfigured,
  loadLanSyncConfig,
  notifyLanSyncStageUpdated,
  pairWithLanHost,
  parseLanPairingString,
  regenerateLanPairingCode,
  removeLanPairedDevice,
  setLanPairingOpen,
  setLanServerEnabled,
  setLanServerKeepAlive,
  type LanSyncConfig,
  type LanSyncServerStatus,
} from '../../lanSync';
import { isValidLanSyncKey, wrapTransportWithLanEncryption } from '../../lanCrypto';
import { flush, getGeneration, listAssets } from '../../db';
import { loadCustomTemplates } from '../../pageTemplates';
import { syncIncrementalWithLocalFolder } from '../../localFolderSync';
import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, listenTauriEvent } from '../../platform';
import { useStore } from '../../store';
import { encodeQrMatrix, qrMatrixToSvgPath } from '../../qrCode';
import { loadAutoSyncConfig } from '../../autoSyncScheduler';

type BarcodeDetectorLike = {
  detect(source: HTMLVideoElement | ImageBitmap): Promise<Array<{ rawValue?: string }>>;
};
type BarcodeDetectorCtor = new (opts?: { formats?: string[] }) => BarcodeDetectorLike;

const TRANSPARENT_POSTER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  return typeof ctor === 'function' ? ctor : null;
}

function formatCountdown(secs: number): string {
  const safe = Math.max(0, Math.floor(secs));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDeviceTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '未知';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function PairingQrCode({ value }: { value: string }) {
  const qr = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(value);
      return { size: matrix.length, path: qrMatrixToSvgPath(matrix) };
    } catch (err) {
      console.error('[PairingQrCode] encode failed:', err);
      return null;
    }
  }, [value]);

  if (!qr) {
    return (
      <div style={{ fontSize: 12, opacity: 0.75, padding: 12 }}>
        二维码生成失败，请展开下方“手动配对信息”
      </div>
    );
  }
  const quiet = 4;
  const viewSize = qr.size + quiet * 2;
  const displaySize = qr.size >= 45 ? 216 : 184;
  return (
    <div
      style={{
        background: '#ffffff',
        padding: 10,
        borderRadius: 12,
        display: 'inline-flex',
        boxShadow: '0 2px 10px rgba(0,0,0,0.08)',
      }}
    >
      <svg
        width={displaySize}
        height={displaySize}
        viewBox={`-${quiet} -${quiet} ${viewSize} ${viewSize}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="局域网配对二维码"
      >
        <rect x={-quiet} y={-quiet} width={viewSize} height={viewSize} fill="#ffffff" />
        <path d={qr.path} fill="#111111" />
      </svg>
    </div>
  );
}

function QrScannerOverlay({
  onDetected,
  onClose,
}: {
  onDetected: (raw: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);

  const handlePhotoFile = async (file: File | undefined) => {
    if (!file) return;
    const Detector = getBarcodeDetectorCtor();
    if (!Detector) {
      setError('当前设备不支持识别二维码照片，请返回使用“无法扫码？手动输入配对”。');
      return;
    }
    setPhotoBusy(true);
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const detector = new Detector({ formats: ['qr_code'] });
        const codes = await detector.detect(bitmap);
        const hit = codes.find((c) => typeof c.rawValue === 'string' && c.rawValue.trim().length > 0);
        if (hit?.rawValue) {
          onDetected(hit.rawValue.trim());
        } else {
          setError('未在照片中识别到二维码，请对准电脑二维码清晰重拍，或返回手动配对。');
        }
      } finally {
        bitmap.close();
      }
    } catch {
      setError('照片读取或识别失败，请重拍或返回手动配对。');
    } finally {
      setPhotoBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let timer: number | null = null;
    let stallTimer: number | null = null;
    let busy = false;

    const Detector = getBarcodeDetectorCtor();
    if (!Detector) {
      setError('当前设备浏览器不支持内置扫码，请返回使用“无法扫码？手动输入配对”。');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('无法打开实时相机预览，请直接点下方“拍二维码照片识别”，或返回手动配对。');
      return;
    }

    const detector = new Detector({ formats: ['qr_code'] });

    stallTimer = window.setTimeout(() => {
      if (active) {
        const video = videoRef.current;
        if (!video || video.videoWidth === 0) {
          setStalled(true);
        }
      }
    }, 2000);

    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then((media) => {
        if (!active) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        const video = videoRef.current;
        if (!video) return;
        video.setAttribute('playsinline', 'true');
        video.setAttribute('webkit-playsinline', 'true');
        video.muted = true;
        video.srcObject = media;

        const markReadyIfHasFrame = () => {
          if (!active) return;
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            setReady(true);
            setStalled(false);
          }
        };

        const startPlay = () => {
          if (!active) return;
          void video
            .play()
            .then(() => {
              markReadyIfHasFrame();
            })
            .catch(() => {});
        };

        video.onloadedmetadata = startPlay;
        video.oncanplay = startPlay;
        video.onplaying = markReadyIfHasFrame;
        startPlay();

        timer = window.setInterval(() => {
          if (!active || busy || !videoRef.current) return;
          const v = videoRef.current;
          if (v.videoWidth > 0 && v.videoHeight > 0) {
            setReady(true);
            setStalled(false);
          }
          if (v.readyState < 2 || v.videoWidth === 0) return;
          busy = true;
          void detector
            .detect(v)
            .then((codes) => {
              const hit = codes.find((c) => typeof c.rawValue === 'string' && c.rawValue.trim().length > 0);
              if (active && hit?.rawValue) {
                active = false;
                onDetected(hit.rawValue.trim());
              }
            })
            .catch(() => {})
            .finally(() => {
              busy = false;
            });
        }, 250);
      })
      .catch(() => {
        if (active) {
          setError('无法打开实时相机预览，请直接点下方“拍二维码照片识别”，或检查相机权限。');
        }
      });

    return () => {
      active = false;
      if (stallTimer !== null) window.clearTimeout(stallTimer);
      if (timer !== null) window.clearInterval(timer);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [onDetected]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0,0,0,0.92)',
        color: '#ffffff',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        gap: 14,
      }}
    >
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          void handlePhotoFile(file);
        }}
      />
      <div style={{ fontSize: 16, fontWeight: 600 }}>对准电脑上的二维码</div>
      {error ? (
        <div
          style={{
            maxWidth: 320,
            textAlign: 'center',
            fontSize: 13,
            lineHeight: 1.6,
            opacity: 0.92,
            padding: 16,
            borderRadius: 10,
            background: 'rgba(255,255,255,0.12)',
          }}
        >
          {error}
        </div>
      ) : (
        <div
          style={{
            position: 'relative',
            width: 'min(82vw, 300px)',
            height: 'min(82vw, 300px)',
            borderRadius: 16,
            overflow: 'hidden',
            border: '2px solid rgba(255,255,255,0.8)',
            background: '#111111',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <video
            ref={videoRef}
            poster={TRANSPARENT_POSTER}
            playsInline
            muted
            autoPlay
            style={{ width: '100%', height: '100%', objectFit: 'cover', background: '#111111' }}
          />
          {!ready && (
            <div style={{ position: 'absolute', padding: '0 16px', textAlign: 'center', fontSize: 13, lineHeight: 1.5, color: 'rgba(255,255,255,0.88)' }}>
              {stalled
                ? '实时预览未返回画面，可直接点下方“拍二维码照片识别”'
                : '正在启动相机…'}
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, width: '100%', maxWidth: 260 }}>
        <button
          type="button"
          disabled={photoBusy}
          onClick={() => photoInputRef.current?.click()}
          style={{
            width: '100%',
            padding: '11px 20px',
            borderRadius: 999,
            border: 'none',
            background: '#2c7be5',
            color: '#ffffff',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {photoBusy ? '正在识别…' : '拍二维码照片识别'}
        </button>
        <button
          type="button"
          onClick={onClose}
          style={{
            minWidth: 132,
            padding: '10px 22px',
            borderRadius: 999,
            border: 'none',
            background: '#ffffff',
            color: '#111111',
            fontSize: 15,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          取消
        </button>
      </div>
    </div>
  );
}

export async function syncDesktopNotesWithLanStage(): Promise<{ ok: boolean; message: string }> {
  if (!isTauriRuntime()) return { ok: false, message: '仅桌面端支持同步暂存区' };
  await useStore.getState().ensureAllBlocksLoaded();
  await flush();
  const [stageDir, serverStatus] = await Promise.all([getLanSyncStageDir(), getLanServerStatus()]);
  const syncKey = serverStatus.syncKey;
  const startGen = getGeneration();
  const state = useStore.getState();
  const assets = await listAssets();
  const localTemplates = loadCustomTemplates();
  const { result } = await syncIncrementalWithLocalFolder({
    config: {
      rootDir: stageDir,
      deviceId: 'pc-lan-host',
    },
    localSnapshot: {
      notebooks: state.notebooks,
      sections: state.sections,
      pages: state.pages,
      blocks: state.blocks,
    },
    localAssets: assets,
    localTemplates,
    transformTransport: isValidLanSyncKey(syncKey)
      ? (transport) => wrapTransportWithLanEncryption(transport, syncKey)
      : undefined,
    persistConfig: false,
    applyMerged: async (snapshot, newAssets, customTemplates) => {
      await useStore.getState().applySyncMerge(snapshot, newAssets, startGen, customTemplates);
    },
  });
  if (result.status === 'conflict') {
    return { ok: false, message: '检测到与手机端修改冲突，请先在同步面板处理冲突' };
  }
  await notifyLanSyncStageUpdated().catch(() => 0);
  return { ok: true, message: result.message || '局域网暂存区已同步' };
}

export interface LanSyncPanelProps {
  syncBusy?: boolean;
  onSyncNow?: () => void;
  onConfigChange?: (config: LanSyncConfig) => void;
}

export function LanSyncPanel({ syncBusy = false, onSyncNow, onConfigChange }: LanSyncPanelProps) {
  const desktopHost = isTauriRuntime();
  const notify = useStore((s) => s.notify);

  // Desktop host state
  const [server, setServer] = useState<LanSyncServerStatus | null>(null);
  const [hostBusy, setHostBusy] = useState(false);

  // Client (phone) state
  const [clientCfg, setClientCfg] = useState<LanSyncConfig>(() => loadLanSyncConfig());
  const [scannerOpen, setScannerOpen] = useState(false);
  const [pairInput, setPairInput] = useState(() => loadLanSyncConfig().hostUrl || '');
  const [pairCode, setPairCode] = useState('');
  const [pairing, setPairing] = useState(false);

  useEffect(() => {
    if (!desktopHost) return;
    let alive = true;
    void getLanServerStatus()
      .then((s) => {
        if (alive) setServer(s);
      })
      .catch(() => {});

    let unlistenStatus: (() => void) | null = null;
    void listenTauriEvent<LanSyncServerStatus>('mynote-lan-sync-status', (payload) => {
      if (alive && payload) setServer(payload);
    }).then((fn) => {
      unlistenStatus = fn;
    });

    const timer = window.setInterval(() => {
      void getLanServerStatus()
        .then((s) => {
          if (alive && s.enabled) setServer(s);
        })
        .catch(() => {});
    }, 1000);

    return () => {
      alive = false;
      window.clearInterval(timer);
      unlistenStatus?.();
    };
  }, [desktopHost]);

  const handleToggleHost = async (nextEnabled: boolean) => {
    setHostBusy(true);
    try {
      if (nextEnabled) {
        await syncDesktopNotesWithLanStage();
      }
      const next = await setLanServerEnabled(nextEnabled);
      setServer(next);
      if (nextEnabled) {
        notify(
          next.running
            ? next.pairedDevices.length > 0
              ? '已开启局域网直连（已绑定设备可直接同步；绑定新设备请点“添加新设备”）'
              : '已开启局域网直连，点“添加新设备”生成二维码后用手机扫一扫'
            : (next.lastError || '开启失败'),
        );
      } else {
        notify('已关闭局域网直连同步');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作局域网同步失败');
    } finally {
      setHostBusy(false);
    }
  };

  const handleKeepAlive = async (checked: boolean) => {
    setHostBusy(true);
    try {
      const next = await setLanServerKeepAlive(checked);
      setServer(next);
      notify(checked ? '已设置为保持开启（仅建议在家庭 Wi-Fi 使用）' : '已恢复为闲置 3 分钟自动关闭');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setHostBusy(false);
    }
  };

  const handleTogglePairingOpen = async (open: boolean) => {
    setHostBusy(true);
    try {
      const next = await setLanPairingOpen(open, 120);
      setServer(next);
      notify(open ? '已开启配对通道（2 分钟内有效，配对成功后自动关闭）' : '已关闭配对通道');
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换配对通道失败');
    } finally {
      setHostBusy(false);
    }
  };

  const handleRegenerateCode = async () => {
    try {
      const next = await regenerateLanPairingCode();
      setServer(next);
      notify('已刷新配对码与二维码');
    } catch (err) {
      notify(err instanceof Error ? err.message : '刷新配对码失败');
    }
  };

  const handleRemovePairedDevice = async (deviceId: string, deviceName: string) => {
    try {
      const next = await removeLanPairedDevice(deviceId);
      setServer(next);
      notify(`已移除设备：${deviceName}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '移除设备失败');
    }
  };

  const handleClearPaired = async () => {
    try {
      const next = await clearLanPairedDevices();
      setServer(next);
      notify('已清除所有已配对设备');
    } catch (err) {
      notify(err instanceof Error ? err.message : '清除失败');
    }
  };

  const handleCopyPairingLink = async () => {
    if (!server) return;
    const link = formatLanPairingString(server);
    if (!link) {
      notify('暂未获取到局域网地址，请确认电脑已连接 Wi-Fi');
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      notify('已复制完整配对口令（含加密密钥），发到手机粘贴即可');
    } catch {
      notify(link);
    }
  };

  const handleRefreshStage = async () => {
    setHostBusy(true);
    try {
      const res = await syncDesktopNotesWithLanStage();
      notify(res.message);
    } catch (err) {
      notify(err instanceof Error ? err.message : '刷新暂存区失败');
    } finally {
      setHostBusy(false);
    }
  };

  const completePair = async (targetUrl: string, code: string, syncKey?: string) => {
    setPairing(true);
    try {
      const updated = await pairWithLanHost({ hostUrl: targetUrl, pairingCode: code, syncKey });
      setClientCfg(updated);
      onConfigChange?.(updated);
      setPairCode('');
      notify(
        updated.syncKey
          ? `配对成功（已启用端到端加密）：${updated.hostName || '星月笔记 PC'}`
          : `配对成功：${updated.hostName || '星月笔记 PC'}`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '配对失败，请确认电脑已点击“添加新设备”且在同一 Wi-Fi');
    } finally {
      setPairing(false);
    }
  };

  const handleQrDetected = (raw: string) => {
    setScannerOpen(false);
    const parsed = parseLanPairingString(raw);
    if (!parsed?.url || !parsed.code) {
      notify('未识别到有效的星月笔记配对二维码');
      return;
    }
    setPairInput(parsed.url);
    setPairCode(parsed.code);
    void completePair(parsed.url, parsed.code, parsed.syncKey);
  };

  const handlePairInputChange = (val: string) => {
    setPairInput(val);
    const parsed = parseLanPairingString(val);
    if (parsed?.code && !pairCode) {
      setPairCode(parsed.code);
    }
  };

  const handlePairSubmit = async () => {
    const parsed = parseLanPairingString(pairInput);
    const targetUrl = parsed?.url || pairInput.trim();
    const code = (pairCode || parsed?.code || '').trim();
    await completePair(targetUrl, code, parsed?.syncKey);
  };

  const handleUnpair = () => {
    const cleared = clearLanSyncConfig();
    setClientCfg(cleared);
    onConfigChange?.(cleared);
    notify('已解除与电脑的配对');
  };

  // ---------------- PC Host UI ----------------
  if (desktopHost) {
    const running = Boolean(server?.running);
    const pairingOpen = Boolean(server?.pairingOpen);
    const remaining = server?.remainingSecs;
    const pairingRemaining = server?.pairingRemainingSecs;
    const pairedDevices = server?.pairedDevices ?? [];
    const pairingLink = server && pairingOpen ? formatLanPairingString(server) : '';

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p className="setting-note" style={{ margin: 0 }}>
          不用网盘，和手机/平板连在同一个 Wi-Fi 下直接加密同步笔记。配对通道平时默认关闭，仅已绑定设备可同步；新增设备扫码后通道自动关闭。
        </p>

        <div className="button-row" style={{ margin: 0, gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={running ? 'btn' : 'btn primary'}
            disabled={hostBusy}
            onClick={() => void handleToggleHost(!running)}
          >
            {hostBusy ? '处理中…' : running ? '立即关闭' : '开启局域网直连'}
          </button>
          {running && (
            <button
              type="button"
              className={pairingOpen ? 'btn' : 'btn primary'}
              disabled={hostBusy}
              onClick={() => void handleTogglePairingOpen(!pairingOpen)}
            >
              {pairingOpen ? '关闭配对通道' : '添加新设备（扫码）'}
            </button>
          )}
          {running && (
            <button type="button" className="btn" disabled={hostBusy} onClick={() => void handleRefreshStage()}>
              刷新笔记
            </button>
          )}
          {running && !server?.keepAlive && typeof remaining === 'number' && (
            <span className="setting-note" style={{ margin: 0 }}>
              {formatCountdown(remaining)} 后自动关闭
            </span>
          )}
        </div>

        {server?.lastError && (
          <p className="setting-note" style={{ margin: 0, color: '#c42b1c' }}>{server.lastError}</p>
        )}

        {running && pairingOpen && (
          <div
            style={{
              padding: 14,
              borderRadius: 12,
              background: 'var(--panel-subtle, rgba(127,127,127,0.08))',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            {pairingLink ? (
              <>
                <PairingQrCode value={pairingLink} />
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  打开手机/平板星月笔记，扫一扫即可加密配对
                </div>
                <div className="setting-note" style={{ margin: 0, textAlign: 'center' }}>
                  {typeof pairingRemaining === 'number'
                    ? `配对通道剩余 ${formatCountdown(pairingRemaining)} · 扫码成功后将自动关闭`
                    : '扫码成功后配对通道将自动关闭'}
                </div>
              </>
            ) : (
              <div style={{ fontSize: 13, opacity: 0.8 }}>未检测到局域网地址，请确认电脑已连接 Wi-Fi</div>
            )}
            <div className="setting-note" style={{ margin: 0, textAlign: 'center' }}>
              端到端加密密钥随二维码直传，首次开启若防火墙弹窗请允许“专用网络”访问
            </div>
          </div>
        )}

        {running && !pairingOpen && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--panel-subtle, rgba(127,127,127,0.08))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ fontSize: 13 }}>
              <strong>配对通道已关闭</strong>
              <span className="setting-note" style={{ marginLeft: 8 }}>
                陌生设备无法接入，已配对设备可直接同步
              </span>
            </div>
          </div>
        )}

        <div
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            border: '1px solid var(--border, rgba(127,127,127,0.2))',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>已配对设备（{pairedDevices.length} 台）</span>
            {pairedDevices.length > 1 && (
              <button type="button" className="btn compact" onClick={() => void handleClearPaired()}>
                全部清除
              </button>
            )}
          </div>
          {pairedDevices.length === 0 ? (
            <div className="setting-note" style={{ margin: 0 }}>
              暂无已配对设备。开启局域网直连后点击“添加新设备（扫码）”绑定手机或平板。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {pairedDevices.map((dev) => (
                <div
                  key={dev.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 8px',
                    borderRadius: 8,
                    background: 'var(--panel-subtle, rgba(127,127,127,0.06))',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 13, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {dev.name}
                    </span>
                    <span className="setting-note" style={{ margin: 0, fontSize: 11 }}>
                      最近同步：{formatDeviceTime(dev.lastSeenAt || dev.pairedAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn compact"
                    onClick={() => void handleRemovePairedDevice(dev.id, dev.name)}
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <label className="setting-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={Boolean(server?.keepAlive)}
            disabled={hostBusy}
            onChange={(e) => void handleKeepAlive(e.target.checked)}
          />
          保持开启（仅建议在信任的家庭 Wi-Fi 下勾选）
        </label>

        {running && pairingOpen && (
          <details className="setting-note" style={{ margin: 0 }}>
            <summary style={{ cursor: 'pointer', userSelect: 'none' }}>无法扫码？复制配对口令或手动输入</summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
              <div>电脑地址：<code>{server?.primaryUrl || '未检测到'}</code></div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>配对码：<strong style={{ letterSpacing: 2 }}>{server?.pairingCode}</strong></span>
                <button type="button" className="btn compact" onClick={() => void handleRegenerateCode()}>
                  换一个
                </button>
                <button type="button" className="btn compact" onClick={() => void handleCopyPairingLink()}>
                  复制完整配对口令（含加密密钥）
                </button>
              </div>
            </div>
          </details>
        )}
      </div>
    );
  }

  // ---------------- Mobile / Client UI ----------------
  const configured = isLanSyncConfigured(clientCfg);

  const handleStartScan = async () => {
    if (isCapacitorRuntime()) {
      const plugin = getMynoteNativePlugin();
      if (plugin?.scanQrCode) {
        try {
          const res = await plugin.scanQrCode();
          if (res && !res.cancelled && res.rawValue?.trim()) {
            handleQrDetected(res.rawValue.trim());
          }
          return;
        } catch (err) {
          notify(err instanceof Error ? err.message : '无法打开原生扫码相机');
          return;
        }
      }
    }
    setScannerOpen(true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {scannerOpen && (
        <QrScannerOverlay
          onDetected={handleQrDetected}
          onClose={() => setScannerOpen(false)}
        />
      )}

      {configured ? (
        <div
          style={{
            padding: 14,
            borderRadius: 12,
            background: 'var(--panel-subtle, rgba(127,127,127,0.08))',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 14, fontWeight: 600 }}>
              已连接：{clientCfg.hostName || '星月笔记 PC'}
            </div>
            <span className="setting-note" style={{ margin: 0, fontSize: 12 }}>
              {clientCfg.syncKey ? '已启用端到端加密' : '未启用加密（重新扫码可升级）'}
            </span>
          </div>
          <p className="setting-note" style={{ margin: 0 }}>
            确保电脑和手机连在同一个 Wi-Fi 下，且电脑已打开“局域网直连”。编辑停笔约 {Math.round(loadAutoSyncConfig().idleDebounceMs / 1000)} 秒自动同步，也可以随时点击下方按钮立即同步。
          </p>
          <div className="button-row lan-sync-actions" style={{ margin: 0, gap: 6 }}>
            {onSyncNow && (
              <button type="button" className="btn primary lan-sync-primary" disabled={syncBusy} onClick={onSyncNow}>
                {syncBusy ? '同步中…' : '立即同步'}
              </button>
            )}
            <button type="button" className="btn" disabled={syncBusy || pairing} onClick={() => { void handleStartScan(); }}>
              重新扫码
            </button>
            <button type="button" className="btn" disabled={syncBusy} onClick={handleUnpair}>
              解除
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p className="setting-note" style={{ margin: 0 }}>
            在电脑上打开 <b>设置 → 笔记同步 → 仅本机使用</b>，先开启局域网直连，再点<b>“添加新设备（扫码）”</b>后用手机扫屏幕二维码即可。
          </p>
          <button
            type="button"
            className="btn primary"
            disabled={pairing}
            onClick={() => { void handleStartScan(); }}
            style={{ width: '100%', padding: '10px 14px', fontSize: 14, fontWeight: 600 }}
          >
            {pairing ? '正在配对…' : '扫码配对电脑'}
          </button>
        </div>
      )}

      <details className="setting-note" style={{ margin: 0 }}>
        <summary style={{ cursor: 'pointer', userSelect: 'none' }}>无法扫码？手动输入配对</summary>
        <div className="webdav-grid" style={{ marginTop: 10 }}>
          <label className="webdav-field">
            <span>电脑地址（或直接粘贴配对链接）</span>
            <input
              type="text"
              value={pairInput}
              onChange={(e) => handlePairInputChange(e.target.value)}
              placeholder="例如 192.168.1.10"
            />
          </label>
          <label className="webdav-field">
            <span>6 位配对码</span>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={pairCode}
              onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="电脑上显示的 6 位数字"
            />
          </label>
        </div>
        <div className="button-row" style={{ marginTop: 8 }}>
          <button type="button" className="btn primary" disabled={pairing} onClick={() => void handlePairSubmit()}>
            {pairing ? '配对中…' : '配对'}
          </button>
        </div>
      </details>
    </div>
  );
}
