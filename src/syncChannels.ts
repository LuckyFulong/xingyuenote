import {
  loadWebDavConfig,
  type WebDavConfig,
} from './cloudSync.ts';
import {
  loadOneDriveConfig,
  type OneDriveConfig,
} from './cloudProviders.ts';
import {
  loadLocalFolderSyncConfig,
  type LocalFolderSyncConfig,
} from './localFolderSync.ts';
import {
  isLanSyncConfigured,
  loadLanSyncConfig,
  type LanSyncConfig,
} from './lanSync.ts';
import { isTauriRuntime } from './platform.ts';
import type { SyncChannel } from './syncCoordinator.ts';

export const SYNC_CHANNEL_KEY = 'mynote.sync.activeChannel';
export const SYNC_ENABLED_KEY = 'mynote.sync.enabled';
export const SYNC_CHANNELS: readonly SyncChannel[] = ['webdav', 'onedrive', 'localfolder', 'lan'];

export interface SyncChannelConfigs {
  webdav: WebDavConfig;
  oneDrive: OneDriveConfig;
  localFolder: LocalFolderSyncConfig;
  lan: LanSyncConfig;
}

export function readActiveSyncChannel(): SyncChannel {
  try {
    const value = localStorage.getItem(SYNC_CHANNEL_KEY);
    if (value === 'gdrive') return 'onedrive';
    if (SYNC_CHANNELS.includes(value as SyncChannel)) return value as SyncChannel;
  } catch { /* localStorage may be unavailable. */ }
  return 'webdav';
}

export const SYNC_SETTINGS_CHANGED_EVENT = 'mynote-sync-settings-changed';

export function emitSyncSettingsChanged(): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SYNC_SETTINGS_CHANGED_EVENT));
    }
  } catch { /* ignore */ }
}

export function saveActiveSyncChannel(channel: SyncChannel): void {
  try {
    localStorage.setItem(SYNC_CHANNEL_KEY, channel);
  } catch { /* localStorage may be unavailable. */ }
  emitSyncSettingsChanged();
}

export function loadSyncChannelConfigs(): SyncChannelConfigs {
  return {
    webdav: loadWebDavConfig(),
    oneDrive: loadOneDriveConfig(),
    localFolder: loadLocalFolderSyncConfig(),
    lan: loadLanSyncConfig(),
  };
}

/**
 * Whether the selected channel has enough stored setup to attempt a sync.
 * We never fall back to another channel: the user-visible "立即同步" and the
 * list pull gesture must operate on the same explicitly active channel.
 */
export function isSyncChannelConfigured(channel: SyncChannel, configs: SyncChannelConfigs): boolean {
  if (channel === 'onedrive') {
    return Boolean(configs.oneDrive.accessToken || configs.oneDrive.refreshToken);
  }
  if (channel === 'localfolder') {
    return Boolean(configs.localFolder.rootDir.trim());
  }
  if (channel === 'lan') {
    if (isTauriRuntime()) return true;
    return isLanSyncConfigured(configs.lan);
  }
  return Boolean(configs.webdav.endpoint.trim());
}

/**
 * Master toggle for multi-device sync. Defaults to false (local-only mode) for
 * fresh installations, while preserving true for existing users who already
 * configured a cloud sync channel before this toggle existed.
 */
export function readSyncEnabled(): boolean {
  try {
    const raw = localStorage.getItem(SYNC_ENABLED_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch { /* localStorage may be unavailable. */ }
  const configs = loadSyncChannelConfigs();
  const active = readActiveSyncChannel();
  return isSyncChannelConfigured(active, configs);
}

export function saveSyncEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SYNC_ENABLED_KEY, enabled ? '1' : '0');
  } catch { /* localStorage may be unavailable. */ }
  emitSyncSettingsChanged();
}

export function syncChannelUnconfiguredMessage(channel: SyncChannel): string {
  if (channel === 'onedrive') return '尚未登录 OneDrive，请先完成授权';
  if (channel === 'localfolder') return '尚未绑定 OneDrive 本地同步目录，请先在设置中定位或选择目录';
  if (channel === 'lan') return '尚未配对局域网电脑，请先扫描或输入配对码完成绑定';
  return '尚未配置 WebDAV 地址，请先填写并保存同步配置';
}

export function getActiveSyncSetup(): { channel: SyncChannel; configured: boolean } {
  const channel = readActiveSyncChannel();
  return { channel, configured: isSyncChannelConfigured(channel, loadSyncChannelConfigs()) };
}

export function isCloudSyncActive(): boolean {
  return readSyncEnabled() && getActiveSyncSetup().configured;
}
