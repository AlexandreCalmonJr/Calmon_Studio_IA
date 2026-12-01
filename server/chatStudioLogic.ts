/**
 * Lógica pura e testável do Calmon Studio (Fases 1–4):
 * - Validação de anexos multimodais (imagens PNG/JPEG/WEBP, PDF, texto)
 * - Estimativa de telemetria (tok/s, tokens, custo estimado USD)
 * - Contexto RAG de Projetos do Estúdio com citações numeradas [1][2]
 * - Extração e renderização de {{variaveis}} na Biblioteca de Prompts
 * - Diff linha-a-linha para histórico de versões do Canvas de Artefatos
 */

export interface MultimodalAttachmentInput {
  name: string;
  mimeType: string;
  dataBase64?: string;
  textContent?: string;
  kind?: 'image' | 'pdf' | 'text';
  sizeBytes?: number;
}

export interface ValidatedMultimodalAttachment {
  name: string;
  mimeType: string;
  kind: 'image' | 'pdf' | 'text';
  dataBase64?: string;
  textContent?: string;
  sizeBytes: number;
}

export interface MessageTelemetry {
  model: string;
  provider?: string;
  ttft_ms: number;
  latency_ms: number;
  tokens_per_sec: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface ProjectCitation {
  index: number;
  doc_id: string;
  title: string;
  source_type: string;
  excerpt: string;
  score: number;
}

export interface LineDiffItem {
  type: 'equal' | 'add' | 'remove';
  line: string;
  lineNumberBefore?: number;
  lineNumberAfter?: number;
}

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const ALLOWED_PDF_MIMES = new Set(['application/pdf']);
const ALLOWED_TEXT_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/html',
  'text/css',
  'text/javascript',
  'application/json',
  'application/xml',
  'application/javascript',
  'application/typescript',
]);

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_ATTACHMENTS_PER_MESSAGE = 6;

function normalizeMimeType(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase().split(';')[0];
  return clean === 'image/jpg' ? 'image/jpeg' : clean;
}

function stripDataUrlPrefix(raw: string): string {
  const trimmed = String(raw || '').trim();
  const idx = trimmed.indexOf('base64,');
  return idx >= 0 ? trimmed.slice(idx + 'base64,'.length).trim() : trimmed;
}

function estimateBase64Bytes(b64: string): number {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * Valida anexos enviados no chat (allowlist de MIME, limite de 10 MB por arquivo e 6 anexos).
 */
export function validateMultimodalAttachments(
  rawList: unknown
): { valid: ValidatedMultimodalAttachment[]; errors: string[] } {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return { valid: [], errors: [] };
  }

  const valid: ValidatedMultimodalAttachment[] = [];
  const errors: string[] = [];

  if (rawList.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    errors.push(`Limite máximo de ${MAX_ATTACHMENTS_PER_MESSAGE} anexos por mensagem excedido.`);
  }

  const slice = rawList.slice(0, MAX_ATTACHMENTS_PER_MESSAGE);
  for (let i = 0; i < slice.length; i += 1) {
    const item = slice[i] as Partial<MultimodalAttachmentInput> | null;
    if (!item || typeof item !== 'object') {
      errors.push(`Anexo #${i + 1} inválido.`);
      continue;
    }

    const name = String(item.name || `anexo_${i + 1}`)
      .replace(/[\r\n\t]/g, ' ')
      .trim()
      .slice(0, 140) || `anexo_${i + 1}`;
    const mimeType = normalizeMimeType(String(item.mimeType || 'text/plain'));

    if (ALLOWED_IMAGE_MIMES.has(mimeType)) {
      const dataBase64 = stripDataUrlPrefix(String(item.dataBase64 || ''));
      if (!dataBase64 || !/^[A-Za-z0-9+/=\s]+$/.test(dataBase64)) {
        errors.push(`Imagem "${name}" sem conteúdo base64 válido.`);
        continue;
      }
      const bytes = estimateBase64Bytes(dataBase64);
      if (bytes <= 0 || bytes > MAX_ATTACHMENT_BYTES) {
        errors.push(`Imagem "${name}" excede o limite de 10 MB.`);
        continue;
      }
      valid.push({ name, mimeType, kind: 'image', dataBase64, sizeBytes: bytes });
      continue;
    }

    if (ALLOWED_PDF_MIMES.has(mimeType)) {
      const dataBase64 = stripDataUrlPrefix(String(item.dataBase64 || ''));
      if (!dataBase64 || !/^[A-Za-z0-9+/=\s]+$/.test(dataBase64)) {
        errors.push(`PDF "${name}" sem conteúdo base64 válido.`);
        continue;
      }
      const bytes = estimateBase64Bytes(dataBase64);
      if (bytes <= 0 || bytes > MAX_ATTACHMENT_BYTES) {
        errors.push(`PDF "${name}" excede o limite de 10 MB.`);
        continue;
      }
      valid.push({ name, mimeType, kind: 'pdf', dataBase64, sizeBytes: bytes });
      continue;
    }

    if (ALLOWED_TEXT_MIMES.has(mimeType) || mimeType.startsWith('text/')) {
      const textContent = String(item.textContent || '').slice(0, 120_000);
      const bytes = Buffer.byteLength(textContent, 'utf8');
      if (bytes > MAX_ATTACHMENT_BYTES) {
        errors.push(`Arquivo "${name}" excede o limite de 10 MB.`);
        continue;
      }
      valid.push({ name, mimeType, kind: 'text', textContent, sizeBytes: bytes });
      continue;
    }

    errors.push(`Tipo MIME não permitido para "${name}" (${mimeType || 'desconhecido'}).`);
  }

  return { valid, errors };
}

/**
 * Tabela aproximada de custo USD por 1 milhão de tokens (input / output) para referência de telemetria.
 */
const MODEL_PRICING_PER_1M: Array<{ match: RegExp; inputUsd: number; outputUsd: number }> = [
  { match: /gemini-3\.1-flash-lite|flash-lite/i, inputUsd: 0.075, outputUsd: 0.30 },
  { match: /gemini-4-hydrogen|gemini-2\.5-flash|flash/i, inputUsd: 0.15, outputUsd: 0.60 },
  { match: /gemini-4-neon|gemini-4-carbon|gemini-4-argon|pro/i, inputUsd: 1.25, outputUsd: 5.0 },
  { match: /gpt-4o-mini|gpt-4\.1-mini|gpt-5-mini/i, inputUsd: 0.15, outputUsd: 0.60 },
  { match: /gpt-4\.1|gpt-4o|gpt-5/i, inputUsd: 2.5, outputUsd: 10.0 },
  { match: /claude.*haiku/i, inputUsd: 0.8, outputUsd: 4.0 },
  { match: /claude.*sonnet/i, inputUsd: 3.0, outputUsd: 15.0 },
  { match: /claude.*opus/i, inputUsd: 15.0, outputUsd: 75.0 },
  { match: /deepseek/i, inputUsd: 0.27, outputUsd: 1.1 },
  { match: /ollama|qwen|llama|mistral|gemma|phi|local/i, inputUsd: 0, outputUsd: 0 },
];

export function estimateInferenceTelemetry(input: {
  model: string;
  provider?: string;
  promptChars: number;
  completionChars: number;
  latencyMs: number;
  ttftMs?: number;
  promptTokens?: number;
  completionTokens?: number;
}): MessageTelemetry {
  const promptTokens =
    typeof input.promptTokens === 'number' && input.promptTokens > 0
      ? Math.round(input.promptTokens)
      : Math.max(1, Math.ceil(Math.max(0, input.promptChars) / 4));
  const completionTokens =
    typeof input.completionTokens === 'number' && input.completionTokens > 0
      ? Math.round(input.completionTokens)
      : Math.max(1, Math.ceil(Math.max(0, input.completionChars) / 4));
  const totalTokens = promptTokens + completionTokens;
  const safeLatencyMs = Math.max(1, Math.round(input.latencyMs || 1));
  const safeTtftMs =
    typeof input.ttftMs === 'number' && input.ttftMs > 0
      ? Math.min(safeLatencyMs, Math.round(input.ttftMs))
      : Math.max(1, Math.round(safeLatencyMs * 0.28));
  const generationSeconds = Math.max(0.05, (safeLatencyMs - safeTtftMs * 0.5) / 1000);
  const tokensPerSec = Number((completionTokens / generationSeconds).toFixed(1));

  const providerLower = String(input.provider || '').toLowerCase();
  const isLocal = providerLower.includes('ollama') || providerLower.includes('local');
  const pricing = isLocal
    ? { inputUsd: 0, outputUsd: 0 }
    : MODEL_PRICING_PER_1M.find((p) => p.match.test(input.model)) || {
        inputUsd: 0.25,
        outputUsd: 1.0,
      };

  const estimatedCostUsd = Number(
    ((promptTokens / 1_000_000) * pricing.inputUsd + (completionTokens / 1_000_000) * pricing.outputUsd).toFixed(6)
  );

  return {
    model: input.model || 'desconhecido',
    provider: input.provider,
    ttft_ms: safeTtftMs,
    latency_ms: safeLatencyMs,
    tokens_per_sec: tokensPerSec,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    estimated_cost_usd: estimatedCostUsd,
  };
}

function tokenizeQuery(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length >= 2);
}

/**
 * Seleciona trechos relevantes dos documentos de um Projeto do Estúdio e gera citações numeradas [1][2].
 */
export function buildProjectRagContext(
  documents: Array<{ id: string; title: string; content: string; source_type?: string }>,
  query: string,
  maxCitations = 4
): { contextBlock: string; citations: ProjectCitation[] } {
  if (!Array.isArray(documents) || documents.length === 0) {
    return { contextBlock: '', citations: [] };
  }

  const queryTokens = Array.from(new Set(tokenizeQuery(query)));
  const scored: Array<{
    doc_id: string;
    title: string;
    source_type: string;
    excerpt: string;
    score: number;
  }> = [];

  for (const doc of documents) {
    const rawContent = String(doc.content || '').trim();
    if (!rawContent) continue;

    // Divide em parágrafos/blocos de até ~700 caracteres para destacar o trecho mais relevante
    const chunks = rawContent
      .split(/\n{2,}/)
      .map((c) => c.trim())
      .filter(Boolean);
    const candidateChunks = chunks.length > 0 ? chunks : [rawContent.slice(0, 700)];

    let bestChunk = candidateChunks[0].slice(0, 700);
    let bestScore = 0.05;

    const titleNorm = String(doc.title || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    for (const chunk of candidateChunks) {
      const chunkNorm = chunk
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      let score = 0;
      for (const token of queryTokens) {
        if (chunkNorm.includes(token)) score += 2;
        if (titleNorm.includes(token)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestChunk = chunk.slice(0, 700);
      }
    }

    scored.push({
      doc_id: doc.id,
      title: doc.title,
      source_type: doc.source_type || 'document',
      excerpt: bestChunk,
      score: bestScore,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const picked = scored.slice(0, Math.max(1, Math.min(8, maxCitations)));

  const citations: ProjectCitation[] = picked.map((item, idx) => ({
    index: idx + 1,
    doc_id: item.doc_id,
    title: item.title,
    source_type: item.source_type,
    excerpt: item.excerpt,
    score: item.score,
  }));

  if (citations.length === 0) {
    return { contextBlock: '', citations: [] };
  }

  const lines = citations.map(
    (c) => `[${c.index}] ${c.title} (${c.source_type}):\n${c.excerpt}`
  );
  const contextBlock =
    `FONTES DO PROJETO ATIVO (cite usando [1], [2], etc. sempre que utilizar informações destes documentos):\n\n` +
    lines.join('\n\n---\n\n');

  return { contextBlock, citations };
}

/**
 * Extrai nomes únicos de variáveis no formato {{variavel}} preservando ordem de aparição.
 */
export function extractPromptVariables(template: string): string[] {
  const seen = new Set<string>();
  const vars: string[] = [];
  const regex = /\{\{\s*([a-zA-Z0-9_À-ÿ.-]{1,48})\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(String(template || ''))) !== null) {
    const name = match[1].trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      vars.push(name);
    }
  }
  return vars;
}

/**
 * Renderiza um template substituindo {{variavel}} pelos valores fornecidos.
 */
export function renderPromptTemplate(
  template: string,
  values: Record<string, string | undefined | null>
): string {
  return String(template || '').replace(
    /\{\{\s*([a-zA-Z0-9_À-ÿ.-]{1,48})\s*\}\}/g,
    (full, key: string) => {
      const val = values[key.trim()];
      return val !== undefined && val !== null && String(val).length > 0 ? String(val) : full;
    }
  );
}

/**
 * Diff simples linha-a-linha baseado em LCS para exibir alterações entre versões no Canvas de Artefatos.
 */
export function computeSimpleLineDiff(beforeText: string, afterText: string): LineDiffItem[] {
  const a = String(beforeText || '').split('\n');
  const b = String(afterText || '').split('\n');

  // Limite de segurança para arquivos muito grandes
  if (a.length * b.length > 250_000) {
    return [
      ...a.map((line, i) => ({ type: 'remove' as const, line, lineNumberBefore: i + 1 })),
      ...b.map((line, i) => ({ type: 'add' as const, line, lineNumberAfter: i + 1 })),
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: LineDiffItem[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ type: 'equal', line: a[i], lineNumberBefore: i + 1, lineNumberAfter: j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'remove', line: a[i], lineNumberBefore: i + 1 });
      i += 1;
    } else {
      result.push({ type: 'add', line: b[j], lineNumberAfter: j + 1 });
      j += 1;
    }
  }
  while (i < m) {
    result.push({ type: 'remove', line: a[i], lineNumberBefore: i + 1 });
    i += 1;
  }
  while (j < n) {
    result.push({ type: 'add', line: b[j], lineNumberAfter: j + 1 });
    j += 1;
  }

  return result;
}
