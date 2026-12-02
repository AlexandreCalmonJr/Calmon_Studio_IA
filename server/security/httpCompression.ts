/**
 * Compressão gzip para respostas JSON grandes, sem dependência externa.
 *
 * Só intercepta `res.json` — SSE (`res.write`) e arquivos estáticos continuam
 * intactos. Respostas pequenas não são comprimidas (custo > ganho).
 */

import zlib from 'node:zlib';
import type { Request, Response, NextFunction } from 'express';

export const DEFAULT_COMPRESSION_THRESHOLD = 1024;

export function acceptsGzip(acceptEncoding: string | undefined | null): boolean {
  return /\bgzip\b/i.test(String(acceptEncoding || ''));
}

export function jsonGzip(options: { threshold?: number } = {}) {
  const threshold = Math.max(0, options.threshold ?? DEFAULT_COMPRESSION_THRESHOLD);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'HEAD' || !acceptsGzip(req.headers['accept-encoding'])) {
      next();
      return;
    }

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent || res.getHeader('Content-Encoding')) {
        return originalJson(body);
      }

      let raw: Buffer;
      try {
        raw = Buffer.from(JSON.stringify(body));
      } catch {
        return originalJson(body);
      }

      if (raw.length < threshold) {
        return originalJson(body);
      }

      zlib.gzip(raw, (error, compressed) => {
        if (error) {
          originalJson(body);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(compressed.length));
        res.setHeader('Vary', 'Accept-Encoding');
        res.end(compressed);
      });
      return res;
    }) as Response['json'];

    next();
  };
}
