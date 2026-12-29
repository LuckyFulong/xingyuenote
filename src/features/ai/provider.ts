import type { AiProviderConfig, AiProviderKind } from './types.ts';
import type { AiSearchHit } from './retriever.ts';

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  citations?: AiCitation[];
}

export interface AiCitation {
  pageId: string;
  pageTitle: string;
  blockId: string | null;
}

export interface AskAiOptions {
  config: AiProviderConfig;
  apiKey: string;
  question: string;
  hits: AiSearchHit[];
  history?: AiChatMessage[];
  signal?: AbortSignal;
}

export interface AskAiResult {
  answer: string;
  reasoning?: string;
  citations: AiCitation[];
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
  messages: Array<{ role: string; content: string }>,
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

  if (!isOpenAiReasoning) {
    body.temperature = 0.3;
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
    if (answer.includes(`[${hit.pageTitle}]`) || answer.includes(`《${hit.pageTitle}》`)) {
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
  signal,
}: AskAiOptions): Promise<AskAiResult> {
  const baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  const model = (config.model.trim() || config.models?.[0] || '').trim();
  if (!baseUrl || !model) {
    throw new Error('请先在「设置 → AI 助手」中填写 API 地址和模型名称。');
  }
  if (config.kind !== 'local' && config.kind !== 'custom' && !apiKey.trim()) {
    throw new Error('请先在「设置 → AI 助手」中填写 API Key。');
  }

  const systemPrompt = [
    '你是「星月笔记」的智能笔记助手。',
    '请严格基于下方检索到的笔记资料回答用户问题；资料中没有的信息请明确说明未找到，不要编造。',
    '引用某条资料时，请直接用方括号标注页面标题，例如 [页面标题]，方便客户端生成可点击跳转标签。',
    '回答保持清晰、简洁、有条理，必要时使用列表或 Markdown 表格。',
    '',
    '=== 检索到的笔记资料 ===',
    buildContextPrompt(hits),
  ].join('\n');

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-6).map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: question },
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildChatCompletionBody(config, model, messages)),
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
      throw new Error(`鉴权失败（HTTP ${response.status}），请检查 API Key 是否正确${detail}`);
    }
    if (response.status === 404) {
      throw new Error(`接口或模型不存在（HTTP 404），请检查 Base URL（通常以 /v1 结尾）和模型名${detail}`);
    }
    if (response.status === 429) {
      throw new Error(`请求过于频繁或额度不足（HTTP 429）${detail}`);
    }
    throw new Error(`AI 服务返回错误（HTTP ${response.status}）${detail}`);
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
  const answer = message?.content?.trim() ?? '';
  const reasoning = (message?.reasoning_content ?? message?.reasoning ?? '').trim() || undefined;
  if (!answer) {
    throw new Error('AI 未返回有效内容，请重试。');
  }
  return {
    answer,
    ...(reasoning ? { reasoning } : {}),
    citations: extractCitations(answer, hits),
  };
}
