import { platformHttp } from './httpClient.ts';
import { isCapacitorRuntime, isTauriRuntime, listenTauriEvent, tauriInvoke } from './platform.ts';

export interface PkceSession {
  provider: 'onedrive' | 'onenote';
  state: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret?: string;
  createdAt: number;
  tabId?: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

const PENDING_PKCE_KEY = 'mynote.oauth.pendingPkce';
const PENDING_CODE_KEY = 'mynote.oauth.pendingCode';
const TAB_ID_KEY = 'mynote.oauth.tabId';
const PKCE_TTL_MS = 10 * 60_000;

export function getOAuthTabId(): string | undefined {
  if (typeof sessionStorage === 'undefined') return undefined;
  try {
    let id = sessionStorage.getItem(TAB_ID_KEY);
    if (!id) {
      id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(TAB_ID_KEY, id);
    }
    return id;
  } catch {
    return undefined;
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function generatePkcePair(): Promise<{ verifier: string; challenge: string; state: string }> {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
    throw new Error('当前运行环境不支持安全随机或 SHA-256 摘要，无法发起 OAuth PKCE 授权');
  }
  const verifierBytes = new Uint8Array(48);
  const stateBytes = new Uint8Array(18);
  crypto.getRandomValues(verifierBytes);
  crypto.getRandomValues(stateBytes);
  const verifier = base64UrlEncode(verifierBytes);
  const state = base64UrlEncode(stateBytes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge, state };
}

export function defaultOAuthRedirectUri(): string {
  if (isCapacitorRuntime()) return 'xingyuenote://oauth/callback';
  if (isTauriRuntime()) return 'http://localhost/';
  if (typeof window === 'undefined') return 'http://localhost/';
  if (
    (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    && window.location.hostname !== 'tauri.localhost'
    && !window.location.hostname.endsWith('.localhost')
  ) {
    return `${window.location.origin}/`;
  }
  return 'http://localhost/';
}

export function savePendingPkceSession(session: PkceSession): void {
  try {
    const withTab: PkceSession = { ...session, tabId: session.tabId ?? getOAuthTabId() };
    localStorage.setItem(PENDING_PKCE_KEY, JSON.stringify(withTab));
  } catch { /* noop */ }
}

export function loadPendingPkceSession(): PkceSession | null {
  try {
    const raw = localStorage.getItem(PENDING_PKCE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PkceSession;
    if (!parsed?.codeVerifier || !parsed?.state || typeof parsed.createdAt !== 'number') {
      clearPendingPkceSession();
      return null;
    }
    if (Date.now() - parsed.createdAt > PKCE_TTL_MS) {
      clearPendingPkceSession();
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingPkceSession(): void {
  try {
    localStorage.removeItem(PENDING_PKCE_KEY);
  } catch { /* noop */ }
}

export function parseOAuthCallbackInput(input: string): {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
} {
  const trimmed = input.trim();
  if (!trimmed) return {};
  const hasSchemeUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  if (hasSchemeUrl || trimmed.includes('code=') || trimmed.includes('error=')) {
    try {
      const url = hasSchemeUrl
        ? new URL(trimmed)
        : new URL(`http://localhost/?${trimmed.replace(/^\?/, '')}`);
      const params = url.searchParams;
      return {
        code: params.get('code') ?? undefined,
        state: params.get('state') ?? undefined,
        error: params.get('error') ?? undefined,
        errorDescription: params.get('error_description') ?? undefined,
      };
    } catch {
      /* fall through to raw code */
    }
  }
  return { code: trimmed };
}

/**
 * Invoked early at app startup so OAuth redirect popups or same-tab redirects
 * deliver their `code` cleanly without losing the pending PKCE session.
 */
export function handleBootOAuthCallback(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const state = params.get('state');
  const error = params.get('error');
  const errorDescription = params.get('error_description');
  if (!code && !error) return;

  const pending = loadPendingPkceSession();
  if (!pending || !state || state !== pending.state) return;

  const payload = {
    type: 'mynote-oauth-callback',
    provider: pending.provider,
    code: code ?? undefined,
    state,
    error: error ?? undefined,
    errorDescription: errorDescription ?? undefined,
  };

  if (window.opener && window.opener !== window) {
    try {
      if (window.opener.location.origin === window.location.origin) {
        window.opener.postMessage(payload, window.location.origin);
        window.close();
        return;
      }
    } catch { /* fallback to storage */ }
  }

  try {
    localStorage.setItem(PENDING_CODE_KEY, JSON.stringify(payload));
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('code');
    cleanUrl.searchParams.delete('state');
    cleanUrl.searchParams.delete('session_state');
    cleanUrl.searchParams.delete('scope');
    cleanUrl.searchParams.delete('authuser');
    cleanUrl.searchParams.delete('prompt');
    cleanUrl.searchParams.delete('error');
    cleanUrl.searchParams.delete('error_description');
    window.history.replaceState({}, '', cleanUrl.toString());
  } catch { /* noop */ }
}

export function consumeBootOAuthCallback(expectedProvider?: 'onedrive' | 'onenote'): {
  provider: 'onedrive' | 'onenote';
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
} | null {
  try {
    const raw = localStorage.getItem(PENDING_CODE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      provider?: 'onedrive' | 'onenote';
      code?: string;
      state?: string;
      error?: string;
      errorDescription?: string;
    };
    if (!parsed?.provider) {
      localStorage.removeItem(PENDING_CODE_KEY);
      return null;
    }
    if (expectedProvider && parsed.provider !== expectedProvider) {
      return null;
    }
    localStorage.removeItem(PENDING_CODE_KEY);
    return parsed as {
      provider: 'onedrive' | 'onenote';
      code?: string;
      state?: string;
      error?: string;
      errorDescription?: string;
    };
  } catch {
    return null;
  }
}

const OAUTH_CLIENT_MODE_KEY = 'mynote.oauth.clientMode.v1';

interface OAuthTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

export interface OAuthLoopbackStartResult {
  listening: boolean;
  redirectUri: string;
  reason?: string;
}

export interface OAuthLoopbackCallbackPayload {
  callbackUrl: string;
  state: string;
}

type OAuthClientMode = 'spa' | 'native';

function readOAuthClientModeMap(): Record<string, OAuthClientMode> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(OAUTH_CLIENT_MODE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, OAuthClientMode> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === 'spa' || v === 'native') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function getCachedOAuthClientMode(clientId: string, origin?: string): OAuthClientMode | undefined {
  if (!clientId || !origin) return undefined;
  return readOAuthClientModeMap()[`${clientId}|${origin}`];
}

function setCachedOAuthClientMode(clientId: string, origin: string | undefined, mode: OAuthClientMode): void {
  if (typeof localStorage === 'undefined' || !clientId || !origin) return;
  try {
    const map = readOAuthClientModeMap();
    map[`${clientId}|${origin}`] = mode;
    localStorage.setItem(OAUTH_CLIENT_MODE_KEY, JSON.stringify(map));
  } catch { /* ignore storage failures */ }
}

function extractOriginHeader(redirectUri?: string): string | undefined {
  if (!redirectUri) return undefined;
  try {
    const parsed = new URL(redirectUri.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch { /* ignore invalid redirectUri */ }
  return undefined;
}

function isSpaOriginRequiredError(text: string): boolean {
  return /AADSTS90023(?!26)|Single-Page Application.*cross-origin|send the Origin header/i.test(text);
}

function isNativeOriginRejectedError(text: string): boolean {
  return /AADSTS9002326|Cross-origin token redemption is permitted only for the 'Single-Page Application'/i.test(text);
}

function isExpiredCodeError(text: string): boolean {
  return /AADSTS70000|code has expired|already redeemed/i.test(text);
}

function shouldSendOriginFirst(clientId: string, redirectUri?: string): boolean {
  const origin = extractOriginHeader(redirectUri);
  if (!origin) return false;
  const cached = getCachedOAuthClientMode(clientId, origin);
  if (cached) return cached === 'spa';
  if (!isTauriRuntime() && !isCapacitorRuntime()) return false;
  try {
    const parsed = new URL(redirectUri!.trim());
    // Default-port loopback URIs (e.g. http://localhost/) match Entra SPA registrations
    // (including XingYueNote's default Client ID); sending Origin on attempt #1 avoids
    // burning Microsoft's single-use authorization code on an AADSTS90023 rejection.
    return parsed.port === '';
  } catch {
    return false;
  }
}

function parseOAuthTokenJson(text: string): OAuthTokenResponse {
  try {
    return JSON.parse(text || '{}') as OAuthTokenResponse;
  } catch {
    return {};
  }
}

async function postOAuthTokenForm(
  tokenUrl: string,
  form: URLSearchParams,
  clientId: string,
  redirectUri?: string,
): Promise<{ res: Awaited<ReturnType<typeof platformHttp>>; data: OAuthTokenResponse }> {
  const body = form.toString();
  const origin = extractOriginHeader(redirectUri);
  const sendOrigin = shouldSendOriginFirst(clientId, redirectUri);
  const requestWithMode = (withOrigin: boolean) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    if (withOrigin) {
      headers.Origin = origin ?? 'http://localhost';
    }
    return platformHttp(tokenUrl, { method: 'POST', headers, body });
  };

  let res = await requestWithMode(sendOrigin);
  let data = parseOAuthTokenJson(res.text);
  const errText = data.error_description || data.error || res.text || '';

  if (!res.ok) {
    let flippedMode: OAuthClientMode | null = null;
    if (!sendOrigin && isSpaOriginRequiredError(errText)) {
      flippedMode = 'spa';
      setCachedOAuthClientMode(clientId, origin ?? 'http://localhost', 'spa');
      res = await requestWithMode(true);
      data = parseOAuthTokenJson(res.text);
    } else if (sendOrigin && isNativeOriginRejectedError(errText)) {
      flippedMode = 'native';
      setCachedOAuthClientMode(clientId, origin, 'native');
      res = await requestWithMode(false);
      data = parseOAuthTokenJson(res.text);
    }
    if (flippedMode && !res.ok) {
      const retryErrText = data.error_description || data.error || res.text || '';
      if (isExpiredCodeError(retryErrText)) {
        data = {
          ...data,
          error_description: '已自动适配微软应用类型，请再点击一次「登录微软账号」即可完成授权',
        };
      }
    }
  } else if (origin && (isTauriRuntime() || isCapacitorRuntime())) {
    setCachedOAuthClientMode(clientId, origin, sendOrigin ? 'spa' : 'native');
  }

  return { res, data };
}

export async function startDesktopOAuthLoopback(
  redirectUri: string,
  expectedState: string,
): Promise<OAuthLoopbackStartResult> {
  if (!isTauriRuntime()) {
    return { listening: false, redirectUri };
  }
  try {
    return await tauriInvoke<OAuthLoopbackStartResult>('start_oauth_loopback', {
      redirectUri,
      expectedState,
    });
  } catch (err) {
    return {
      listening: false,
      redirectUri,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function cancelDesktopOAuthLoopback(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await tauriInvoke('cancel_oauth_loopback');
  } catch { /* ignore */ }
}

export function listenDesktopOAuthLoopback(
  handler: (payload: OAuthLoopbackCallbackPayload) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return Promise.resolve(() => {});
  return listenTauriEvent<OAuthLoopbackCallbackPayload>('oauth-loopback-callback', handler);
}

export async function exchangeCodeForTokens(params: {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<OAuthTokens> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: params.clientId,
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });
  if (params.clientSecret) {
    form.set('client_secret', params.clientSecret);
  }
  const { res, data } = await postOAuthTokenForm(params.tokenUrl, form, params.clientId, params.redirectUri);
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `授权换取 Token 失败 (HTTP ${res.status})`);
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
}

export async function refreshOAuthTokens(params: {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  redirectUri?: string;
}): Promise<OAuthTokens> {
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: params.clientId,
    refresh_token: params.refreshToken,
  });
  if (params.clientSecret) {
    form.set('client_secret', params.clientSecret);
  }
  const { res, data } = await postOAuthTokenForm(params.tokenUrl, form, params.clientId, params.redirectUri);
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `刷新授权令牌失败 (HTTP ${res.status})`);
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? params.refreshToken,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
}
