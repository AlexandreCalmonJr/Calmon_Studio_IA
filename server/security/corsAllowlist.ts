/**
 * Allowlist estrita de origens para CORS, upgrade WebSocket e guarda de origem
 * do CSRF.
 *
 * Modelo:
 * - O shell Tauri serve a página em `http://tauri.localhost` (Windows) ou
 *   `tauri://localhost` (Linux/macOS) e fala com o Express em 127.0.0.1:<porta>.
 *   Essas origens são confiáveis por padrão, mas SEMPRE exatas: nunca há `*`,
 *   nunca refletimos uma origem arbitrária e credenciais só acompanham uma
 *   origem presente na allowlist.
 * - `calmon_ALLOWED_ORIGINS` (lista separada por vírgula) adiciona origens
 *   explícitas para outros clientes (ex.: app mobile servido em outra origem).
 * - Em desenvolvimento, a própria origem loopback do backend é aceita
 *   (127.0.0.1/localhost/[::1] na porta efetiva do socket).
 * - Requisições same-host (Origin == Host) continuam válidas: para o navegador
 *   isso é same-origin, onde CORS nem se aplica.
 */

import type { NextFunction, Request, Response } from 'express';

/** Origens do shell Tauri; qualquer outra origem precisa ser declarada. */
export const SHELL_ORIGINS: readonly string[] = Object.freeze([
  // Windows / WebView2 (esquema padrão do Tauri v2).
  'http://tauri.localhost',
  // Linux / macOS (WKWebView, WebKitGTK).
  'tauri://localhost',
]);

export const CORS_ALLOWED_METHODS: readonly string[] = Object.freeze([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

/**
 * Headers que o frontend realmente usa (sessão explícita, CSRF double-submit,
 * correlação, uploads e streaming de mídia com Range).
 */
export const CORS_ALLOWED_HEADERS: readonly string[] = Object.freeze([
  'Accept',
  'Accept-Language',
  'Authorization',
  'Cache-Control',
  'Content-Language',
  'Content-Type',
  'If-Match',
  'If-None-Match',
  'Pragma',
  'Range',
  'X-calmon-Session',
  'X-CSRF-Token',
  'X-Correlation-ID',
  'X-Force-Refresh',
  'X-Request-ID',
  'X-Requested-With',
]);

/** Headers de resposta que o JS cross-origin precisa ler (download/mídia). */
export const CORS_EXPOSED_HEADERS: readonly string[] = Object.freeze([
  'Accept-Ranges',
  'Content-Disposition',
  'Content-Range',
  'X-Correlation-ID',
]);

const ALLOWED_ORIGIN_PROTOCOLS = new Set(['http:', 'https:', 'tauri:']);

/**
 * Normaliza uma origem para `esquema://host[:porta]` minúsculo.
 *
 * Devolve `null` para valores vazios, `null`, `*`, esquemas não previstos,
 * credenciais embutidas ou URLs inválidas. Path/query/hash são descartados
 * porque origem, por definição, não os inclui.
 */
export function normalizeOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value === 'null' || value === '*') return null;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (!ALLOWED_ORIGIN_PROTOCOLS.has(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;

  return `${parsed.protocol}//${parsed.host}`.toLowerCase();
}

/**
 * Origens configuradas: shell Tauri + `calmon_ALLOWED_ORIGINS`.
 * Entradas inválidas ou `*` são simplesmente ignoradas (fail closed).
 */
export function getConfiguredAllowedOrigins(
  envValue: string | null | undefined = process.env.calmon_ALLOWED_ORIGINS
): Set<string> {
  const allowed = new Set<string>(SHELL_ORIGINS);
  for (const entry of String(envValue ?? '').split(',')) {
    const origin = normalizeOrigin(entry);
    if (origin) allowed.add(origin);
  }
  return allowed;
}

/** Origens loopback do próprio backend em desenvolvimento (porta efetiva). */
export function getLoopbackBackendOrigins(localPort?: number | null): Set<string> {
  const port = Number(localPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return new Set();
  const origins = new Set<string>();
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const origin = normalizeOrigin(`http://${host}:${port}`);
    if (origin) origins.add(origin);
  }
  return origins;
}

export interface OriginAllowOptions {
  /** Header Host da requisição (mesma origem quando coincide com o Origin). */
  hostHeader?: string | null;
  /** Porta local do socket; usada apenas fora de produção. */
  localPort?: number | null;
  isProduction?: boolean;
  /** Override injetável de `calmon_ALLOWED_ORIGINS` (testes/embeds). */
  envValue?: string | null;
}

/** Decide se uma origem pode receber cabeçalhos CORS/credenciais ou abrir WS. */
export function isOriginAllowed(rawOrigin: unknown, options: OriginAllowOptions = {}): boolean {
  const origin = normalizeOrigin(rawOrigin);
  if (!origin) return false;

  if (getConfiguredAllowedOrigins(options.envValue).has(origin)) return true;

  // Same-host: no navegador equivale a same-origin, onde CORS não se aplica.
  const hostHeader = String(options.hostHeader ?? '').trim().toLowerCase();
  if (hostHeader) {
    try {
      const parsed = new URL(origin);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.host.toLowerCase() === hostHeader
      ) {
        return true;
      }
    } catch {
      // origem já validada; mantém fail closed
    }
  }

  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  if (!isProduction && getLoopbackBackendOrigins(options.localPort).has(origin)) return true;

  return false;
}

export interface CorsAllowlistOptions {
  isProduction?: boolean;
  /** Override injetável de `calmon_ALLOWED_ORIGINS` (testes/embeds). */
  allowedOriginsEnv?: string;
}

/**
 * Middleware CORS estrito.
 *
 * - Sempre varia por Origin quando ele está presente.
 * - Origem permitida: `Access-Control-Allow-Origin` exato + credenciais.
 * - Origem negada: nenhum cabeçalho CORS é emitido; preflight recebe 403.
 *   Requisições simples seguem sem CORS (o navegador não entrega a resposta),
 *   preservando clientes nativos que não usam Origin.
 */
export function corsAllowlist(options: CorsAllowlistOptions = {}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Sempre varia por Origin: a resposta pode ganhar ou perder cabeçalhos CORS
    // conforme a origem, e caches intermediários não podem misturar variantes.
    if (typeof res.vary === 'function') res.vary('Origin');
    else if (!res.getHeader('Vary')) res.setHeader('Vary', 'Origin');

    const originHeader = req.headers.origin;
    if (!originHeader) {
      next();
      return;
    }

    const origin = normalizeOrigin(originHeader);
    const allowed =
      origin !== null &&
      isOriginAllowed(origin, {
        hostHeader: req.headers.host,
        localPort: req.socket?.localPort,
        isProduction: options.isProduction,
        envValue: options.allowedOriginsEnv,
      });

    const isPreflight =
      req.method === 'OPTIONS' && Boolean(req.headers['access-control-request-method']);

    if (!allowed) {
      if (isPreflight) {
        res.status(403).end();
        return;
      }
      next();
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');

    if (isPreflight) {
      res.setHeader('Access-Control-Allow-Methods', CORS_ALLOWED_METHODS.join(', '));
      res.setHeader('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS.join(', '));
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }

    res.setHeader('Access-Control-Expose-Headers', CORS_EXPOSED_HEADERS.join(', '));
    next();
  };
}
