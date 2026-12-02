import { apiFetch } from '../chat/sessionTransport';
import { API_BASE } from './client';

export interface NotebookFolder {
  id: string;
  user_id: string;
  name: string;
  color_hex: string;
  icon: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface NotebookSource {
  id: string;
  folder_id: string;
  user_id: string;
  title: string;
  source_type: 'pdf' | 'texto' | 'planilha' | 'link' | 'audio' | 'codigo';
  content: string;
  selected: boolean;
  created_at: string;
}

export interface NotebookCitationHit {
  citationIndex: number;
  sourceId: string;
  sourceTitle: string;
  sourceType: string;
  excerpt: string;
  rrfScore: number;
}

export type NotebookDeliverableKind =
  | 'audio_overview'
  | 'plano_aula'
  | 'mapa_mental'
  | 'flashcards'
  | 'quiz'
  | 'slides'
  | 'pdf'
  | 'planilha'
  | 'programa';

export interface NotebookDeliverable {
  id: string;
  folder_id: string;
  user_id: string;
  kind: NotebookDeliverableKind;
  title: string;
  content: string;
  created_at: string;
}

export async function fetchNotebookFolders(): Promise<NotebookFolder[]> {
  const res = await apiFetch(`${API_BASE}/notebooks/folders`);
  if (!res.ok) throw new Error('Falha ao carregar pastas.');
  const data = (await res.json()) as { folders?: NotebookFolder[] };
  return data.folders || [];
}

export async function createNotebookFolder(input: {
  name: string;
  color_hex: string;
}): Promise<NotebookFolder> {
  const res = await apiFetch(`${API_BASE}/notebooks/folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('Falha ao criar pasta.');
  const data = (await res.json()) as { folder: NotebookFolder };
  return data.folder;
}

export async function deleteNotebookFolder(folderId: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Falha ao remover pasta.');
}

export async function deleteFolderSource(folderId: string, sourceId: string): Promise<void> {
  const res = await apiFetch(
    `${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}/sources/${encodeURIComponent(sourceId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw new Error('Falha ao remover fonte.');
}

export async function fetchFolderSources(folderId: string): Promise<NotebookSource[]> {
  const res = await apiFetch(`${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}/sources`);
  if (!res.ok) throw new Error('Falha ao carregar fontes.');
  const data = (await res.json()) as { sources?: NotebookSource[] };
  return data.sources || [];
}

export async function addFolderSource(
  folderId: string,
  input: { title: string; source_type: NotebookSource['source_type']; content: string }
): Promise<NotebookSource> {
  const res = await apiFetch(`${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}/sources`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('Falha ao adicionar fonte.');
  const data = (await res.json()) as { source: NotebookSource };
  return data.source;
}

export async function toggleFolderSource(
  folderId: string,
  sourceId: string,
  selected: boolean
): Promise<void> {
  const res = await apiFetch(
    `${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}/sources/${encodeURIComponent(sourceId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selected }),
    }
  );
  if (!res.ok) throw new Error('Falha ao atualizar seleção da fonte.');
}

export async function queryNotebookFolder(
  folderId: string,
  question: string
): Promise<{ answer: string; citations: NotebookCitationHit[] }> {
  const res = await apiFetch(`${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
  });
  if (!res.ok) throw new Error('Falha ao consultar fontes da pasta.');
  return (await res.json()) as { answer: string; citations: NotebookCitationHit[] };
}

export async function fetchFolderDeliverables(folderId: string): Promise<NotebookDeliverable[]> {
  const res = await apiFetch(
    `${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}/deliverables`
  );
  if (!res.ok) throw new Error('Falha ao carregar entregas da pasta.');
  const data = (await res.json()) as { deliverables?: NotebookDeliverable[] };
  return data.deliverables || [];
}

export async function generateFolderDeliverable(
  folderId: string,
  kind: NotebookDeliverableKind
): Promise<NotebookDeliverable> {
  const res = await apiFetch(
    `${API_BASE}/notebooks/folders/${encodeURIComponent(folderId)}/deliverables`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind }),
    }
  );
  if (!res.ok) throw new Error('Falha ao gerar entrega da pasta.');
  const data = (await res.json()) as { deliverable: NotebookDeliverable };
  return data.deliverable;
}
