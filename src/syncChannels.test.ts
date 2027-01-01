import assert from 'node:assert/strict';
import test from 'node:test';
import type { WebDavConfig } from './cloudSync.ts';
import type { OneDriveConfig } from './cloudProviders.ts';
import type { LocalFolderSyncConfig } from './localFolderSync.ts';
import type { LanSyncConfig } from './lanSync.ts';
import {
  getActiveSyncSetup,
  isCloudSyncActive,
  isSyncChannelConfigured,
  readActiveSyncChannel,
  readSyncEnabled,
  saveActiveSyncChannel,
  saveSyncEnabled,
  type SyncChannelConfigs,
} from './syncChannels.ts';

function installStorage() {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const previousLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const previousSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const memory = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memory(local) });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: memory(session) });
  return {
    local,
    restore() {
      if (previousLocal) Object.defineProperty(globalThis, 'localStorage', previousLocal);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
      if (previousSession) Object.defineProperty(globalThis, 'sessionStorage', previousSession);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    },
  };
}

function configs(overrides: {
  webdav?: Partial<WebDavConfig>;
  oneDrive?: Partial<OneDriveConfig>;
  localFolder?: Partial<LocalFolderSyncConfig>;
  lan?: Partial<LanSyncConfig>;
} = {}): SyncChannelConfigs {
  return {
    webdav: {
      provider: 'webdav',
      syncMode: 'incremental',
      endpoint: '',
      username: '',
      password: '',
      remotePath: '/mynote/v2',
      deviceId: 'dev-webdav',
      ...overrides.webdav,
    },
    oneDrive: {
      clientId: 'client-id',
      redirectUri: 'http://localhost/',
      remoteFolder: 'vault',
      deviceId: 'dev-onedrive',
      ...overrides.oneDrive,
    },
    localFolder: {
      rootDir: '',
      deviceId: 'dev-localfolder',
      ...overrides.localFolder,
    },
    lan: {
      hostUrl: '',
      authToken: '',
      hostName: '',
      deviceId: 'dev-lan',
      ...overrides.lan,
    },
  };
}

test('active sync channel round-trips through storage with a WebDAV default', () => {
  const storage = installStorage();
  try {
    assert.equal(readActiveSyncChannel(), 'webdav');
    saveActiveSyncChannel('onedrive');
    assert.equal(readActiveSyncChannel(), 'onedrive');
    saveActiveSyncChannel('localfolder');
    assert.equal(readActiveSyncChannel(), 'localfolder');
    saveActiveSyncChannel('lan');
    assert.equal(readActiveSyncChannel(), 'lan');
    storage.local.set('mynote.sync.activeChannel', 'gdrive');
    assert.equal(readActiveSyncChannel(), 'onedrive');
    storage.local.set('mynote.sync.activeChannel', 'invalid');
    assert.equal(readActiveSyncChannel(), 'webdav');
  } finally {
    storage.restore();
  }
});

test('configured checks use actual credentials and never imply another channel', () => {
  assert.equal(isSyncChannelConfigured('webdav', configs()), false);
  assert.equal(isSyncChannelConfigured('webdav', configs({ webdav: { endpoint: 'https://dav.example.com' } })), true);
  assert.equal(isSyncChannelConfigured('webdav', configs({ webdav: { endpoint: '   ' } })), false);

  assert.equal(isSyncChannelConfigured('onedrive', configs()), false);
  assert.equal(isSyncChannelConfigured('onedrive', configs({ oneDrive: { clientId: 'c', accountEmail: 'a@example.com' } })), false);
  assert.equal(isSyncChannelConfigured('onedrive', configs({ oneDrive: { accessToken: 'token' } })), true);
  assert.equal(isSyncChannelConfigured('onedrive', configs({ oneDrive: { refreshToken: 'refresh' } })), true);
});

test('active sync setup is evaluated only for the explicitly selected channel', () => {
  const storage = installStorage();
  try {
    // WebDAV is fully configured, but the selected channel is OneDrive without credentials.
    storage.local.set('mynote.webdav.v1', JSON.stringify({ endpoint: 'https://dav.example.com', remotePath: '/mynote/v2', deviceId: 'dev' }));
    storage.local.set('mynote.sync.activeChannel', 'onedrive');
    assert.deepEqual(getActiveSyncSetup(), { channel: 'onedrive', configured: false });

    storage.local.set('mynote.onedrive.v1', JSON.stringify({ refreshToken: 'rt', rememberTokens: true }));
    assert.deepEqual(getActiveSyncSetup(), { channel: 'onedrive', configured: true });
  } finally {
    storage.restore();
  }
});

test('multi-device sync master toggle defaults to local-only and respects explicit preference', () => {
  const storage = installStorage();
  try {
    // Fresh install with no channel configured defaults to local-only (false).
    assert.equal(readSyncEnabled(), false);
    assert.equal(isCloudSyncActive(), false);

    // Existing configured channel without explicit toggle defaults to true for backward compatibility.
    storage.local.set('mynote.sync.activeChannel', 'onedrive');
    storage.local.set('mynote.onedrive.v1', JSON.stringify({ refreshToken: 'rt', rememberTokens: true }));
    assert.equal(readSyncEnabled(), true);
    assert.equal(isCloudSyncActive(), true);

    // Explicitly turning sync off overrides configured credentials.
    saveSyncEnabled(false);
    assert.equal(readSyncEnabled(), false);
    assert.equal(isCloudSyncActive(), false);

    // Turning sync back on re-activates configured channel.
    saveSyncEnabled(true);
    assert.equal(readSyncEnabled(), true);
    assert.equal(isCloudSyncActive(), true);

    // Explicitly turning sync off also overrides a configured localfolder rootDir.
    storage.local.set('mynote.sync.activeChannel', 'localfolder');
    storage.local.set('mynote.localfolder.v1', JSON.stringify({ rootDir: 'C:\\Users\\demo\\OneDrive\\应用\\XingYueNote\\vault', deviceId: 'lf-1' }));
    saveSyncEnabled(false);
    assert.equal(readSyncEnabled(), false);
    assert.equal(isCloudSyncActive(), false);
  } finally {
    storage.restore();
  }
});
