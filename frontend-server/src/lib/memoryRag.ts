/**
 * Contratos do Segundo Cérebro Rust e da recuperação RAG executada pelo Worker Python.
 * O frontend fala apenas com o Axum; o token interno do Worker nunca chega ao browser.
 */
import { apiJson } from './api';

export type BrainLayer = 'private' | 'agent' | 'household';
export type BrainLayerFilter = BrainLayer | 'all';

export interface BrainMemory {
  id: string;
  title: string;
  content: string;
  layer: BrainLayer;
  owner_user_id?: string;
  owner_name?: string;
  agent_role?: string | null;
  agent_name?: string | null;
  source_kind?: string;
  source_label?: string;
  source_url?: string | null;
  tags: string[];
  pinned: boolean;
  confidence?: number;
  created_at: string;
  updated_at: string;
}

/** Item de GET /brain/memories: memória + score semântico real do backend. */
export interface BrainMemoryHit {
  memory: BrainMemory;
  score: number;
}

export interface BrainMemoryCounts {
  total: number;
  private: number;
  agent: number;
  household: number;
  pinned: number;
}

export interface BrainMemoriesResponse {
  memories: BrainMemoryHit[];
  counts: BrainMemoryCounts;
  auto_distill_enabled: boolean;
}

export interface BrainMemoryQuery {
  q?: string;
  layer?: BrainLayerFilter;
  pinnedOnly?: boolean;
}

export interface BrainMemoryInput {
  title: string;
  content: string;
  layer?: BrainLayer;
  tags?: string[];
  pinned?: boolean;
  agent_role?: string;
  agent_name?: string;
  source_label?: string;
}

export type BrainMemoryPatch = Partial<
  Pick<BrainMemoryInput, 'title' | 'content' | 'layer' | 'pinned' | 'tags'>
>;

export interface DistillInput {
  prompt: string;
  answer: string;
  agent_role?: string;
  agent_name?: string;
  layer?: BrainLayer;
}

export interface KnowledgeSearchHit {
  doc_name: string;
  category: string;
  score: number;
  snippet: string;
}

export interface KnowledgeDocumentSummary {
  name: string;
  category?: string;
  chunks?: number;
  size_bytes?: number;
  file_type?: string;
  indexed_at?: string;
}

const memoryPath = (id: string): string => `/brain/memories/${encodeURIComponent(id)}`;

export function fetchBrainMemories(
  query: BrainMemoryQuery = {}
): Promise<BrainMemoriesResponse> {
  const params = new URLSearchParams();
  const term = query.q?.trim();
  if (term) params.set('q', term);
  if (query.layer && query.layer !== 'all') params.set('layer', query.layer);
  if (query.pinnedOnly) params.set('pinned_only', 'true');
  const suffix = params.toString();
  return apiJson<BrainMemoriesResponse>(`/brain/memories${suffix ? `?${suffix}` : ''}`);
}

export const createBrainMemory = (input: BrainMemoryInput): Promise<BrainMemory> =>
  apiJson<BrainMemory>('/brain/memories', { method: 'POST', body: JSON.stringify(input) });

export const updateBrainMemory = (id: string, patch: BrainMemoryPatch): Promise<BrainMemory> =>
  apiJson<BrainMemory>(memoryPath(id), { method: 'PUT', body: JSON.stringify(patch) });

export const deleteBrainMemory = (id: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(memoryPath(id), { method: 'DELETE' });

export const distillBrainMemory = (input: DistillInput): Promise<BrainMemory> =>
  apiJson<BrainMemory>('/brain/distill', { method: 'POST', body: JSON.stringify(input) });

export const saveAutoDistill = (enabled: boolean): Promise<{ auto_distill_enabled: boolean }> =>
  apiJson<{ auto_distill_enabled: boolean }>('/brain/settings', {
    method: 'PUT',
    body: JSON.stringify({ auto_distill_enabled: enabled }),
  });

interface PythonRagQueryResponse {
  hits?: Array<{
    source_ref?: string;
    heading?: string;
    category?: string;
    snippet?: string;
    score?: number;
  }>;
}

export const searchKnowledgeIndex = async (
  query: string,
  limit = 10
): Promise<KnowledgeSearchHit[]> => {
  const response = await apiJson<PythonRagQueryResponse>('/knowledge/rag/query', {
    method: 'POST',
    body: JSON.stringify({ query, limit }),
  });
  return (response.hits ?? []).map((hit) => ({
    doc_name: hit.source_ref || 'Documento',
    category: hit.category || hit.heading || 'geral',
    score: typeof hit.score === 'number' ? hit.score : 0,
    snippet: hit.snippet || '',
  }));
};

export const fetchIndexedDocuments = (): Promise<KnowledgeDocumentSummary[]> =>
  apiJson<KnowledgeDocumentSummary[]>('/knowledge/documents');

export interface LayerPresentation {
  label: string;
  description: string;
}

export const LAYER_META: Record<BrainLayer, LayerPresentation> = {
  private: { label: 'Privada', description: 'Só você vê' },
  agent: { label: 'Por Agente', description: 'Contexto dos especialistas' },
  household: { label: 'Da Casa', description: 'Sincronizada entre assistentes' },
};

export const LAYER_ORDER: readonly BrainLayer[] = ['private', 'agent', 'household'];

export function layerCount(counts: BrainMemoryCounts, layer: BrainLayerFilter): number {
  return layer === 'all' ? counts.total : counts[layer];
}

/** Soma real de trechos e bytes dos documentos indexados em /knowledge/documents. */
export function summarizeDocuments(documents: KnowledgeDocumentSummary[]): {
  chunks: number;
  bytes: number;
} {
  let chunks = 0;
  let bytes = 0;
  for (const doc of documents) {
    if (typeof doc.chunks === 'number' && Number.isFinite(doc.chunks)) chunks += doc.chunks;
    if (typeof doc.size_bytes === 'number' && Number.isFinite(doc.size_bytes)) {
      bytes += doc.size_bytes;
    }
  }
  return { chunks, bytes };
}

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** Data curta pt-BR (`18 Dez, 14:32`); ISO inválida volta como veio. */
export function formatMemoryDate(value?: string | null): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const date = new Date(parsed);
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return `${String(date.getDate()).padStart(2, '0')} ${MONTHS[date.getMonth()]}, ${time}`;
}

/** Idade relativa curta (`agora`, `há 5 min`, `há 2 d`) com data antiga como fallback. */
export function formatMemoryAge(value?: string | null): string {
  if (!value) return 'sem registro';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return 'sem registro';
  const diff = Math.max(0, Date.now() - parsed);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `há ${days} d`;
  return formatMemoryDate(value).split(',')[0] ?? 'antiga';
}

/** Trecho plano da memória em uma linha, cortado com reticências. */
export function memoryExcerpt(content: string, max = 220): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Score real do backend (0..1) com 3 casas, como no inspetor antigo. */
export function formatScore(score: number): string {
  if (!Number.isFinite(score)) return '—';
  return Math.min(1, Math.max(0, score)).toFixed(3);
}

/** Lista de tags digitada como `a, b, c` (sem vazias e sem repetição). */
export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  for (const tag of raw.split(',')) {
    const trimmed = tag.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

export function tagsToText(tags: readonly string[]): string {
  return tags.join(', ');
}

export function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}
