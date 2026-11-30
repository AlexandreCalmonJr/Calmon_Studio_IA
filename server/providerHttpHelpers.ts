/**
 * Helpers centralizados de timeout, parsing de erros HTTP e formatação de falhas
 * de rede para provedores externos de IA.
 */

export function isAbortLikeError(err: unknown): boolean {
  const rec = err as { name?: string; code?: string } | null;
  return rec?.name === 'AbortError' || rec?.name === 'TimeoutError' || rec?.code === 'ABORT_ERR';
}

/**
 * Repassa o cancelamento do cliente para um AbortController interno.
 * Retorna uma função de limpeza para remover o listener.
 */
export function linkAbortSignal(controller: AbortController, externalSignal?: AbortSignal | null): () => void {
  if (!externalSignal) return () => {};
  if (externalSignal.aborted) {
    controller.abort(externalSignal.reason);
    return () => {};
  }
  const onAbort = () => controller.abort(externalSignal.reason);
  externalSignal.addEventListener('abort', onAbort, { once: true });
  return () => externalSignal.removeEventListener('abort', onAbort);
}

/**
 * `fetch` com timeout dedicado e cancelamento externo encadeado.
 * O timeout é sinalizado como `TimeoutError` (transitório) e o cancelamento
 * do cliente preserva o motivo original (não deve ser repetido).
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal | null
): Promise<Response> {
  const controller = new AbortController();
  const unlink = linkAbortSignal(controller, externalSignal);
  const timeout = setTimeout(() => {
    controller.abort(new DOMException(`Tempo limite de ${timeoutMs}ms excedido`, 'TimeoutError'));
  }, Math.max(1, timeoutMs));
  if (typeof (timeout as { unref?: () => void }).unref === 'function') {
    (timeout as { unref: () => void }).unref();
  }
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: init.redirect ?? 'error',
    });
  } finally {
    clearTimeout(timeout);
    unlink();
  }
}

/** Extrai uma mensagem curta e segura de uma resposta HTTP de erro. */
export async function extractProviderHttpError(
  response: Response,
  secretToMask?: string,
  maxLen = 180
): Promise<string> {
  let detail = `HTTP ${response.status}`;
  try {
    const errJson = (await response.json()) as Record<string, any>;
    const rawMsg = errJson?.error?.message || errJson?.message || errJson?.detail;
    if (rawMsg) {
      let msg = String(rawMsg);
      if (secretToMask) {
        msg = msg.split(secretToMask).join('[chave oculta]');
      }
      detail = `${detail}: ${msg.slice(0, maxLen)}`;
    }
  } catch {
    // Sem corpo JSON legível
  }
  return detail;
}

export function formatProviderNetworkError(err: unknown, providerLabel: string): string {
  const anyErr = err as { name?: string; message?: string } | null;
  if (anyErr?.name === 'TimeoutError' || anyErr?.message?.toLowerCase().includes('tempo limite')) {
    return `Tempo limite de conexão/primeiro token excedido ao contatar ${providerLabel}.`;
  }
  if (anyErr?.name === 'AbortError') {
    return `Requisição cancelada antes da resposta de ${providerLabel}.`;
  }
  return `Não foi possível alcançar ${providerLabel}: ${String(anyErr?.message || 'erro de rede').slice(0, 160)}`;
}
