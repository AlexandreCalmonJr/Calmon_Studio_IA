/** Contratos da Biblioteca de Prompts versionada (`/prompts`). */
import { apiJson } from './api';

export interface PromptTemplate {
  id: string;
  title: string;
  category: string;
  description: string;
  content: string;
  variables: string[];
  tags: string[];
  version: number;
  usage_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface PromptVersion {
  id: string;
  prompt_id: string;
  version_number: number;
  content: string;
  variables: string[];
  change_note: string;
  created_at: string;
}

export interface PromptInput {
  title: string;
  category?: string;
  description?: string;
  content: string;
  tags?: string[];
  change_note?: string;
}

export type PromptPatch = Partial<PromptInput>;

export type PromptSegmentFilter = 'all' | 'favorites' | 'variables';

export interface PromptFilter {
  search?: string;
  category?: string;
  favorites?: ReadonlySet<string>;
  segment?: PromptSegmentFilter;
}

export async function fetchPrompts(): Promise<PromptTemplate[]> {
  const data = await apiJson<{ prompts?: PromptTemplate[] }>('/prompts');
  return data.prompts ?? [];
}

export async function createPrompt(input: PromptInput): Promise<PromptTemplate> {
  const data = await apiJson<{ prompt: PromptTemplate }>('/prompts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.prompt;
}

export async function updatePrompt(
  promptId: string,
  patch: PromptPatch
): Promise<PromptTemplate> {
  const data = await apiJson<{ prompt: PromptTemplate }>(
    `/prompts/${encodeURIComponent(promptId)}`,
    { method: 'PATCH', body: JSON.stringify(patch) }
  );
  return data.prompt;
}

export async function deletePrompt(promptId: string): Promise<boolean> {
  const data = await apiJson<{ deleted?: boolean }>(
    `/prompts/${encodeURIComponent(promptId)}`,
    { method: 'DELETE' }
  );
  return Boolean(data.deleted);
}

export async function fetchPromptVersions(promptId: string): Promise<PromptVersion[]> {
  const data = await apiJson<{ versions?: PromptVersion[] }>(
    `/prompts/${encodeURIComponent(promptId)}/versions`
  );
  return data.versions ?? [];
}

/** Contabiliza o uso (copiar); devolve se o backend confirmou o incremento. */
export async function markPromptUsed(promptId: string): Promise<boolean> {
  try {
    const data = await apiJson<{ updated?: boolean }>(
      `/prompts/${encodeURIComponent(promptId)}/use`,
      { method: 'POST' }
    );
    return Boolean(data.updated);
  } catch {
    return false;
  }
}

/** Filtro combinado de busca textual, categoria, favoritos e variáveis. */
export function filterPrompts(
  prompts: PromptTemplate[],
  filter: PromptFilter = {}
): PromptTemplate[] {
  const query = (filter.search ?? '').trim().toLowerCase();
  return prompts.filter((prompt) => {
    if (filter.category && prompt.category !== filter.category) return false;
    if (filter.segment === 'favorites' && !filter.favorites?.has(prompt.id)) return false;
    if (filter.segment === 'variables' && prompt.variables.length === 0) return false;
    if (!query) return true;
    const haystack = [
      prompt.title,
      prompt.description,
      prompt.content,
      prompt.category,
      ...prompt.tags,
    ];
    return haystack.some((value) => value.toLowerCase().includes(query));
  });
}

const VARIABLE_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]{1,48})\s*\}\}/g;

/** Nomes de variáveis `{{nome}}` no conteúdo, sem duplicatas. */
export function extractPromptVariables(content: string): string[] {
  const seen = new Set<string>();
  for (const match of content.matchAll(VARIABLE_PATTERN)) {
    const name = match[1]?.trim();
    if (name) seen.add(name);
  }
  return [...seen];
}

/** Data curta em pt-BR para rodapé/versões; vazio quando ausente ou inválida. */
export function formatPromptDate(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('pt-BR');
}

const FAVORITES_KEY = 'calmon.prompts.favorites';

/** Favoritos são locais: o backend não tem campo de destaque. */
export function loadFavoritePromptIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(FAVORITES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string')
      : [];
  } catch {
    return [];
  }
}

export function saveFavoritePromptIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(ids));
  } catch {
    // Armazenamento indisponível: favoritos ficam válidos só na sessão.
  }
}
