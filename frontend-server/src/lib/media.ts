/**
 * Contrato do Estúdio de Mídias (`/media`) do backend:
 *
 * - `GET /media/assets` — galeria em memória (imagens geradas + jobs de vídeo);
 * - `POST /media/images` — gera/edita uma imagem (Gemini ou provedor externo);
 * - `POST /media/videos` + `GET /media/videos/:jobId` — jobs assíncronos de vídeo;
 * - `GET /media/videos/:jobId/file` — MP4 pronto para prévia/download;
 * - `DELETE /media/assets/:id` — remove um ativo da galeria.
 *
 * Os ativos vivem na memória do servidor (limites de 24 imagens e 12 vídeos),
 * então a galeria reflete a sessão atual do backend, nunca dados inventados.
 */
import { apiFetch, apiJson } from './api';

export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
export type ImageResolution = '1K' | '2K' | '4K';

export interface StudioImageAsset {
  id: string;
  kind: 'image';
  prompt: string;
  model: string;
  aspectRatio: ImageAspectRatio;
  imageSize?: ImageResolution;
  mimeType: string;
  dataUrl: string;
  caption?: string;
  editedFromReference: boolean;
  createdAt: string;
}

export type VideoJobStatus = 'running' | 'completed' | 'failed';

export interface StudioVideoJob {
  id: string;
  kind: 'video';
  prompt: string;
  model: string;
  aspectRatio: '16:9' | '9:16';
  duration: '5s' | '8s' | '10s';
  resolution: '720p' | '1080p';
  status: VideoJobStatus;
  progressMessage: string;
  interactionId?: string;
  previousInteractionId?: string;
  videoUrl?: string;
  mimeType?: string;
  error?: string;
  createdAt: string;
  completedAt?: string;
}

export type MediaAsset = StudioImageAsset | StudioVideoJob;

export interface MediaGallery {
  gemini_configured: boolean;
  images: StudioImageAsset[];
  videos: StudioVideoJob[];
}

export interface GenerateImageInput {
  prompt: string;
  model?: string;
  aspectRatio?: ImageAspectRatio;
  imageSize?: ImageResolution;
  referenceImageBase64?: string;
  referenceMimeType?: string;
}

export interface StartVideoInput {
  prompt: string;
  model?: string;
  aspectRatio: '16:9' | '9:16';
  duration: '5s' | '8s' | '10s';
  resolution: '720p' | '1080p';
  referenceImageBase64?: string;
  referenceMimeType?: string;
  previousInteractionId?: string;
}

export interface DeleteMediaResult {
  deleted: boolean;
  id: string;
  kind: 'image' | 'video';
}

export const fetchMediaGallery = (): Promise<MediaGallery> =>
  apiJson<MediaGallery>('/media/assets');

export async function generateStudioImage(input: GenerateImageInput): Promise<StudioImageAsset> {
  const data = await apiJson<{ asset: StudioImageAsset }>('/media/images', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.asset;
}

export async function startStudioVideo(input: StartVideoInput): Promise<StudioVideoJob> {
  const data = await apiJson<{ job: StudioVideoJob }>('/media/videos', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.job;
}

export async function pollStudioVideo(jobId: string): Promise<StudioVideoJob> {
  const data = await apiJson<{ job: StudioVideoJob }>(
    `/media/videos/${encodeURIComponent(jobId)}`
  );
  return data.job;
}

export const deleteMediaAsset = (id: string): Promise<DeleteMediaResult> =>
  apiJson<DeleteMediaResult>(`/media/assets/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** Caminho autenticado (relativo a `/api/v1`) do arquivo MP4 de um job. */
export const videoFilePath = (jobId: string): string =>
  `/media/videos/${encodeURIComponent(jobId)}/file`;

/** Baixa o MP4 do job pela sessão do browser (cookie + CSRF de leitura). */
export async function fetchVideoFile(jobId: string): Promise<Blob> {
  const res = await apiFetch(videoFilePath(jobId));
  return res.blob();
}

export const isImageAsset = (asset: MediaAsset): asset is StudioImageAsset =>
  asset.kind === 'image';

export const isVideoAsset = (asset: MediaAsset): asset is StudioVideoJob =>
  asset.kind === 'video';

/** Galeria unificada, da geração mais recente para a mais antiga. */
export function toMediaAssetList(gallery: MediaGallery | null): MediaAsset[] {
  if (!gallery) return [];
  return [...gallery.images, ...gallery.videos].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );
}

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** Data curta em pt-BR (`19 Dez, 14:32`) ou `fallback` quando inválida. */
export function formatMediaDate(value?: string | null, fallback = '—'): string {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const date = new Date(parsed);
  const day = String(date.getDate()).padStart(2, '0');
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return `${day} ${MONTHS[date.getMonth()]}, ${time}`;
}

/** Nome curto do modelo para os chips de metadados. */
export function shortModelName(model?: string): string {
  const value = String(model || '').trim();
  if (!value) return 'auto';
  const tail = value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value;
  return tail.length > 34 ? `${tail.slice(0, 31)}…` : tail;
}

/** Texto do ativo: prompt (ou legenda quando o provedor devolve uma revisão). */
export function mediaAssetTitle(asset: MediaAsset): string {
  if (isImageAsset(asset)) {
    const prompt = asset.prompt?.trim();
    if (prompt) return prompt;
    return asset.caption?.trim() || 'Imagem gerada';
  }
  return asset.prompt?.trim() || 'Vídeo gerado';
}

export const VIDEO_STATUS_LABEL: Record<VideoJobStatus, string> = {
  running: 'Gerando vídeo…',
  completed: 'Vídeo pronto',
  failed: 'Falha na geração',
};

/** `data:image/png;base64,...` → partes usáveis como referência de edição. */
export function dataUrlToImageReference(
  dataUrl: string
): { base64: string; mimeType: string } | null {
  const match = String(dataUrl || '').match(/^data:([^;,]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}
