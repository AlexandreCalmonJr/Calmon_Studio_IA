import { GoogleGenAI, ThinkingLevel, type FunctionDeclaration } from '@google/genai';
import { fetchWithTimeout, linkAbortSignal } from './providerHttpHelpers.ts';
import {
  NotebookHardwareProfile,
  estimateVramGbFromModelName,
  evaluateVramFit,
} from '../../frontend-antigo/services/providers/hardwareAdvisor.ts';
import {
  EXTERNAL_PROVIDERS,
  inferExternalProviderFromModel,
  runExternalProviderChat,
  type ExternalProviderId,
  type ExternalToolRunner,
  type ExternalToolSpec,
  type ResolvedExternalCredential,
} from './providerEngine.ts';
import type { ChatHistoryTurn } from '../agents/agentRuntime.ts';
import type { ValidatedMultimodalAttachment } from '../studios/chatStudioLogic.ts';

export interface HybridSource {
  title: string;
  url: string;
}

export type SessionThinkingOverride = 'AUTO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';

/**
 * Ferramentas nativas para o provedor externo (F6-B). O executor é o mesmo do
 * Gemini, então schema, política, aprovação, undo e auditoria não mudam.
 */
function externalToolsForRequest(req: HybridInferenceRequest): ExternalToolRunner | undefined {
  if (!req.neutralToolDeclarations?.length || !req.executeTool) return undefined;
  return {
    declarations: req.neutralToolDeclarations,
    execute: req.executeTool,
    onToolStep: req.onToolStep,
  };
}

export interface HybridInferenceRequest {
  prompt: string;
  systemInstruction: string;
  systemPromptExtra?: string;
  history?: ChatHistoryTurn[];
  attachments?: ValidatedMultimodalAttachment[];
  thinkingLevelOverride?: SessionThinkingOverride;
  toolDeclarations?: FunctionDeclaration[];
  /** Mesmas ferramentas em JSON Schema, para provedores externos (F6-B). */
  neutralToolDeclarations?: ExternalToolSpec[];
  executeTool?: (name: string, args: Record<string, unknown>) => Promise<{ summary: string; data: Record<string, unknown> }>;
  onToolStep?: (event: { tool: string; phase: 'start' | 'done'; summary: string }) => void;
  requestedModel?: string;
  fallbackModel?: string;
  /**
   * Provedor declarado pelo núcleo para o fallback (`AgentCore.fallback_provider`).
   * Quando ausente, o motor mantém o comportamento legado (modelo Gemini/Ollama).
   */
  fallbackProvider?: string;
  /** Credencial já resolvida para o provedor externo de fallback, quando houver. */
  fallbackExternalProvider?: ResolvedExternalCredential | null;
  routingPolicy?: 'auto_hybrid' | 'local_only' | 'online_only';
  ollamaBaseUrl?: string;
  ollamaConnected?: boolean;
  geminiConnected?: boolean;
  enableWebSearch?: boolean;
  assistantName?: string;
  agentName?: string;
  agentProperName?: string;
  strictFocus?: boolean;
  strictTopic?: string;
  externalProvider?: ResolvedExternalCredential | null;
  onToken?: (chunk: string) => void;
  /** Cancelamento cooperativo do cliente HTTP (desconexão/cancelar). */
  signal?: AbortSignal | null;
  /** ID de correlação para logs/telemetria distribuída. */
  correlationId?: string;
}

export type PromptComplexity = 'simple' | 'standard' | 'complex';

/**
 * Classificação determinística e barata da complexidade da tarefa.
 * Usada apenas para Model Tiering em requisições `auto` — nunca sobrescreve
 * um modelo escolhido explicitamente pelo usuário/agente.
 */
export function classifyPromptComplexity(prompt: string): PromptComplexity {
  const text = String(prompt || '').trim();
  const lower = text.toLowerCase();
  const simpleSignals =
    /^(oi|ol[aá]|bom dia|boa tarde|boa noite|obrigado|obrigada|valeu|ok|certo|sim|n[aã]o|tudo bem|como vai|quem [eé] voc[eê])[.!? ]*$/i;
  const complexSignals =
    /\b(arquitet|refator|depurar|debug|planej|pesquis|analis|prova|demonstr|implement|migra|otimiz|seguran|auditor|multi-?agente|benchmark|comparativ)\w*/i;
  if (simpleSignals.test(lower) || text.length < 80) return 'simple';
  if (text.length > 1200 || complexSignals.test(lower)) return 'complex';
  return 'standard';
}

/** Model Tiering seguro: leves para tarefas curtas, frontier para as densas. */
export function resolveAutoTierModel(prompt: string): string {
  const tier = classifyPromptComplexity(prompt);
  if (tier === 'simple') return 'gemini-3.1-flash-lite';
  if (tier === 'complex') return 'gemini-4-carbon';
  return 'gemini-4-hydrogen';
}

function thinkingLevelForComplexity(complexity: PromptComplexity): ThinkingLevel {
  if (complexity === 'simple') return ThinkingLevel.LOW;
  if (complexity === 'complex') return ThinkingLevel.HIGH;
  return ThinkingLevel.MEDIUM;
}

function resolveEffectiveThinkingLevel(
  model: string,
  complexity: PromptComplexity,
  override?: SessionThinkingOverride
): ThinkingLevel {
  if (!override || override === 'AUTO') {
    return thinkingLevelForComplexity(complexity);
  }
  if (override === 'LOW') return ThinkingLevel.LOW;
  if (override === 'MEDIUM') return ThinkingLevel.MEDIUM;
  if (override === 'HIGH') return ThinkingLevel.HIGH;
  // XHIGH somente suportado em gemini-4-neon e gemini-4-hydrogen; outros fazem clamp para HIGH
  if (override === 'XHIGH') {
    if (model === 'gemini-4-neon' || model === 'gemini-4-hydrogen') {
      return (ThinkingLevel as unknown as Record<string, ThinkingLevel>).XHIGH ?? ThinkingLevel.HIGH;
    }
    return ThinkingLevel.HIGH;
  }
  return thinkingLevelForComplexity(complexity);
}

export interface HybridInferenceResult {
  text: string;
  reasoning: string;
  sources: HybridSource[];
  executionMode: 'LOCAL' | 'ONLINE';
  provider: 'ollama' | 'gemini' | ExternalProviderId | string;
  requestedModel: string;
  modelUsed: string;
  fallbackOccurred: boolean;
  latencyMs: number;
  ttftMs?: number;
  toolCallsExecuted?: Array<{ tool: string; summary: string }>;
  routingNote?: string;
}

const VALID_GEMINI_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
]);

const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
]);

function formatReadableApiError(err: unknown, fallbackLabel = 'falha na API'): string {
  let raw = err instanceof Error ? err.message : String(err || fallbackLabel);
  for (let depth = 0; depth < 3; depth++) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) break;
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string; code?: number }; message?: string };
      if (parsed?.error?.message) {
        raw = parsed.error.message;
        continue;
      }
      if (parsed?.message) {
        raw = parsed.message;
        continue;
      }
    } catch {
      break;
    }
    break;
  }
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (/429|quota|RESOURCE_EXHAUSTED/i.test(singleLine)) {
    return 'cota/limite temporário excedido (429)';
  }
  if (/404|NOT_FOUND|no longer available/i.test(singleLine)) {
    return 'modelo indisponível para esta chave (404)';
  }
  if (/401|403|API_KEY_INVALID|permission/i.test(singleLine)) {
    return 'credencial sem permissão ou inválida';
  }
  return singleLine.slice(0, 140) || fallbackLabel;
}

const GEMINI_4_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
]);

let cachedAiClient: GoogleGenAI | null = null;
let cachedKeySignature = '';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (!cachedAiClient || cachedKeySignature !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedKeySignature = apiKey;
  }
  return cachedAiClient;
}

export function isGeminiApiConfigured(): boolean {
  return Boolean((process.env.GEMINI_API_KEY || '').trim());
}

export function isGeminiModelId(model?: string): boolean {
  const m = (model || '').toLowerCase().trim();
  return m.startsWith('gemini-') || m === 'online' || m === 'gemini';
}

export function resolveSafeGeminiModel(requested?: string): string {
  const resolved = resolveGeminiModelChoice(requested);
  return resolved.model;
}

export function resolveGeminiModelChoice(requested?: string): {
  model: string;
  remapped: boolean;
  reason?: string;
} {
  const clean = (requested || '').trim().toLowerCase();
  if (!clean || clean === 'auto' || clean === 'auto_hybrid' || clean === 'online' || clean === 'gemini') {
    return { model: 'gemini-4-hydrogen', remapped: false };
  }
  if (VALID_GEMINI_MODELS.has(clean)) {
    return { model: clean, remapped: false };
  }
  if (DEPRECATED_GEMINI_MODELS.has(clean)) {
    return {
      model: 'gemini-4-hydrogen',
      remapped: true,
      reason: `Modelo legado "${requested}" não é mais suportado → direcionado para gemini-4-hydrogen.`,
    };
  }
  // Aceita identificadores completos versionados (ex.: gemini-2.5-flash-preview-12-2025, gemini-3.1-pro-preview)
  if (/^gemini-[0-9]+(?:\.[0-9]+)?-[a-z0-9-]+$/i.test(clean)) {
    return { model: clean, remapped: false };
  }
  return {
    model: 'gemini-4-hydrogen',
    remapped: true,
    reason: `Modelo "${requested}" não reconhecido no catálogo Gemini → direcionado para gemini-4-hydrogen.`,
  };
}

function shouldEnableWebSearch(prompt: string, explicit?: boolean): boolean {
  if (explicit === true) return true;
  if (explicit === false) return false;
  return /\b(pesquis|not[ií]cia|hoje|atual|pre[cç]o|cota[cç][aã]o|google|internet|web|fonte|ver[ií]dic|2025|2026|lan[cç]amento|quem ganhou)\b/i.test(
    prompt
  );
}

export function buildGeminiContents(
  history: ChatHistoryTurn[] | undefined,
  prompt: string,
  attachments?: ValidatedMultimodalAttachment[]
): Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> {
  const turns: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
  if (Array.isArray(history)) {
    for (const h of history) {
      const content = String(h?.content || '').trim();
      if (!content) continue;
      turns.push({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: content }],
      });
    }
  }
  const userParts: Array<Record<string, unknown>> = [];
  if (Array.isArray(attachments) && attachments.length > 0) {
    for (const att of attachments) {
      if ((att.kind === 'image' || att.kind === 'pdf') && att.dataBase64) {
        userParts.push({
          inlineData: {
            mimeType: att.mimeType,
            data: att.dataBase64,
          },
        });
      } else if (att.kind === 'text' && att.textContent) {
        userParts.push({ text: `[Anexo: ${att.name}]\n${att.textContent}` });
      }
    }
  }
  userParts.push({ text: prompt });
  turns.push({
    role: 'user',
    parts: userParts,
  });
  return turns;
}

const OLLAMA_MAX_TOOL_ROUNDS = 4;
const OLLAMA_MAX_TOOL_RESULT_CHARS = 8_000;

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

/**
 * Laço de ferramentas no caminho local (Ollama `/api/chat`).
 * Cada rodada envia as declarações; se o modelo devolver `tool_calls`, executa e
 * devolve o resultado como mensagem `role: "tool"`. A última rodada vai sem
 * ferramentas para forçar texto.
 */
async function runOllamaToolRounds(input: {
  base: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  tools: ExternalToolRunner;
  controller: AbortController;
  resetTimeout: () => void;
  start: number;
  onToken?: (chunk: string) => void;
}): Promise<{
  text: string;
  reasoning: string;
  latencyMs: number;
  ttftMs: number;
  toolCallsExecuted: Array<{ tool: string; summary: string }>;
}> {
  const { base, model, messages, tools, controller, resetTimeout, start } = input;
  const maxRounds = Math.max(1, Math.min(OLLAMA_MAX_TOOL_ROUNDS, Number(tools.maxRounds) || OLLAMA_MAX_TOOL_ROUNDS));
  const declarations = tools.declarations.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
  const toolCallsExecuted: Array<{ tool: string; summary: string }> = [];
  let ttftMs: number | null = null;

  for (let round = 1; round <= maxRounds; round += 1) {
    const allowTools = round < maxRounds;
    const response = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: false,
        keep_alive: '15m',
        messages,
        ...(allowTools ? { tools: declarations } : {}),
      }),
    });
    resetTimeout();
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(
        `Ollama respondeu com status HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`
      );
    }

    const payload = (await response.json()) as {
      message?: {
        content?: string;
        thinking?: string;
        tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>;
      };
    };
    const message = payload?.message || {};
    const rawContent = String(message.content || '').trim();
    if (ttftMs === null && rawContent) ttftMs = Date.now() - start;
    const calls = allowTools && Array.isArray(message.tool_calls) ? message.tool_calls : [];

    if (calls.length === 0) {
      const thinkMatch = rawContent.match(/<think>([\s\S]*?)<\/think>/i);
      const reasoning = String(message.thinking || thinkMatch?.[1] || '').trim();
      const text = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      const finalText = text || 'Resposta vazia retornada pelo nó Ollama local.';
      input.onToken?.(finalText);
      return {
        text: finalText,
        reasoning,
        latencyMs: Date.now() - start,
        ttftMs: ttftMs ?? Date.now() - start,
        toolCallsExecuted,
      };
    }

    messages.push({ role: 'assistant', content: rawContent, tool_calls: calls });

    for (const call of calls) {
      const name = String(call?.function?.name || '').trim();
      if (!name) continue;
      tools.onToolStep?.({ tool: name, phase: 'start', summary: `Executando ${name}` });
      let summary = '';
      let data: Record<string, unknown> = {};
      try {
        const result = await tools.execute(name, parseToolArguments(call?.function?.arguments));
        summary = String(result.summary || '');
        data = result.data || {};
      } catch (err: any) {
        summary = `Falha ao executar ${name}: ${String(err?.message || err)}`;
        data = { error: summary };
      }
      toolCallsExecuted.push({ tool: name, summary });
      tools.onToolStep?.({ tool: name, phase: 'done', summary });

      messages.push({
        role: 'tool',
        tool_name: name,
        content: JSON.stringify({ summary, data }).slice(0, OLLAMA_MAX_TOOL_RESULT_CHARS),
      });
    }
  }

  throw new Error('Laço de ferramentas do Ollama terminou sem resposta final.');
}

export async function runOllamaChat(
  ollamaBaseUrl: string,
  model: string,
  systemInstruction: string,
  prompt: string,
  history?: ChatHistoryTurn[],
  onToken?: (chunk: string) => void,
  externalSignal?: AbortSignal | null,
  attachments?: ValidatedMultimodalAttachment[],
  tools?: ExternalToolRunner
): Promise<{
  text: string;
  reasoning: string;
  latencyMs: number;
  ttftMs: number;
  toolCallsExecuted?: Array<{ tool: string; summary: string }>;
}> {
  const start = Date.now();
  const base = ollamaBaseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const unlink = linkAbortSignal(controller, externalSignal);
  const timeoutMs = Math.max(30_000, Number(process.env.OLLAMA_TIMEOUT_MS || 240_000));
  let timeout = setTimeout(() => controller.abort(), timeoutMs);
  const resetTimeout = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => controller.abort(), timeoutMs);
  };
  const safeAtts = Array.isArray(attachments) ? attachments : [];
  const textNotes = safeAtts
    .filter((a) => a.kind === 'text' && a.textContent)
    .map((a) => `\n\n[Anexo: ${a.name}]\n${a.textContent}`)
    .join('');
  const pdfFallbackNote = safeAtts.some((a) => a.kind === 'pdf')
    ? '\n\n[Nota: PDF anexado; modelos locais Ollama podem não ler binários PDF nativamente.]'
    : '';
  const imageList = safeAtts
    .filter((a) => a.kind === 'image' && a.dataBase64)
    .map((a) => a.dataBase64 as string);

  const userMessage: Record<string, unknown> = {
    role: 'user',
    content: `${prompt}${textNotes}${pdfFallbackNote}`,
  };
  if (imageList.length > 0) {
    userMessage.images = imageList;
  }

  const messages = [
    { role: 'system', content: systemInstruction },
    ...(Array.isArray(history)
      ? history
          .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && h.content.trim())
          .map((h) => ({ role: h.role, content: h.content }))
      : []),
    userMessage,
  ];

  if (tools && tools.declarations.length > 0) {
    try {
      const toolResult = await runOllamaToolRounds({
        base,
        model,
        messages,
        tools,
        controller,
        resetTimeout,
        start,
        onToken,
      });
      return toolResult;
    } finally {
      clearTimeout(timeout);
      unlink();
    }
  }

  try {
    const useStream = Boolean(onToken);
    const response = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: useStream,
        keep_alive: '15m',
        messages,
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama respondeu com status HTTP ${response.status}`);
    }

    if (useStream && response.body) {
      const reader = response.body.getReader();
      const onAbortCancel = () => {
        void reader.cancel().catch(() => {});
      };
      controller.signal.addEventListener('abort', onAbortCancel, { once: true });
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let rawAccumulated = '';
      let reasoningAccumulated = '';
      let inThinkTag = false;
      let ttftMs: number | null = null;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          resetTimeout();
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const parsed = JSON.parse(trimmed) as {
                message?: { content?: string; thinking?: string };
                response?: string;
              };
              if (parsed?.message?.thinking) {
                reasoningAccumulated += parsed.message.thinking;
              }
              const piece = String(parsed?.message?.content || parsed?.response || '');
              if (!piece) continue;
              if (ttftMs === null) ttftMs = Date.now() - start;
              rawAccumulated += piece;
              if (piece.includes('<think>')) inThinkTag = true;
              if (!inThinkTag) {
                onToken?.(piece);
              }
              if (piece.includes('</think>')) inThinkTag = false;
            } catch {
              // ignora linha parcial
            }
          }
        }
      } finally {
        controller.signal.removeEventListener('abort', onAbortCancel);
        try {
          reader.releaseLock();
        } catch {
          // lock já liberado
        }
      }

      const thinkMatch = rawAccumulated.match(/<think>([\s\S]*?)<\/think>/i);
      const reasoning = (reasoningAccumulated || thinkMatch?.[1] || '').trim();
      const text = rawAccumulated.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      return {
        text: text || 'Resposta vazia retornada pelo nó Ollama local.',
        reasoning,
        latencyMs: Date.now() - start,
        ttftMs: ttftMs ?? Date.now() - start,
      };
    }

    const payload = (await response.json()) as {
      message?: { content?: string; thinking?: string };
      response?: string;
    };
    const rawContent = String(payload?.message?.content || payload?.response || '').trim();
    const thinkMatch = rawContent.match(/<think>([\s\S]*?)<\/think>/i);
    const reasoning = (payload?.message?.thinking || thinkMatch?.[1] || '').trim();
    const text = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

    const elapsed = Date.now() - start;
    return {
      text: text || 'Resposta vazia retornada pelo nó Ollama local.',
      reasoning,
      latencyMs: elapsed,
      ttftMs: elapsed,
    };
  } finally {
    clearTimeout(timeout);
    unlink();
  }
}

export async function fetchOllamaLocalModels(ollamaBaseUrl: string): Promise<{
  reachable: boolean;
  latencyMs: number;
  models: Array<{ name: string; size: number; modified_at: string; family?: string; parameter_size?: string }>;
  error?: string;
}> {
  const start = Date.now();
  const base = (ollamaBaseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');

  try {
    const res = await fetchWithTimeout(
      `${base}/api/tags`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      6000
    );
    if (!res.ok) {
      return {
        reachable: false,
        latencyMs: Date.now() - start,
        models: [],
        error: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as { models?: any[] };
    const models = Array.isArray(json?.models)
      ? json.models.map((m) => ({
          name: String(m.name || m.model || ''),
          size: Number(m.size || 0),
          modified_at: String(m.modified_at || new Date().toISOString()),
          family: String(m.details?.family || 'ollama'),
          parameter_size: String(m.details?.parameter_size || ''),
        }))
      : [];
    return { reachable: true, latencyMs: Date.now() - start, models };
  } catch (err: any) {
    return {
      reachable: false,
      latencyMs: Date.now() - start,
      models: [],
      error: err?.name === 'AbortError' ? 'Timeout ao contactar nó Ollama local' : String(err?.message || 'Offline'),
    };
  }
}

async function runGeminiInference(
  model: string,
  systemInstruction: string,
  prompt: string,
  enableWebSearch: boolean,
  history?: ChatHistoryTurn[],
  onToken?: (chunk: string) => void,
  externalSignal?: AbortSignal | null,
  complexity: PromptComplexity = 'standard',
  options: {
    attachments?: ValidatedMultimodalAttachment[];
    thinkingLevelOverride?: SessionThinkingOverride;
    toolDeclarations?: FunctionDeclaration[];
    executeTool?: HybridInferenceRequest['executeTool'];
    onToolStep?: HybridInferenceRequest['onToolStep'];
  } = {}
): Promise<{
  text: string;
  reasoning: string;
  sources: HybridSource[];
  latencyMs: number;
  ttftMs: number;
  toolCallsExecuted: Array<{ tool: string; summary: string }>;
}> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY não configurada no servidor. Configure a chave no painel Settings > Secrets para ativar o motor Gemini Online.'
    );
  }

  const start = Date.now();
  const useSearch = enableWebSearch;
  const isGemini4 = GEMINI_4_MODELS.has(model);
  const hasCustomTools = Boolean(options.toolDeclarations?.length && options.executeTool);

  const config: Record<string, any> = {
    systemInstruction,
  };
  if (externalSignal) config.abortSignal = externalSignal;

  if (useSearch && hasCustomTools) {
    config.tools = [{ googleSearch: {} }, { functionDeclarations: options.toolDeclarations }];
    config.toolConfig = { includeServerSideToolInvocations: true };
  } else if (useSearch) {
    config.tools = [{ googleSearch: {} }];
  } else if (hasCustomTools) {
    config.tools = [{ functionDeclarations: options.toolDeclarations }];
  }

  if (isGemini4) {
    config.thinkingConfig = {
      thinkingLevel: resolveEffectiveThinkingLevel(model, complexity, options.thinkingLevelOverride),
      includeThoughts: true,
    };
  }

  const contents: Array<Record<string, unknown>> = buildGeminiContents(history, prompt, options.attachments);
  const toolCallsExecuted: Array<{ tool: string; summary: string }> = [];

  // Loop multi-turno de Function Calling nativo (máx. 4 rodadas) quando ferramentas estiverem ativas
  if (hasCustomTools && options.executeTool) {
    const thoughtParts: string[] = [];
    const sources: HybridSource[] = [];
    const seenUrls = new Set<string>();
    let finalResponse: any = null;

    for (let step = 0; step < 4; step += 1) {
      const response = await ai.models.generateContent({
        model,
        contents: contents as any,
        config,
      });
      finalResponse = response;

      const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      for (const gc of rawChunks as Array<{ web?: { uri?: string; title?: string } }>) {
        const uri = gc?.web?.uri;
        if (!uri || seenUrls.has(uri)) continue;
        seenUrls.add(uri);
        sources.push({ title: gc?.web?.title || uri, url: uri });
      }

      const candidateParts = response.candidates?.[0]?.content?.parts || [];
      for (const p of candidateParts as Array<{ text?: string; thought?: boolean }>) {
        if (p?.thought && p.text) thoughtParts.push(p.text.trim());
      }

      const calls = response.functionCalls;
      if (!Array.isArray(calls) || calls.length === 0) {
        break;
      }

      // Preserva o turno exato do modelo (incluindo thought_signature)
      if (response.candidates?.[0]?.content) {
        contents.push(response.candidates[0].content as unknown as Record<string, unknown>);
      }

      const responseParts: Array<Record<string, unknown>> = [];
      for (const call of calls) {
        const toolName = String(call.name || '');
        const toolArgs = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
        options.onToolStep?.({ tool: toolName, phase: 'start', summary: `Executando ${toolName}...` });
        const execOut = await options.executeTool(toolName, toolArgs);
        toolCallsExecuted.push({ tool: toolName, summary: execOut.summary });
        options.onToolStep?.({ tool: toolName, phase: 'done', summary: execOut.summary });
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: execOut.data,
          },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    }

    const finalParts = finalResponse?.candidates?.[0]?.content?.parts || [];
    const answerParts: string[] = [];
    for (const part of finalParts as Array<{ text?: string; thought?: boolean; functionCall?: unknown }>) {
      if (part?.functionCall || !part?.text || part.thought) continue;
      answerParts.push(part.text);
    }
    const text = (answerParts.join('') || finalResponse?.text || '').trim() || 'O modelo concluiu sem conteúdo textual.';
    if (onToken && text) {
      onToken(text);
    }
    const elapsed = Date.now() - start;
    const reasoning =
      thoughtParts.join('\n\n').trim() ||
      `Roteamento concluído em ${model}${toolCallsExecuted.length > 0 ? ` (${toolCallsExecuted.length} ferramenta(s) executada(s))` : ''}.`;
    return {
      text,
      reasoning,
      sources,
      latencyMs: elapsed,
      ttftMs: elapsed,
      toolCallsExecuted,
    };
  }

  if (onToken) {
    const stream = await ai.models.generateContentStream({
      model,
      contents: contents as any,
      config,
    });

    const thoughtParts: string[] = [];
    const answerParts: string[] = [];
    const sources: HybridSource[] = [];
    const seenUrls = new Set<string>();
    let ttftMs: number | null = null;

    for await (const chunk of stream) {
      const parts = chunk.candidates?.[0]?.content?.parts || [];
      let emittedFromParts = false;
      for (const part of parts as Array<{ text?: string; thought?: boolean; functionCall?: unknown }>) {
        // Separação function_call vs texto (padrão Gemini CLI): nunca vaza JSON de tool call no stream textual.
        if (part?.functionCall || !part?.text) continue;
        if (part.thought) {
          thoughtParts.push(part.text);
        } else {
          if (ttftMs === null) ttftMs = Date.now() - start;
          answerParts.push(part.text);
          onToken(part.text);
          emittedFromParts = true;
        }
      }
      if (!emittedFromParts && chunk.text) {
        if (ttftMs === null) ttftMs = Date.now() - start;
        answerParts.push(chunk.text);
        onToken(chunk.text);
      }

      const rawChunks = chunk.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      for (const gc of rawChunks as Array<{ web?: { uri?: string; title?: string } }>) {
        const uri = gc?.web?.uri;
        if (!uri || seenUrls.has(uri)) continue;
        seenUrls.add(uri);
        sources.push({
          title: gc?.web?.title || uri,
          url: uri,
        });
      }
    }

    const text = answerParts.join('').trim();
    const reasoning =
      thoughtParts.join('').trim() ||
      `Roteamento concluído em ${model}${useSearch ? ' com Google Search Grounding ativo' : ''}.`;
    const elapsed = Date.now() - start;

    return {
      text: text || 'O modelo concluiu sem conteúdo textual.',
      reasoning,
      sources,
      latencyMs: elapsed,
      ttftMs: ttftMs ?? elapsed,
      toolCallsExecuted,
    };
  }

  const response = await ai.models.generateContent({
    model,
    contents: contents as any,
    config,
  });

  const parts = response.candidates?.[0]?.content?.parts || [];
  const thoughtParts: string[] = [];
  const answerParts: string[] = [];

  for (const part of parts as Array<{ text?: string; thought?: boolean }>) {
    if (!part?.text) continue;
    if (part.thought) {
      thoughtParts.push(part.text.trim());
    } else {
      answerParts.push(part.text);
    }
  }

  const text = (answerParts.join('') || response.text || '').trim();
  const reasoning =
    thoughtParts.join('\n\n').trim() ||
    `Roteamento concluído em ${model}${useSearch ? ' com Google Search Grounding ativo' : ''}.`;

  const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const sources: HybridSource[] = [];
  const seenUrls = new Set<string>();

  for (const chunk of rawChunks as Array<{ web?: { uri?: string; title?: string } }>) {
    const uri = chunk?.web?.uri;
    if (!uri || seenUrls.has(uri)) continue;
    seenUrls.add(uri);
    sources.push({
      title: chunk?.web?.title || uri,
      url: uri,
    });
  }

  const elapsed = Date.now() - start;
  return {
    text: text || 'O modelo concluiu sem conteúdo textual.',
    reasoning,
    sources,
    latencyMs: elapsed,
    ttftMs: elapsed,
    toolCallsExecuted,
  };
}

export function reasoningEffortForComplexity(complexity: PromptComplexity): 'low' | 'medium' | 'high' {
  if (complexity === 'simple') return 'low';
  if (complexity === 'complex') return 'high';
  return 'medium';
}

function logGenAiInference(input: {
  correlationId?: string;
  provider: string;
  requestedModel: string;
  responseModel: string;
  fallbackOccurred: boolean;
  ttftMs: number;
  latencyMs: number;
  promptChars: number;
  outputChars: number;
}): void {
  if (process.env.NODE_ENV === 'test') return;
  console.info(
    JSON.stringify({
      event: 'gen_ai.inference_call',
      correlation_id: input.correlationId || null,
      'gen_ai.system': input.provider,
      'gen_ai.request.model': input.requestedModel,
      'gen_ai.response.model': input.responseModel,
      fallback_occurred: input.fallbackOccurred,
      ttft_ms: input.ttftMs,
      latency_ms: input.latencyMs,
      prompt_tokens_est: Math.max(1, Math.ceil(input.promptChars / 4)),
      completion_tokens_est: Math.max(1, Math.ceil(input.outputChars / 4)),
    })
  );
}

function chooseAvailableLocalModel(
  models: Array<{ name: string; size?: number }>
): string | undefined {
  const usable = models.filter((m) => !/embed/i.test(String(m.name || '')));
  const candidates = usable.length > 0 ? usable : models;
  const preferredOrder = [
    'calmon-ia:latest',
    'llama3.2:3b',
    'llama3.2',
    'phi3.5:3.8b',
    'phi3.5',
    'qwen2.5:7b',
    'qwen2.5',
    'gemma4:12b',
  ];
  for (const preferred of preferredOrder) {
    const found = candidates.find((m) => String(m.name || '') === preferred);
    if (found) return String(found.name);
  }
  // Prefere o modelo menor e mais rápido quando não houver preferência conhecida.
  const sorted = [...candidates].sort(
    (a, b) => Number(a.size || 0) - Number(b.size || 0)
  );
  return sorted[0] ? String(sorted[0].name) : undefined;
}

function localModelCandidate(requested: string): string {
  return requested && !isGeminiModelId(requested) && requested !== 'auto' && requested !== 'auto_hybrid'
    ? requested
    : 'calmon-ia:latest';
}


async function resolveLocalModelForExecution(
  candidate: string,
  ollamaUrl: string,
  ollamaEnabled: boolean
): Promise<string> {
  let localModel = candidate;
  if (!ollamaEnabled) return localModel;
  if (localModel === 'calmon-ia:latest') {
    try {
      const probe = await fetchOllamaLocalModels(ollamaUrl);
      if (probe.reachable && probe.models.length > 0) {
        const calmonAvailable = probe.models.some(
          (m) => m.name === 'calmon-ia:latest' || String(m.name || '').startsWith('calmon-ia')
        );
        if (!calmonAvailable) {
          const chosen = chooseAvailableLocalModel(probe.models);
          if (chosen) localModel = chosen;
        }
      }
    } catch {
      // mantém o modelo original
    }
  }
  if (localModel !== 'calmon-ia:latest') {
    try {
      const probe = await fetchOllamaLocalModels(ollamaUrl);
      if (probe.reachable && probe.models.length > 0) {
        const available = probe.models.some((m) => m.name === localModel);
        if (!available) {
          const chosen = chooseAvailableLocalModel(probe.models);
          if (chosen) localModel = chosen;
        }
      }
    } catch {
      // mantém o modelo solicitado
    }
  }
  return localModel;
}

async function executeOllamaLocal(
  req: HybridInferenceRequest,
  ollamaUrl: string,
  localModel: string,
  fullSystemPrompt: string
): Promise<HybridInferenceResult> {
  const localResult = await runOllamaChat(
    ollamaUrl,
    localModel,
    fullSystemPrompt,
    req.prompt,
    req.history,
    req.onToken,
    req.signal,
    req.attachments,
    externalToolsForRequest(req)
  );
  return {
    text: localResult.text,
    reasoning: localResult.reasoning || `Processado localmente via Ollama (${localModel}) em ${ollamaUrl}.`,
    sources: [],
    executionMode: 'LOCAL',
    provider: 'ollama',
    requestedModel: localModel,
    modelUsed: localModel,
    fallbackOccurred: true,
    latencyMs: localResult.latencyMs,
    ttftMs: localResult.ttftMs,
    toolCallsExecuted: localResult.toolCallsExecuted,
  };
}


async function tryOllamaFallback(input: {
  req: HybridInferenceRequest;
  ollamaUrl: string;
  ollamaEnabled: boolean;
  candidate: string;
  fullSystemPrompt: string;
  routingNotePrefix: string;
  priorError?: string;
}): Promise<HybridInferenceResult> {
  if (!input.ollamaEnabled) {
    throw new Error(
      [input.priorError, 'Ollama local desativado'].filter(Boolean).join(' | ')
    );
  }
  let localModel: string;
  try {
    localModel = await resolveLocalModelForExecution(
      input.candidate,
      input.ollamaUrl,
      input.ollamaEnabled
    );
  } catch (err: any) {
    throw new Error(
      [input.priorError, `Falha ao resolver modelo local: ${String(err?.message || err)}`]
        .filter(Boolean)
        .join(' | ')
    );
  }
  try {
    const localResult = await executeOllamaLocal(
      input.req,
      input.ollamaUrl,
      localModel,
      input.fullSystemPrompt
    );
    return {
      ...localResult,
      routingNote: `${input.routingNotePrefix} → Respondido por: ${localModel} (Ollama local).`,
    };
  } catch (localErr: any) {
    const localReason = formatReadableApiError(localErr, 'falha no Ollama local');
    const combined = [input.priorError, `Ollama local (${localModel}): ${localReason}`]
      .filter(Boolean)
      .join(' | ');
    throw new Error(combined || 'Falha no fallback local');
  }
}


/**
 * Guarda de tentativa única para fallback.
 *
 * Envolve `onToken`/`executeTool` do pedido e registra o que já saiu para o
 * cliente. Repetir a inferência depois de um token emitido duplicaria o texto,
 * e repetir depois de uma ferramenta executada pode causar efeito colateral
 * duas vezes (o Tool Gateway não tem idempotência por tool call).
 */
export interface AttemptGuard {
  request: HybridInferenceRequest;
  state: { emittedChars: number; toolCalls: number };
  canFallback(): boolean;
}

export function createAttemptGuard(req: HybridInferenceRequest): AttemptGuard {
  const state = { emittedChars: 0, toolCalls: 0 };
  const request: HybridInferenceRequest = {
    ...req,
    onToken: req.onToken
      ? (chunk: string) => {
          if (!chunk) return;
          state.emittedChars += chunk.length;
          req.onToken?.(chunk);
        }
      : undefined,
    executeTool: req.executeTool
      ? async (name, args) => {
          // Conta antes de executar: mesmo se a ferramenta falhar depois do
          // efeito colateral, ela não pode ser reexecutada por fallback.
          state.toolCalls += 1;
          return req.executeTool!(name, args);
        }
      : undefined,
  };
  return { request, state, canFallback: () => state.emittedChars === 0 && state.toolCalls === 0 };
}

/** Lança erro explícito quando repetir a inferência não é seguro. */
export function assertFallbackSafe(guard: AttemptGuard, reason: string): void {
  if (guard.canFallback()) return;
  const partial = guard.state.emittedChars;
  const tools = guard.state.toolCalls;
  throw new Error(
    `Falha após o início da resposta (${reason}); fallback cancelado para não duplicar o stream` +
      (partial > 0 ? ` (${partial} caractere(s) já emitidos)` : '') +
      (tools > 0 ? ` (${tools} ferramenta(s) já executada(s))` : '') +
      '.'
  );
}

/**
 * Alvo do fallback declarado pelo núcleo (`fallback_provider`/`fallback_model`).
 * Só usa um provedor externo quando a credencial correspondente foi resolvida;
 * caso contrário degrada para Gemini/Ollama com nota explícita no roteamento.
 */
export type FallbackPlan =
  | { kind: 'gemini'; model: string; note?: string }
  | { kind: 'ollama'; model: string; note?: string }
  | { kind: 'external'; credential: ResolvedExternalCredential; model: string; note?: string };

export function planFallbackTarget(input: {
  attemptedProvider: string;
  attemptedModel?: string;
  fallbackProvider?: string;
  fallbackModel?: string;
  fallbackExternalProvider?: ResolvedExternalCredential | null;
  primaryExternalProvider?: ResolvedExternalCredential | null;
  geminiEnabled: boolean;
  ollamaEnabled: boolean;
}): FallbackPlan | null {
  const attemptedProvider = String(input.attemptedProvider || '').trim().toLowerCase();
  const attemptedModel = String(input.attemptedModel || '').trim();
  const fallbackProvider = String(input.fallbackProvider || '').trim().toLowerCase();
  const fallbackModel = String(input.fallbackModel || '').trim();
  const declared = Boolean(fallbackProvider || fallbackModel);
  const sameAttempt =
    declared &&
    fallbackProvider === attemptedProvider &&
    (!fallbackModel || !attemptedModel || fallbackModel === attemptedModel);

  if (declared && !sameAttempt) {
    if (fallbackProvider === 'gemini' || (!fallbackProvider && isGeminiModelId(fallbackModel))) {
      if (input.geminiEnabled) {
        return { kind: 'gemini', model: resolveGeminiModelChoice(fallbackModel || 'gemini-4-hydrogen').model };
      }
    } else if (fallbackProvider === 'ollama') {
      if (input.ollamaEnabled) {
        return { kind: 'ollama', model: localModelCandidate(fallbackModel) };
      }
    } else if (fallbackProvider && EXTERNAL_PROVIDERS[fallbackProvider as ExternalProviderId]) {
      const credential =
        input.fallbackExternalProvider ||
        (input.primaryExternalProvider?.provider === fallbackProvider
          ? input.primaryExternalProvider
          : null);
      if (credential) {
        return { kind: 'external', credential, model: fallbackModel || credential.model };
      }
      const note = `Fallback declarado ${fallbackProvider}/${fallbackModel || 'auto'} sem credencial disponível; usando o melhor provedor online.`;
      if (input.geminiEnabled) {
        return { kind: 'gemini', model: resolveGeminiModelChoice('gemini-4-hydrogen').model, note };
      }
      if (input.ollamaEnabled) {
        return { kind: 'ollama', model: localModelCandidate(''), note };
      }
    }
  }

  // Comportamento legado seguro: nunca repete o mesmo provedor tentado.
  if (attemptedProvider !== 'gemini' && input.geminiEnabled) {
    return { kind: 'gemini', model: resolveGeminiModelChoice('gemini-4-hydrogen').model };
  }
  if (attemptedProvider !== 'ollama' && input.ollamaEnabled) {
    return { kind: 'ollama', model: localModelCandidate('') };
  }
  return null;
}

type GeminiRunOptions = NonNullable<Parameters<typeof runGeminiInference>[8]>;

async function runPlannedFallback(input: {
  plan: FallbackPlan;
  req: HybridInferenceRequest;
  fullSystemPrompt: string;
  complexity: PromptComplexity;
  useWeb: boolean;
  ollamaUrl: string;
  geminiOptions: GeminiRunOptions;
  requestedLabel: string;
  primaryReason: string;
}): Promise<HybridInferenceResult> {
  const prefix = `Solicitado: ${input.requestedLabel} (erro: ${input.primaryReason})`;
  const withNote = (note: string, extra?: string): string => [note, extra].filter(Boolean).join(' ');

  if (input.plan.kind === 'ollama') {
    const local = await tryOllamaFallback({
      req: input.req,
      ollamaUrl: input.ollamaUrl,
      ollamaEnabled: true,
      candidate: input.plan.model,
      fullSystemPrompt: input.fullSystemPrompt,
      routingNotePrefix: prefix,
      priorError: `Falha na inferência primária (${input.requestedLabel}): ${input.primaryReason}.`,
    });
    return { ...local, routingNote: withNote(local.routingNote || '', input.plan.note) };
  }

  if (input.plan.kind === 'external') {
    let streamed = false;
    const ext = await runExternalProviderChat({
      credential: input.plan.credential,
      systemInstruction: input.fullSystemPrompt,
      prompt: input.req.prompt,
      history: input.req.history,
      attachments: input.req.attachments,
      requestedModel: input.plan.model,
      signal: input.req.signal,
      correlationId: input.req.correlationId,
      reasoningEffort: reasoningEffortForComplexity(input.complexity),
      tools: externalToolsForRequest(input.req),
      onToken: input.req.onToken
        ? (chunk: string) => {
            streamed = true;
            input.req.onToken?.(chunk);
          }
        : undefined,
    });
    if (input.req.onToken && ext.text && !streamed) input.req.onToken(ext.text);
    return {
      text: ext.text,
      reasoning: ext.reasoning,
      sources: [],
      executionMode: 'ONLINE',
      provider: ext.provider,
      requestedModel: input.requestedLabel,
      modelUsed: ext.modelUsed,
      fallbackOccurred: true,
      latencyMs: ext.latencyMs,
      ttftMs: ext.ttftMs ?? ext.latencyMs,
      toolCallsExecuted: ext.toolCallsExecuted,
      routingNote: withNote(`${prefix} → Respondido por: ${ext.modelUsed} (${ext.provider}).`, input.plan.note),
    };
  }

  const online = await runGeminiInference(
    input.plan.model,
    input.fullSystemPrompt,
    input.req.prompt,
    input.useWeb,
    input.req.history,
    input.req.onToken,
    input.req.signal,
    input.complexity,
    input.geminiOptions
  );
  return {
    text: online.text,
    reasoning: online.reasoning,
    sources: online.sources,
    executionMode: 'ONLINE',
    provider: 'gemini',
    requestedModel: input.requestedLabel,
    modelUsed: input.plan.model,
    fallbackOccurred: true,
    latencyMs: online.latencyMs,
    ttftMs: online.ttftMs,
    toolCallsExecuted: online.toolCallsExecuted,
    routingNote: withNote(`${prefix} → Respondido por: ${input.plan.model} (Gemini Online).`, input.plan.note),
  };
}

export async function runHybridInference(req: HybridInferenceRequest): Promise<HybridInferenceResult> {
  const assistantName = req.assistantName || 'Calmon IA';
  const agentDisplay = req.agentProperName
    ? `${req.agentProperName} (${req.agentName || 'Especialista'})`
    : req.agentName || assistantName;

  const strictGuard = req.strictFocus
    ? `\nREGRA DE FOCO ESTRITO ATIVADA: Você deve responder exclusivamente sobre o seu domínio (${req.strictTopic || req.agentName || 'sua especialidade'}). Se o pedido fugir totalmente do seu escopo, explique gentilmente qual é o seu foco e sugira chamar o assistente principal ${assistantName}.`
    : '';

  const extraPrompt = req.systemPromptExtra || '';
  const fullSystemPrompt = `${req.systemInstruction}\n${extraPrompt}\nVocê atua dentro do ecossistema ${assistantName} AI Hub como ${agentDisplay}. Responda em português do Brasil claro, objetivo, estruturado em Markdown limpo quando útil e sem expor detalhes técnicos internos desnecessários.${strictGuard}`;

  const policy = req.routingPolicy || 'auto_hybrid';
  const requested = (req.requestedModel || '').trim();
  const effectiveRequestedLabel = requested || 'gemini-4-hydrogen';
  const inferredExternal = inferExternalProviderFromModel(requested);
  const isAutoRequest = !requested || requested === 'auto' || requested === 'auto_hybrid';
  const complexity = classifyPromptComplexity(req.prompt);

  const ollamaUrl = req.ollamaBaseUrl || 'http://127.0.0.1:11434';
  const ollamaEnabled = req.ollamaConnected !== false;
  const geminiEnabled = req.geminiConnected !== false && isGeminiApiConfigured();

  // Uma única guarda por chamada: o fallback só pode ocorrer enquanto nada foi
  // emitido ao cliente e nenhuma ferramenta executou.
  const attempt = createAttemptGuard(req);
  const guardedReq = attempt.request;
  const geminiOptions: GeminiRunOptions = {
    attachments: guardedReq.attachments,
    thinkingLevelOverride: guardedReq.thinkingLevelOverride,
    toolDeclarations: guardedReq.toolDeclarations,
    executeTool: guardedReq.executeTool,
    onToolStep: guardedReq.onToolStep,
  };

  // 1. Provedores Externos (Anthropic, OpenAI, DeepSeek, Groq, OpenRouter, xAI, Custom)
  const shouldUseExternal =
    policy !== 'local_only' &&
    Boolean(
      inferredExternal ||
        (req.externalProvider &&
          requested &&
          !isGeminiModelId(requested) &&
          requested === req.externalProvider.model)
    );

  if (shouldUseExternal) {
    if (
      req.externalProvider &&
      (!inferredExternal ||
        req.externalProvider.provider === inferredExternal ||
        req.externalProvider.provider === 'custom' ||
        req.externalProvider.model === requested)
    ) {
      try {
        let streamedExternal = false;
        const extResult = await runExternalProviderChat({
          credential: req.externalProvider,
          systemInstruction: fullSystemPrompt,
          prompt: guardedReq.prompt,
          history: guardedReq.history,
          attachments: guardedReq.attachments,
          requestedModel: requested || req.externalProvider.model,
          signal: guardedReq.signal,
          correlationId: guardedReq.correlationId,
          reasoningEffort: reasoningEffortForComplexity(complexity),
          tools: externalToolsForRequest(guardedReq),
          onToken: guardedReq.onToken
            ? (chunk: string) => {
                streamedExternal = true;
                guardedReq.onToken?.(chunk);
              }
            : undefined,
        });
        // Sem streaming upstream (provedor sem suporte), entrega o texto completo.
        if (guardedReq.onToken && extResult.text && !streamedExternal) {
          guardedReq.onToken(extResult.text);
        }
        return {
          text: extResult.text,
          reasoning: extResult.reasoning,
          sources: [],
          executionMode: 'ONLINE',
          provider: extResult.provider,
          requestedModel: effectiveRequestedLabel,
          modelUsed: extResult.modelUsed,
          fallbackOccurred: false,
          latencyMs: extResult.latencyMs,
          ttftMs: extResult.ttftMs ?? extResult.latencyMs,
          toolCallsExecuted: extResult.toolCallsExecuted,
        };
      } catch (extErr: any) {
        const extReason = formatReadableApiError(extErr, 'falha na API externa');
        const plan = planFallbackTarget({
          attemptedProvider: req.externalProvider.provider,
          attemptedModel: requested || req.externalProvider.model,
          fallbackProvider: req.fallbackProvider,
          fallbackModel: req.fallbackModel,
          fallbackExternalProvider: req.fallbackExternalProvider,
          primaryExternalProvider: req.externalProvider,
          geminiEnabled,
          ollamaEnabled,
        });
        if (plan) {
          assertFallbackSafe(attempt, extReason);
          return await runPlannedFallback({
            plan,
            req: guardedReq,
            fullSystemPrompt,
            complexity,
            useWeb: shouldEnableWebSearch(guardedReq.prompt, guardedReq.enableWebSearch),
            ollamaUrl,
            geminiOptions,
            requestedLabel: effectiveRequestedLabel,
            primaryReason: extReason,
          });
        }
        throw new Error(
          `Falha no modelo externo solicitado (${effectiveRequestedLabel}): ${extReason}. Nenhum fallback online disponível.`
        );
      }
    } else if (inferredExternal) {
      const provName = EXTERNAL_PROVIDERS[inferredExternal]?.name || inferredExternal;
      if (!geminiEnabled && ollamaEnabled) {
        const candidate = localModelCandidate(requested);
        return await tryOllamaFallback({
          req: guardedReq,
          ollamaUrl,
          ollamaEnabled,
          candidate,
          fullSystemPrompt,
          routingNotePrefix: `Solicitado: ${effectiveRequestedLabel} (${provName} sem chave)`,
          priorError: `Modelo solicitado (${effectiveRequestedLabel}) exige chave configurada para ${provName} na Central de Modelos.`,
        });
      }
      if (!geminiEnabled) {
        throw new Error(
          `Modelo solicitado (${effectiveRequestedLabel}) exige chave configurada para ${provName} na Central de Modelos.`
        );
      }
      const fallbackGemini = resolveGeminiModelChoice(req.fallbackModel || 'gemini-4-hydrogen').model;
      const useWeb = shouldEnableWebSearch(guardedReq.prompt, guardedReq.enableWebSearch);
      const onlineResult = await runGeminiInference(
        fallbackGemini,
        fullSystemPrompt,
        guardedReq.prompt,
        useWeb,
        guardedReq.history,
        guardedReq.onToken,
        guardedReq.signal,
        complexity,
        geminiOptions
      );
      return {
        text: onlineResult.text,
        reasoning: onlineResult.reasoning,
        sources: onlineResult.sources,
        executionMode: 'ONLINE',
        provider: 'gemini',
        requestedModel: effectiveRequestedLabel,
        modelUsed: fallbackGemini,
        fallbackOccurred: true,
        latencyMs: onlineResult.latencyMs,
        routingNote: `Solicitado: ${effectiveRequestedLabel} (${provName} sem chave configurada) → Respondido por: ${fallbackGemini} (Gemini Online).`,
      };
    }
  }

  // 1b. Fallback automático para provedor externo quando `auto` e Gemini está
  // indisponível: evita tentar Ollama local antes de um provedor online saudável.
  if (!shouldUseExternal && policy !== 'local_only' && isAutoRequest && req.externalProvider && !geminiEnabled) {
    try {
      let streamedAutoExt = false;
      const autoExt = await runExternalProviderChat({
        credential: req.externalProvider,
        systemInstruction: fullSystemPrompt,
        prompt: guardedReq.prompt,
        history: guardedReq.history,
        requestedModel: req.externalProvider.model,
        signal: guardedReq.signal,
        correlationId: guardedReq.correlationId,
        reasoningEffort: reasoningEffortForComplexity(complexity),
        tools: externalToolsForRequest(guardedReq),
        onToken: guardedReq.onToken
          ? (chunk: string) => {
              streamedAutoExt = true;
              guardedReq.onToken?.(chunk);
            }
          : undefined,
      });
      if (guardedReq.onToken && autoExt.text && !streamedAutoExt) guardedReq.onToken(autoExt.text);
      return {
        text: autoExt.text,
        reasoning: autoExt.reasoning,
        sources: [],
        executionMode: 'ONLINE',
        provider: autoExt.provider,
        requestedModel: effectiveRequestedLabel,
        modelUsed: autoExt.modelUsed,
        fallbackOccurred: false,
        latencyMs: autoExt.latencyMs,
        ttftMs: autoExt.ttftMs ?? autoExt.latencyMs,
        toolCallsExecuted: autoExt.toolCallsExecuted,
        routingNote: `Roteamento automático (Gemini indisponível) → ${autoExt.modelUsed} (${autoExt.provider}).`,
      };
    } catch (autoErr: any) {
      // Se algo já saiu ao cliente, repetir no Ollama duplicaria o stream.
      assertFallbackSafe(attempt, formatReadableApiError(autoErr, 'falha no provedor externo automático'));
      // Caso contrário prossegue para o Ollama local; o erro final consolida as tentativas.
    }
  }

  // 2. Modelos Locais (Ollama)
  const autoHybridFallbackToLocal =
    policy === 'auto_hybrid' &&
    !geminiEnabled &&
    ollamaEnabled &&
    (!requested || requested === 'auto' || requested === 'auto_hybrid' || isGeminiModelId(requested));

  const wantsLocal =
    policy === 'local_only' ||
    autoHybridFallbackToLocal ||
    (policy === 'auto_hybrid' &&
      Boolean(requested) &&
      !isGeminiModelId(requested) &&
      requested !== 'auto' &&
      requested !== 'auto_hybrid');

  if (wantsLocal) {
    const localModel = await resolveLocalModelForExecution(
      localModelCandidate(requested),
      ollamaUrl,
      ollamaEnabled
    );

    if (!ollamaEnabled) {
      if (policy === 'local_only' || !geminiEnabled) {
        throw new Error(
          `O nó Ollama local está desativado na Central de Modelos. Ative-o para utilizar o modelo ${localModel}. ` +
            `Ou provisione um modelo local em Operações > Calmon IA local (Ollama).`
        );
      }
      const fallbackGemini = resolveGeminiModelChoice(req.fallbackModel || 'gemini-4-hydrogen').model;
      const useWeb = shouldEnableWebSearch(guardedReq.prompt, guardedReq.enableWebSearch);
      const onlineResult = await runGeminiInference(
        fallbackGemini,
        fullSystemPrompt,
        guardedReq.prompt,
        useWeb,
        guardedReq.history,
        guardedReq.onToken,
        guardedReq.signal,
        complexity,
        geminiOptions
      );
      return {
        text: onlineResult.text,
        reasoning: onlineResult.reasoning,
        sources: onlineResult.sources,
        executionMode: 'ONLINE',
        provider: 'gemini',
        requestedModel: localModel,
        modelUsed: fallbackGemini,
        fallbackOccurred: true,
        latencyMs: onlineResult.latencyMs,
        routingNote: `Solicitado: ${localModel} (Ollama local desativado) → Respondido por: ${fallbackGemini} (Gemini Online).`,
      };
    }

    try {
      const localResult = await runOllamaChat(
        ollamaUrl,
        localModel,
        fullSystemPrompt,
        guardedReq.prompt,
        guardedReq.history,
        guardedReq.onToken,
        guardedReq.signal,
        guardedReq.attachments,
        externalToolsForRequest(guardedReq)
      );
      logGenAiInference({
        correlationId: req.correlationId,
        provider: 'ollama',
        requestedModel: localModel,
        responseModel: localModel,
        fallbackOccurred: false,
        ttftMs: localResult.ttftMs,
        latencyMs: localResult.latencyMs,
        promptChars: req.prompt.length + fullSystemPrompt.length,
        outputChars: localResult.text.length,
      });
      return {
        text: localResult.text,
        reasoning: localResult.reasoning || `Processado localmente via Ollama (${localModel}) em ${ollamaUrl}.`,
        sources: [],
        executionMode: 'LOCAL',
        provider: 'ollama',
        requestedModel: localModel,
        modelUsed: localModel,
        fallbackOccurred: false,
        latencyMs: localResult.latencyMs,
        ttftMs: localResult.ttftMs,
        toolCallsExecuted: localResult.toolCallsExecuted,
      };
    } catch (localErr: any) {
      const errorDetail =
        localErr?.name === 'AbortError'
          ? 'Tempo limite de resposta excedido (inatividade/timeout Ollama)'
          : String(localErr?.message || 'nó local inacessível');
      const plan =
        policy === 'local_only'
          ? null
          : planFallbackTarget({
              attemptedProvider: 'ollama',
              attemptedModel: localModel,
              fallbackProvider: req.fallbackProvider,
              fallbackModel: req.fallbackModel,
              fallbackExternalProvider: req.fallbackExternalProvider,
              primaryExternalProvider: req.externalProvider,
              geminiEnabled,
              ollamaEnabled,
            });
      if (plan) {
        assertFallbackSafe(attempt, errorDetail);
        return await runPlannedFallback({
          plan,
          req: guardedReq,
          fullSystemPrompt,
          complexity,
          useWeb: shouldEnableWebSearch(guardedReq.prompt, guardedReq.enableWebSearch),
          ollamaUrl,
          geminiOptions,
          requestedLabel: localModel,
          primaryReason: errorDetail,
        });
      }
      throw new Error(
        `Não foi possível executar no modelo local (${localModel}) via Ollama em ${ollamaUrl}: ${errorDetail}. ` +
          `Instale ou provisione um modelo local (Operações > Calmon IA local) ou selecione um modelo disponível.`
      );
    }
  }


  // 3. Gemini Online
  if (!geminiEnabled) {
    if (ollamaEnabled) {
      const candidate = localModelCandidate(requested);
      return await tryOllamaFallback({
        req: guardedReq,
        ollamaUrl,
        ollamaEnabled,
        candidate,
        fullSystemPrompt,
        routingNotePrefix: 'Gemini indisponível',
        priorError: 'Nenhum provedor de IA disponível.',
      });
    }
    throw new Error(
      'Nenhum provedor de IA disponível. Configure uma chave de API em Configurações > Chaves de API ou instale um modelo local no Ollama.'
    );
  }

  const explicitChoice = resolveGeminiModelChoice(requested);
  const tierModel = isAutoRequest && policy === 'auto_hybrid' ? resolveAutoTierModel(req.prompt) : null;
  const choice = tierModel
    ? { model: tierModel, remapped: false, reason: undefined as string | undefined }
    : explicitChoice;
  const tierReason =
    tierModel && tierModel !== explicitChoice.model
      ? `Model Tiering (${complexity}): ${tierModel} selecionado automaticamente para esta tarefa.`
      : undefined;
  const useWeb = shouldEnableWebSearch(guardedReq.prompt, guardedReq.enableWebSearch);

  try {
    const onlineResult = await runGeminiInference(
      choice.model,
      fullSystemPrompt,
      guardedReq.prompt,
      useWeb,
      guardedReq.history,
      guardedReq.onToken,
      guardedReq.signal,
      complexity,
      geminiOptions
    );
    logGenAiInference({
      correlationId: req.correlationId,
      provider: 'gemini',
      requestedModel: effectiveRequestedLabel,
      responseModel: choice.model,
      fallbackOccurred: choice.remapped,
      ttftMs: onlineResult.ttftMs,
      latencyMs: onlineResult.latencyMs,
      promptChars: req.prompt.length + fullSystemPrompt.length,
      outputChars: onlineResult.text.length,
    });
    return {
      text: onlineResult.text,
      reasoning: onlineResult.reasoning,
      sources: onlineResult.sources,
      executionMode: 'ONLINE',
      provider: 'gemini',
      requestedModel: effectiveRequestedLabel,
      modelUsed: choice.model,
      fallbackOccurred: choice.remapped,
      latencyMs: onlineResult.latencyMs,
      ttftMs: onlineResult.ttftMs,
      toolCallsExecuted: onlineResult.toolCallsExecuted,
      routingNote: tierReason || (choice.remapped ? choice.reason : undefined),
    };
  } catch (primaryErr: any) {
    const primaryReason = formatReadableApiError(primaryErr, 'erro na API Gemini');
    const plan = planFallbackTarget({
      attemptedProvider: 'gemini',
      attemptedModel: choice.model,
      fallbackProvider: req.fallbackProvider,
      fallbackModel: req.fallbackModel,
      fallbackExternalProvider: req.fallbackExternalProvider,
      primaryExternalProvider: req.externalProvider,
      geminiEnabled,
      ollamaEnabled,
    });
    if (plan) {
      assertFallbackSafe(attempt, primaryReason);
      return await runPlannedFallback({
        plan,
        req: guardedReq,
        fullSystemPrompt,
        complexity,
        useWeb,
        ollamaUrl,
        geminiOptions,
        requestedLabel: choice.model,
        primaryReason,
      });
    }
    throw primaryErr;
  }
}

export interface CuratedHfModel {
  id: string;
  model_tag: string;
  display_name: string;
  description: string;
  downloads: number;
  likes: number;
  tag: string;
  required_vram_gb: number;
  fit_tier: string;
  fit_label: string;
  fit_reason: string;
}

const FALLBACK_HF_CATALOG = [
  {
    id: 'Qwen/Qwen2.5-Coder-7B-Instruct',
    model_tag: 'qwen2.5-coder:7b',
    display_name: 'Qwen 2.5 Coder 7B',
    description: 'Excelente geração de código e refatoração leve em GPUs de 8 GB.',
    downloads: 915000,
    likes: 3420,
    tag: 'coding',
  },
  {
    id: 'meta-llama/Llama-3.1-8B-Instruct',
    model_tag: 'llama3.1:8b',
    display_name: 'Llama 3.1 8B Instruct',
    description: 'Modelo versátil de baixa latência, ideal para auditoria local e segurança.',
    downloads: 1420000,
    likes: 5890,
    tag: 'security',
  },
  {
    id: 'deepseek-ai/DeepSeek-R1-Distill-Qwen-7B',
    model_tag: 'deepseek-r1:7b',
    display_name: 'DeepSeek R1 Distill 7B',
    description: 'Raciocínio passo a passo transparente compatível com notebooks de 8 GB VRAM.',
    downloads: 874000,
    likes: 4310,
    tag: 'reasoning',
  },
  {
    id: 'Qwen/Qwen2.5-Coder-14B-Instruct',
    model_tag: 'qwen2.5-coder:14b',
    display_name: 'Qwen 2.5 Coder 14B',
    description: 'Alta precisão arquitetural e engenharia de software (requer 12+ GB VRAM ou 32 GB RAM).',
    downloads: 612000,
    likes: 2650,
    tag: 'coding',
  },
  {
    id: 'meta-llama/Llama-3.2-3B-Instruct',
    model_tag: 'llama3.2:3b',
    display_name: 'Llama 3.2 3B Ultra Leve',
    description: 'Roda fluido até em notebooks sem GPU dedicada para notas, resumos e triagem.',
    downloads: 1180000,
    likes: 3920,
    tag: 'lightweight',
  },
  {
    id: 'Qwen/Qwen2.5-32B-Instruct',
    model_tag: 'qwen2.5:32b',
    display_name: 'Qwen 2.5 32B Instruct',
    description: 'Raciocínio avançado para workstations com 24 GB VRAM; em notebooks comuns prefira Gemini Online.',
    downloads: 430000,
    likes: 1940,
    tag: 'heavy',
  },
];

function enrichHfModel(
  raw: { id: string; model_tag?: string; display_name?: string; description?: string; downloads?: number; likes?: number; tag?: string },
  hardware: NotebookHardwareProfile
): CuratedHfModel {
  const requiredVram = estimateVramGbFromModelName(raw.id);
  const fit = evaluateVramFit(requiredVram, hardware);
  const shortName = raw.display_name || raw.id.split('/').pop() || raw.id;
  return {
    id: raw.id,
    model_tag: raw.model_tag || `hf.co/${raw.id}`,
    display_name: shortName,
    description:
      raw.description ||
      `Modelo aberto do Hugging Face (${raw.tag || 'text-generation'}) · ~${requiredVram.toFixed(1)} GB VRAM estimados.`,
    downloads: Number(raw.downloads || 0),
    likes: Number(raw.likes || 0),
    tag: raw.tag || 'text-generation',
    required_vram_gb: requiredVram,
    fit_tier: fit.tier,
    fit_label: fit.label,
    fit_reason: fit.reason,
  };
}

export function getCuratedHuggingFaceForHardware(hardware: NotebookHardwareProfile): CuratedHfModel[] {
  return FALLBACK_HF_CATALOG.map((item) => enrichHfModel(item, hardware));
}

export async function searchRealHuggingFace(
  query: string,
  limit: number,
  hardware: NotebookHardwareProfile
): Promise<{ live: boolean; items: CuratedHfModel[] }> {
  const safeLimit = Math.min(20, Math.max(1, limit || 10));
  const cleanQuery = query.trim();

  try {
    const url = `https://huggingface.co/api/models?search=${encodeURIComponent(
      cleanQuery || 'instruct'
    )}&pipeline_tag=text-generation&sort=downloads&direction=-1&limit=${safeLimit}`;
    const res = await fetchWithTimeout(
      url,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'calmon-ai-hub' },
      },
      3500
    );
    if (!res.ok) throw new Error(`HF HTTP ${res.status}`);
    const data = (await res.json()) as any[];
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('Sem resultados na API HF');
    }
    const items = data.slice(0, safeLimit).map((m) =>
      enrichHfModel(
        {
          id: String(m.id || m.modelId || ''),
          downloads: Number(m.downloads || 0),
          likes: Number(m.likes || 0),
          tag: String(m.pipeline_tag || 'text-generation'),
        },
        hardware
      )
    );
    return { live: true, items };
  } catch {
    const q = cleanQuery.toLowerCase();
    const filtered = FALLBACK_HF_CATALOG.filter(
      (m) =>
        !q ||
        m.id.toLowerCase().includes(q) ||
        m.display_name.toLowerCase().includes(q) ||
        m.tag.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q)
    ).slice(0, safeLimit);
    return {
      live: false,
      items: filtered.map((m) => enrichHfModel(m, hardware)),
    };
  }
}
