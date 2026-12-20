import express, { Request, Response, Router } from 'express';
import { requireAuth } from '../state/serverState.ts';

/**
 * Ponte opcional para o Ontology Anything (microserviço Rust stateless,
 * Apache-2.0): converte qualquer arquivo em ontologia com proveniência.
 *
 * Contrato do sidecar: POST {ONTOLOGY_ANYTHING_URL}/v1/ontology/extract
 * (multipart: `file` + `options` JSON). O binário é opcional: sem ele o status
 * fica offline e a extração responde 503 — nunca inventamos um resultado.
 */
export const ONTOLOGY_DEFAULT_URL = 'http://127.0.0.1:8080';
/** Limite do arquivo já decodificado (o corpo JSON em base64 é maior que isto). */
export const ONTOLOGY_MAX_DECODED_BYTES = 8 * 1024 * 1024;
const STATUS_PROBE_TIMEOUT_MS = 1_500;
const EXTRACT_TIMEOUT_MS = 120_000;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export interface OntologyRouterDeps {
  /** Sobrescreve o limite decodificado (testes); padrão de 8 MB. */
  maxDecodedBytes?: number;
}

/** URL base do sidecar, normalizada sem barra final. */
export function resolveOntologyUrl(): string {
  const raw = (process.env.ONTOLOGY_ANYTHING_URL || '').trim();
  const base = raw || ONTOLOGY_DEFAULT_URL;
  return base.replace(/\/+$/, '');
}

function describeFetchError(error: unknown): string {
  const record = (error ?? {}) as { name?: unknown; message?: unknown; cause?: unknown };
  const name = typeof record.name === 'string' ? record.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'tempo limite esgotado';

  const cause = record.cause as
    | { code?: unknown; errors?: Array<{ code?: unknown }> }
    | undefined;
  const code =
    typeof cause?.code === 'string'
      ? cause.code
      : Array.isArray(cause?.errors) && typeof cause.errors[0]?.code === 'string'
        ? cause.errors[0].code
        : '';
  if (code === 'ECONNREFUSED') return 'conexão recusada (o sidecar não está rodando?)';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `host não encontrado (${code})`;

  const message = typeof record.message === 'string' ? record.message : String(error);
  return code ? `${message} (${code})` : message;
}

function normalizeBase64(value: string): string | null {
  const compact = value.replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !BASE64_PATTERN.test(compact)) return null;
  return compact;
}

/** Tamanho decodificado estimado pela própria string base64 (sem alocar o buffer). */
function decodedBase64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

export function createOntologyRouter(deps?: OntologyRouterDeps): Router {
  const router = express.Router();
  const maxDecodedBytes = deps?.maxDecodedBytes ?? ONTOLOGY_MAX_DECODED_BYTES;

  // Probe curto: qualquer resposta HTTP (até 404 na raiz) significa sidecar online.
  router.get('/ontology/status', requireAuth, async (_req: Request, res: Response) => {
    const url = resolveOntologyUrl();
    try {
      const probe = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(STATUS_PROBE_TIMEOUT_MS),
      });
      await probe.body?.cancel().catch(() => undefined);
      res.json({
        available: true,
        url,
        detail: `Sidecar online em ${url} (HTTP ${probe.status}).`,
      });
    } catch (error) {
      res.json({
        available: false,
        url,
        detail: `Sem resposta do sidecar em ${url}: ${describeFetchError(error)}.`,
      });
    }
  });

  router.post('/ontology/extract', requireAuth, async (req: Request, res: Response) => {
    const filename =
      typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';
    if (!filename || filename.length > 255) {
      res.status(400).json({
        detail: 'Informe "filename" (nome do arquivo, até 255 caracteres).',
      });
      return;
    }

    const rawBase64 =
      typeof req.body?.data_base64 === 'string' ? req.body.data_base64 : '';
    const base64 = normalizeBase64(rawBase64);
    if (!base64) {
      res.status(400).json({
        detail: '"data_base64" é obrigatório e deve ser base64 válido do arquivo.',
      });
      return;
    }

    const decodedBytes = decodedBase64Bytes(base64);
    if (decodedBytes > maxDecodedBytes) {
      res.status(413).json({
        detail: `Arquivo excede o limite de ${Math.round(maxDecodedBytes / (1024 * 1024))} MB decodificado.`,
      });
      return;
    }

    let options: Record<string, unknown> = { output_format: 'property_graph' };
    if (req.body?.options !== undefined && req.body?.options !== null) {
      if (
        typeof req.body.options !== 'object' ||
        Array.isArray(req.body.options)
      ) {
        res.status(400).json({ detail: '"options" deve ser um objeto JSON.' });
        return;
      }
      options = req.body.options as Record<string, unknown>;
    }

    const mimeType =
      typeof req.body?.mime_type === 'string' && req.body.mime_type.trim()
        ? req.body.mime_type.trim()
        : 'application/octet-stream';

    const buffer = Buffer.from(base64, 'base64');
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mimeType }), filename);
    form.append('options', JSON.stringify(options));

    const url = resolveOntologyUrl();
    const target = `${url}/v1/ontology/extract`;
    try {
      const response = await fetch(target, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(EXTRACT_TIMEOUT_MS),
      });
      const text = await response.text();
      let payload: unknown;
      if (!text.trim()) {
        payload = { detail: 'O sidecar respondeu sem corpo.' };
      } else {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = { detail: text.slice(0, 4_000) };
        }
      }
      res.status(response.status).json(payload);
    } catch (error) {
      res.status(503).json({
        detail: `Ontology Anything indisponível em ${url}: ${describeFetchError(error)}. Verifique se o sidecar está rodando e se ONTOLOGY_ANYTHING_URL aponta para ele.`,
      });
    }
  });

  return router;
}
