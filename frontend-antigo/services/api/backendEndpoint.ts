import type { DesktopRuntime } from '../desktop/types';

/**
 * Descoberta do backend local no shell Tauri.
 *
 * No Tauri a página é servida pelo protocolo local do shell e o Express roda
 * como sidecar em 127.0.0.1:<porta>; por isso chamadas relativas não alcançam a
 * API. O endpoint vem do comando Rust `get_backend_endpoint` como `{ url, status }`.
 */

/** Quantas vezes consultar o endpoint antes de desistir (UI não fica travada). */
export const BACKEND_ENDPOINT_ATTEMPTS = 12;
/** Intervalo entre tentativas enquanto o sidecar não está pronto. */
export const BACKEND_ENDPOINT_RETRY_MS = 250;
/**
 * Orçamento em produção: o sidecar Node pode levar dezenas de segundos no
 * primeiro boot (Windows Defender, criação do schema). Melhor esperar do que
 * cair em URL relativa e falar com o protocolo de assets do shell.
 */
export const BACKEND_ENDPOINT_PRODUCTION_ATTEMPTS = 60;
export const BACKEND_ENDPOINT_PRODUCTION_RETRY_MS = 500;

export interface DiscoverBackendOptions {
  attempts?: number;
  delayMs?: number;
  /** Injetável em testes para não esperar de verdade. */
  sleep?: (ms: number) => Promise<void>;
  /** Injetável em testes; nunca recebe a URL do endpoint. */
  warn?: (message: string) => void;
}

/** Runtime mínimo necessário para decidir se há descoberta. */
export interface BackendEndpointHost {
  runtime: DesktopRuntime;
  getBackendEndpoint(): Promise<unknown>;
}

export interface BootstrapBackendOptions extends DiscoverBackendOptions {
  /** Origem da página; em produção Tauri é o protocolo local do shell. */
  pageOrigin?: string | null;
}

interface BackendSnapshotLike {
  url: string | null;
  status: string;
}

function readSnapshot(raw: unknown): BackendSnapshotLike {
  if (typeof raw === 'string') return { url: raw, status: 'ready' };
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    const url =
      typeof record.url === 'string'
        ? record.url
        : typeof record.endpoint === 'string'
          ? record.endpoint
          : null;
    const status = typeof record.status === 'string' ? record.status : 'unknown';
    return { url, status };
  }
  return { url: null, status: 'unknown' };
}

/**
 * Normaliza o endpoint para uma origem segura.
 *
 * Aceita apenas http/https em 127.0.0.1 (loopback), descarta credenciais e
 * qualquer path/query/hash: o frontend sempre fala com a raiz do backend.
 */
export function normalizeBackendOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.hostname !== '127.0.0.1') return null;
  if (parsed.username || parsed.password) return null;
  return parsed.origin;
}

/**
 * Consulta o endpoint até ficar `ready`, com retry limitado.
 *
 * Devolve a origem normalizada ou `''` (fallback relativo) com um único aviso.
 * Nunca lança e nunca bloqueia além de `attempts * delayMs`.
 */
export async function discoverBackendOrigin(
  getBackendEndpoint: () => Promise<unknown>,
  options: DiscoverBackendOptions = {}
): Promise<string> {
  const attempts = Math.max(1, Math.floor(options.attempts ?? BACKEND_ENDPOINT_ATTEMPTS));
  const delayMs = Math.max(0, options.delayMs ?? BACKEND_ENDPOINT_RETRY_MS);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const warn = options.warn ?? ((message: string) => console.warn(message));

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const snapshot = readSnapshot(await getBackendEndpoint());
      const origin = normalizeBackendOrigin(snapshot.url);
      if (snapshot.status === 'ready' && origin) return origin;
    } catch {
      // Ponte indisponível ou comando ausente: tenta de novo até o limite.
    }
    if (attempt < attempts - 1) await sleep(delayMs);
  }

  // Aviso único e sem a URL: endpoint nunca vaza em log.
  warn('[api] backend local indisponível; mantendo chamadas relativas.');
  return '';
}

/** Origem HTTP servida em loopback (modo dev do Express/Vite). */
function isLoopbackHttpOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

/**
 * Em `tauri dev` a página é servida pelo próprio Express em localhost:3000 e o
 * endpoint descoberto é 127.0.0.1:3000: é o mesmo servidor, então relativo já
 * funciona e aplicar a origem só criaria cross-origin (CORS/cookies).
 */
function isSameLoopbackServer(pageOrigin: string, backendOrigin: string): boolean {
  try {
    const page = new URL(pageOrigin);
    const backend = new URL(backendOrigin);
    if (page.protocol !== 'http:' && page.protocol !== 'https:') return false;
    if (page.protocol !== backend.protocol) return false;
    const isLoopback = (host: string) =>
      host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (!isLoopback(page.hostname) || !isLoopback(backend.hostname)) return false;
    return page.port === backend.port;
  } catch {
    return false;
  }
}

/**
 * Ponto de entrada do bootstrap: só descobre no Tauri.
 * Web e Electron continuam com base relativa (mesma origem).
 */
export async function bootstrapBackendEndpoint(
  host: BackendEndpointHost,
  options: BootstrapBackendOptions = {}
): Promise<string> {
  if (host.runtime !== 'tauri') return '';
  const pageOrigin =
    options.pageOrigin !== undefined
      ? options.pageOrigin
      : typeof window !== 'undefined'
        ? window.location.origin
        : null;
  // Em dev o próprio Express serve a página em loopback: relativo já funciona
  // e aplicar a origem só criaria cross-origin (CORS/cookies).
  if (pageOrigin && isLoopbackHttpOrigin(pageOrigin)) return '';
  const origin = await discoverBackendOrigin(() => host.getBackendEndpoint(), {
    ...options,
    attempts: options.attempts ?? BACKEND_ENDPOINT_PRODUCTION_ATTEMPTS,
    delayMs: options.delayMs ?? BACKEND_ENDPOINT_PRODUCTION_RETRY_MS,
  });
  if (!origin) return '';
  if (pageOrigin && isSameLoopbackServer(pageOrigin, origin)) return '';
  return origin;
}
