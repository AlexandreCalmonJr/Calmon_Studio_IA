/**
 * Idempotência curta para comandos de voz/texto.
 *
 * O reconhecimento de fala duplica frases com frequência ("pausa pausa") e o
 * usuário pode repetir por impaciência. Uma janela deslizante impede executar a
 * mesma escrita duas vezes seguidas.
 */

const MAX_KEYS = 500;
const DEFAULT_WINDOW_MS = 2_000;

const claims = new Map<string, number>();

function prune(now: number, windowMs: number): void {
  for (const [key, at] of claims) {
    if (now - at > windowMs) claims.delete(key);
  }
  if (claims.size > MAX_KEYS) {
    const overflow = claims.size - MAX_KEYS;
    let removed = 0;
    for (const key of claims.keys()) {
      claims.delete(key);
      removed += 1;
      if (removed >= overflow) break;
    }
  }
}

/**
 * Retorna `true` quando a chave pode executar agora. A primeira chamada sempre
 * retorna `true`; chamadas dentro da janela retornam `false`.
 */
export function claimIdempotencyKey(
  key: string,
  windowMs = DEFAULT_WINDOW_MS,
  now = Date.now()
): boolean {
  const safeWindow = windowMs > 0 ? windowMs : DEFAULT_WINDOW_MS;
  prune(now, safeWindow);
  const previous = claims.get(key);
  if (previous !== undefined && now - previous < safeWindow) return false;
  claims.set(key, now);
  return true;
}

/** Libera a chave para permitir nova tentativa após falha/negação. */
export function releaseIdempotencyKey(key: string): void {
  claims.delete(key);
}

export function resetIdempotency(): void {
  claims.clear();
}

/** Chave estável: mesma ordem de chaves no JSON não gera chaves diferentes. */
export function stableIdempotencyKey(parts: {
  userId: string;
  sessionId?: string;
  commandId: string;
  args: Record<string, unknown>;
}): string {
  const orderedArgs = Object.keys(parts.args)
    .sort()
    .reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = parts.args[key];
      return acc;
    }, {});
  return `${parts.userId}|${parts.sessionId || 'default'}|${parts.commandId}|${JSON.stringify(orderedArgs)}`;
}
