/**
 * Modern background auto-sync scheduler with:
 * - Debounce + write coalescing (typing a paragraph triggers 1 sync after stopping, not dozens)
 * - Max-wait throttle (forces a checkpoint during long uninterrupted editing sessions)
 * - Single-flight mutual exclusion with trailing rerun if edits occur mid-sync
 * - Lifecycle flush hooks (page switch, window blur/hide, app exit)
 * - Exponential backoff on transient errors & auto-pause on sync conflicts
 */

export interface AutoSyncConfig {
  enabled: boolean;
  /** Wait this long after the last local edit before pushing (default 8s). */
  idleDebounceMs: number;
  /** Maximum wait during continuous editing before forcing a sync (default 45s). */
  maxWaitMs: number;
  /** Periodic pull interval while the app is open and visible (default 3 min). */
  pullIntervalMs: number;
  /** Flush dirty edits when switching pages or leaving the window. */
  syncOnBlur: boolean;
  /** Perform one pull shortly after startup when configured. */
  syncOnStartup: boolean;
}

export type AutoSyncPhase = 'disabled' | 'idle' | 'pending' | 'syncing' | 'backoff' | 'conflict';

export interface AutoSyncRuntimeState {
  phase: AutoSyncPhase;
  dirtyCount: number;
  nextSyncAt: number | null;
  lastAutoSyncAt: number | null;
  retryCount: number;
  lastError: string | null;
  offline?: boolean;
}

export type AutoSyncTriggerReason = 'debounce' | 'max-wait' | 'blur' | 'page-switch' | 'startup' | 'interval' | 'retry' | 'online' | 'close';

export interface AutoSyncRunContext {
  hasLocalDirty: boolean;
  dirtyPageIds: string[];
}

export interface AutoSyncRunOutcome {
  status: 'success' | 'conflict' | 'unconfigured' | 'busy' | 'cancelled' | 'error';
  syncStatus?: 'noop' | 'pushed' | 'pulled' | 'synced';
  message?: string;
}

export const AUTO_SYNC_CONFIG_KEY = 'mynote.sync.auto.v1';

export const DEFAULT_AUTO_SYNC_CONFIG: AutoSyncConfig = {
  enabled: true,
  idleDebounceMs: 8_000,
  maxWaitMs: 45_000,
  pullIntervalMs: 180_000,
  syncOnBlur: true,
  syncOnStartup: true,
};

const BACKOFF_STEPS_MS = [5_000, 15_000, 45_000, 120_000];
const VISIBILITY_PULL_COOLDOWN_MS = 15_000;
const ADAPTIVE_PULL_MULTIPLIERS = [1, 1, 2, 3, 5];
const MAX_ADAPTIVE_PULL_MS = 15 * 60_000;

export function normalizeAutoSyncConfig(raw?: Partial<AutoSyncConfig> | null): AutoSyncConfig {
  const idleDebounceMs = typeof raw?.idleDebounceMs === 'number' && Number.isFinite(raw.idleDebounceMs)
    ? Math.max(2_000, Math.min(120_000, Math.round(raw.idleDebounceMs)))
    : DEFAULT_AUTO_SYNC_CONFIG.idleDebounceMs;
  const maxWaitMs = typeof raw?.maxWaitMs === 'number' && Number.isFinite(raw.maxWaitMs)
    ? Math.max(idleDebounceMs, Math.min(300_000, Math.round(raw.maxWaitMs)))
    : Math.max(idleDebounceMs, DEFAULT_AUTO_SYNC_CONFIG.maxWaitMs);
  const pullIntervalMs = typeof raw?.pullIntervalMs === 'number' && Number.isFinite(raw.pullIntervalMs)
    ? Math.max(30_000, Math.min(1_800_000, Math.round(raw.pullIntervalMs)))
    : DEFAULT_AUTO_SYNC_CONFIG.pullIntervalMs;
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_AUTO_SYNC_CONFIG.enabled,
    idleDebounceMs,
    maxWaitMs,
    pullIntervalMs,
    syncOnBlur: raw?.syncOnBlur !== false,
    syncOnStartup: raw?.syncOnStartup !== false,
  };
}

export function loadAutoSyncConfig(): AutoSyncConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_AUTO_SYNC_CONFIG };
    const raw = localStorage.getItem(AUTO_SYNC_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_AUTO_SYNC_CONFIG };
    return normalizeAutoSyncConfig(JSON.parse(raw) as Partial<AutoSyncConfig>);
  } catch {
    return { ...DEFAULT_AUTO_SYNC_CONFIG };
  }
}

export function saveAutoSyncConfig(config: Partial<AutoSyncConfig>): AutoSyncConfig {
  const normalized = normalizeAutoSyncConfig({ ...loadAutoSyncConfig(), ...config });
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTO_SYNC_CONFIG_KEY, JSON.stringify(normalized));
    }
  } catch {
    /* Ignore storage errors. */
  }
  return normalized;
}

export interface AutoSyncTimerApi {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
}

const DEFAULT_TIMERS: AutoSyncTimerApi = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

export interface AutoSyncControllerOptions {
  getConfig: () => AutoSyncConfig;
  isConfigured: () => boolean;
  runSync: (reason: AutoSyncTriggerReason, ctx: AutoSyncRunContext) => Promise<AutoSyncRunOutcome>;
  timers?: AutoSyncTimerApi;
  isOnline?: () => boolean;
}

function defaultIsOnline(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

export class AutoSyncController {
  private readonly getConfig: () => AutoSyncConfig;
  private readonly isConfigured: () => boolean;
  private readonly runSync: (reason: AutoSyncTriggerReason, ctx: AutoSyncRunContext) => Promise<AutoSyncRunOutcome>;
  private readonly timers: AutoSyncTimerApi;
  private readonly checkOnline: () => boolean;

  private readonly dirtyPages = new Set<string>();
  private dirtyAll = false;
  private running = false;
  private runningPromise: Promise<void> | null = null;
  private rerunAfterCurrent = false;
  private conflictPaused = false;
  private pauseDepth = 0;
  private retryCount = 0;
  private consecutiveNoopPulls = 0;
  private lastVisibilityPullAt = 0;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffTimer: ReturnType<typeof setTimeout> | null = null;
  private pullTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private state: AutoSyncRuntimeState;
  private readonly listeners = new Set<() => void>();

  constructor(options: AutoSyncControllerOptions) {
    this.getConfig = options.getConfig;
    this.isConfigured = options.isConfigured;
    this.runSync = options.runSync;
    this.timers = options.timers ?? DEFAULT_TIMERS;
    this.checkOnline = options.isOnline ?? defaultIsOnline;
    this.state = {
      phase: this.getConfig().enabled ? 'idle' : 'disabled',
      dirtyCount: 0,
      nextSyncAt: null,
      lastAutoSyncAt: null,
      retryCount: 0,
      lastError: null,
      offline: !this.checkOnline(),
    };
  }

  getState(): AutoSyncRuntimeState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  private setState(patch: Partial<AutoSyncRuntimeState>) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private clearPushTimers() {
    if (this.debounceTimer !== null) {
      this.timers.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer !== null) {
      this.timers.clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    if (this.backoffTimer !== null) {
      this.timers.clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
  }

  private hasDirtyWork(): boolean {
    return this.dirtyAll || this.dirtyPages.size > 0;
  }

  private dirtyCount(): number {
    if (this.dirtyPages.size > 0) return this.dirtyPages.size;
    return this.dirtyAll ? 1 : 0;
  }

  /** Called when settings change (e.g. toggling auto-sync or switching channels). */
  refreshConfig(options?: { resetChannelState?: boolean }): void {
    if (this.disposed) return;
    const resetChannelState = Boolean(options?.resetChannelState);
    if (resetChannelState) {
      this.conflictPaused = false;
      this.retryCount = 0;
      this.consecutiveNoopPulls = 0;
      this.lastVisibilityPullAt = 0;
      this.rerunAfterCurrent = false;
      this.clearPushTimers();
    }
    const cfg = this.getConfig();
    if (!cfg.enabled || !this.isConfigured()) {
      this.clearPushTimers();
      this.stopPeriodicPull();
      this.conflictPaused = false;
      this.retryCount = 0;
      this.rerunAfterCurrent = false;
      this.setState({
        phase: !cfg.enabled ? 'disabled' : 'idle',
        nextSyncAt: null,
        retryCount: 0,
        lastError: null,
        ...(resetChannelState ? { lastAutoSyncAt: null } : {}),
      });
      return;
    }
    this.schedulePeriodicPull();
    if (this.conflictPaused) {
      this.setState({ phase: 'conflict', nextSyncAt: null });
      return;
    }
    if (this.hasDirtyWork() && !this.running) {
      this.scheduleDebouncedPush();
    } else if (!this.running) {
      this.setState({
        phase: 'idle',
        nextSyncAt: null,
        ...(resetChannelState ? { lastAutoSyncAt: null, retryCount: 0, lastError: null } : {}),
      });
    } else if (resetChannelState) {
      this.setState({
        lastAutoSyncAt: null,
        retryCount: 0,
        lastError: null,
        nextSyncAt: null,
      });
    }
  }

  /** Called after a manual sync succeeds or conflicts are resolved. */
  notifyManualSyncSuccess(): void {
    this.dirtyPages.clear();
    this.dirtyAll = false;
    this.conflictPaused = false;
    this.retryCount = 0;
    this.consecutiveNoopPulls = 0;
    this.clearPushTimers();
    const cfg = this.getConfig();
    this.setState({
      phase: cfg.enabled ? 'idle' : 'disabled',
      dirtyCount: 0,
      nextSyncAt: null,
      retryCount: 0,
      lastError: null,
      lastAutoSyncAt: this.timers.now(),
      offline: !this.checkOnline(),
    });
  }

  /** Notify network online/offline transitions cleanly without triggering false error alerts. */
  setOffline(offline: boolean): void {
    if (this.disposed) return;
    if (offline) {
      this.clearPushTimers();
      this.setState({
        offline: true,
        phase: this.conflictPaused
          ? 'conflict'
          : !this.getConfig().enabled
            ? 'disabled'
            : this.hasDirtyWork()
              ? 'pending'
              : 'idle',
        nextSyncAt: null,
      });
      return;
    }
    const wasOffline = Boolean(this.state.offline);
    this.setState({ offline: false });
    if (wasOffline && this.getConfig().enabled && this.isConfigured() && !this.conflictPaused) {
      this.consecutiveNoopPulls = 0;
      if (this.hasDirtyWork()) {
        void this.executeSync('online');
      } else {
        this.schedulePeriodicPull();
      }
    }
  }

  /** Temporarily pause scheduled/blur auto-sync (ref-counted, e.g. during bulk imports). */
  pause(): () => void {
    this.pauseDepth += 1;
    this.clearPushTimers();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pauseDepth = Math.max(0, this.pauseDepth - 1);
      if (this.pauseDepth === 0 && !this.disposed && !this.conflictPaused && !this.running) {
        const cfg = this.getConfig();
        if (cfg.enabled && this.isConfigured() && this.hasDirtyWork()) {
          this.scheduleDebouncedPush();
        }
      }
    };
  }

  /** Called whenever local IndexedDB commits note changes. */
  markDirty(pageIds?: string[]): void {
    if (this.disposed) return;
    this.consecutiveNoopPulls = 0;
    if (pageIds && pageIds.length > 0) {
      for (const id of pageIds) {
        if (id) this.dirtyPages.add(id);
      }
    } else {
      this.dirtyAll = true;
    }

    const cfg = this.getConfig();
    if (!cfg.enabled || !this.isConfigured()) {
      this.setState({
        phase: cfg.enabled ? 'idle' : 'disabled',
        dirtyCount: this.dirtyCount(),
      });
      return;
    }
    if (this.conflictPaused) {
      this.setState({ phase: 'conflict', dirtyCount: this.dirtyCount(), nextSyncAt: null });
      return;
    }
    if (!this.checkOnline()) {
      this.setState({
        phase: 'pending',
        dirtyCount: this.dirtyCount(),
        nextSyncAt: null,
        offline: true,
      });
      return;
    }
    if (this.pauseDepth > 0) {
      this.setState({ dirtyCount: this.dirtyCount(), nextSyncAt: null });
      return;
    }
    if (this.running) {
      this.rerunAfterCurrent = true;
      this.setState({ dirtyCount: this.dirtyCount() });
      return;
    }
    this.scheduleDebouncedPush();
  }

  private scheduleDebouncedPush(): void {
    const cfg = this.getConfig();
    const now = this.timers.now();
    if (this.debounceTimer !== null) {
      this.timers.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.backoffTimer !== null) {
      this.timers.clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }

    this.debounceTimer = this.timers.setTimeout(() => {
      this.debounceTimer = null;
      void this.executeSync('debounce');
    }, cfg.idleDebounceMs);

    if (this.maxWaitTimer === null) {
      this.maxWaitTimer = this.timers.setTimeout(() => {
        this.maxWaitTimer = null;
        void this.executeSync('max-wait');
      }, cfg.maxWaitMs);
    }

    this.setState({
      phase: 'pending',
      dirtyCount: this.dirtyCount(),
      nextSyncAt: now + cfg.idleDebounceMs,
      lastError: null,
      offline: false,
    });
  }

  /** Flush pending dirty changes immediately (e.g. on page switch or window blur). */
  async flushNow(reason: AutoSyncTriggerReason = 'blur'): Promise<void> {
    if (this.disposed || this.pauseDepth > 0) return;
    const cfg = this.getConfig();
    if (!cfg.enabled || !this.isConfigured() || this.conflictPaused) return;
    if (reason === 'blur' && !cfg.syncOnBlur) return;
    if (reason === 'page-switch' && !cfg.syncOnBlur) return;
    if (!this.hasDirtyWork() && reason !== 'startup' && reason !== 'interval' && reason !== 'online') return;
    await this.executeSync(reason);
  }

  /** Cooldown-protected pull when the user returns to the window. */
  async pullOnWindowVisible(): Promise<void> {
    if (this.disposed || this.pauseDepth > 0) return;
    const cfg = this.getConfig();
    if (!cfg.enabled || !this.isConfigured() || this.conflictPaused || !this.checkOnline()) return;
    const now = this.timers.now();
    if (!this.hasDirtyWork() && now - this.lastVisibilityPullAt < VISIBILITY_PULL_COOLDOWN_MS) {
      return;
    }
    this.lastVisibilityPullAt = now;
    await this.executeSync('interval');
  }

  /**
   * Graceful shutdown flush for desktop window close:
   * if a sync is already running or dirty edits exist, wait up to `timeoutMs`
   * so recent edits reach the cloud without blocking window close indefinitely.
   */
  async flushBeforeClose(timeoutMs = 2_000): Promise<boolean> {
    if (this.disposed || !this.getConfig().enabled || !this.isConfigured() || this.conflictPaused || !this.checkOnline()) {
      return true;
    }
    if (!this.running && !this.hasDirtyWork()) return true;
    const work = this.running && this.runningPromise
      ? this.runningPromise
      : this.executeSync('close');
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        work.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = this.timers.setTimeout(() => resolve(false), Math.max(200, timeoutMs));
        }),
      ]);
      return result;
    } finally {
      if (timer !== null) this.timers.clearTimeout(timer);
    }
  }

  private nextAdaptivePullMs(baseMs: number): number {
    const idx = Math.min(this.consecutiveNoopPulls, ADAPTIVE_PULL_MULTIPLIERS.length - 1);
    return Math.min(MAX_ADAPTIVE_PULL_MS, baseMs * ADAPTIVE_PULL_MULTIPLIERS[idx]);
  }

  private schedulePeriodicPull(): void {
    this.stopPeriodicPull();
    const cfg = this.getConfig();
    if (!cfg.enabled || this.disposed) return;
    const delay = this.nextAdaptivePullMs(cfg.pullIntervalMs);
    this.pullTimer = this.timers.setTimeout(() => {
      this.pullTimer = null;
      void this.executeSync('interval').finally(() => {
        if (!this.disposed && this.getConfig().enabled) {
          this.schedulePeriodicPull();
        }
      });
    }, delay);
  }

  private stopPeriodicPull(): void {
    if (this.pullTimer !== null) {
      this.timers.clearTimeout(this.pullTimer);
      this.pullTimer = null;
    }
  }

  private async executeSync(reason: AutoSyncTriggerReason): Promise<void> {
    if (this.disposed || this.pauseDepth > 0) return;
    const cfg = this.getConfig();
    if (!cfg.enabled || !this.isConfigured() || this.conflictPaused) return;
    if (!this.checkOnline()) {
      this.setState({
        offline: true,
        phase: this.hasDirtyWork() ? 'pending' : 'idle',
        nextSyncAt: null,
      });
      return;
    }
    if (this.running) {
      if (this.hasDirtyWork()) this.rerunAfterCurrent = true;
      return;
    }

    this.clearPushTimers();
    this.running = true;
    this.rerunAfterCurrent = false;

    const snapshotDirtyPages = Array.from(this.dirtyPages);
    const snapshotDirtyAll = this.dirtyAll;
    const hadLocalDirty = snapshotDirtyAll || snapshotDirtyPages.length > 0;
    this.dirtyPages.clear();
    this.dirtyAll = false;

    this.setState({
      phase: 'syncing',
      dirtyCount: 0,
      nextSyncAt: null,
      offline: false,
    });

    const run = (async () => {
      let outcome: AutoSyncRunOutcome;
      try {
        outcome = await this.runSync(reason, {
          hasLocalDirty: hadLocalDirty,
          dirtyPageIds: snapshotDirtyPages,
        });
      } catch (err) {
        outcome = {
          status: 'error',
          message: err instanceof Error ? err.message : String(err),
        };
      }

      this.running = false;
      this.runningPromise = null;
      if (this.disposed) return;

      if (outcome.status === 'success') {
        this.retryCount = 0;
        if (!hadLocalDirty && outcome.syncStatus === 'noop') {
          this.consecutiveNoopPulls = Math.min(this.consecutiveNoopPulls + 1, ADAPTIVE_PULL_MULTIPLIERS.length - 1);
        } else {
          this.consecutiveNoopPulls = 0;
        }
        this.lastVisibilityPullAt = this.timers.now();
        this.setState({
          phase: this.hasDirtyWork() ? 'pending' : 'idle',
          dirtyCount: this.dirtyCount(),
          nextSyncAt: null,
          retryCount: 0,
          lastError: null,
          lastAutoSyncAt: this.timers.now(),
          offline: false,
        });
        if (this.rerunAfterCurrent || this.hasDirtyWork()) {
          this.rerunAfterCurrent = false;
          this.scheduleDebouncedPush();
        }
        return;
      }

      // Restore dirty markers so unsynced changes are never dropped.
      for (const id of snapshotDirtyPages) this.dirtyPages.add(id);
      if (snapshotDirtyAll) this.dirtyAll = true;

      if (outcome.status === 'conflict') {
        this.conflictPaused = true;
        this.retryCount = 0;
        this.setState({
          phase: 'conflict',
          dirtyCount: this.dirtyCount(),
          nextSyncAt: null,
          retryCount: 0,
          lastError: outcome.message ?? '检测到多端冲突，请在设置中手动处理',
        });
        return;
      }

      if (outcome.status === 'unconfigured' || outcome.status === 'cancelled') {
        this.setState({
          phase: this.hasDirtyWork() ? 'pending' : 'idle',
          dirtyCount: this.dirtyCount(),
          nextSyncAt: null,
        });
        return;
      }

      // If network went offline mid-flight, stay calm instead of flashing error backoff.
      if (!this.checkOnline()) {
        this.setState({
          offline: true,
          phase: this.hasDirtyWork() ? 'pending' : 'idle',
          dirtyCount: this.dirtyCount(),
          nextSyncAt: null,
          lastError: null,
        });
        return;
      }

      // Transient busy/error: schedule exponential backoff retry.
      const delayMs = BACKOFF_STEPS_MS[Math.min(this.retryCount, BACKOFF_STEPS_MS.length - 1)];
      this.retryCount += 1;
      this.backoffTimer = this.timers.setTimeout(() => {
        this.backoffTimer = null;
        void this.executeSync('retry');
      }, delayMs);
      this.setState({
        phase: 'backoff',
        dirtyCount: this.dirtyCount(),
        nextSyncAt: this.timers.now() + delayMs,
        retryCount: this.retryCount,
        lastError: outcome.message ?? '后台同步失败，稍后自动重试',
      });
    })();

    this.runningPromise = run;
    await run;
  }

  dispose(): void {
    this.disposed = true;
    this.clearPushTimers();
    this.stopPeriodicPull();
    this.listeners.clear();
  }
}

let singleton: AutoSyncController | null = null;
let runtimeCleanup: (() => void) | null = null;

export function getAutoSyncController(): AutoSyncController | null {
  return singleton;
}

export function getAutoSyncState(): AutoSyncRuntimeState {
  return singleton?.getState() ?? {
    phase: loadAutoSyncConfig().enabled ? 'idle' : 'disabled',
    dirtyCount: 0,
    nextSyncAt: null,
    lastAutoSyncAt: null,
    retryCount: 0,
    lastError: null,
  };
}

export function subscribeAutoSync(listener: () => void): () => void {
  if (!singleton) return () => {};
  return singleton.subscribe(listener);
}

export function notifyAutoSyncLocalWrite(pageIds?: string[]): void {
  singleton?.markDirty(pageIds);
}

export function notifyAutoSyncPageSwitch(): void {
  void singleton?.flushNow('page-switch');
}

export function notifyAutoSyncManualSuccess(): void {
  singleton?.notifyManualSyncSuccess();
}

export function refreshAutoSyncConfig(options?: { resetChannelState?: boolean }): void {
  singleton?.refreshConfig(options);
}

export function pauseAutoSync(): () => void {
  return singleton?.pause() ?? (() => {});
}

export async function flushAutoSyncBeforeClose(timeoutMs = 2_000): Promise<boolean> {
  if (!singleton) return true;
  return singleton.flushBeforeClose(timeoutMs);
}

export function initAutoSyncRuntime(options: {
  isConfigured: () => boolean;
  runSync: (reason: AutoSyncTriggerReason, ctx: AutoSyncRunContext) => Promise<AutoSyncRunOutcome>;
}): () => void {
  runtimeCleanup?.();
  const controller = new AutoSyncController({
    getConfig: loadAutoSyncConfig,
    isConfigured: options.isConfigured,
    runSync: options.runSync,
  });
  singleton = controller;
  controller.refreshConfig();

  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  if (loadAutoSyncConfig().enabled && loadAutoSyncConfig().syncOnStartup && options.isConfigured()) {
    startupTimer = globalThis.setTimeout(() => {
      startupTimer = null;
      void controller.flushNow('startup');
    }, 3_500);
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      void controller.flushNow('blur');
    } else if (document.visibilityState === 'visible') {
      void controller.pullOnWindowVisible();
    }
  };

  const onFocus = () => {
    void controller.pullOnWindowVisible();
  };

  const onBlur = () => {
    void controller.flushNow('blur');
  };

  const onBeforeUnload = () => {
    void controller.flushNow('blur');
  };

  const onOnline = () => {
    controller.setOffline(false);
  };

  const onOffline = () => {
    controller.setOffline(true);
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
  }

  const cleanup = () => {
    if (startupTimer !== null) {
      globalThis.clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    }
    controller.dispose();
    if (singleton === controller) singleton = null;
  };
  runtimeCleanup = cleanup;
  return cleanup;
}
