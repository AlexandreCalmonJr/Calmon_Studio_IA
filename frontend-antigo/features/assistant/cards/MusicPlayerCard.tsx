import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Music2,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Square,
} from 'lucide-react';
import type { MusicPreview, MusicTrack } from '../../../services/api/creativeStudio';
import { buildYouTubeEmbedUrl } from '../../../services/assistant/music/musicIntent';

export interface MusicPlayerCardProps {
  track: MusicTrack;
  previews: MusicPreview[];
  onStop: () => void;
  onSpeak: () => void;
}

type PlayerMode = 'youtube' | 'preview';

function currentOrigin(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const { protocol, origin } = window.location;
  if (protocol !== 'http:' && protocol !== 'https:') return undefined;
  return origin;
}

/**
 * Player de música do HUD.
 *
 * Modo YouTube: iframe com autoplay (envia `origin`/`widget_referrer` para o
 * YouTube autorizar a incorporação em localhost/Electron).
 * Modo prévia: quando o YouTube exige login/anti-bot nesta rede, toca as
 * prévias de ~30s do Deezer em sequência, com controles de faixa.
 */
export const MusicPlayerCard: React.FC<MusicPlayerCardProps> = ({
  track,
  previews,
  onStop,
  onSpeak,
}) => {
  const canPreview = previews.length > 0;
  const [mode, setMode] = useState<PlayerMode>(
    (track.playbackBlocked || track.embeddable === false) && canPreview ? 'preview' : 'youtube'
  );
  const [nonce, setNonce] = useState(0);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const timerRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const embedSrc = useMemo(
    () => (track.videoId ? buildYouTubeEmbedUrl(track.videoId, true, currentOrigin()) : ''),
    [track.videoId]
  );

  const currentPreview = previews[previewIndex] || null;

  useEffect(() => {
    setNeedsGesture(false);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    if (mode !== 'youtube') return;
    // Se o iframe não iniciar em ~2,5s, oferece o botão de reprodução manual.
    timerRef.current = window.setTimeout(() => setNeedsGesture(true), 2500);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [track.videoId, nonce, mode]);

  useEffect(() => {
    if (mode !== 'preview') return;
    const audio = audioRef.current;
    if (!audio) return;
    audio.load();
    const play = audio.play();
    if (play && typeof play.catch === 'function') {
      void play.catch(() => setIsPlaying(false));
    }
  }, [mode, previewIndex]);

  const nextPreview = () => {
    if (previews.length === 0) return;
    setPreviewIndex((idx) => (idx + 1) % previews.length);
  };

  const prevPreview = () => {
    if (previews.length === 0) return;
    setPreviewIndex((idx) => (idx - 1 + previews.length) % previews.length);
  };

  const switchToYouTube = () => {
    setMode('youtube');
    setNeedsGesture(false);
    setNonce((n) => n + 1);
  };

  return (
    <article className="calmon-hud-music-card" aria-label={`Player de música: ${track.title}`}>
      <div className="calmon-hud-card-header">
        <span className="calmon-hud-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Music2 size={12} />
          {mode === 'preview' ? 'Prévia · Deezer' : 'Música · YouTube'}
        </span>
        <span className="calmon-hud-card-meta">
          {mode === 'preview' ? currentPreview?.artist || track.author : track.author}
        </span>
      </div>

      {mode === 'youtube' ? (
        <div className="calmon-hud-music-frame">
          {embedSrc ? (
            <iframe
              key={`${track.videoId}-${nonce}`}
              src={embedSrc}
              title={track.title}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          ) : (
            <div className="calmon-hud-music-frame__fallback">Vídeo indisponível.</div>
          )}
        </div>
      ) : (
        <div className="calmon-hud-preview-player">
          {currentPreview?.coverUrl ? (
            <img src={currentPreview.coverUrl} alt="" className="calmon-hud-preview-cover" />
          ) : (
            <div className="calmon-hud-preview-cover is-placeholder">
              <Music2 size={22} />
            </div>
          )}
          <div className="calmon-hud-preview-body">
            <strong title={currentPreview?.title}>{currentPreview?.title || track.title}</strong>
            <span>{currentPreview?.artist || track.author}</span>
            <audio
              ref={audioRef}
              src={currentPreview?.previewUrl}
              controls
              preload="auto"
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={nextPreview}
              style={{ width: '100%', marginTop: 6 }}
            >
              <track kind="captions" />
            </audio>
          </div>
        </div>
      )}

      {track.playbackBlocked && mode === 'youtube' && (
        <div className="calmon-hud-music-error" role="alert">
          <AlertTriangle size={13} /> O YouTube está pedindo login nesta rede. Se o vídeo não tocar, use a
          prévia de 30s ou faça login no player.
        </div>
      )}

      {track.embeddable === false && mode === 'youtube' && (
        <div className="calmon-hud-music-error" role="alert">
          <AlertTriangle size={13} /> Este vídeo pode ter a incorporação desativada pelo dono.
        </div>
      )}

      {mode === 'preview' && (
        <div className="calmon-hud-music-info">
          <strong title={track.title}>{track.title}</strong>
          <span>
            Faixa {previewIndex + 1} de {previews.length} · prévia de 30s via Deezer
          </span>
        </div>
      )}

      <div className="calmon-hud-music-actions">
        {mode === 'youtube' && needsGesture && (
          <button
            type="button"
            className="calmon-hud-chip is-primary"
            onClick={() => {
              setNeedsGesture(false);
              setNonce((n) => n + 1);
            }}
            title="O navegador pode ter bloqueado o autoplay; clique para iniciar"
          >
            Reproduzir
          </button>
        )}

        {mode === 'preview' && (
          <>
            <button type="button" className="calmon-hud-chip" onClick={prevPreview} title="Faixa anterior" aria-label="Faixa anterior">
              <SkipBack size={12} />
            </button>
            <button
              type="button"
              className="calmon-hud-chip"
              onClick={() => {
                const audio = audioRef.current;
                if (!audio) return;
                if (audio.paused) void audio.play().catch(() => {});
                else audio.pause();
              }}
              title={isPlaying ? 'Pausar' : 'Reproduzir'}
              aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
            >
              {isPlaying ? <Pause size={12} /> : <Play size={12} />}
            </button>
            <button type="button" className="calmon-hud-chip" onClick={nextPreview} title="Próxima faixa" aria-label="Próxima faixa">
              <SkipForward size={12} />
            </button>
          </>
        )}

        {canPreview && mode === 'youtube' && (
          <button type="button" className="calmon-hud-chip" onClick={() => setMode('preview')} title="Tocar prévia de 30s">
            Prévia 30s
          </button>
        )}
        {mode === 'preview' && (
          <button type="button" className="calmon-hud-chip" onClick={switchToYouTube} title="Voltar ao player do YouTube">
            YouTube
          </button>
        )}

        {mode === 'youtube' && (
          <button
            type="button"
            className="calmon-hud-chip"
            onClick={() => setNonce((n) => n + 1)}
            title="Reiniciar o player"
          >
            <RefreshCw size={12} /> Recarregar
          </button>
        )}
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
