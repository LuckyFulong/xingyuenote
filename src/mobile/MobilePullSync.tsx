import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowSync24Regular, Checkmark24Filled, Cloud24Filled, CloudOff24Regular, Wifi124Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { getAutoSyncState } from '../autoSyncScheduler';
import { runActiveCloudSync, type CloudSyncRunResult } from '../cloudSyncActions';
import { isCloudSyncActive, readActiveSyncChannel } from '../syncChannels';
import {
  getSyncCoordinatorState,
  subscribeSyncCoordinator,
} from '../syncCoordinator';

type PullPhase = 'idle' | 'pulling' | 'ready' | 'syncing' | 'busy' | 'done' | 'conflict' | 'error';

interface MobilePullSyncProps {
  scrollRef: { readonly current: HTMLDivElement | null };
  disabled?: boolean;
}

const PULL_INTENT_PX = 6;
const PULL_ARM_PX = 52;
const PULL_VISIBLE_MAX_PX = 88;
const PULL_DAMPING = 0.6;
const SYNC_VISIBLE_HEIGHT_PX = 64;
const SUCCESS_HOLD_MS = 1400;
const ERROR_HOLD_MS = 3500;
const BUSY_HOLD_MS = 1800;

/**
 * Android notes-list pull-to-sync indicator. It lives inside the home scroll
 * container and reveals from the top. The gesture only starts at scrollTop 0;
 * normal taps, normal scrolling and horizontal gestures are left untouched.
 */
export function MobilePullSync({ scrollRef, disabled = false }: MobilePullSyncProps) {
  const [phase, setPhase] = useState<PullPhase>('idle');
  const [detail, setDetail] = useState('');
  const coordinator = useSyncExternalStore(subscribeSyncCoordinator, getSyncCoordinatorState);
  const phaseRef = useRef<PullPhase>('idle');
  const mountedRef = useRef(false);
  const syncInFlightRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || disabled) return;
    mountedRef.current = true;

    let tracking = false;
    let pulling = false;
    let startX = 0;
    let startY = 0;

    const transition = (next: PullPhase, nextDetail = '') => {
      phaseRef.current = next;
      if (!mountedRef.current) return;
      setPhase(next);
      setDetail(nextDetail);
    };

    const setVisibleHeight = (height: number) => {
      scroll.style.setProperty('--mobile-pull-height', `${Math.max(0, Math.round(height))}px`);
    };

    const clearHoldTimer = () => {
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    };

    const collapse = () => {
      clearHoldTimer();
      tracking = false;
      pulling = false;
      scroll.classList.remove('is-pull-gesture');
      setVisibleHeight(0);
      transition('idle');
    };

    const scheduleCollapse = (delay: number) => {
      clearHoldTimer();
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        if (mountedRef.current) collapse();
      }, delay);
    };

    const beginSync = () => {
      if (syncInFlightRef.current) return;
      const autoState = getAutoSyncState();
      if (autoState.offline) {
        clearHoldTimer();
        scroll.classList.remove('is-pull-gesture');
        setVisibleHeight(SYNC_VISIBLE_HEIGHT_PX);
        transition('done', '当前离线，已保存在本地');
        scheduleCollapse(SUCCESS_HOLD_MS);
        return;
      }
      syncInFlightRef.current = true;
      clearHoldTimer();
      scroll.classList.remove('is-pull-gesture');
      setVisibleHeight(SYNC_VISIBLE_HEIGHT_PX);
      transition('syncing');
      const hasLocalDirty = autoState.dirtyCount > 0 || autoState.phase === 'pending';
      void (async () => {
        let result: CloudSyncRunResult;
        try {
          result = await runActiveCloudSync({ hasLocalDirty });
        } catch (error) {
          result = {
            status: 'error' as const,
            channel: 'webdav' as const,
            mode: 'incremental' as const,
            message: error instanceof Error ? error.message : String(error),
          };
        }
        if (!mountedRef.current) return;
        syncInFlightRef.current = false;
        if (result.status === 'success') {
          transition('done', result.syncStatus === 'noop' ? '已是最新' : '');
          scheduleCollapse(SUCCESS_HOLD_MS);
        } else if (result.status === 'conflict') {
          transition('conflict', '请到设置 → 笔记同步处理');
          scheduleCollapse(ERROR_HOLD_MS);
        } else if (result.status === 'busy') {
          transition('busy', '请等待当前同步结束');
          scheduleCollapse(BUSY_HOLD_MS);
        } else if (result.status === 'unconfigured') {
          collapse();
        } else {
          transition('error', result.message.replace(/^同步失败：/, ''));
          scheduleCollapse(ERROR_HOLD_MS);
        }
      })();
    };

    const startTracking = (clientX: number, clientY: number) => {
      tracking = true;
      pulling = false;
      startX = clientX;
      startY = clientY;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        tracking = false;
        return;
      }
      if (syncInFlightRef.current || phaseRef.current === 'syncing' || phaseRef.current === 'busy') return;
      if (scroll.scrollTop > 0) return;
      if (!isCloudSyncActive()) return;
      const touch = event.touches[0];
      startTracking(touch.clientX, touch.clientY);
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking) return;
      if (event.touches.length !== 1) {
        if (pulling) collapse();
        else tracking = false;
        return;
      }
      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (!pulling) {
        if (scroll.scrollTop > 0) {
          tracking = false;
          return;
        }
        if (dy <= PULL_INTENT_PX || Math.abs(dx) > dy) return;
        pulling = true;
        clearHoldTimer();
        scroll.classList.add('is-pull-gesture');
        transition('pulling');
      }
      if (event.cancelable) event.preventDefault();
      const visible = Math.min(
        PULL_VISIBLE_MAX_PX,
        Math.max(0, (dy - PULL_INTENT_PX) * PULL_DAMPING),
      );
      setVisibleHeight(visible);
      const nextPhase: PullPhase = visible >= PULL_ARM_PX ? 'ready' : 'pulling';
      if (phaseRef.current !== nextPhase) {
        phaseRef.current = nextPhase;
        setPhase(nextPhase);
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (!tracking) return;
      const wasPulling = pulling;
      const shouldSync = wasPulling && phaseRef.current === 'ready';
      tracking = false;
      pulling = false;
      if (!wasPulling) return;
      if (event.cancelable) event.preventDefault();
      if (shouldSync) beginSync();
      else collapse();
    };

    const onTouchCancel = () => {
      if (pulling) collapse();
      else tracking = false;
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && (pulling || tracking)) {
        if (pulling) collapse();
        else tracking = false;
      }
    };

    scroll.addEventListener('touchstart', onTouchStart, { passive: true });
    scroll.addEventListener('touchmove', onTouchMove, { passive: false });
    scroll.addEventListener('touchend', onTouchEnd, { passive: false });
    scroll.addEventListener('touchcancel', onTouchCancel, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      mountedRef.current = false;
      clearHoldTimer();
      scroll.removeEventListener('touchstart', onTouchStart);
      scroll.removeEventListener('touchmove', onTouchMove);
      scroll.removeEventListener('touchend', onTouchEnd);
      scroll.removeEventListener('touchcancel', onTouchCancel);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      scroll.classList.remove('is-pull-gesture');
      scroll.style.removeProperty('--mobile-pull-height');
      syncInFlightRef.current = false;
    };
  }, [scrollRef, disabled]);

  const visible = phase !== 'idle';
  const isLan = readActiveSyncChannel() === 'lan';
  let title = '';
  let subtext = '';
  if (phase === 'pulling') title = isLan ? '下拉与电脑同步' : '下拉同步';
  else if (phase === 'ready') title = isLan ? '松开与电脑同步' : '松开同步';
  else if (phase === 'syncing') {
    title = '正在同步…';
    subtext = coordinator.phase || (isLan ? '正在连接局域网电脑同步' : '正在与云端同步');
  } else if (phase === 'busy') {
    title = '同步正在进行中';
    subtext = detail;
  } else if (phase === 'done') {
    title = detail || '同步已完成';
    subtext = '';
  } else if (phase === 'conflict') {
    title = '有同步冲突';
    subtext = detail;
  } else if (phase === 'error') {
    title = '同步失败';
    subtext = detail;
  }

  const failed = phase === 'error' || phase === 'conflict';
  const icon = failed
    ? CloudOff24Regular
    : isLan
      ? (phase === 'syncing' ? ArrowSync24Regular : Wifi124Regular)
      : Cloud24Filled;
  return (
    <div
      className={`mobile-pull-sync is-${phase}`}
      role="status"
      aria-live="polite"
      aria-hidden={!visible}
      data-phase={phase}
    >
      <div className="mobile-pull-sync-inner">
        <span className="mobile-pull-sync-icon" aria-hidden="true">
          <FluentIcon icon={icon} size={23} />
          {phase === 'done' && (
            <span className="mobile-pull-sync-check">
              <FluentIcon icon={Checkmark24Filled} size={10} />
            </span>
          )}
        </span>
        <span className="mobile-pull-sync-copy">
          <strong className="mobile-pull-sync-title">{title}</strong>
          {subtext && <span className="mobile-pull-sync-detail">{subtext}</span>}
        </span>
      </div>
    </div>
  );
}
