import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Music2, RefreshCw, Square } from 'lucide-react';
import type { MusicTrack } from '../../services/api/creativeStudio';

export interface MusicPlayerCardProps {
  track: MusicTrack;
  onStop: () => void;
  onSpeak: () => void;
}

/**
 * Player do YouTube embutido no HUD.
 *
 * O `iframe` usa youtube-nocookie + autoplay. Quando o navegador bloqueia a
 * reprodução automática (comando veio por voz), o usuário tem o botão
 * "Reproduzir" que recarrega o player dentro de um gesto real.
 */
export const MusicPlayerCard: React.FC<MusicPlayerCardProps> = ({ track, onStop, onSpeak }) => {
  const [nonce, setNonce] = useState(0);
  const [needsGesture, setNeedsGesture] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setNeedsGesture(false);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    // Se o iframe não iniciar em ~2,5s, oferece o botão de reprodução manual.
    timerRef.current = window.setTimeout(() => setNeedsGesture(true), 2500);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [track.videoId, nonce]);

  const embedSrc = track.videoId
    ? `https://www.youtube-nocookie.com/embed/${track.videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`
    : '';

  return (
    <article className="calmon-hud-music-card" aria-label={`Player de música: ${track.title}`}>
      <div className="calmon-hud-card-header">
        <span className="calmon-hud-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Music2 size={12} />
          Música · YouTube
        </span>
        <span className="calmon-hud-card-meta">{track.author}</span>
      </div>

      <div className="calmon-hud-music-frame">
        {embedSrc ? (
          <iframe
            key={`${track.videoId}-${nonce}`}
            src={embedSrc}
            title={track.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
        ) : (
          <div className="calmon-hud-music-frame__fallback">Vídeo indisponível.</div>
        )}
      </div>

      <div className="calmon-hud-music-info">
        <strong title={track.title}>{track.title}</strong>
        <span>Pedido: “{track.query}”</span>
      </div>

      <div className="calmon-hud-music-actions">
        {needsGesture && (
          <button
            type="button"
            className="calmon-hud-chip is-primary"
            onClick={() => {
              setNeedsGesture(false);
              setNonce((n) => n + 1);
            }}
          >
            Reproduzir
          </button>
        )}
        <button
          type="button"
          className="calmon-hud-chip"
          onClick={() => setNonce((n) => n + 1)}
          title="Reiniciar o player"
        >
          <RefreshCw size={12} /> Recarregar
        </button>
        <button type="button" className="calmon-hud-chip" onClick={onSpeak} title="Ouvir a descrição da faixa">
          <Music2 size={12} /> Descrever
        </button>
        <a
          className="calmon-hud-chip"
          href={track.watchUrl}
          target="_blank"
          rel="noreferrer"
          title="Abrir no YouTube"
        >
          <ExternalLink size={12} /> YouTube
        </a>
        <button type="button" className="calmon-hud-chip is-danger" onClick={onStop} title="Parar a música">
          <Square size={12} /> Parar
        </button>
      </div>
    </article>
  );
};
