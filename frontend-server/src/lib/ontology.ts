/**
 * Contratos do Ontology Anything (microserviço Rust opcional do Estúdio de
 * Conhecimento). O sidecar é stateless: recebe qualquer arquivo e devolve uma
 * ontologia com proveniência.
 *
 * Endpoints reais (`/api/v1/ontology/*`, server/routes/ontologyRouter.ts):
 * - GET  /ontology/status  → { available, url, detail };
 * - POST /ontology/extract → { filename, mime_type?, data_base64, options? }.
 *
 * O JSON da ontologia é livre: `entities`/`relations` podem ou não existir, por
 * isso a renderização na página é defensiva e sempre oferece o JSON bruto.
 */
import { apiJson } from './api';

export interface OntologyStatus {
  /** Houve alguma resposta HTTP do sidecar (mesmo 404 na raiz). */
  available: boolean;
  url: string;
  detail?: string;
}

export interface OntologyExtractOptions {
  output_format?: string;
  [key: string]: unknown;
}

export interface OntologyExtractPayload {
  filename: string;
  mime_type?: string;
  data_base64: string;
  options?: OntologyExtractOptions;
}

export interface OntologyEntity {
  id?: string;
  name?: string;
  label?: string;
  type?: string;
  [key: string]: unknown;
}

export interface OntologyRelation {
  id?: string;
  source?: string;
  target?: string;
  type?: string;
  [key: string]: unknown;
}

/** Resposta do sidecar: o formato é livre; os campos conhecidos são opcionais. */
export interface OntologyExtractResult {
  entities?: OntologyEntity[];
  relations?: OntologyRelation[];
  [key: string]: unknown;
}

/** Limite por arquivo decodificado, espelhando o backend (413 acima disso). */
export const ONTOLOGY_MAX_DECODED_BYTES = 8 * 1024 * 1024;

export const fetchOntologyStatus = (): Promise<OntologyStatus> =>
  apiJson<OntologyStatus>('/ontology/status');

export const extractOntology = (
  payload: OntologyExtractPayload
): Promise<OntologyExtractResult> =>
  apiJson<OntologyExtractResult>('/ontology/extract', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

/** Texto colado na página vira um payload de arquivo `.txt` em UTF-8. */
export function textToOntologyPayload(text: string, filename = 'texto.txt'): OntologyExtractPayload {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return {
    filename,
    mime_type: 'text/plain; charset=utf-8',
    data_base64: btoa(binary),
  };
}

/** Arquivo escolhido no navegador vira base64 puro (sem o prefixo `data:`). */
export async function fileToOntologyPayload(file: File): Promise<OntologyExtractPayload> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return {
    filename: file.name,
    mime_type: file.type || 'application/octet-stream',
    data_base64: btoa(binary),
  };
}
