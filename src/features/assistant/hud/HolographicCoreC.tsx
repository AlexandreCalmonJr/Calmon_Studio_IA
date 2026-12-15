import React, { useEffect, useRef } from 'react';
import {
  resolveLedRingColors,
  getAssistantStateLabelPt,
  type AssistantCoreState,
  type LedRingStyle,
} from '../../../services/assistant/hud/assistantHudEngine';
import { getAssistantInitial } from '../../../services/assistant/core/assistantIdentity';
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from '../../../hooks/usePageVisibility';

export interface HolographicCoreCProps {
  assistantName: string;
  state: AssistantCoreState;
  ledStyle: LedRingStyle;
  audioLevel?: number;
  accentColor?: string | null;
  identityConfirmed?: boolean;
  onCoreClick?: () => void;
}

interface OrbitParticle {
  angle: number;
  radiusOffset: number;
  size: number;
  speed: number;
  alpha: number;
}

const LOGICAL_SIZE = 300;
const BASE_RADIUS = 96;
const RING_SEGMENTS = 64;
// cos/sin dos 64 segmentos dos anéis: calculados uma vez, não a cada quadro.
const RING_TRIG = Array.from({ length: RING_SEGMENTS + 1 }, (_, i) => {
  const theta = (i / RING_SEGMENTS) * Math.PI * 2;
  return { theta, cos: Math.cos(theta), sin: Math.sin(theta) };
});

export const HolographicCoreC: React.FC<HolographicCoreCProps> = ({
  assistantName,
  state,
  ledStyle,
  audioLevel = 0,
  accentColor,
  identityConfirmed = false,
  onCoreClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef(state);
  const styleRef = useRef(ledStyle);
  const audioRef = useRef(audioLevel);
  const accentRef = useRef(accentColor);

  stateRef.current = state;
  styleRef.current = ledStyle;
  audioRef.current = audioLevel;
  accentRef.current = accentColor;

  const monogram = getAssistantInitial(assistantName);
  const stateLabel = getAssistantStateLabelPt(state);
  const themeColors = resolveLedRingColors(state, ledStyle, accentColor);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    const FRAME_INTERVAL_MS = 1000 / 30;
    const BASE_FRAME_MS = 1000 / 60;

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    canvas.width = LOGICAL_SIZE * dpr;
    canvas.height = LOGICAL_SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = LOGICAL_SIZE / 2;
    const cy = LOGICAL_SIZE / 2;

    const particles: OrbitParticle[] = Array.from({ length: 48 }, () => ({
      angle: Math.random() * Math.PI * 2,
      radiusOffset: (Math.random() - 0.5) * 26,
      size: Math.random() * 2 + 0.8,
      speed: (Math.random() - 0.5) * 0.018,
      alpha: 0.35 + Math.random() * 0.55,
    }));

    let rafId = 0;
    let disposed = false;
    let time = 0;
    let smoothedLevel = 0;
    let lastTimestamp: number | null = null;
    let elapsed = 0;

    // Gradientes são caros de recriar a cada quadro; reutiliza enquanto a
    // cor/estado não muda (o cônico do estilo rgb_fluid ainda depende do ângulo).
    const ambientGradientCache = new Map<string, CanvasGradient>();
    const ringGradientCache = new Map<string, CanvasGradient>();

    const renderFrame = (now: number) => {
      rafId = 0;
      if (disposed || !isDocumentVisible(document)) return;

      // ~30 FPS: redesenha apenas quando o acumulador atinge o intervalo.
      let frameScale = 1;
      if (lastTimestamp !== null) {
        elapsed += Math.min(now - lastTimestamp, 250);
        if (elapsed < FRAME_INTERVAL_MS) {
          lastTimestamp = now;
          scheduleFrame();
          return;
        }
        const stepMs = Math.min(elapsed, FRAME_INTERVAL_MS * 2);
        elapsed = 0;
        frameScale = stepMs / BASE_FRAME_MS;
      }
      lastTimestamp = now;

      ctx.clearRect(0, 0, LOGICAL_SIZE, LOGICAL_SIZE);

      const curState = stateRef.current;
      const curStyle = styleRef.current;
      const targetAudio = Math.max(0, Math.min(1, audioRef.current));
      // Suavização independente de FPS.
      smoothedLevel += (targetAudio - smoothedLevel) * (1 - Math.pow(1 - 0.22, frameScale));

      const colors = resolveLedRingColors(curState, curStyle, accentRef.current);
      const speedFactor =
        curState === 'IDLE'
          ? 0.014
          : curState === 'SPEAKING' || curState === 'EXECUTING'
            ? 0.045
            : 0.03;

      if (!prefersReducedMotion) {
        time += speedFactor * frameScale;
      }

      const activePulse =
        curState === 'IDLE'
          ? Math.sin(time * 1.4) * 2.5
          : Math.sin(time * 5) * (5 + smoothedLevel * 18);

      // 0. Brilho radial ambiente reativo atrás do monograma
      const ambientKey = `${colors.glow}|${Math.round(smoothedLevel * 20)}`;
      let ambientGrad = ambientGradientCache.get(ambientKey);
      if (!ambientGrad) {
        if (ambientGradientCache.size > 40) ambientGradientCache.clear();
        ambientGrad = ctx.createRadialGradient(cx, cy, 12, cx, cy, BASE_RADIUS + 28 + smoothedLevel * 20);
        ambientGrad.addColorStop(0, colors.glow);
        ambientGrad.addColorStop(0.55, 'rgba(14, 165, 233, 0.06)');
        ambientGrad.addColorStop(1, 'transparent');
        ambientGradientCache.set(ambientKey, ambientGrad);
      }
      ctx.fillStyle = ambientGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, BASE_RADIUS + 30 + smoothedLevel * 20, 0, Math.PI * 2);
      ctx.fill();

      // 1. Anéis concêntricos energéticos
      for (let ringIdx = 0; ringIdx < 3; ringIdx++) {
        const ringRadius = BASE_RADIUS + ringIdx * 14 + activePulse * (1 - ringIdx * 0.2);
        ctx.save();
        ctx.translate(cx, cy);

        if (curStyle === 'rgb_fluid' && curState !== 'ERROR' && curState !== 'OFFLINE') {
          const grad = ctx.createConicGradient(time * (ringIdx % 2 === 0 ? 1 : -0.8), 0, 0);
          grad.addColorStop(0, '#00f2fe');
          grad.addColorStop(0.28, '#9b51e0');
          grad.addColorStop(0.55, '#00ff87');
          grad.addColorStop(0.82, '#38bdf8');
          grad.addColorStop(1, '#00f2fe');
          ctx.strokeStyle = grad;
        } else {
          const gradKey = `${ringIdx}|${colors.primary}|${colors.secondary}`;
          let grad = ringGradientCache.get(gradKey);
          if (!grad) {
            if (ringGradientCache.size > 32) ringGradientCache.clear();
            const gradientRadius = BASE_RADIUS + ringIdx * 14;
            grad = ctx.createLinearGradient(-gradientRadius, -gradientRadius, gradientRadius, gradientRadius);
            grad.addColorStop(0, colors.primary);
            grad.addColorStop(1, colors.secondary);
            ringGradientCache.set(gradKey, grad);
          }
          ctx.strokeStyle = grad;
        }

        ctx.beginPath();
        for (let i = 0; i <= RING_SEGMENTS; i++) {
          const { theta, cos, sin } = RING_TRIG[i];
          const harmonic =
            curState === 'LISTENING' || curState === 'SPEAKING'
              ? Math.sin(theta * 6 + time * 4 + ringIdx) * (2.5 + smoothedLevel * 12)
              : Math.cos(theta * 3 - time * 2) * 1.6;
          const r = ringRadius + (prefersReducedMotion ? 0 : harmonic);
          const x = cos * r;
          const y = sin * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.lineWidth = ringIdx === 0 ? 3.5 : ringIdx === 1 ? 2 : 1.2;
        ctx.globalAlpha = ringIdx === 0 ? 0.92 : ringIdx === 1 ? 0.55 : 0.32;
        ctx.shadowColor = colors.primary;
        ctx.shadowBlur = curState === 'IDLE' ? 10 : 20;
        ctx.stroke();
        ctx.restore();
      }

      // 1.5 Equalizador radial (LISTENING / SPEAKING) ou Arco de Telemetria (THINKING / PLANNING / EXECUTING)
      if (!prefersReducedMotion && (curState === 'LISTENING' || curState === 'SPEAKING')) {
        const bars = 32;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.strokeStyle = colors.secondary;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        for (let b = 0; b < bars; b++) {
          const angle = (b / bars) * Math.PI * 2 + time * 0.4;
          const wave = Math.abs(Math.sin(time * 6 + b * 0.55));
          const len = 4 + wave * (8 + smoothedLevel * 22);
          const rStart = BASE_RADIUS - 14;
          const rEnd = rStart - len;
          ctx.globalAlpha = 0.38 + wave * 0.45;
          ctx.beginPath();
          ctx.moveTo(Math.cos(angle) * rStart, Math.sin(angle) * rStart);
          ctx.lineTo(Math.cos(angle) * rEnd, Math.sin(angle) * rEnd);
          ctx.stroke();
        }
        ctx.restore();
      } else if (
        !prefersReducedMotion &&
        (curState === 'THINKING' || curState === 'PLANNING' || curState === 'EXECUTING')
      ) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(time * 1.6);
        ctx.setLineDash([12, 10]);
        ctx.strokeStyle = colors.secondary;
        ctx.lineWidth = 1.8;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.arc(0, 0, BASE_RADIUS + 34, 0, Math.PI * 1.45);
        ctx.stroke();
        ctx.restore();
      }

      // 2. Partículas orbitais
      if (!prefersReducedMotion) {
        for (const p of particles) {
          p.angle += (p.speed + (curState !== 'IDLE' ? 0.008 : 0)) * frameScale;
          const pr = BASE_RADIUS + 10 + p.radiusOffset + activePulse * 0.6;
          const px = cx + Math.cos(p.angle) * pr;
          const py = cy + Math.sin(p.angle) * pr;
          ctx.beginPath();
          ctx.arc(px, py, p.size, 0, Math.PI * 2);
          ctx.fillStyle = colors.primary;
          ctx.globalAlpha = curState === 'OFFLINE' ? 0.2 : p.alpha;
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;
      scheduleFrame();
    };

    const scheduleFrame = () => {
      if (disposed || rafId !== 0 || !isDocumentVisible(document)) return;
      rafId = requestAnimationFrame(renderFrame);
    };

    const unsubscribeVisibility = subscribeDocumentVisibility(document, (visible) => {
      if (visible) {
        // Evita um salto de animação depois de voltar de uma pausa.
        lastTimestamp = null;
        elapsed = 0;
        scheduleFrame();
      } else {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    });

    scheduleFrame();
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      unsubscribeVisibility();
    };
  }, []);

  return (
    <div className="calmon-hud-core-wrap">
      <button
        type="button"
        onClick={onCoreClick}
        className="calmon-hud-core-button"
        aria-label={`${assistantName}: ${stateLabel}. Clique para falar ou pausar.`}
        style={{
          filter: `drop-shadow(0 0 28px ${themeColors.glow})`,
        }}
      >
        <canvas
          ref={canvasRef}
          width={300}
          height={300}
          className="calmon-hud-core-canvas"
          aria-hidden="true"
        />
        <div className="calmon-hud-core-monogram" style={{ color: themeColors.primary }}>
          <span className="calmon-hud-core-letter">{monogram}</span>
          {identityConfirmed && (
            <span className="calmon-hud-core-verified">Identidade confirmada</span>
          )}
        </div>
      </button>
    </div>
  );
};
