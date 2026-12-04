/**
 * Comandos de mídia do assistente (Spotify, YouTube e teclas multimídia).
 *
 * Extraído de `assistantCommandHandler.ts` para manter o pipeline principal
 * abaixo do limite de 800 linhas, sem alterar o payload devolvido à UI.
 */
import type { Request, Response } from 'express';
import type { routeMaestroCommand, selectCascadeTier } from '../maestro/maestroEngine.ts';
import { controlSpotifyPlayback, searchYouTubeVideos } from '../integrations/domainConnectors.ts';

type MaestroRoute = ReturnType<typeof routeMaestroCommand>;
type CascadeTier = ReturnType<typeof selectCascadeTier>;

export interface AssistantMediaCommandParams {
  req: Request;
  res: Response;
  route: MaestroRoute;
  cascadeTier: CascadeTier;
  safePrompt: string;
}

export async function handleAssistantMediaCommand(params: AssistantMediaCommandParams): Promise<void> {
  const { req, res, route, cascadeTier, safePrompt } = params;
  const lowerMidia = safePrompt.toLowerCase();
  if (/\b(passar|proxima|próxima|avancar|avançar|pausa|pausar|anterior|voltar|continuar)\b/.test(lowerMidia)) {
    const key =
      lowerMidia.includes('passar') || lowerMidia.includes('prox') || lowerMidia.includes('próx') || lowerMidia.includes('avanc')
        ? 'next'
        : lowerMidia.includes('anterior') || lowerMidia.includes('voltar')
          ? 'prev'
          : 'play_pause';
    const spotifyToken = String(req.body?.spotifyToken || process.env.SPOTIFY_ACCESS_TOKEN || '');
    if (spotifyToken) {
      void controlSpotifyPlayback(
        spotifyToken,
        key === 'next' ? 'next' : key === 'prev' ? 'prev' : 'pause'
      ).catch(() => {});
    }
    res.json({
      route,
      cascadeTier,
      reply:
        key === 'next'
          ? 'Avançando para a próxima música.'
          : key === 'prev'
            ? 'Voltando para a faixa anterior.'
            : 'Alternando reprodução/pausa da mídia.',
      electronAction: { type: 'mediaKey', key },
    });
    return;
  }

  if (lowerMidia.includes('youtube')) {
    const ytQuery = safePrompt
      .replace(/^(calmon,?\s*)?(pesquise|busca|toca|toque|abre)\s*(o\s*video|o\s*vídeo|no\s*youtube)?/gi, '')
      .replace(/\bno youtube\b/gi, '')
      .trim() || safePrompt;
    const ytApiKey = process.env.YOUTUBE_API_KEY || '';
    if (ytApiKey) {
      try {
        const ytCard = await searchYouTubeVideos(ytQuery, ytApiKey, 3);
        const firstUrl = ytCard.items[0]?.url || `https://www.youtube.com/results?search_query=${encodeURIComponent(ytQuery)}`;
        res.json({
          route,
          cascadeTier,
          reply: `${ytCard.summary} Primeiro resultado: ${ytCard.items[0]?.value || ytQuery}.`,
          card: {
            id: `yt_${Date.now()}`,
            kind: 'midia',
            title: `YouTube: ${ytQuery}`,
            badge: 'YouTube',
            summary: ytCard.items.map((i) => `• ${i.value}`).join('\n') || ytCard.summary,
            linkUrl: firstUrl,
            sourceLabel: ytCard.source,
            timestampLabel: 'Agora',
          },
        });
        return;
      } catch {
        // fallback para link direto abaixo
      }
    }
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(ytQuery)}`;
    res.json({
      route,
      cascadeTier,
      reply: `Pesquisa preparada no YouTube para "${ytQuery}".`,
      card: {
        id: `yt_${Date.now()}`,
        kind: 'midia',
        title: `YouTube: ${ytQuery}`,
        badge: 'YouTube',
        summary: `Clique para abrir e reproduzir "${ytQuery}" no YouTube.`,
        linkUrl: searchUrl,
        sourceLabel: 'YouTube',
        timestampLabel: 'Agora',
      },
    });
    return;
  }

  const songQuery = safePrompt
    .replace(/^(calmon,?\s*)?(toca|toque|reproduz|ouvir)\s*(a\s*musica|a\s*música)?/gi, '')
    .replace(/\bno spotify\b/gi, '')
    .trim() || safePrompt;
  res.json({
    route,
    cascadeTier,
    reply: `Abrindo "${songQuery}" no Spotify.`,
    electronAction: { type: 'openApp', target: 'spotify:' },
    card: {
      id: `sp_${Date.now()}`,
      kind: 'midia',
      title: `Spotify: ${songQuery}`,
      badge: 'Spotify',
      summary: `Reprodução solicitada para "${songQuery}".`,
      linkUrl: `https://open.spotify.com/search/${encodeURIComponent(songQuery)}`,
      sourceLabel: 'Spotify',
      timestampLabel: 'Agora',
    },
  });
  return;
}
