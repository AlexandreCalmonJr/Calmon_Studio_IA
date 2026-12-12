/**
 * Matriz de suporte a function calling por provedor (F6-A/F6-B).
 *
 * Fonte única para o caminho LLM do assistente: só habilitamos ferramentas
 * quando o provedor realmente as executa.
 *
 * - Gemini: loop nativo (`functionDeclarations`/`functionCalls`).
 * - Anthropic e OpenAI-compatible: loop nativo por `tool_use`/`tool_calls`,
 *   liberado pela flag `ASSISTANT_EXTERNAL_TOOLS` (Fase B, default desligado).
 * - Ollama: texto apenas.
 */
export type ToolSupport = 'native' | 'emulated' | 'none';

export const PROVIDER_TOOL_SUPPORT: Record<string, ToolSupport> = {
  gemini: 'native',
  anthropic: 'native',
  // Todo provedor do protocolo OpenAI-compatible usa o mesmo loop de tool_calls.
  openai: 'native',
  'openai-compatible': 'native',
  deepseek: 'native',
  nvidia: 'native',
  groq: 'native',
  openrouter: 'native',
  xai: 'native',
  custom: 'native',
  ollama: 'none',
};

export type ToolUnavailableReason = 'provider_not_tool_capable' | 'tools_disabled_by_flag';

/** Provedores externos só recebem ferramentas quando a flag está ligada. */
export function externalToolsEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return String(env.ASSISTANT_EXTERNAL_TOOLS || '').trim() === '1';
}

export function toolSupportForProvider(provider?: string | null): ToolSupport {
  const key = String(provider || '').trim().toLowerCase();
  return PROVIDER_TOOL_SUPPORT[key] || 'none';
}

export function providerSupportsTools(provider?: string | null): boolean {
  return toolSupportForProvider(provider) !== 'none';
}
