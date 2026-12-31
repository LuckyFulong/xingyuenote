import type { AiProviderConfig, AiProviderKind } from './types.ts';
import type { AiSearchHit } from './retriever.ts';
import {
  buildImagePromptGuidelines,
  type AiImageAnchor,
  type AiVisionImageInput,
} from './imageContext.ts';

export type AiMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export type AiWireMessageContent = string | AiMessageContentPart[];

export class AiHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AiHttpError';
    this.status = status;
  }
}

/**
 * Returns true if an error likely indicates the active model or endpoint does not support
 * multimodal `image_url` inputs, so the caller can automatically fall back to placeholder + OCR.
 */
export function isVisionUnsupportedError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const status = err instanceof AiHttpError ? err.status : undefined;
  if (status === 401 || status === 403 || status === 429) return false;
  if (status === 400 || status === 415 || status === 422) return true;
  return /image_url|vision|multimodal|image input|does not support image|content must be a string|unknown variant `image_url`|invalid_request_error|unsupported.*image/i.test(msg);
}

/** Builds a multimodal OpenAI-compatible user content array tying each image to its `{{IMG:k}}` token. */
export function buildMultimodalUserContent(
  text: string,
  visionImages?: readonly AiVisionImageInput[],
): AiWireMessageContent {
  if (!visionImages || visionImages.length === 0) return text;
  const parts: AiMessageContentPart[] = [{ type: 'text', text }];
  for (const img of visionImages) {
    parts.push({
      type: 'text',
      text: `下面是占位符 {{IMG:${img.index}}} 对应的图片画面${img.caption ? `（原图注：${img.caption}）` : ''}：`,
    });
    parts.push({
      type: 'image_url',
      image_url: { url: img.dataUrl },
    });
  }
  return parts;
}

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  citations?: AiCitation[];
  /** Optional metadata for single-page preset runs or context indicator. */
  contextLabel?: string;
  /** Lightweight image anchor table bound to this message for preview thumbnails & exact write-back. */
  imageAnchors?: AiImageAnchor[];
  /** Optional transparent notice (e.g. 8-image vision cap or automatic OCR fallback). */
  imageNotice?: string;
}

export interface AiCitation {
  pageId: string;
  pageTitle: string;
  blockId: string | null;
}

export interface AiStreamDelta {
  answer: string;
  reasoning?: string;
}

export interface AskAiOptions {
  config: AiProviderConfig;
  apiKey: string;
  question: string;
  hits: AiSearchHit[];
  history?: AiChatMessage[];
  systemAddendum?: string;
  /** Number of `{{IMG:k}}` placeholders present in `hits` (triggers strict image guidelines). */
  imageCount?: number;
  /** Optional compressed vision images attached for multimodal models (capped at 8). */
  visionImages?: AiVisionImageInput[];
  signal?: AbortSignal;
  onDelta?: (snapshot: AiStreamDelta) => void;
}

export interface AskAiResult {
  answer: string;
  reasoning?: string;
  citations: AiCitation[];
}

export interface CallAiCompletionOptions {
  config: AiProviderConfig;
  apiKey: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: AiWireMessageContent }>;
  temperature?: number;
  signal?: AbortSignal;
  onDelta?: (snapshot: AiStreamDelta) => void;
}

export interface CallAiCompletionResult {
  content: string;
  reasoning?: string;
}

export interface FetchAiModelsOptions {
  baseUrl: string;
  apiKey: string;
  kind?: AiProviderKind;
  signal?: AbortSignal;
}

/** Parse model IDs from OpenAI-compatible (`/v1/models`) or Ollama (`/api/tags`) responses. */
export function parseModelListResponse(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as {
    data?: Array<{ id?: unknown; name?: unknown }>;
    models?: Array<{ id?: unknown; name?: unknown; model?: unknown }>;
  };
  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray(obj.data)
      ? obj.data
      : Array.isArray(obj.models)
        ? obj.models
        : [];
  const seen = new Set<string>();
  for (const item of rawList) {
    let id = '';
    if (typeof item === 'string') {
      id = item.trim();
    } else if (item && typeof item === 'object') {
      const rec = item as { id?: unknown; name?: unknown; model?: unknown };
      const candidate = typeof rec.id === 'string'
        ? rec.id
        : typeof rec.name === 'string'
          ? rec.name
          : typeof rec.model === 'string'
            ? rec.model
            : '';
      id = candidate.trim();
    }
    if (id) seen.add(id);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b));
}

export async function fetchAiModels({
  baseUrl,
  apiKey,
  kind,
  signal,
}: FetchAiModelsOptions): Promise<string[]> {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  if (!normalizedBase) {
    throw new Error('请先填写 API Base URL。');
  }
  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const requestModels = async (url: string): Promise<Response> => {
    try {
      return await fetch(url, { method: 'GET', headers, signal });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('已取消获取模型列表。');
      }
      throw new Error(`无法连接到 AI 服务（${normalizedBase}）。请检查网络、地址或跨域设置。`);
    }
  };

  let response = await requestModels(`${normalizedBase}/models`);
  if (!response.ok && response.status === 404 && kind === 'local') {
    const ollamaRoot = normalizedBase.replace(/\/v1$/i, '');
    if (ollamaRoot && ollamaRoot !== normalizedBase) {
      response = await requestModels(`${ollamaRoot}/api/tags`);
    }
  }

  if (!response.ok) {
    let detail = '';
    try {
      const body = (await response.json()) as { error?: { message?: string } };
      detail = body?.error?.message ? `：${body.error.message}` : '';
    } catch {
      /* Ignore JSON parse failures. */
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(`鉴权失败（HTTP ${response.status}），请检查 API Key 是否正确${detail}`);
    }
    if (response.status === 404) {
      throw new Error(`未找到模型列表接口（HTTP 404），请确认 Base URL 通常以 /v1 结尾，或手动输入模型名${detail}`);
    }
    throw new Error(`获取模型列表失败（HTTP ${response.status}）${detail}`);
  }

  const payload: unknown = await response.json();
  const models = parseModelListResponse(payload);
  if (models.length === 0) {
    throw new Error('接口返回成功，但未解析到可用模型，请手动输入模型名称。');
  }
  return models;
}

export function buildChatCompletionBody(
  config: AiProviderConfig,
  model: string,
  messages: Array<{ role: string; content: AiWireMessageContent }>,
  options?: { stream?: boolean; temperature?: number },
): Record<string, unknown> {
  const thinking = config.thinking;
  const lowerModel = model.toLowerCase();
  const lowerBase = config.baseUrl.toLowerCase();
  const isDashScope = config.id === 'dashscope' || lowerBase.includes('dashscope');
  const isOpenAiReasoning = /^o[1-9](?:$|[-.])/.test(lowerModel);

  const body: Record<string, unknown> = {
    model,
    messages,
  };

  if (options?.stream) {
    body.stream = true;
  }

  if (!isOpenAiReasoning) {
    body.temperature = options?.temperature ?? 0.3;
  }

  if (thinking?.enabled) {
    if (isDashScope) {
      body.enable_thinking = true;
      if (thinking.budgetTokens && thinking.budgetTokens > 0) {
        body.thinking_budget = Math.floor(thinking.budgetTokens);
      }
    } else {
      body.reasoning_effort = thinking.effort || 'medium';
    }
  } else if (isDashScope && thinking) {
    body.enable_thinking = false;
  }

  return body;
}

/**
 * Extracts a JSON object or array from an LLM response that may include
 * markdown code fences (` ```json ... ``` `) or explanatory text around the JSON.
 */
export function extractJsonFromAiText<T = unknown>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tryParse = (candidate: string): T | null => {
    try {
      return JSON.parse(candidate) as T;
    } catch {
      return null;
    }
  };

  const direct = tryParse(trimmed);
  if (direct !== null) return direct;

  // Prefer fenced ```json ... ``` blocks
  const fenceMatches = Array.from(trimmed.matchAll(/```(?:json)?\s*\n?([\s\S]*?)```/gi));
  for (const m of fenceMatches) {
    const parsed = tryParse(m[1].trim());
    if (parsed !== null) return parsed;
  }

  // Fallback: scan for balanced outermost `{ ... }` or `[ ... ]`
  const firstBrace = trimmed.indexOf('{');
  const firstBracket = trimmed.indexOf('[');
  const startCandidates = [firstBrace, firstBracket].filter((i) => i >= 0).sort((a, b) => a - b);
  for (const start of startCandidates) {
    const openCh = trimmed[start];
    const closeCh = openCh === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let escape = false;
    for (let i = start; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (inStr) {
        if (escape) {
          escape = false;
        } else if (ch === '\\') {
          escape = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === openCh) {
        depth += 1;
      } else if (ch === closeCh) {
        depth -= 1;
        if (depth === 0) {
          const parsed = tryParse(trimmed.slice(start, i + 1));
          if (parsed !== null) return parsed;
          break;
        }
      }
    }
  }
  return null;
}

/** Parse one OpenAI-compatible SSE chunk payload and extract content/reasoning deltas. */
export function parseSseDeltaChunk(rawData: string): { content: string; reasoning: string } | null {
  const cleaned = rawData.trim();
  if (!cleaned || cleaned === '[DONE]') return null;
  try {
    const parsed = JSON.parse(cleaned) as {
      choices?: Array<{
        delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
        message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
      }>;
    };
    const choice = parsed?.choices?.[0];
    const delta = choice?.delta ?? choice?.message;
    if (!delta) return null;
    return {
      content: typeof delta.content === 'string' ? delta.content : '',
      reasoning: typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : (typeof delta.reasoning === 'string' ? delta.reasoning : ''),
    };
  } catch {
    return null;
  }
}

/**
 * Shared OpenAI-compatible chat completion caller supporting SSE streaming
 * (with automatic fallback to standard JSON responses for proxies/Ollama).
 */
export async function callAiCompletion({
  config,
  apiKey,
  messages,
  temperature,
  signal,
  onDelta,
}: CallAiCompletionOptions): Promise<CallAiCompletionResult> {
  const baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  const model = (config.model.trim() || config.models?.[0] || '').trim();
  if (!baseUrl || !model) {
    throw new Error('请先在「设置 → AI 助手」中填写 API 地址和模型名称。');
  }
  if (config.kind !== 'local' && config.kind !== 'custom' && !apiKey.trim()) {
    throw new Error('请先在「设置 → AI 助手」中填写 API Key。');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const wantStream = Boolean(onDelta);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildChatCompletionBody(config, model, messages, { stream: wantStream, temperature })),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('已取消本次请求。');
    }
    throw new Error(`无法连接到 AI 服务（${baseUrl}）。请检查网络、地址是否正确，或本地服务是否允许跨域请求。`);
  }

  if (!response.ok) {
    let detail = '';
    try {
      const body = (await response.json()) as { error?: { message?: string } };
      detail = body?.error?.message ? `：${body.error.message}` : '';
    } catch {
      /* Ignore JSON parse failures. */
    }
    if (response.status === 401 || response.status === 403) {
      throw new AiHttpError(`鉴权失败（HTTP ${response.status}），请检查 API Key 是否正确${detail}`, response.status);
    }
    if (response.status === 404) {
      throw new AiHttpError(`接口或模型不存在（HTTP 404），请检查 Base URL（通常以 /v1 结尾）和模型名${detail}`, response.status);
    }
    if (response.status === 429) {
      throw new AiHttpError(`请求过于频繁或额度不足（HTTP 429）${detail}`, response.status);
    }
    throw new AiHttpError(`AI 服务返回错误（HTTP ${response.status}）${detail}`, response.status);
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (wantStream && response.body && contentType.includes('text/event-stream')) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        let dirty = false;
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          const chunk = parseSseDeltaChunk(payload);
          if (!chunk) continue;
          if (chunk.content) {
            content += chunk.content;
            dirty = true;
          }
          if (chunk.reasoning) {
            reasoning += chunk.reasoning;
            dirty = true;
          }
        }
        if (dirty && onDelta) {
          onDelta({ answer: content, ...(reasoning ? { reasoning } : {}) });
        }
      }
      if (buffer.trim().startsWith('data:')) {
        const chunk = parseSseDeltaChunk(buffer.trim().slice(5).trim());
        if (chunk) {
          content += chunk.content;
          reasoning += chunk.reasoning;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (content.trim()) {
          return { content: content.trim(), ...(reasoning.trim() ? { reasoning: reasoning.trim() } : {}) };
        }
        throw new Error('已取消本次请求。');
      }
      throw err;
    } finally {
      try {
        reader.releaseLock();
      } catch { /* ignore */ }
    }
    const finalContent = content.trim();
    const finalReasoning = reasoning.trim() || undefined;
    if (!finalContent) {
      throw new Error('AI 未返回有效内容，请重试。');
    }
    onDelta?.({ answer: finalContent, ...(finalReasoning ? { reasoning: finalReasoning } : {}) });
    return { content: finalContent, ...(finalReasoning ? { reasoning: finalReasoning } : {}) };
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string;
        reasoning_content?: string;
        reasoning?: string;
      };
    }>;
  };
  const message = data?.choices?.[0]?.message;
  const content = message?.content?.trim() ?? '';
  const reasoning = (message?.reasoning_content ?? message?.reasoning ?? '').trim() || undefined;
  if (!content) {
    throw new Error('AI 未返回有效内容，请重试。');
  }
  onDelta?.({ answer: content, ...(reasoning ? { reasoning } : {}) });
  return { content, ...(reasoning ? { reasoning } : {}) };
}

function buildContextPrompt(hits: AiSearchHit[]): string {
  if (!hits.length) {
    return '（当前范围内未检索到与问题匹配的未锁定笔记片段。）';
  }
  return hits
    .map((hit, idx) => {
      const path = [hit.notebookName, hit.sectionName].filter(Boolean).join(' / ');
      const tags = hit.tags.length ? ` | 标签：${hit.tags.join(', ')}` : '';
      return `[资料 ${idx + 1}] 标题：${hit.pageTitle}${path ? ` | 位置：${path}` : ''}${tags}\n内容：${hit.snippet || '（空页）'}`;
    })
    .join('\n\n');
}

function extractCitations(answer: string, hits: AiSearchHit[]): AiCitation[] {
  const seen = new Set<string>();
  const citations: AiCitation[] = [];
  for (const hit of hits) {
    if (seen.has(hit.pageId)) continue;
    if (
      answer.includes(`[[${hit.pageTitle}]]`)
      || answer.includes(`[${hit.pageTitle}]`)
      || answer.includes(`《${hit.pageTitle}》`)
    ) {
      seen.add(hit.pageId);
      citations.push({ pageId: hit.pageId, pageTitle: hit.pageTitle, blockId: hit.blockId });
    }
  }
  if (!citations.length) {
    for (const hit of hits.slice(0, 5)) {
      if (seen.has(hit.pageId)) continue;
      seen.add(hit.pageId);
      citations.push({ pageId: hit.pageId, pageTitle: hit.pageTitle, blockId: hit.blockId });
    }
  }
  return citations;
}

export async function askAiWithContext({
  config,
  apiKey,
  question,
  hits,
  history = [],
  systemAddendum,
  imageCount = 0,
  visionImages,
  signal,
  onDelta,
}: AskAiOptions): Promise<AskAiResult> {
  const imageRules = buildImagePromptGuidelines(imageCount, Boolean(visionImages && visionImages.length > 0));
  const systemPrompt = [
    '你是「星月笔记」的智能笔记助手。',
    '请严格基于下方提供的笔记资料回答或整理用户内容；资料中没有的信息请明确说明未找到，不要编造。',
    '引用某篇笔记时，请优先使用双链格式 [[页面标题]]（例如 [[周会纪要]]），客户端会自动渲染为可点击跳转链接。',
    '输出请使用规范清晰的 Markdown（标题、无序/有序列表、待办 `- [ ] `、Markdown 表格、行内公式 `$...$`），方便用户一键直接写回笔记页面。',
    ...(imageRules ? ['', imageRules] : []),
    ...(systemAddendum ? ['', systemAddendum] : []),
    '',
    '=== 提供的笔记资料 ===',
    buildContextPrompt(hits),
  ].join('\n');

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: AiWireMessageContent }> = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-6).map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: buildMultimodalUserContent(question, visionImages) },
  ];

  const result = await callAiCompletion({
    config,
    apiKey,
    messages,
    signal,
    onDelta,
  });

  return {
    answer: result.content,
    ...(result.reasoning ? { reasoning: result.reasoning } : {}),
    citations: extractCitations(result.content, hits),
  };
}
