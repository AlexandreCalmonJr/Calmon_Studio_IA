/**
 * Headers de segurança para as respostas do Express.
 *
 * O HTML já recebe CSP via Vite (meta tag). Aqui cobrimos o que faltava:
 * sniffing de MIME, referrer, framing, permissões de hardware e HSTS em
 * produção sobre HTTPS.
 */

import type { Request, Response, NextFunction } from 'express';

export interface SecurityHeaderOptions {
  isProduction?: boolean;
}

export function buildSecurityHeaders(
  options: SecurityHeaderOptions = {},
  request?: Pick<Request, 'secure'>
): Record<string, string> {
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    // O app é servido localmente/Electron; não deve ser embutido por terceiros.
    'X-Frame-Options': 'SAMEORIGIN',
    // Microfone é necessário para o assistente de voz.
    'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=()',
  };
  if (isProduction && request?.secure) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

export function securityHeaders(options: SecurityHeaderOptions = {}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const headers = buildSecurityHeaders(options, req);
    for (const [name, value] of Object.entries(headers)) {
      if (!res.getHeader(name)) res.setHeader(name, value);
    }
    next();
  };
}
