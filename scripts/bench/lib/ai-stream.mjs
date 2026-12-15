/**
 * Streaming SSE do harness (cenários D/E).
 *
 * Mede o backend Express diretamente (sem UI): TTFT até o primeiro evento de
 * token, duração total, eventos de token recebidos, tokens/s e contagem de
 * erros/não-2xx. Nenhum conteúdo de resposta nem valor de chave de API entra no
 * relatório: só nomes de variáveis de ambiente e estatísticas.
 */
import { round, summarizeLatency } from './metrics.mjs';

/** Variáveis de provedor reconhecidas (mesmos nomes usados pelo backend). */
export const PROVIDER_ENV_VARS = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'NVIDIA_API_KEY',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
  'XAI_API_KEY',
  'CUSTOM_LLM_API_KEY',
];

const PROVIDER_CATALOG = [
  { id: 'gemini', envVar: 'GEMINI_API_KEY' },
  { id: 'google', envVar: 'GOOGLE_API_KEY' },
  { id: 'anthropic', envVar: 'ANTHROPIC_API_KEY' },
  { id: 'openai', envVar: 'OPENAI_API_KEY' },
  { id: 'deepseek', envVar: 'DEEPSEEK_API_KEY' },
  { id: 'nvidia', envVar: 'NVIDIA_API_KEY' },
  { id: 'groq', envVar: 'GROQ_API_KEY' },
  { id: 'openrouter', envVar: 'OPENROUTER_API_KEY' },
  { id: 'xai', envVar: 'XAI_API_KEY' },
  { id: 'custom', envVar: 'CUSTOM_LLM_API_KEY' },
];

/**
 * Provedores com chave presente no ambiente. Devolve apenas id e nome da
 * variável (nunca o valor), na ordem do catálogo.
 */
export function detectAiProviders(env = process.env) {
  return PROVIDER_CATALOG.filter(
    (provider) => typeof env[provider.envVar] === 'string' && env[provider.envVar].trim(),
  ).map((provider) => ({ id: provider.id, envVar: provider.envVar }));
}

/**
 * Subconjunto do ambiente com as chaves de provedor, para herdar no processo
 * sob teste somente nos cenários D/E. Os valores nunca são logados.
 */
export function providerEnvFromProcess(env = process.env) {
  const inherited = {};
  for (const name of PROVIDER_ENV_VARS) {
    const value = env[name];
    if (typeof value === 'string' && value.trim()) inherited[name] = value;
  }
  return inherited;
}

/**
 * Remove valores de chaves de provedor de qualquer texto que vá para o
 * relatório/log (defesa extra contra mensagens de erro que ecoem a chave).
 */
export function redactProviderSecrets(text) {
  let output = String(text ?? '');
  for (const name of PROVIDER_ENV_VARS) {
    const value = process.env[name];
    if (typeof value === 'string' && value.length >= 8) output = output.split(value).join('[redacted]');
  }
  return output;
}

/** Um bloco SSE bruto -> { name, data, json }. Ignora comentários e campos vazios. */
export function parseSseEvent(rawBlock) {
  const lines = String(rawBlock || '').split('\n');
  let name = null;
  const data = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    const separator = line.indexOf(':');
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? '' : line.slice(separator + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') name = value;
    else if (field === 'data') data.push(value);
  }
  if (!data.length) return null;
  const joined = data.join('\n');
  let json = null;
  try {
    json = JSON.parse(joined);
  } catch {
    json = null;
  }
  return { name, data: joined, json };
}

/**
 * Executa um POST SSE e mede o stream inteiro.
 *
 * - `timeoutMs`: limite total da requisição (aborta o fetch).
 * - `idleTimeoutMs`: aborta se nenhum chunk chegar nesse intervalo (padrão: metade do total, até 60 s).
 * - `isTokenEvent(event)`: identifica eventos que carregam token (TTFT/tokens).
 * - `completionTypes`: tipos de evento que marcam conclusão normal (`done`, `final`).
 *
 * O reader é sempre cancelado no finally; nenhum texto gerado é retornado.
 */
export async function measureSseRequest({
  baseUrl,
  path: routePath,
  label,
  headers = {},
  body,
  timeoutMs = 180_000,
  idleTimeoutMs = Math.min(60_000, Math.max(1_000, Math.floor(timeoutMs / 2))),
  isTokenEvent = (event) => event?.type === 'token',
  completionTypes = ['done', 'final'],
  fetchImpl = fetch,
}) {
  const controller = new AbortController();
  let abortReason = null;
  const abort = (reason) => {
    abortReason = reason;
    try {
      controller.abort(new Error(reason));
    } catch {
      controller.abort();
    }
  };
  const overallTimer = setTimeout(() => abort(`timeout de ${timeoutMs} ms`), timeoutMs);
  let idleTimer = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) idleTimer = setTimeout(() => abort(`inatividade SSE > ${idleTimeoutMs} ms`), idleTimeoutMs);
  };

  const started = performance.now();
  const measurement = {
    label: label || `POST ${routePath}`,
    path: routePath,
    method: 'POST',
    status: null,
    httpOk: false,
    ok: false,
    headersMs: null,
    firstEventMs: null,
    ttftMs: null,
    durationMs: null,
    eventCount: 0,
    eventCounts: {},
    tokenEvents: 0,
    tokenChars: 0,
    tokensPerSecond: null,
    generationTokensPerSecond: null,
    completed: false,
    completionType: null,
    errorEvents: 0,
    errors: [],
    aborted: false,
    abortReason: null,
  };

  const handleBlock = (rawBlock) => {
    const event = parseSseEvent(rawBlock);
    if (!event) return false;
    if (event.data === '[DONE]') return true;
    const elapsed = performance.now() - started;
    if (measurement.firstEventMs === null) measurement.firstEventMs = elapsed;
    measurement.eventCount += 1;
    const type = String(event.json?.type || event.name || 'message');
    measurement.eventCounts[type] = (measurement.eventCounts[type] || 0) + 1;
    if (isTokenEvent(event.json)) {
      if (measurement.ttftMs === null) measurement.ttftMs = elapsed;
      measurement.tokenEvents += 1;
      const chunk = event.json?.chunk ?? event.json?.content ?? event.data;
      measurement.tokenChars += String(chunk ?? '').length;
    }
    if (completionTypes.includes(type)) {
      measurement.completed = true;
      measurement.completionType = type;
    }
    if (type === 'error') {
      measurement.errorEvents += 1;
      const detail = redactProviderSecrets(String(event.json?.error || event.json?.message || 'erro SSE'))
        .replace(/\s+/g, ' ')
        .slice(0, 300);
      measurement.errors.push(detail);
    }
    return false;
  };

  let reader = null;
  try {
    resetIdle();
    const requestHeaders = { ...headers, accept: 'text/event-stream' };
    const init = { method: 'POST', headers: requestHeaders, signal: controller.signal };
    if (body !== undefined) {
      requestHeaders['content-type'] = requestHeaders['content-type'] || 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetchImpl(baseUrl + routePath, init);
    measurement.headersMs = performance.now() - started;
    measurement.status = response.status;
    measurement.httpOk = response.ok;

    if (!response.ok || !response.body) {
      let text = '';
      try {
        text = (await response.text()).slice(0, 500);
      } catch {
        text = '';
      }
      measurement.errors.push(
        redactProviderSecrets(`HTTP ${response.status}${text ? `: ${text.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`),
      );
      measurement.durationMs = performance.now() - started;
      return measurement;
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = false;
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) break;
      resetIdle();
      buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const rawBlock = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (handleBlock(rawBlock)) {
          done = true;
          break;
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    if (!done && buffer.trim()) handleBlock(buffer);
  } catch (error) {
    measurement.aborted = controller.signal.aborted;
    if (measurement.aborted) {
      measurement.abortReason = abortReason || String(controller.signal.reason?.message || controller.signal.reason || 'abortado');
    } else {
      measurement.errors.push(redactProviderSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300));
    }
  } finally {
    clearTimeout(overallTimer);
    if (idleTimer) clearTimeout(idleTimer);
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // stream já encerrado
      }
    }
  }

  if (measurement.durationMs === null) measurement.durationMs = performance.now() - started;
  const seconds = measurement.durationMs / 1000;
  measurement.tokensPerSecond = seconds > 0 ? round(measurement.tokenEvents / seconds, 2) : null;
  const generationMs = measurement.ttftMs === null ? null : measurement.durationMs - measurement.ttftMs;
  measurement.generationTokensPerSecond =
    generationMs && generationMs > 0 ? round(measurement.tokenEvents / (generationMs / 1000), 2) : null;
  measurement.ok =
    Boolean(measurement.httpOk) && !measurement.aborted && measurement.errorEvents === 0;
  return measurement;
}

/** Resume as medições de um cenário em métricas achatáveis para o relatório. */
export function summarizeSseMeasurements(measurements) {
  const list = measurements || [];
  const successful = list.filter((entry) => entry.ok && entry.tokenEvents > 0);
  const stat = (key) => {
    const values = successful
      .map((entry) => entry[key])
      .filter((value) => typeof value === 'number' && Number.isFinite(value));
    if (!values.length) return null;
    const summary = summarizeLatency(values);
    return { p50: round(summary.p50, 1), p95: round(summary.p95, 1), p99: round(summary.p99, 1) };
  };
  return {
    iterations: list.length,
    iterationsOk: successful.length,
    errors: list.filter((entry) => !entry.ok).length,
    non2xx: list.filter((entry) => typeof entry.status === 'number' && (entry.status < 200 || entry.status >= 300)).length,
    completed: list.filter((entry) => entry.completed).length,
    ttftMs: stat('ttftMs'),
    durationMs: stat('durationMs'),
    tokensPerSecond: stat('tokensPerSecond'),
    generationTokensPerSecond: stat('generationTokensPerSecond'),
    tokenEvents: stat('tokenEvents'),
  };
}
