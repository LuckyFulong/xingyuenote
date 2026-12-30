import pkg from '../package.json' with { type: 'json' };
import * as db from './db.ts';
import { platformHttp } from './httpClient.ts';
import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, openExternalUrl, tauriInvoke } from './platform.ts';

const PACKAGE_VERSION = pkg.version;

export const GITHUB_OWNER = 'LuckyFulong';
export const GITHUB_REPO = 'xingyuenote';
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=15`;
export const DOMESTIC_DOWNLOAD_URL = 'https://wwbkm.lanzoue.com/b01jtst5ra';
export const DOMESTIC_DOWNLOAD_PASSCODE = 'd5yr';

const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = 'mynote.updater.lastAutoCheckAt';
const IGNORED_VERSION_KEY = 'mynote.updater.ignoredVersion';

export interface AppUpdateInfo {
  platform: 'desktop' | 'android';
  available: boolean;
  currentVersion: string;
  version: string;
  notes: string;
  releaseUrl: string;
  apkUrl?: string;
  apkName?: string;
  apkSize?: number;
}

export interface ApkDownloadProgress {
  status: 'idle' | 'downloading' | 'ready' | 'permission_required' | 'installing' | 'error';
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  error?: string;
  filePath?: string;
}

export interface AppUpdateBannerState {
  update: AppUpdateInfo | null;
  bannerVisible: boolean;
  modalOpen: boolean;
  busy: boolean;
  statusMessage: string;
  errorMessage: string;
  apkProgress: ApkDownloadProgress | null;
}

interface TauriUpdateCheckResult {
  available: boolean;
  currentVersion: string;
  version?: string | null;
  notes?: string | null;
  date?: string | null;
}

export interface GithubReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

export interface GithubReleaseItem {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GithubReleaseAsset[];
}

/**
 * Extract a clean semver tuple from tags like:
 * - "v1.0.1", "1.0.1"
 * - "android-v1.0.2", "desktop-v1.0.2", "pc-v1.0.2"
 */
export function parseReleaseVersion(raw: string): [number, number, number] | null {
  const match = String(raw || '').trim().match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function normalizeVersionLabel(raw: string): string {
  const parsed = parseReleaseVersion(raw);
  if (!parsed) return String(raw || '').trim().replace(/^v/i, '');
  return `${parsed[0]}.${parsed[1]}.${parsed[2]}`;
}

/** Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal. */
export function compareSemver(a: string, b: string): number {
  const pa = parseReleaseVersion(a);
  const pb = parseReleaseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Pick the newest non-draft, non-prerelease GitHub Release that contains an
 * Android `.apk` asset so PC-only releases never trigger Android update prompts
 * and Android-only releases (`android-v1.0.1`) work independently.
 */
export function findLatestAndroidApkRelease(
  releases: readonly GithubReleaseItem[],
  currentVersion: string,
): AppUpdateInfo {
  let best: {
    version: string;
    notes: string;
    releaseUrl: string;
    apkUrl: string;
    apkName: string;
    apkSize?: number;
  } | null = null;

  for (const rel of releases) {
    if (!rel || rel.draft || rel.prerelease) continue;
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const apkAssets = assets.filter(
      (a) => typeof a?.name === 'string'
        && a.name.toLowerCase().endsWith('.apk')
        && typeof a?.browser_download_url === 'string'
        && /^https:\/\//i.test(a.browser_download_url),
    );
    if (apkAssets.length === 0) continue;
    const preferredApk = apkAssets.find((a) => /universal|release/i.test(a.name || '')) ?? apkAssets[0];
    const rawTag = rel.tag_name || rel.name || '';
    const normalized = normalizeVersionLabel(rawTag);
    if (!parseReleaseVersion(normalized)) continue;
    if (!best || compareSemver(normalized, best.version) > 0) {
      best = {
        version: normalized,
        notes: (rel.body || '').trim(),
        releaseUrl: rel.html_url || GITHUB_RELEASES_PAGE,
        apkUrl: preferredApk.browser_download_url!,
        apkName: preferredApk.name || `xingyuenote-${normalized}.apk`,
        apkSize: typeof preferredApk.size === 'number' ? preferredApk.size : undefined,
      };
    }
  }

  const currentNorm = normalizeVersionLabel(currentVersion);
  if (!best || compareSemver(best.version, currentNorm) <= 0) {
    return {
      platform: 'android',
      available: false,
      currentVersion: currentNorm,
      version: best?.version ?? currentNorm,
      notes: best?.notes ?? '',
      releaseUrl: best?.releaseUrl ?? GITHUB_RELEASES_PAGE,
    };
  }

  return {
    platform: 'android',
    available: true,
    currentVersion: currentNorm,
    version: best.version,
    notes: best.notes,
    releaseUrl: best.releaseUrl,
    apkUrl: best.apkUrl,
    apkName: best.apkName,
    apkSize: best.apkSize,
  };
}

export function canCheckAppUpdates(): boolean {
  return isTauriRuntime() || isCapacitorRuntime();
}

export async function checkForAppUpdate(): Promise<AppUpdateInfo> {
  if (isTauriRuntime()) {
    const res = await tauriInvoke<TauriUpdateCheckResult>('check_for_updates');
    const current = normalizeVersionLabel(res.currentVersion || PACKAGE_VERSION);
    const next = res.version ? normalizeVersionLabel(res.version) : current;
    return {
      platform: 'desktop',
      available: Boolean(res.available && res.version),
      currentVersion: current,
      version: next,
      notes: (res.notes || '').trim(),
      releaseUrl: GITHUB_RELEASES_PAGE,
    };
  }

  if (isCapacitorRuntime()) {
    const res = await platformHttp(GITHUB_RELEASES_API, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'XingYueNote-Android-Updater',
      },
      timeoutMs: 15_000,
    });
    if (!res.ok) {
      throw new Error(`无法连接 GitHub Releases（HTTP ${res.status}）`);
    }
    const parsed = JSON.parse(res.text || '[]') as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('GitHub Releases 返回数据格式异常');
    }
    return findLatestAndroidApkRelease(parsed as GithubReleaseItem[], PACKAGE_VERSION);
  }

  return {
    platform: 'desktop',
    available: false,
    currentVersion: normalizeVersionLabel(PACKAGE_VERSION),
    version: normalizeVersionLabel(PACKAGE_VERSION),
    notes: '',
    releaseUrl: GITHUB_RELEASES_PAGE,
  };
}

function readIgnoredVersion(): string {
  try {
    return localStorage.getItem(IGNORED_VERSION_KEY) || '';
  } catch {
    return '';
  }
}

function writeIgnoredVersion(version: string): void {
  try {
    if (version) localStorage.setItem(IGNORED_VERSION_KEY, version);
    else localStorage.removeItem(IGNORED_VERSION_KEY);
  } catch {
    /* ignore */
  }
}

function shouldRunSilentAutoCheck(now = Date.now()): boolean {
  try {
    const last = Number(localStorage.getItem(LAST_CHECK_KEY) || '0');
    if (Number.isFinite(last) && last > 0 && now - last < AUTO_CHECK_INTERVAL_MS) {
      return false;
    }
  } catch {
    /* ignore */
  }
  return true;
}

function markSilentAutoCheckRan(now = Date.now()): void {
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(now));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Shared UI state singleton (works across PC & Android)              */
/* ------------------------------------------------------------------ */

let uiState: AppUpdateBannerState = {
  update: null,
  bannerVisible: false,
  modalOpen: false,
  busy: false,
  statusMessage: '',
  errorMessage: '',
  apkProgress: null,
};

const listeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let startupScheduled = false;

function emit() {
  listeners.forEach((fn) => fn());
}

function setUiState(patch: Partial<AppUpdateBannerState>) {
  uiState = { ...uiState, ...patch };
  emit();
}

export function getAppUpdateState(): AppUpdateBannerState {
  return uiState;
}

export function subscribeAppUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function stopApkProgressPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function dismissUpdateBanner(): void {
  setUiState({ bannerVisible: false });
}

export function ignoreCurrentUpdateVersion(): void {
  if (uiState.update?.version) {
    writeIgnoredVersion(uiState.update.version);
  }
  setUiState({ bannerVisible: false, modalOpen: false });
}

export function openUpdateModal(update?: AppUpdateInfo): void {
  setUiState({
    ...(update ? { update } : {}),
    modalOpen: true,
    bannerVisible: false,
    errorMessage: '',
    statusMessage: '',
  });
}

export function closeUpdateModal(): void {
  if (uiState.busy) return;
  stopApkProgressPolling();
  setUiState({ modalOpen: false, errorMessage: '', statusMessage: '' });
}

/**
 * Run a silent background update check once per 24 hours shortly after launch.
 * Never throws or interrupts the user on network failures.
 */
export function scheduleSilentStartupUpdateCheck(delayMs = 5_000): () => void {
  if (startupScheduled || !canCheckAppUpdates()) return () => {};
  if (!shouldRunSilentAutoCheck()) return () => {};
  startupScheduled = true;

  const timer = setTimeout(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void checkForAppUpdate()
      .then((info) => {
        markSilentAutoCheckRan();
        if (!info.available) return;
        if (readIgnoredVersion() === info.version) return;
        setUiState({
          update: info,
          bannerVisible: true,
        });
      })
      .catch(() => {
        /* Silent failure on background startup check; do not consume 24h cooldown */
      });
  }, delayMs);

  return () => {
    clearTimeout(timer);
  };
}

/**
 * Start downloading & installing the active update (PC Tauri or Android APK).
 */
export async function startActiveUpdateInstall(): Promise<void> {
  const info = uiState.update;
  if (!info || !info.available || uiState.busy) return;

  if (info.platform === 'desktop' && isTauriRuntime()) {
    setUiState({
      busy: true,
      errorMessage: '',
      statusMessage: '正在保存未写入的笔记并下载更新…',
    });
    try {
      await db.flush();
      await tauriInvoke<void>('install_update');
      setUiState({
        busy: false,
        statusMessage: '更新已安装，应用即将自动重启…',
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setUiState({
        busy: false,
        statusMessage: '',
        errorMessage: `应用内下载安装失败：${msg}`,
      });
    }
    return;
  }

  if (info.platform === 'android' && isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    if (!info.apkUrl) {
      await openExternalUrl(info.releaseUrl || GITHUB_RELEASES_PAGE);
      return;
    }
    if (!plugin || typeof plugin.downloadAndInstallApk !== 'function') {
      await openExternalUrl(info.apkUrl);
      return;
    }

    setUiState({
      busy: true,
      errorMessage: '',
      statusMessage: '正在连接官方下载源…',
      apkProgress: {
        status: 'downloading',
        downloadedBytes: 0,
        totalBytes: info.apkSize ?? 0,
        percent: 0,
      },
    });

    stopApkProgressPolling();
    if (typeof plugin.getApkDownloadStatus === 'function') {
      pollTimer = setInterval(() => {
        void plugin.getApkDownloadStatus?.().then((st) => {
          if (!st) return;
          if (st.status === 'downloading') {
            setUiState({
              apkProgress: st,
              statusMessage: st.totalBytes > 0
                ? `正在下载安装包… ${st.percent}%`
                : '正在下载安装包…',
            });
          }
        }).catch(() => {});
      }, 250);
    }

    try {
      await db.flush();
      const res = await plugin.downloadAndInstallApk({
        url: info.apkUrl,
        version: info.version,
      });
      stopApkProgressPolling();
      if (res.status === 'permission_required') {
        setUiState({
          busy: false,
          apkProgress: res,
          statusMessage: '安装包已下载完成。请在系统设置中开启「允许安装未知来源应用」，返回后点击「继续安装」。',
          errorMessage: '',
        });
        return;
      }
      setUiState({
        busy: false,
        apkProgress: res,
        statusMessage: '已拉起系统安装界面，请确认安装以完成升级。',
        errorMessage: '',
      });
    } catch (error) {
      stopApkProgressPolling();
      const msg = error instanceof Error ? error.message : String(error);
      setUiState({
        busy: false,
        statusMessage: '',
        errorMessage: msg === '已取消下载' ? '已取消下载' : `应用内下载失败：${msg}`,
        apkProgress: null,
      });
    }
  }
}

export async function resumeAndroidApkInstall(): Promise<void> {
  const plugin = getMynoteNativePlugin();
  if (!plugin || typeof plugin.installDownloadedApk !== 'function') return;
  try {
    const res = await plugin.installDownloadedApk();
    if (res.status === 'permission_required') {
      setUiState({
        apkProgress: res,
        statusMessage: '仍需在系统设置中开启「允许安装未知来源应用」，开启后返回再点「继续安装」。',
        errorMessage: '',
      });
      return;
    }
    setUiState({
      apkProgress: res,
      statusMessage: '已拉起系统安装界面，请确认安装以完成升级。',
      errorMessage: '',
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    setUiState({
      errorMessage: `无法拉起安装界面：${msg}`,
    });
  }
}

export async function cancelAndroidApkDownload(): Promise<void> {
  const plugin = getMynoteNativePlugin();
  stopApkProgressPolling();
  try {
    await plugin?.cancelApkDownload?.();
  } catch {
    /* ignore */
  }
  setUiState({
    busy: false,
    statusMessage: '已取消下载',
    apkProgress: null,
  });
}

export async function openUpdateFallbackInBrowser(): Promise<void> {
  const info = uiState.update;
  const target = info?.apkUrl || info?.releaseUrl || GITHUB_RELEASES_PAGE;
  await openExternalUrl(target);
}

/**
 * Copy the Lanzouyun folder passcode (best-effort) and open the fixed domestic
 * download folder in the system browser so users in mainland China can grab
 * the latest installer without needing GitHub access.
 */
export async function openDomesticDownloadPage(): Promise<boolean> {
  let copied = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(DOMESTIC_DOWNLOAD_PASSCODE);
      copied = true;
    }
  } catch {
    /* ignore clipboard permission issues */
  }
  await openExternalUrl(DOMESTIC_DOWNLOAD_URL);
  return copied;
}
