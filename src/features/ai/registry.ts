import type { AiCommandDefinition, AiCommandRequest, AiCommandResult } from './types';

/**
 * Lightweight registry for pluggable AI commands (summarize, continue, rewrite,
 * extract todos, Q&A). UI surfaces (Ribbon / TextSelectionToolbar) query this
 * registry without coupling directly to any LLM provider implementation.
 */
export class AiCommandRegistry {
  private readonly commands = new Map<string, AiCommandDefinition>();

  register(command: AiCommandDefinition): () => void {
    this.commands.set(command.id, command);
    return () => {
      this.commands.delete(command.id);
    };
  }

  get(id: string): AiCommandDefinition | undefined {
    return this.commands.get(id);
  }

  list(hasSelection = false): AiCommandDefinition[] {
    return [...this.commands.values()].filter((cmd) => !cmd.requiresSelection || hasSelection);
  }

  async execute(id: string, request: AiCommandRequest): Promise<AiCommandResult> {
    const cmd = this.commands.get(id);
    if (!cmd) throw new Error(`未知的 AI 命令：${id}`);
    if (request.context.locked) {
      throw new Error('当前页面已锁定，AI 功能无法读取受保护内容');
    }
    return cmd.run(request);
  }
}

export const aiCommandRegistry = new AiCommandRegistry();
