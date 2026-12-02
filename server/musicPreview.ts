/**
 * Prévia de música via Deezer (sem chave de API).
 *
 * Usada como plano B quando o YouTube exige login/anti-bot nesta rede e o
 * player embutido não toca. O Deezer disponibiliza um trecho de ~30s por
 * faixa, reproduzível por um elemento `<audio>` comum (com suporte a Range).
 */

export interface MusicPreviewTrack {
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

interface PreviewDeps {
  fetchImpl?: typeof fetch;
}

const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { expiresAt: number; items: MusicPreviewTrack[] }>();

interface DeezerTrack {
  id?: number;
  title?: string;
  duration?: number;
  preview?: string;
  link?: string;
  artist?: { name?: string };
  album?: { title?: string; cover_medium?: string; cover_big?: string };
}

/** Converte a resposta crua do Deezer no formato usado pelo app. */
export function mapDeezerTracks(payload: unknown, limit = 10): MusicPreviewTrack[] {
  const data = (payload as { data?: DeezerTrack[] } | null)?.data;
  if (!Array.isArray(data)) return [];
  const items: MusicPreviewTrack[] = [];
  for (const track of data) {
    const previewUrl = String(track.preview || '').trim();
    if (!previewUrl || !track.id || !track.title) continue;
    items.push({
      id: String(track.id),
      title: String(track.title),
      artist: String(track.artist?.name || 'Deezer'),
      album: track.album?.title ? String(track.album.title) : undefined,
      coverUrl: track.album?.cover_big || track.album?.cover_medium || undefined,
      previewUrl,
      durationSeconds: Math.max(0, Number(track.duration) || 30),
      source: 'deezer',
      sourceUrl: String(track.link || `https://www.deezer.com/track/${track.id}`),
    });
    if (items.length >= limit) break;
  }
  return items;
}

/** Busca faixas com prévia de 30s para o termo informado. */
export async function searchDeezerPreviews(
  rawQuery: string,
  limit = 10,
  deps: PreviewDeps = {}
): Promise<MusicPreviewTrack[]> {
  const query = String(rawQuery || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!query) return [];

  const cacheKey = `${query.toLowerCase()}::${limit}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const fetchImpl = deps.fetchImpl || fetch;
  const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${limit}`;
  const resp = await fetchImpl(url, { signal: AbortSignal.timeout(7000) });
  if (!resp.ok) {
    throw new Error(`A busca de prévias retornou HTTP ${resp.status}.`);
  }
  const items = mapDeezerTracks(await resp.json(), limit);
  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, items });
  if (cache.size > 80) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  return items;
}

/** Limpa o cache (usado nos testes). */
export function clearPreviewCache(): void {
  cache.clear();
}
