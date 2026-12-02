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
  /** `true` quando o oEmbed confirmou que o vídeo permite incorporação. */
  embeddable?: boolean;
  /** `true` quando o YouTube exige login/anti-bot nesta rede. */
  playbackBlocked?: boolean;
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

export function buildYouTubeEmbedUrl(
  videoId: string,
  autoplay = true,
  origin?: string,
  host: 'youtube' | 'nocookie' = 'youtube'
): string {
  const clean = String(videoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(clean)) return '';
  const params = new URLSearchParams({
    autoplay: autoplay ? '1' : '0',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    enablejsapi: '1',
    hl: 'pt',
  });
  // `origin` ajuda o YouTube a autorizar o embed fora do domínio dele
  // (localhost/Electron), evitando o aviso de "conteúdo bloqueado".
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) {
    params.set('origin', origin);
    params.set('widget_referrer', origin);
  }
  const base =
    host === 'nocookie' ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';
  return `${base}/embed/${clean}?${params.toString()}`;
}

interface ResolveDeps {
  fetchImpl?: typeof fetch;
}

/** Chave pública do player web do YouTube (usada pelo próprio site). */
const INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
let playbackBlockedUntil = 0;

/**
 * Detecta se o YouTube está exigindo login/anti-bot para tocar nesta rede.
 *
 * Consulta o endpoint interno do player (o mesmo usado pela página do
 * YouTube). Quando a resposta é `LOGIN_REQUIRED` com o aviso de "não é um
 * bot", sabemos que o iframe também vai exibir o bloqueio — e o app pode
 * trocar para o player de prévia em vez de mostrar um erro.
 */
export async function isYouTubePlaybackBlocked(
  videoId: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  if (Date.now() < playbackBlockedUntil) return true;
  const clean = String(videoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(clean)) return false;
  try {
    const resp = await fetchImpl(
      `https://www.youtube.com/youtubei/v1/player?key=${INNERTUBE_KEY}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
          'Accept-Language': 'pt-BR,pt;q=0.9',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: '2.20250210.01.00',
              hl: 'pt',
              gl: 'BR',
            },
          },
          videoId: clean,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!resp.ok) return false;
    const data = (await resp.json()) as {
      playabilityStatus?: { status?: string; reason?: string };
    };
    const status = String(data?.playabilityStatus?.status || '');
    // Qualquer estado diferente de OK significa que o iframe não vai tocar
    // (login/anti-bot, embed desativado, região, idade...). Nesses casos o app
    // troca para a prévia em vez de exibir um erro.
    const blocked =
      status !== '' && status !== 'OK';
    if (blocked) playbackBlockedUntil = Date.now() + 5 * 60_000;
    return blocked;
  } catch {
    // Falha de rede não deve impedir o player normal.
    return false;
  }
}

/** Limpa o cache do detector (usado nos testes). */
export function resetYouTubePlaybackBlockCache(): void {
  playbackBlockedUntil = 0;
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
  const candidates = extractYouTubeVideoIds(html, 8);
  if (candidates.length === 0) return null;

  // Percorre os candidatos até achar um vídeo que permita incorporação.
  // O oEmbed responde 401/404 para vídeos com embed desativado ou removidos,
  // o que evita o player exibir "conteúdo bloqueado".
  let videoId = candidates[0];
  let title = query;
  let author = 'YouTube';
  let embeddable = false;

  for (const candidate of candidates.slice(0, 5)) {
    try {
      const oembedResp = await fetchImpl(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${candidate}`
        )}&format=json`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (!oembedResp.ok) continue;
      const data = (await oembedResp.json()) as { title?: string; author_name?: string };
      videoId = candidate;
      if (data.title) title = data.title;
      if (data.author_name) author = data.author_name;
      embeddable = true;
      break;
    } catch {
      // tenta o próximo candidato
    }
  }

  const track: ResolvedYouTubeTrack = {
    videoId,
    title,
    author,
    watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
    embedUrl: buildYouTubeEmbedUrl(videoId, true),
    query,
    embeddable,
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
