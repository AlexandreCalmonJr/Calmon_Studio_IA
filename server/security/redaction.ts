/**
 * Redação defensiva de credenciais em logs, mensagens de erro e auditoria.
 *
 * Objetivo: nunca persistir/exibir chaves de API, tokens Bearer ou segredos
 * nomeados (`password=`, `api_key:`). A função é pura e conservadora — só
 * remove padrões com aparência inequívoca de credencial.
 */

const REPLACEMENT = '[REDACTED]';

const SECRET_PATTERNS: Array<RegExp> = [
  // Chaves prefixadas conhecidas (NVIDIA NIM, OpenAI/Anthropic/DeepSeek, Groq, OpenRouter, xAI)
  /\bnvapi-[A-Za-z0-9_-]{12,}/g,
  /\bsk-(?:ant-|or-v1-|proj-)?[A-Za-z0-9_-]{12,}/g,
  /\bgsk_[A-Za-z0-9_-]{12,}/g,
  /\bxai-[A-Za-z0-9_-]{12,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  // Tokens em cabeçalhos Authorization
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
  // Atribuições explícitas de segredo em texto/log
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|authorization)\b(\s*[:=]\s*)(["']?)[^\s"',;}]{6,}\3/gi,
];

const SECRET_KEY_NAME = /(api[_-]?key|token|secret|password|passwd|authorization|credential)/i;

export function redactSecrets(input: string): string {
  let text = String(input ?? '');
  if (!text) return text;
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, (match, prefix?: string, sep?: string, quote?: string) => {
      if (typeof prefix === 'string' && prefix) {
        return `${prefix}${sep ?? ''}${quote ?? ''}${REPLACEMENT}${quote ?? ''}`;
      }
      return REPLACEMENT;
    });
  }
  return text;
}

/** Redige recursivamente valores de objetos (sem mutar a entrada). */
export function redactDeep<T>(value: T, depth = 0): T {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value) as unknown as T;
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, depth + 1)) as unknown as T;
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_NAME.test(key) && typeof item === 'string' && item.trim()) {
        output[key] = REPLACEMENT;
      } else {
        output[key] = redactDeep(item, depth + 1);
      }
    }
    return output as unknown as T;
  }
  return value;
}
