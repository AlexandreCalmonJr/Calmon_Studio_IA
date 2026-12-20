/** Contrato do Estúdio de Apresentações (`/presentations`). */
import { apiJson } from './api';

export interface PresentationSlide {
  id: string;
  title: string;
  bullets: string[];
  layout: string;
  notes?: string;
}

export interface PresentationDeck {
  id: string;
  title: string;
  subtitle: string;
  theme: string;
  slides: PresentationSlide[];
  createdAt: string;
  updatedAt: string;
}

/** Payload estruturado devolvido pela fábrica de artefatos do backend. */
export interface StructuredArtifact {
  id: string;
  kind: 'pptx' | 'pdf' | 'png';
  title: string;
  subtitle?: string;
  author?: string;
  created_at: string;
  slides?: Array<{ title?: string; subtitle?: string; bullets?: string[]; speakerNotes?: string }>;
  model_used?: string;
  [key: string]: unknown;
}

export const fetchPresentations = (): Promise<{ decks: PresentationDeck[] }> =>
  apiJson<{ decks: PresentationDeck[] }>('/presentations');

export const createPresentation = (input: {
  title: string;
  subtitle?: string;
}): Promise<{ deck: PresentationDeck }> =>
  apiJson<{ deck: PresentationDeck }>('/presentations', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const updatePresentation = (
  id: string,
  input: { title?: string; subtitle?: string; theme?: string }
): Promise<{ deck: PresentationDeck }> =>
  apiJson<{ deck: PresentationDeck }>(`/presentations/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });

export const deletePresentation = (id: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(`/presentations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const addPresentationSlide = (
  deckId: string,
  input: { title?: string; bullets?: string[]; layout?: string }
): Promise<{ slide: PresentationSlide; deck: PresentationDeck }> =>
  apiJson<{ slide: PresentationSlide; deck: PresentationDeck }>(
    `/presentations/${encodeURIComponent(deckId)}/slides`,
    { method: 'POST', body: JSON.stringify(input) }
  );

export const updatePresentationSlide = (
  deckId: string,
  slideId: string,
  input: { title?: string; bullets?: string[]; notes?: string; layout?: string }
): Promise<{ slide: PresentationSlide; deck: PresentationDeck }> =>
  apiJson<{ slide: PresentationSlide; deck: PresentationDeck }>(
    `/presentations/${encodeURIComponent(deckId)}/slides/${encodeURIComponent(slideId)}`,
    { method: 'PATCH', body: JSON.stringify(input) }
  );

export const deletePresentationSlide = (
  deckId: string,
  slideId: string
): Promise<{ deleted: boolean; deck: PresentationDeck }> =>
  apiJson<{ deleted: boolean; deck: PresentationDeck }>(
    `/presentations/${encodeURIComponent(deckId)}/slides/${encodeURIComponent(slideId)}`,
    { method: 'DELETE' }
  );

export const aiEditPresentation = (
  deckId: string,
  instruction: string,
  slideId?: string
): Promise<{ deck: PresentationDeck; updated: number; model_used: string }> =>
  apiJson<{ deck: PresentationDeck; updated: number; model_used: string }>(
    `/presentations/${encodeURIComponent(deckId)}/ai-edit`,
    { method: 'POST', body: JSON.stringify({ instruction, slide_id: slideId }) }
  );

export const exportPresentation = (
  deckId: string,
  kind: 'pptx' | 'pdf' | 'png'
): Promise<{ artifact: StructuredArtifact }> =>
  apiJson<{ artifact: StructuredArtifact }>(
    `/presentations/${encodeURIComponent(deckId)}/export`,
    { method: 'POST', body: JSON.stringify({ kind }) }
  );

export const SLIDE_LAYOUTS: Array<{ id: string; title: string }> = [
  { id: 'titulo', title: 'Título + Destaque' },
  { id: 'topicos', title: 'Lista de Tópicos' },
  { id: 'duas-colunas', title: 'Título + 2 Colunas' },
  { id: 'metrica', title: 'Título + Métrica' },
  { id: 'midia', title: 'Mídia + Texto Lateral' },
  { id: 'tabela', title: 'Tabela Comparativa' },
];
