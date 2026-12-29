import { getSecureItem, hasNativeSecureStore, removeSecureItem, setSecureItem } from '../../secureStore.ts';
import type { AiProviderConfig, AiProviderKind, AiThinkingConfig, AiThinkingEffort } from './types.ts';

export const AI_CONFIG_STORAGE_KEY = 'mynote.ai.config.v1';
export const AI_API_KEY_STORAGE_KEY = 'mynote.ai.apiKey.v1';

export interface AiProviderPreset {
  id: string;
  label: string;
  kind: AiProviderKind;
  baseUrl: string;
  model: string;
  requiresKey: boolean;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    requiresKey: true,
  },
  {
    id: 'dashscope',
    label: '通义千问（DashScope）',
    kind: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    requiresKey: true,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    kind: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true,
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    kind: 'local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    requiresKey: false,
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    kind: 'custom',
    baseUrl: '',
    model: '',
    requiresKey: false,
  },
];

export const DEFAULT_AI_THINKING: AiThinkingConfig = {
  enabled: false,
  effort: 'medium',
};

export const DEFAULT_AI_CONFIG: AiProviderConfig = {
  id: 'deepseek',
  label: 'DeepSeek',
  kind: 'openai-compatible',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  models: ['deepseek-chat'],
  availableModels: [],
  thinking: { ...DEFAULT_AI_THINKING },
  apiKeyRef: AI_API_KEY_STORAGE_KEY,
  enabled: false,
};

function sanitizeStringList(list?: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function normalizeThinkingConfig(raw?: Partial<AiThinkingConfig> | null): AiThinkingConfig {
  const effort: AiThinkingEffort = raw?.effort === 'low' || raw?.effort === 'medium' || raw?.effort === 'high'
    ? raw.effort
    : DEFAULT_AI_THINKING.effort;
  const budget = typeof raw?.budgetTokens === 'number' && Number.isFinite(raw.budgetTokens) && raw.budgetTokens > 0
    ? Math.floor(raw.budgetTokens)
    : undefined;
  return {
    enabled: Boolean(raw?.enabled),
    effort,
    ...(budget ? { budgetTokens: budget } : {}),
  };
}

export function normalizeAiConfig(input: Partial<AiProviderConfig>): AiProviderConfig {
  const rawModels = sanitizeStringList(input.models);
  const rawModel = typeof input.model === 'string' ? input.model.trim() : '';
  const activeModel = rawModel || rawModels[0] || (input.id === 'custom' ? '' : DEFAULT_AI_CONFIG.model);
  const models = activeModel
    ? sanitizeStringList([activeModel, ...rawModels])
    : rawModels;
  const availableModels = sanitizeStringList(input.availableModels);

  return {
    id: typeof input.id === 'string' && input.id ? input.id : DEFAULT_AI_CONFIG.id,
    label: typeof input.label === 'string' && input.label ? input.label : DEFAULT_AI_CONFIG.label,
    kind: input.kind ?? DEFAULT_AI_CONFIG.kind,
    baseUrl: typeof input.baseUrl === 'string' ? input.baseUrl.trim().replace(/\/+$/, '') : DEFAULT_AI_CONFIG.baseUrl,
    model: activeModel,
    models,
    availableModels,
    thinking: normalizeThinkingConfig(input.thinking),
    apiKeyRef: AI_API_KEY_STORAGE_KEY,
    enabled: Boolean(input.enabled),
  };
}

function canUseLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

export function loadAiConfig(): AiProviderConfig {
  if (!canUseLocalStorage()) return { ...DEFAULT_AI_CONFIG, models: [...(DEFAULT_AI_CONFIG.models ?? [])], thinking: { ...DEFAULT_AI_THINKING } };
  try {
    const raw = localStorage.getItem(AI_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AI_CONFIG, models: [...(DEFAULT_AI_CONFIG.models ?? [])], thinking: { ...DEFAULT_AI_THINKING } };
    const parsed = JSON.parse(raw) as Partial<AiProviderConfig>;
    return normalizeAiConfig(parsed);
  } catch {
    return { ...DEFAULT_AI_CONFIG, models: [...(DEFAULT_AI_CONFIG.models ?? [])], thinking: { ...DEFAULT_AI_THINKING } };
  }
}

export function saveAiConfig(config: AiProviderConfig): AiProviderConfig {
  const sanitized = normalizeAiConfig(config);
  if (canUseLocalStorage()) {
    try {
      localStorage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(sanitized));
    } catch {
      /* Ignore quota/privacy-mode errors. */
    }
  }
  return sanitized;
}

/**
 * Reads the API key from local-only storage. Never included in backup exports or cloud sync.
 * Uses Capacitor native secure storage on Android and falls back to dedicated localStorage on Desktop/Web.
 */
export function loadAiApiKey(): string {
  const native = getSecureItem(AI_API_KEY_STORAGE_KEY);
  if (native) return native;
  if (hasNativeSecureStore()) return '';
  if (!canUseLocalStorage()) return '';
  try {
    return localStorage.getItem(AI_API_KEY_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveAiApiKey(apiKey: string): void {
  const trimmed = apiKey.trim();
  if (hasNativeSecureStore()) {
    if (trimmed) setSecureItem(AI_API_KEY_STORAGE_KEY, trimmed);
    else removeSecureItem(AI_API_KEY_STORAGE_KEY);
    return;
  }
  if (trimmed) setSecureItem(AI_API_KEY_STORAGE_KEY, trimmed);
  else removeSecureItem(AI_API_KEY_STORAGE_KEY);
  if (!canUseLocalStorage()) return;
  try {
    if (trimmed) localStorage.setItem(AI_API_KEY_STORAGE_KEY, trimmed);
    else localStorage.removeItem(AI_API_KEY_STORAGE_KEY);
  } catch {
    /* Ignore quota/privacy-mode errors. */
  }
}

export function isAiConfigured(config: AiProviderConfig, apiKey: string): boolean {
  const hasModel = Boolean(config.model.trim() || (config.models && config.models.length > 0));
  if (!config.baseUrl.trim() || !hasModel) return false;
  if (config.kind === 'local' || config.kind === 'custom') return true;
  return Boolean(apiKey.trim());
}
