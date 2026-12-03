/**
 * Limites de payload por rota.
 *
 * O padrão da API é pequeno (2 MB) para reduzir memória/DoS. Só rotas que
 * realmente carregam arquivos (áudio, planilhas, mídia) recebem o teto maior.
 * O worker Python tem o seu próprio limite (16 MB) — este é o do Node.
 */

import express, { type NextFunction, type Request, type Response } from 'express';

export const DEFAULT_JSON_LIMIT = '2mb';
export const LARGE_JSON_LIMIT = '15mb';

/** Rotas que legitimamente recebem payloads grandes (base64 de arquivo). */
const LARGE_PAYLOAD_PATHS: RegExp[] = [
  /^\/voice(\/|$)/,
  /^\/media(\/|$)/,
  /^\/assistant\/excel-dashboard$/,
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
    const parser =
      resolveJsonLimit(req.path || '') === LARGE_JSON_LIMIT
        ? largeParser
        : defaultParser;
    return parser(req, res, next);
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
