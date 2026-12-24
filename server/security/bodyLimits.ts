/**
 * Limites de payload por rota.
 *
 * O padrão da API é pequeno (2 MB) para reduzir memória/DoS. Só rotas que
 * realmente carregam arquivos (áudio, planilhas, mídia) recebem o teto maior.
 * O worker Python tem o seu próprio limite (16 MB) — este é o do Node.
 */

import express, { type NextFunction, type Request, type Response } from 'express';

export const DEFAULT_JSON_LIMIT = '2mb';
export const LARGE_JSON_LIMIT = '8mb';
const LARGE_JSON_MAX_BYTES = 8 * 1024 * 1024;
const MAX_CONCURRENT_LARGE_REQUESTS = 4;
let activeLargeRequests = 0;

/** Rotas que legitimamente recebem payloads grandes (base64 de arquivo). */
const LARGE_PAYLOAD_PATHS: RegExp[] = [
  /^\/voice(\/|$)/,
  /^\/media(\/|$)/,
  /^\/assistant\/excel-dashboard$/,
  /^\/ontology(\/|$)/,
  /^\/python(\/|$)/,
];

export function resolveJsonLimit(pathname: string): string {
  return LARGE_PAYLOAD_PATHS.some((pattern) => pattern.test(pathname))
    ? LARGE_JSON_LIMIT
    : DEFAULT_JSON_LIMIT;
}

/**
 * Parser JSON que escolhe o limite pelo caminho da requisição.
 * Deve ser montado no mesmo nível em que as rotas usam `req.path` relativo.
 */
export function jsonBodyLimits() {
  const defaultParser = express.json({ limit: DEFAULT_JSON_LIMIT });
  const largeParser = express.json({ limit: LARGE_JSON_LIMIT });

  return (req: Request, res: Response, next: NextFunction) => {
    const isLarge = resolveJsonLimit(req.path || '') === LARGE_JSON_LIMIT;
    if (!isLarge) {
      return defaultParser(req, res, next);
    }

    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      const rawLength = req.headers['content-length'];
      if (rawLength === undefined) {
        res.status(411).json({
          detail: 'Header Content-Length obrigatório para esta rota.',
          code: 'length_required',
        });
        return;
      }
      const contentLength = Number(rawLength);
      if (!Number.isFinite(contentLength) || contentLength < 0) {
        res.status(400).json({
          detail: 'Header Content-Length inválido.',
          code: 'invalid_content_length',
        });
        return;
      }
      if (contentLength > LARGE_JSON_MAX_BYTES) {
        res.status(413).json({
          detail: `Payload excede o limite permitido (${LARGE_JSON_LIMIT}).`,
          code: 'payload_too_large',
        });
        return;
      }
    }

    if (activeLargeRequests >= MAX_CONCURRENT_LARGE_REQUESTS) {
      res.status(503).json({
        detail: 'Muitas requisições de mídia/arquivo simultâneas. Tente novamente em instantes.',
        code: 'too_many_uploads',
      });
      return;
    }

    activeLargeRequests += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeLargeRequests = Math.max(0, activeLargeRequests - 1);
    };
    res.once('finish', release);
    res.once('close', release);

    return largeParser(req, res, next);
  };
}

/** Converte erros de parser em respostas JSON estruturadas (413/400). */
export function payloadErrorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  const type = (error as { type?: string } | null)?.type;

  if (type === 'entity.too.large') {
    res.status(413).json({
      error: 'Payload Too Large',
      detail: 'Corpo da requisição excede o limite desta rota.',
      code: 'payload_too_large',
      status: 413,
    });
    return;
  }

  if (type === 'entity.parse.failed') {
    res.status(400).json({
      error: 'Bad Request',
      detail: 'JSON inválido no corpo da requisição.',
      code: 'invalid_json',
      status: 400,
    });
    return;
  }

  next(error);
}
