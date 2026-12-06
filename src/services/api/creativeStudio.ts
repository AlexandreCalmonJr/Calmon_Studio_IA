import { apiFetch } from '../chat/sessionTransport';
import { API_BASE } from './client';
import { SpreadsheetPresetInfo, SpreadsheetSpec } from '../studios/spreadsheetEngine';

/** Faixa do YouTube resolvida pelo servidor para tocar embutida no HUD. */
export interface MusicTrack {
  videoId: string;
  title: string;
  author: string;
  watchUrl: string;
  embedUrl: string;
  query: string;
  embeddable?: boolean;
  playbackBlocked?: boolean;
}

/** Prévia de ~30s usada quando o YouTube exige login/anti-bot. */
export interface MusicPreview {
  id: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  previewUrl: string;
  durationSeconds: number;
  source: 'deezer';
  sourceUrl: string;
}

export interface ResolvedMusic {
  track: MusicTrack;
  previews: MusicPreview[];
}

/** Busca a primeira faixa do YouTube para o termo informado. */
export async function resolveMusicTrack(query: string): Promise<ResolvedMusic> {
  const res = await apiFetch(`${API_BASE}/media/youtube/search?q=${encodeURIComponent(query)}`, {
    credentials: 'include',
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.track) {
    throw new Error(payload?.error || 'Não foi possível encontrar a música.');
  }
  return {
    track: payload.track as MusicTrack,
    previews: Array.isArray(payload.previews) ? (payload.previews as MusicPreview[]) : [],
  };
}

export interface StudioImageAsset {
  id: string;
  kind: 'image';
  prompt: string;
  model: string;
  aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  imageSize?: '1K' | '2K' | '4K';
  mimeType: string;
  dataUrl: string;
  caption?: string;
  editedFromReference: boolean;
  createdAt: string;
}

export interface StudioVideoJob {
  id: string;
  kind: 'video';
  prompt: string;
  model: string;
  aspectRatio: '16:9' | '9:16';
  duration: '5s' | '8s' | '10s';
  resolution: '720p' | '1080p';
  status: 'running' | 'completed' | 'failed';
  progressMessage: string;
  interactionId?: string;
  previousInteractionId?: string;
  videoUrl?: string;
  mimeType?: string;
  error?: string;
  createdAt: string;
  completedAt?: string;
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((payload as any)?.error || fallbackMsg);
  }
  return payload as T;
}

export async function fetchSpreadsheets(): Promise<{
  presets: SpreadsheetPresetInfo[];
  items: SpreadsheetSpec[];
}> {
  const res = await apiFetch(`${API_BASE}/spreadsheets`);
  return parseJsonOrThrow(res, 'Erro ao carregar planilhas.');
}

export async function generateSpreadsheet(input: {
  prompt?: string;
  presetId?: SpreadsheetPresetInfo['id'];
  title?: string;
  useAi?: boolean;
}): Promise<{
  spreadsheet: SpreadsheetSpec;
  download_xlsx_url: string;
  download_csv_url: string;
}> {
  const res = await apiFetch(
    `${API_BASE}/spreadsheets/generate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    // A geração por IA tem timeout próprio no servidor + fallback para modelo
    // pronto; o cliente precisa esperar esse ciclo em vez de abortar em 15 s.
    { timeoutMs: 45_000 }
  );
  return parseJsonOrThrow(res, 'Erro ao gerar planilha Excel.');
}

export async function deleteSpreadsheet(id: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/spreadsheets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow(res, 'Erro ao excluir planilha.');
}

export async function downloadSpreadsheetFile(
  id: string,
  format: 'xlsx' | 'csv',
  filename: string,
  sheetIndex = 0
): Promise<void> {
  const url = `${API_BASE}/spreadsheets/${encodeURIComponent(id)}/download?format=${format}&sheet=${sheetIndex}`;
  const res = await apiFetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any)?.error || 'Falha ao baixar arquivo da planilha.');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export async function fetchMediaGallery(): Promise<{
  gemini_configured: boolean;
  images: StudioImageAsset[];
  videos: StudioVideoJob[];
}> {
  const res = await apiFetch(`${API_BASE}/media/assets`);
  return parseJsonOrThrow(res, 'Erro ao carregar galeria de mídia.');
}

export async function generateStudioImageApi(input: {
  prompt: string;
  model: string;
  aspectRatio: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  imageSize?: '1K' | '2K' | '4K';
  referenceImageBase64?: string;
  referenceMimeType?: string;
}): Promise<StudioImageAsset> {
  const res = await apiFetch(
    `${API_BASE}/media/images`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    { timeoutMs: 180_000 }
  );
  const data = await parseJsonOrThrow<{ asset: StudioImageAsset }>(
    res,
    'Erro ao gerar imagem.'
  );
  return data.asset;
}

export async function startStudioVideoApi(input: {
  prompt: string;
  model?: string;
  aspectRatio: '16:9' | '9:16';
  duration: '5s' | '8s' | '10s';
  resolution: '720p' | '1080p';
  referenceImageBase64?: string;
  referenceMimeType?: string;
  previousInteractionId?: string;
}): Promise<StudioVideoJob> {
  const res = await apiFetch(
    `${API_BASE}/media/videos`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    { timeoutMs: 60_000 }
  );
  const data = await parseJsonOrThrow<{ job: StudioVideoJob }>(
    res,
    'Erro ao iniciar geração de vídeo.'
  );
  return data.job;
}

export async function pollStudioVideoApi(jobId: string): Promise<StudioVideoJob> {
  const res = await apiFetch(`${API_BASE}/media/videos/${encodeURIComponent(jobId)}`);
  const data = await parseJsonOrThrow<{ job: StudioVideoJob }>(
    res,
    'Erro ao consultar status do vídeo.'
  );
  return data.job;
}

export async function deleteMediaAssetApi(id: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/media/assets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow(res, 'Erro ao excluir mídia.');
}
