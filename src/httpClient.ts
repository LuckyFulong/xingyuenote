import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, tauriInvoke } from './platform.ts';

export interface HttpResult {
  status: number;
  ok: boolean;
  text: string;
  headers?: Record<string, string>;
}

export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
export const MAX_HTTP_RESPONSE_BYTES = 64 * 1024 * 1024;

export function formatHttpNetworkError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (error instanceof DOMException && error.name === 'AbortError') {
    return '请求已取消或超时';
  }
  if (/aborted|timeout|超时|取消/i.test(msg)) {
    return msg;
  }
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return '无法连接服务器（请检查网络、代理设置或跨域限制）';
  }
  return msg;
}

function normalizeHeaders(input: Headers | Record<string, string> | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (typeof (input as Headers).forEach === 'function') {
    (input as Headers).forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  for (const [k, v] of Object.entries(input)) {
    out[k.toLowerCase()] = String(v);
  }
  return out;
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new Error('同步请求已取消');
  }
}

async function readBoundedResponseText(res: Response, signal?: AbortSignal): Promise<string> {
  const contentLen = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLen) && contentLen > MAX_HTTP_RESPONSE_BYTES) {
    throw new Error('远端响应体积超出 64 MiB 安全限制');
  }
  if (!res.body) {
    const txt = await res.text();
    if (new TextEncoder().encode(txt).byteLength > MAX_HTTP_RESPONSE_BYTES) {
      throw new Error('远端响应体积超出 64 MiB 安全限制');
    }
    return txt;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      checkAbort(signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_HTTP_RESPONSE_BYTES) {
          void reader.cancel().catch(() => {});
          throw new Error('远端响应体积超出 64 MiB 安全限制');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function raceWithSignalAndTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  checkAbort(signal);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`网络请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`));
    }, timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('同步请求已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then(
      (val) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function platformHttp(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<HttpResult> {
  const method = (init.method ?? 'GET').toUpperCase();
  const timeoutMs = init.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  checkAbort(init.signal);

  if (isTauriRuntime()) {
    const res = await raceWithSignalAndTimeout(
      tauriInvoke<HttpResult>('webdav_request', {
        url,
        method,
        headers: init.headers ?? {},
        body: init.body ?? null,
      }),
      timeoutMs + 2000,
      init.signal,
    );
    return { ...res, headers: normalizeHeaders(res.headers) };
  }

  if (isCapacitorRuntime()) {
    const nativePlugin = getMynoteNativePlugin();
    if (nativePlugin && typeof nativePlugin.webdavRequest === 'function') {
      const res = await raceWithSignalAndTimeout(
        nativePlugin.webdavRequest({
          url,
          method,
          headers: init.headers ?? {},
          body: init.body ?? null,
        }),
        timeoutMs + 2000,
        init.signal,
      );
      return { ...res, headers: normalizeHeaders(res.headers) };
    }
    const { CapacitorHttp } = await import('@capacitor/core');
    const res = await raceWithSignalAndTimeout(
      CapacitorHttp.request({
        url,
        method,
        headers: init.headers ?? {},
        data: init.body,
        responseType: 'text',
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      }),
      timeoutMs + 2000,
      init.signal,
    );
    const text = typeof res.data === 'string'
      ? res.data
      : res.data == null
        ? ''
        : JSON.stringify(res.data);
    if (new TextEncoder().encode(text).byteLength > MAX_HTTP_RESPONSE_BYTES) {
      throw new Error('远端响应体积超出 64 MiB 安全限制');
    }
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      text,
      headers: normalizeHeaders(res.headers),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`网络请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`)), timeoutMs);
  const onExternalAbort = () => controller.abort(new Error('同步请求已取消'));
  init.signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(url, {
      method,
      headers: init.headers,
      body: init.body,
      signal: controller.signal,
    });
    const text = await readBoundedResponseText(res, controller.signal);
    return { status: res.status, ok: res.ok, text, headers: normalizeHeaders(res.headers) };
  } catch (err) {
    if (init.signal?.aborted) throw new Error('同步请求已取消');
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      throw reason instanceof Error ? reason : new Error(`网络请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', onExternalAbort);
  }
}
