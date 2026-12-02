/**
 * Resolvedor de mídia do YouTube sem chave de API.
 *
 * O HUD do Assistente precisa do `videoId` para montar o player embutido
 * (iframe). O navegador não consegue ler a página de busca do YouTube por
 * CORS, então o servidor faz a busca e devolve o primeiro resultado com
 * título/autor via oEmbed.
 *
 * Resultados ficam em cache curto para evitar consultas repetidas quando o
 * usuário pede a mesma música.
 */

export interface ResolvedYouTubeTrack {
  videoId: string;
  title: string;
  author: string;
  watchUrl: string;
  embedUrl: string;
  query: string;
  cached?: boolean;
}

const CACHE_TTL_MS = 10 * 60_000;
const cache = new Map<string, { expiresAt: number; track: ResolvedYouTubeTrack }>();

/** Extrai IDs de vídeo de um HTML de busca/watch do YouTube, sem duplicatas. */
export function extractYouTubeVideoIds(html: string, limit = 8): string[] {
  const source = String(html || '');
  const seen = new Set<string>();
  const ids: string[] = [];

  const push = (id: string | undefined | null) => {
    if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id) || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  for (const match of source.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)) {
    push(match[1]);
    if (ids.length >= limit) return ids;
  }
  for (const match of source.matchAll(/\/watch\?v=([a-zA-Z0-9_-]{11})/g)) {
    push(match[1]);
    if (ids.length >= limit) return ids;
  }
  return ids;
}

export function buildYouTubeEmbedUrl(videoId: string, autoplay = true): string {
  const clean = String(videoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(clean)) return '';
  const params = new URLSearchParams({
    autoplay: autoplay ? '1' : '0',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    enablejsapi: '1',
  });
  return `https://www.youtube-nocookie.com/embed/${clean}?${params.toString()}`;
}

interface ResolveDeps {
  fetchImpl?: typeof fetch;
}

function cleanQuery(query: string): string {
  return String(query || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

/** Busca o primeiro vídeo do YouTube para o termo informado. */
export async function resolveYouTubeTrack(
  rawQuery: string,
  deps: ResolveDeps = {}
): Promise<ResolvedYouTubeTrack | null> {
  const query = cleanQuery(rawQuery);
  if (!query) return null;

  const cacheKey = query.toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.track, cached: true };
  }

  const fetchImpl = deps.fetchImpl || fetch;
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=pt&gl=BR`;

  const searchResp = await fetchImpl(searchUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!searchResp.ok) {
    throw new Error(`A busca no YouTube retornou HTTP ${searchResp.status}.`);
  }

  const html = await searchResp.text();
  const [videoId] = extractYouTubeVideoIds(html, 5);
  if (!videoId) return null;

  let title = query;
  let author = 'YouTube';
  try {
    const oembedResp = await fetchImpl(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`
      )}&format=json`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (oembedResp.ok) {
      const data = (await oembedResp.json()) as { title?: string; author_name?: string };
      if (data.title) title = data.title;
      if (data.author_name) author = data.author_name;
    }
  } catch {
    // mantém título genérico; o player ainda funciona
  }

  const track: ResolvedYouTubeTrack = {
    videoId,
    title,
    author,
    watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
    embedUrl: buildYouTubeEmbedUrl(videoId, true),
    query,
  };

  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, track });
  if (cache.size > 60) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  return track;
}

/** Limpa o cache (usado nos testes). */
export function clearYouTubeTrackCache(): void {
  cache.clear();
}
