import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, tauriInvoke } from './platform.ts';

export const WEBDAV_PASSWORD_SECURE_KEY = 'mynote.webdav.password';
export const ONEDRIVE_TOKENS_SECURE_KEY = 'mynote.onedrive.tokens';
export const ONENOTE_TOKENS_SECURE_KEY = 'mynote.onenote.tokens';
export const AI_API_KEY_SECURE_KEY = 'mynote.ai.apiKey.v1';
export const LAN_AUTH_TOKEN_SECURE_KEY = 'mynote.lan.authToken';
export const LAN_SYNC_KEY_SECURE_KEY = 'mynote.lan.syncKey';

export const SECURE_STORAGE_KEYS = [
  WEBDAV_PASSWORD_SECURE_KEY,
  ONEDRIVE_TOKENS_SECURE_KEY,
  ONENOTE_TOKENS_SECURE_KEY,
  AI_API_KEY_SECURE_KEY,
  LAN_AUTH_TOKEN_SECURE_KEY,
  LAN_SYNC_KEY_SECURE_KEY,
] as const;

const memory = new Map<string, string>();
const pendingWrites = new Set<Promise<void>>();

function trackNativeWrite(key: string, op: () => Promise<unknown>): void {
  const work = (async () => {
    try {
      await op();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        await op();
      } catch (err) {
        console.warn('[mynote] secureStore write failed for', key, err);
      }
    }
  })();
  pendingWrites.add(work);
  void work.finally(() => {
    pendingWrites.delete(work);
  });
}

export async function flushSecureStore(): Promise<void> {
  if (pendingWrites.size === 0) return;
  await Promise.allSettled([...pendingWrites]);
}

export function hasNativeSecureStore(): boolean {
  if (isTauriRuntime()) return true;
  if (!isCapacitorRuntime()) return false;
  const plugin = getMynoteNativePlugin();
  return Boolean(plugin && typeof plugin.secureSet === 'function' && typeof plugin.secureGet === 'function');
}

export function getSecureItem(key: string): string | null {
  return memory.get(key) ?? null;
}

export function setSecureItem(key: string, value: string | null | undefined): void {
  const next = value ?? '';
  if (next) memory.set(key, next);
  else memory.delete(key);
  if (isTauriRuntime()) {
    if (next) {
      trackNativeWrite(key, () => tauriInvoke('secure_set', { key, value: next }));
    } else {
      trackNativeWrite(key, () => tauriInvoke('secure_remove', { key }));
    }
    return;
  }
  if (!hasNativeSecureStore()) return;
  const plugin = getMynoteNativePlugin();
  if (!plugin) return;
  if (next && typeof plugin.secureSet === 'function') {
    const secureSet = plugin.secureSet.bind(plugin);
    trackNativeWrite(key, () => secureSet({ key, value: next }));
  } else if (!next && typeof plugin.secureRemove === 'function') {
    const secureRemove = plugin.secureRemove.bind(plugin);
    trackNativeWrite(key, () => secureRemove({ key }));
  }
}

export function removeSecureItem(key: string): void {
  setSecureItem(key, null);
}

export async function hydrateSecureStore(keys: readonly string[]): Promise<void> {
  if (isTauriRuntime()) {
    await Promise.all(keys.map(async (key) => {
      try {
        const value = await tauriInvoke<string | null>('secure_get', { key });
        if (typeof value === 'string' && value) memory.set(key, value);
        else memory.delete(key);
      } catch {
        /* Secure storage is best-effort on startup; callers fall back to session/local values. */
      }
    }));
    return;
  }
  if (!hasNativeSecureStore()) return;
  const plugin = getMynoteNativePlugin();
  const secureGet = plugin?.secureGet;
  if (!plugin || typeof secureGet !== 'function') return;
  await Promise.all(keys.map(async (key) => {
    try {
      const result = await secureGet.call(plugin, { key });
      if (result && typeof result.value === 'string' && result.value) memory.set(key, result.value);
      else memory.delete(key);
    } catch {
      /* Secure storage is best-effort on startup; callers fall back to session/local values. */
    }
  }));
}
