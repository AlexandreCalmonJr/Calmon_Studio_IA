/**
 * Contratos e utilitários da Base de Conhecimento no backend Rust/Axum.
 *
 * O índice documental principal fica no SQLite/Rust; a indexação vetorial
 * complementar e a consulta RAG são encaminhadas pelo Axum ao Worker Python.
 */
import { apiJson } from './api';

/** Documento do Knowledge Vault. Campos variam conforme a origem da indexação. */
export interface KnowledgeDocument {
  name: string;
  category?: string;
  chunks?: number;
  size_bytes?: number;
  file_type?: string;
  indexed_at?: string;
  content?: string;
}

/** Resposta de `/knowledge/upload`: o documento vem no topo e em `document`. */
export interface KnowledgeUploadResponse extends KnowledgeDocument {
  status?: string;
  document?: KnowledgeDocument;
  /** Indica se o documento também foi enviado ao índice vetorial do Worker Python. */
  rag_indexed?: boolean;
}

export const fetchKnowledgeDocuments = (): Promise<KnowledgeDocument[]> =>
  apiJson<KnowledgeDocument[]>('/knowledge/documents');

/** Remove um documento indexado (`DELETE /knowledge/documents/:name`). */
export const deleteKnowledgeDocument = async (
  name: string
): Promise<{ deleted: boolean; rag_deleted: boolean }> => {
  const result = await apiJson<{ deleted: boolean }>(
    `/knowledge/documents/${encodeURIComponent(name)}`,
    { method: 'DELETE' }
  );
  try {
    await apiJson('/knowledge/rag/delete', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    return { ...result, rag_deleted: true };
  } catch {
    // O índice documental Rust já foi removido; o worker pode estar offline.
    return { ...result, rag_deleted: false };
  }
};

export interface IndexFolderResponse {
  status?: string;
  folder?: string;
  indexed_count?: number;
  rag_indexed?: boolean;
  rag_indexed_count?: number;
  rag_failed_count?: number;
}

/** Indexa os arquivos de texto de uma pasta relativa ao workspace do servidor. */
export const indexKnowledgeFolder = (
  folderPath: string,
  category = 'projeto'
): Promise<IndexFolderResponse> =>
  apiJson<IndexFolderResponse>('/knowledge/index-folder', {
    method: 'POST',
    body: JSON.stringify({ folder_path: folderPath, category }),
  });

/**
 * Indexa um arquivo de texto pelo contrato JSON de `/knowledge/upload`.
 * O mesmo endpoint aceita multipart, mas o `apiFetch` do frontend força
 * `Content-Type: application/json` quando há corpo, então usamos o caminho JSON
 * (limite de 2 MB no parser padrão da API).
 */
export async function uploadKnowledgeDocument(
  file: File,
  category = 'manuais'
): Promise<KnowledgeUploadResponse> {
  const content = await file.text();
  if (!content.trim()) {
    throw new Error('Arquivo vazio ou não legível como texto.');
  }
  const uploaded = await apiJson<KnowledgeUploadResponse>('/knowledge/upload', {
    method: 'POST',
    body: JSON.stringify({ name: file.name, category, content }),
  });

  // O índice SQLite/Rust continua sendo a fonte documental principal. A cópia
  // vetorial Python é complementar; indisponibilidade do worker não desfaz o upload.
  try {
    await apiJson('/knowledge/rag/ingest', {
      method: 'POST',
      body: JSON.stringify({ name: file.name, category, content }),
    });
    return { ...uploaded, rag_indexed: true };
  } catch {
    return { ...uploaded, rag_indexed: false };
  }
}

const FILE_TYPE_LABELS: Record<string, string> = {
  md: 'Markdown',
  markdown: 'Markdown',
  txt: 'Texto',
  log: 'Log',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  csv: 'CSV',
  tsv: 'TSV',
  pdf: 'PDF',
  doc: 'DOC',
  docx: 'DOCX',
  ppt: 'Slides',
  pptx: 'Slides',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  py: 'Python',
  java: 'Java',
  go: 'Go',
  cs: 'C#',
  sql: 'SQL',
  html: 'HTML',
  css: 'CSS',
};

/** Rótulo legível do tipo de arquivo; desconhecido vira a extensão em maiúsculas. */
export function fileTypeLabel(fileType?: string): string {
  const ext = (fileType || '').trim().toLowerCase().replace(/^\./, '');
  if (!ext) return 'Documento';
  return FILE_TYPE_LABELS[ext] ?? ext.toUpperCase();
}

const CATEGORY_LABELS: Record<string, string> = {
  manuais: 'Manuais',
  manual: 'Manuais',
  projeto: 'Projetos',
  projetos: 'Projetos',
  qa_guideline: 'Diretrizes de QA',
  politicas: 'Políticas',
  politica: 'Políticas',
  anotacoes: 'Anotações',
  geral: 'Geral',
};

/** Rótulo legível da categoria; categorias livres são capitalizadas. */
export function categoryLabel(category?: string): string {
  const key = (category || 'geral').trim().toLowerCase() || 'geral';
  const known = CATEGORY_LABELS[key];
  if (known) return known;
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/(^|\s)\S/g, (match) => match.toUpperCase());
}

export type KnowledgeGroup = 'Manuais' | 'Políticas' | 'Arquivos';

/**
 * Agrupa a categoria livre do backend nas três abas da página.
 * Heurística por palavra-chave: o servidor aceita qualquer categoria.
 */
export function knowledgeGroup(category?: string): KnowledgeGroup {
  const key = (category || '').trim().toLowerCase();
  if (/(polit|complian|governan|segur|qa)/.test(key)) return 'Políticas';
  if (/(manual|projeto|anota|geral|guia|doc)/.test(key)) return 'Manuais';
  return 'Arquivos';
}

export interface KnowledgeCategory {
  category: string;
  label: string;
  count: number;
  chunks: number;
  sizeBytes: number;
}

export interface KnowledgeSummary {
  totalDocuments: number;
  totalChunks: number;
  totalBytes: number;
  categories: KnowledgeCategory[];
  lastIndexedAt?: string;
}

/** Agrega a lista de documentos em métricas reais (sem inventar zero quando ausente). */
export function summarizeKnowledge(documents: KnowledgeDocument[]): KnowledgeSummary {
  const categories = new Map<string, KnowledgeCategory>();
  let totalChunks = 0;
  let totalBytes = 0;
  let latestIndexed = 0;

  for (const doc of documents) {
    const category = (doc.category || 'geral').trim().toLowerCase() || 'geral';
    const chunks = typeof doc.chunks === 'number' && Number.isFinite(doc.chunks) ? doc.chunks : 0;
    const size =
      typeof doc.size_bytes === 'number' && Number.isFinite(doc.size_bytes) ? doc.size_bytes : 0;

    totalChunks += chunks;
    totalBytes += size;

    const entry = categories.get(category) ?? {
      category,
      label: categoryLabel(category),
      count: 0,
      chunks: 0,
      sizeBytes: 0,
    };
    entry.count += 1;
    entry.chunks += chunks;
    entry.sizeBytes += size;
    categories.set(category, entry);

    const indexed = doc.indexed_at ? Date.parse(doc.indexed_at) : Number.NaN;
    if (Number.isFinite(indexed) && indexed > latestIndexed) latestIndexed = indexed;
  }

  return {
    totalDocuments: documents.length,
    totalChunks,
    totalBytes,
    categories: [...categories.values()].sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label)
    ),
    lastIndexedAt: latestIndexed > 0 ? new Date(latestIndexed).toISOString() : undefined,
  };
}

/** Data ISO em texto relativo curto ("há 5 min", "há 2 d"). */
export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'sem registro';
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return 'sem registro';

  const diff = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `há ${days} d`;

  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `há ${weeks} sem`;

  return new Date(timestamp).toLocaleDateString('pt-BR');
}
