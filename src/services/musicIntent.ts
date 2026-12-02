/**
 * Detecção de comandos de música e utilitários do player do YouTube.
 *
 * Mantém a lógica fora do componente para ser testável e reutilizável
 * (HUD do Assistente, Studio e Companion).
 */

const PLAY_VERBS = /\b(toca|toque|tocar|coloca|coloque|colocar|bota|botte|ponha|poe|põe|play|reproduz|reproduza|reproduzir|quero ouvir|queria ouvir|ouvir)\b/i;

const MUSIC_WORDS =
  /\b(musica|música|musicas|músicas|som|playlist|faixa|canção|cancao|cancoes|canções|rock|funk|sertanejo|jazz|pop|rap|hip hop|hip-hop|mpb|eletronica|eletrônica|lo-?fi|lofi|classica|clássica|gospel|forro|forró|pagode|samba|blues|reggae|trap|k-pop|kpop|anime|instrumental|piano|acustico|acústico|romantica|romântica|relaxante|calma|animada|festa|natalina)\b/i;

const STOP_WORDS =
  /\b(pausa|pausar|para a musica|para a música|parar a musica|parar a música|para o som|parar o som|silencia|silenciar|desliga a musica|desliga a música|proxima|próxima|pula|avanca|avança)\b/i;

/** Extrai o pedido musical de uma frase, ou `null` quando não é comando de música. */
export function extractMusicQuery(rawText: string): string | null {
  const text = String(rawText || '').trim();
  if (!text) return null;
  if (STOP_WORDS.test(text)) return null;
  const plays = PLAY_VERBS.test(text);
  const music = MUSIC_WORDS.test(text);
  if (!plays || !music) {
    // "música de rock" sem verbo também é intenção implícita no HUD.
    if (music && /^\s*(uma\s+)?(musica|música)\b/i.test(text)) {
      // segue para extração abaixo
    } else {
      return null;
    }
  }

  const cleaned = text
    .replace(/\b(por favor|pfv|pra mim|para mim|agora|no youtube|no spotify|ai|aí|entao|então)\b/gi, ' ')
    .replace(PLAY_VERBS, ' ')
    .replace(/\b(uma|um|a|o|as|os|essa|esta|esta|alguma|qualquer)\s+(musica|música|canção|cancao|faixa|playlist|som)\b/gi, ' ')
    .replace(/\b(musica|música|musicas|músicas|canção|cancao|faixa|playlist|som)\b/gi, ' ')
    .replace(/\b(de|do|da|dos|das|em)\b/gi, ' ')
    .replace(/[.,!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'lofi hip hop radio beats to relax study';
  if (cleaned.length > 120) return cleaned.slice(0, 120);
  return cleaned;
}

/** Comando de pausa/parada de mídia. */
export function isMusicStopCommand(rawText: string): boolean {
  return STOP_WORDS.test(String(rawText || ''));
}

/**
 * URL de embed com autoplay.
 *
 * Usa `www.youtube.com` (e não `youtube-nocookie`) para aproveitar a sessão
 * do Google quando existir: no modo nocookie o embed nunca envia cookies e o
 * YouTube costuma exibir o aviso de "faça login para confirmar que você não é
 * um bot".
 */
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
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) {
    params.set('origin', origin);
    params.set('widget_referrer', origin);
  }
  const base =
    host === 'nocookie' ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';
  return `${base}/embed/${clean}?${params.toString()}`;
}

/** Extrai o `videoId` de URLs do YouTube (watch, youtu.be, shorts, embed). */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  const value = String(rawUrl || '').trim();
  if (!value) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const parts = url.pathname.split('/').filter(Boolean);
    const candidate = parts[parts.length - 1];
    if (candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
  } catch {
    return null;
  }
  return null;
}
