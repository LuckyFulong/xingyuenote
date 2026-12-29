import assert from 'node:assert/strict';
import test from 'node:test';
import {
  exchangeCodeForTokens,
  generatePkcePair,
  parseOAuthCallbackInput,
  refreshOAuthTokens,
} from './oauthPkce.ts';
import { createOneDriveTransport } from './cloudProviders.ts';

test('PKCE pair generation and OAuth callback input parsing work across URL and raw code formats', async () => {
  const pair = await generatePkcePair();
  assert.ok(pair.verifier.length >= 43);
  assert.ok(pair.challenge.length >= 43);
  assert.ok(!pair.challenge.includes('='));
  assert.notEqual(pair.verifier, pair.challenge);

  assert.deepEqual(parseOAuthCallbackInput('https://127.0.0.1:5173/?code=auth-123&state=st-9'), {
    code: 'auth-123',
    state: 'st-9',
    error: undefined,
    errorDescription: undefined,
  });
  assert.deepEqual(parseOAuthCallbackInput('raw-code-xyz'), { code: 'raw-code-xyz' });
  assert.equal(parseOAuthCallbackInput('https://localhost/?error=access_denied&error_description=User+cancelled').error, 'access_denied');
});

test('OneDrive transport reads, writes, and refreshes expired tokens on 401', async () => {
  const origFetch = globalThis.fetch;
  const store = new Map<string, string>();
  let refreshed = false;
  let calls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    calls += 1;
    if (url.includes('oauth2/v2.0/token')) {
      refreshed = true;
      return new Response(JSON.stringify({ access_token: 'fresh-od-token', refresh_token: 'rt-2', expires_in: 3600 }), { status: 200 });
    }
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (auth === 'Bearer expired-token') {
      return new Response('Unauthorized', { status: 401 });
    }
    if (method === 'PUT') {
      store.set(url, String(init?.body ?? ''));
      return new Response('{}', { status: 201 });
    }
    if (method === 'GET') {
      const val = store.get(url);
      if (val === undefined) return new Response('Not Found', { status: 404 });
      return new Response(val, { status: 200 });
    }
    return new Response('Method Not Allowed', { status: 405 });
  }) as typeof fetch;

  try {
    let updatedToken = '';
    const transport = createOneDriveTransport(
      {
        clientId: 'cid-od',
        redirectUri: 'http://localhost/',
        remoteFolder: 'mynote',
        deviceId: 'dev-1',
        accessToken: 'expired-token',
        refreshToken: 'rt-1',
        expiresAt: Date.now() + 300_000,
      },
      (cfg) => { updatedToken = cfg.accessToken ?? ''; },
    );
    assert.equal(await transport.getText('manifest.json'), null);
    assert.equal(refreshed, true);
    assert.equal(updatedToken, 'fresh-od-token');

    await transport.putText('pages/p1.json', '{"hello":1}');
    assert.equal(await transport.getText('pages/p1.json'), '{"hello":1}');
    assert.ok(calls >= 4);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('OAuth token exchange sends Origin on attempt #1 for desktop SPA http://localhost/ and auto-learns mode', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = (globalThis as { window?: unknown }).window;
  const origStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const storageMap = new Map<string, string>();

  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, v); },
    removeItem: (k: string) => { storageMap.delete(k); },
  };
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;

  const seenOrigins: Array<string | undefined> = [];
  let mode: 'spa-first' | 'learn-spa' | 'learn-native' | 'burned-code' = 'spa-first';

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers as Record<string, string> | undefined) ?? {};
    const origin = headers.Origin ?? headers.origin;
    seenOrigins.push(origin);
    if (mode === 'spa-first') {
      if (!origin) {
        return new Response(
          JSON.stringify({
            error: 'invalid_request',
            error_description: "AADSTS90023: Tokens issued for the 'Single-Page Application' client-type should only be redeemed via cross-origin requests.",
          }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({ access_token: 'spa-ok-token', refresh_token: 'spa-rt', expires_in: 3600 }),
        { status: 200 },
      );
    }
    if (mode === 'learn-spa') {
      if (!origin) {
        return new Response(
          JSON.stringify({
            error: 'invalid_request',
            error_description: "AADSTS90023: Tokens issued for the 'Single-Page Application' client-type should only be redeemed via cross-origin requests. If your client does not send the Origin header, you should register it as a 'Native' client-type instead.",
          }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({ access_token: 'learned-spa-token', refresh_token: 'rt-spa', expires_in: 3600 }),
        { status: 200 },
      );
    }
    if (mode === 'learn-native') {
      if (origin) {
        return new Response(
          JSON.stringify({
            error: 'invalid_request',
            error_description: "AADSTS9002326: Cross-origin token redemption is permitted only for the 'Single-Page Application' client-type.",
          }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({ access_token: 'learned-native-token', refresh_token: 'rt-native', expires_in: 3600 }),
        { status: 200 },
      );
    }
    // burned-code: attempt 1 triggers AADSTS90023, attempt 2 fails with AADSTS70000
    if (!origin) {
      return new Response(
        JSON.stringify({
          error: 'invalid_request',
          error_description: "AADSTS90023: Tokens issued for the 'Single-Page Application' client-type should only be redeemed via cross-origin requests.",
        }),
        { status: 400 },
      );
    }
    return new Response(
      JSON.stringify({
        error: 'invalid_grant',
        error_description: "AADSTS70000: The provided value for the 'code' parameter is not valid. The code has expired.",
      }),
      { status: 400 },
    );
  }) as typeof fetch;

  try {
    // 1. Desktop Tauri runtime + default-port http://localhost/ sends Origin on attempt #1 (single request, no burned code).
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args?: { url: string; headers?: Record<string, string>; body?: string }) => {
          assert.equal(cmd, 'webdav_request');
          const res = await globalThis.fetch(args!.url, {
            method: 'POST',
            headers: args?.headers,
            body: args?.body,
          });
          return { status: res.status, ok: res.ok, text: await res.text(), headers: {} };
        },
      },
    };
    const tauriExchanged = await exchangeCodeForTokens({
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      clientId: 'cid-desktop-spa',
      code: 'auth-code-1',
      redirectUri: 'http://localhost/',
      codeVerifier: 'verifier-123',
    });
    assert.equal(tauriExchanged.accessToken, 'spa-ok-token');
    assert.deepEqual(seenOrigins, ['http://localhost']);

    // 2. Learning SPA mode on AADSTS90023: retries with Origin and persists for subsequent calls.
    seenOrigins.length = 0;
    mode = 'learn-spa';
    (globalThis as { window?: unknown }).window = origWindow;
    const learnedSpa = await refreshOAuthTokens({
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      clientId: 'cid-learn-spa',
      refreshToken: 'rt-1',
      redirectUri: 'http://localhost/',
    });
    assert.equal(learnedSpa.accessToken, 'learned-spa-token');
    assert.deepEqual(seenOrigins, [undefined, 'http://localhost']);

    seenOrigins.length = 0;
    const learnedSpaSecond = await exchangeCodeForTokens({
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      clientId: 'cid-learn-spa',
      code: 'auth-code-2',
      redirectUri: 'http://localhost/',
      codeVerifier: 'verifier-123',
    });
    assert.equal(learnedSpaSecond.accessToken, 'learned-spa-token');
    assert.deepEqual(seenOrigins, ['http://localhost']);

    // 3. Learning Native mode on AADSTS9002326: retries without Origin and persists for subsequent calls.
    seenOrigins.length = 0;
    mode = 'learn-native';
    storageMap.set('mynote.oauth.clientMode.v1', JSON.stringify({ 'cid-learn-native|http://localhost': 'spa' }));
    const learnedNative = await exchangeCodeForTokens({
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      clientId: 'cid-learn-native',
      code: 'auth-code-3',
      redirectUri: 'http://localhost/',
      codeVerifier: 'verifier-123',
    });
    assert.equal(learnedNative.accessToken, 'learned-native-token');
    assert.deepEqual(seenOrigins, ['http://localhost', undefined]);

    seenOrigins.length = 0;
    const learnedNativeSecond = await refreshOAuthTokens({
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      clientId: 'cid-learn-native',
      refreshToken: 'rt-native',
      redirectUri: 'http://localhost/',
    });
    assert.equal(learnedNativeSecond.accessToken, 'learned-native-token');
    assert.deepEqual(seenOrigins, [undefined]);

    // 4. Burned single-use code during mode flip surfaces friendly Chinese retry guidance.
    seenOrigins.length = 0;
    mode = 'burned-code';
    await assert.rejects(
      () => exchangeCodeForTokens({
        tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        clientId: 'cid-burned',
        code: 'auth-code-burned',
        redirectUri: 'http://localhost/',
        codeVerifier: 'verifier-123',
      }),
      /已自动适配微软应用类型，请再点击一次「登录微软账号」即可完成授权/,
    );
  } finally {
    globalThis.fetch = origFetch;
    (globalThis as { window?: unknown }).window = origWindow;
    (globalThis as { localStorage?: unknown }).localStorage = origStorage;
  }
});
