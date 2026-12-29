/**
 * URL de embed do YouTube — implementação única compartilhada.
 *
 * Antes existiam duas cópias (servidor e frontend) que podiam divergir. O
 * servidor usa para montar o resultado da busca; o frontend usa no player do
 * HUD. Manter em `src/shared` garante uma só regra.
 *
 * Usa `www.youtube.com` (e não `youtube-nocookie`) por padrão para aproveitar
 * a sessão do Google quando existir: no modo nocookie o embed nunca envia
 * cookies e o YouTube costuma exibir o aviso de "faça login para confirmar que
 * você não é um bot".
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
