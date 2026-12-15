import { getPairedHostUrl } from '../mobile/localMobileAi';
import { normalizeBackendOrigin } from './backendEndpoint';

/**
 * Origem absoluta do backend local quando descoberta no bootstrap (Tauri).
 * Vazio no Electron/web: as chamadas continuam relativas (mesma origem).
 */
let backendOrigin = '';

function computeApiBase(): string {
  const pairedHost = typeof window !== 'undefined' ? getPairedHostUrl() : '';
  if (pairedHost) return `${pairedHost}/api/v1`;
  return backendOrigin ? `${backendOrigin}/api/v1` : '/api/v1';
}

export function getApiBase(): string {
  return computeApiBase();
}

/**
 * `let` + setter mantém a semântica de live binding do ESM: os módulos que
 * importam `API_BASE` leem o valor atualizado em tempo de chamada.
 */
export let API_BASE = computeApiBase();

export function getBackendOrigin(): string {
  return backendOrigin;
}

/** Aplica a origem descoberta (ou limpa). Retorna o `API_BASE` resultante. */
export function setBackendOrigin(origin: string | null): string {
  backendOrigin = normalizeBackendOrigin(origin) ?? '';
  API_BASE = computeApiBase();
  return API_BASE;
}

/**
 * URL de WebSocket para o backend certo: origem local no Tauri, `location.host`
 * no Electron/navegador. Mantém o path do contrato (`/ws`).
 */
export function getBackendWsUrl(path = '/ws'): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  let base = backendOrigin;
  if (!base && typeof window !== 'undefined') base = window.location.origin;
  if (!base) return `ws://127.0.0.1${suffix}`;
  try {
    const parsed = new URL(base);
    const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${parsed.host}${suffix}`;
  } catch {
    return `ws://127.0.0.1${suffix}`;
  }
}

export async function handleApiResponse<T>(res: Response, defaultErrorMsg: string): Promise<T> {
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ detail: defaultErrorMsg }));
    throw new Error(errorData.detail || defaultErrorMsg);
  }
  return res.json();
}
