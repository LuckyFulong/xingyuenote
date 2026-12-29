export type AiProviderKind = 'openai-compatible' | 'anthropic' | 'local' | 'custom';

export type AiThinkingEffort = 'low' | 'medium' | 'high';

export interface AiThinkingConfig {
  enabled: boolean;
  effort: AiThinkingEffort;
  /** Optional token budget for providers that support it (e.g., DashScope Qwen). */
  budgetTokens?: number;
}

export interface AiProviderConfig {
  id: string;
  label: string;
  kind: AiProviderKind;
  baseUrl: string;
  /** Active default model used for requests. */
  model: string;
  /** Multi-selected models available for quick switching in the AI panel. */
  models?: string[];
  /** Cached model IDs last fetched from the provider's /models endpoint. */
  availableModels?: string[];
  /** Model thinking / reasoning parameters. */
  thinking?: AiThinkingConfig;
  /** Key name in secureStore/localStorage; never store raw API keys in config objects. */
  apiKeyRef?: string;
  enabled: boolean;
}

export type AiActionKind =
  | 'summarize'
  | 'continue'
  | 'rewrite'
  | 'extract-todos'
  | 'auto-tag'
  | 'ask-page';

export interface AiNoteContext {
  pageId: string;
  pageTitle: string;
  text: string;
  selectedText?: string;
  blockIds: string[];
  truncated: boolean;
  locked: boolean;
}

export interface AiCommandRequest {
  action: AiActionKind;
  context: AiNoteContext;
  prompt?: string;
  signal?: AbortSignal;
}

export interface AiCommandResult {
  text: string;
  suggestedHtml?: string;
  suggestedTags?: string[];
  todos?: string[];
}

export interface AiCommandDefinition {
  id: string;
  kind: AiActionKind;
  label: string;
  description: string;
  requiresSelection?: boolean;
  run: (request: AiCommandRequest) => Promise<AiCommandResult>;
}
