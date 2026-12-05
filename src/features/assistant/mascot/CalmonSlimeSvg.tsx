import React, { useEffect, useId, useRef, useState } from 'react';
import {
  CALMON_COLOR_PALETTES,
  DEFAULT_CALMON_AVATAR_CONFIG,
  type CalmonAvatarConfig,
} from '../../../services/assistant/core/calmonAvatarEngine';
import type { CalmonCoreVisualState } from '../../../services/assistant/core/calmonStateMachine';

export interface CalmonSlimeSvgProps {
  state?: CalmonCoreVisualState;
  avatarConfig?: CalmonAvatarConfig;
  size?: number;
  audioLevel?: number;
  className?: string;
  label?: string;
}

/** Hook para animação de cor baseada no estado do slime */
const useColorAnimation = (state: CalmonCoreVisualState, baseColor: string) => {
  const [animatedColor, setAnimatedColor] = useState<string>(baseColor);

  useEffect(() => {
    let animationId: NodeJS.Timeout;

    const intervals: Record<string, number> = {
      IDLE: 2000,
      LISTENING: 150,
      THINKING: 3000,
      SPEAKING: 100,
      WORKING: 200,
    };

    const duration = intervals[state] || 1000;

    const animate = () => {
      switch (state) {
        case 'IDLE':
          setAnimatedColor(baseColor);
          break;
        case 'LISTENING':
          setAnimatedColor(
            `rgba(${parseInt(baseColor.slice(3, 8).split(',')[0])}, ${
              parseInt(baseColor.slice(3, 8).split(',')[1]) + 30
            }, ${parseInt(baseColor.slice(3, 8).split(',')[2]) - 20}, 0.8)`
          );
          break;
        case 'THINKING':
          setAnimatedColor('#a78bfa');
          break;
        case 'SPEAKING':
          setAnimatedColor(baseColor);
          break;
        case 'WORKING':
          setAnimatedColor(baseColor === '#38bdf8' ? '#67e8f9' : '#38bdf8');
          break;
        default:
          setAnimatedColor(baseColor);
      }
    };

    animationId = setInterval(animate, duration);

    return () => clearInterval(animationId);
  }, [state, baseColor]);

  return animatedColor;
}

const STATE_CLASS_MAP: Record<CalmonCoreVisualState, string> = {
  IDLE: 'calmon-slime--idle',
  LISTENING: 'calmon-slime--listening',
  THINKING: 'calmon-slime--thinking',
  SPEAKING: 'calmon-slime--speaking',
  WORKING: 'calmon-slime--working',
  SUCCESS: 'calmon-slime--success',
  ERROR: 'calmon-slime--error',
  SLEEPING: 'calmon-slime--sleeping',
};

/**
 * Mascote oficial CALMON CORE SLIME em SVG vetorial leve e expressivo.
 */
export const CalmonSlimeSvg: React.FC<CalmonSlimeSvgProps> = ({
  state = 'IDLE',
  avatarConfig = DEFAULT_CALMON_AVATAR_CONFIG,
  size = 132,
  audioLevel = 0,
  className = '',
  label = 'Calmon Core Slime',
}) => {
  const gradId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  const [tabVisible, setTabVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    const node = wrapRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]) setInView(entries[0].isIntersecting);
      },
      { threshold: 0.05 }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const palette = CALMON_COLOR_PALETTES[avatarConfig.color] || CALMON_COLOR_PALETTES.blue;

  // Aplica animação de cor baseada no estado
  const animatedBodyColor = useColorAnimation(state, palette.bodyMain);

  const paused = !avatarConfig.animationsEnabled || !inView || !tabVisible;
  const width = size;
  const height = Math.round(size * 0.88);
  const speakMouthRy = state === 'SPEAKING' ? 3.5 + Math.min(4.5, audioLevel * 5) : 0;

  return (
    <div
      ref={wrapRef}
      role="img"
      aria-label={`${label} — ${state}`}
      className={[
        'calmon-slime-wrap',
        STATE_CLASS_MAP[state],
        paused ? 'calmon-slime--paused' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ width, height }}
    >
      <svg
        viewBox="0 0 160 140"
        width={width}
        height={height}
        className="calmon-slime-svg"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id={`${gradId}-body`} cx="40%" cy="32%" r="68%">
            <stop offset="0%" stopColor={palette.bodyLight} stopOpacity="0.96" />
            <stop offset="55%" stopColor={animatedBodyColor} stopOpacity="0.93" />
            <stop offset="100%" stopColor={palette.bodyDeep} stopOpacity="0.97" />
          </radialGradient>
          <radialGradient id={`${gradId}-sparkle`} cx="50%" cy="40%" r="50%">
            <stop offset="0%" stopColor={palette.sparkle} stopOpacity="1" />
            <stop offset="100%" stopColor={palette.sparkle} stopOpacity="0.4" />
          </radialGradient>
        </defs>

        {/* Sombra no chão */}
        <ellipse
          cx="80"
          cy="124"
          rx={state === 'SLEEPING' ? 46 : 42}
          ry="8"
          fill={palette.outline}
          opacity="0.16"
        />

        {/* Indicador de áudio em LISTENING */}
        {state === 'LISTENING' && (
          <ellipse
            cx="80"
            cy="122"
            rx="54"
            ry="11"
            fill="none"
            stroke={palette.bodyMain}
            strokeWidth="2"
            strokeDasharray="6 5"
            opacity="0.55"
          />
        )}

        <g className="calmon-slime-body-group">
          {/* Mochila de aventureiro atrás do corpo */}
          {avatarConfig.accessory === 'backpack' && (
            <g>
              <rect
                x="114"
                y="68"
                width="20"
                height="30"
                rx="7"
                fill="#92400e"
                stroke="#451a03"
                strokeWidth="2"
              />
              <rect x="117" y="73" width="14" height="8" rx="3" fill="#d97706" />
            </g>
          )}

          {/* Corpo gelatinoso arredondado */}
          <path
            d="M32 95 C30 62, 50 38, 80 38 C110 38, 130 62, 128 95 C127 113, 108 120, 80 120 C52 120, 33 113, 32 95 Z"
            fill={`url(#${gradId}-body)`}
            stroke={palette.outline}
            strokeWidth="2.5"
          />

          {/* Brilho translúcido superior */}
          <ellipse
            cx="58"
            cy="55"
            rx="14"
            ry="7"
            transform="rotate(-22 58 55)"
            fill={palette.sparkle}
            opacity="0.72"
          />
          <circle cx="46" cy="66" r="3.2" fill={palette.sparkle} opacity="0.65" />

          {/* Roupas / Trajes RPG discretos */}
          {avatarConfig.outfit === 'assistant' && (
            <g>
              <path d="M68 103 L80 110 L92 103" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
              <polygon points="80,109 76,118 80,120 84,118" fill="#ea580c" />
            </g>
          )}
          {avatarConfig.outfit === 'mage' && (
            <g>
              <path
                d="M46 98 Q80 112 114 98 L110 111 Q80 121 50 111 Z"
                fill="#4338ca"
                opacity="0.88"
              />
              <circle cx="80" cy="107" r="4" fill="#f59e0b" stroke="#78350f" strokeWidth="1.2" />
            </g>
          )}
          {avatarConfig.outfit === 'warrior' && (
            <g>
              <path d="M35 86 Q44 77 52 87 L48 97 Q40 97 35 86 Z" fill="#94a3b8" stroke="#334155" strokeWidth="1.6" />
              <path d="M125 86 Q116 77 108 87 L112 97 Q120 97 125 86 Z" fill="#94a3b8" stroke="#334155" strokeWidth="1.6" />
            </g>
          )}
          {avatarConfig.outfit === 'explorer' && (
            <g>
              <path
                d="M48 99 Q80 109 112 99 Q110 107 80 112 Q50 107 48 99 Z"
                fill="#d97706"
                stroke="#78350f"
                strokeWidth="1.5"
              />
              <path d="M95 104 L103 116 L91 113 Z" fill="#b45309" />
            </g>
          )}

          {/* Letra C integrada ao corpo */}
          <path
            d="M111 86 A7.5 7.5 0 1 0 111 96"
            fill="none"
            stroke="#ffffff"
            strokeWidth="2.5"
            strokeLinecap="round"
            opacity="0.85"
          />

          {/* Bochechas */}
          <ellipse cx="52" cy="84" rx="5.5" ry="3.2" fill={palette.cheek} opacity="0.55" />
          <ellipse cx="108" cy="84" rx="5.5" ry="3.2" fill={palette.cheek} opacity="0.55" />

          {/* Olhos por estado */}
          <g className="calmon-slime-eyes">
            {state === 'SLEEPING' ? (
              <>
                <path d="M56 76 Q62 80 68 76" fill="none" stroke={palette.outline} strokeWidth="2.8" strokeLinecap="round" />
                <path d="M92 76 Q98 80 104 76" fill="none" stroke={palette.outline} strokeWidth="2.8" strokeLinecap="round" />
              </>
            ) : state === 'SUCCESS' ? (
              <>
                <path d="M56 77 Q62 69 68 77" fill="none" stroke={palette.outline} strokeWidth="3" strokeLinecap="round" />
                <path d="M92 77 Q98 69 104 77" fill="none" stroke={palette.outline} strokeWidth="3" strokeLinecap="round" />
              </>
            ) : (
              <>
                <ellipse
                  cx="62"
                  cy="75"
                  rx={state === 'LISTENING' ? 5.6 : 5}
                  ry={state === 'WORKING' ? 5.4 : 6.4}
                  fill={palette.outline}
                />
                <ellipse
                  cx="98"
                  cy="75"
                  rx={state === 'LISTENING' ? 5.6 : 5}
                  ry={state === 'WORKING' ? 5.4 : 6.4}
                  fill={palette.outline}
                />
                <circle cx="60.5" cy="72.5" r="2" fill="#ffffff" />
                <circle cx="96.5" cy="72.5" r="2" fill="#ffffff" />
                {(state === 'WORKING' || state === 'ERROR') && (
                  <>
                    <path
                      d={state === 'ERROR' ? 'M55 67 L67 64' : 'M56 65 L68 68'}
                      stroke={palette.outline}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                    <path
                      d={state === 'ERROR' ? 'M105 67 L93 64' : 'M104 65 L92 68'}
                      stroke={palette.outline}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                  </>
                )}
              </>
            )}
          </g>

          {/* Óculos */}
          {avatarConfig.accessory === 'glasses' && (
            <g stroke="#1e293b" strokeWidth="2" fill="rgba(255,255,255,0.22)">
              <circle cx="62" cy="75" r="9" />
              <circle cx="98" cy="75" r="9" />
              <line x1="71" y1="75" x2="89" y2="75" />
            </g>
          )}

          {/* Boca por estado e personalidade */}
          {state === 'SPEAKING' ? (
            <ellipse
              cx="80"
              cy="88"
              rx="5.5"
              ry={speakMouthRy}
              fill={palette.outline}
            />
          ) : state === 'ERROR' ? (
            <path
              d="M72 90 Q76 86 80 90 Q84 94 88 90"
              fill="none"
              stroke={palette.outline}
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          ) : state === 'THINKING' ? (
            <circle cx="82" cy="88" r="2.6" fill={palette.outline} />
          ) : state === 'SLEEPING' ? (
            <ellipse cx="80" cy="87" rx="3" ry="2.2" fill={palette.outline} opacity="0.7" />
          ) : avatarConfig.personality === 'formal' || state === 'WORKING' ? (
            <path
              d="M73 88 Q80 90 87 88"
              fill="none"
              stroke={palette.outline}
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          ) : (
            <path
              d="M72 86 Q80 93 88 86"
              fill="none"
              stroke={palette.outline}
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          )}

          {/* Acessórios de cabeça */}
          {avatarConfig.accessory === 'crown' && (
            <path
              d="M62 41 L66 26 L75 34 L80 22 L85 34 L94 26 L98 41 Z"
              fill="#f59e0b"
              stroke="#78350f"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          )}
          {avatarConfig.accessory === 'wizard_hat' && (
            <g>
              <ellipse cx="80" cy="40" rx="28" ry="6" fill="#312e81" stroke="#1e1b4b" strokeWidth="2" />
              <path
                d="M60 39 L78 10 L96 39 Z"
                fill="#4338ca"
                stroke="#1e1b4b"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path d="M65 34 Q80 37 93 34" fill="none" stroke="#f59e0b" strokeWidth="3" />
            </g>
          )}
        </g>

        {/* Elementos mágicos / de estado sutis */}
        {(state === 'THINKING' || state === 'SUCCESS') && (
          <g fill={state === 'SUCCESS' ? '#f59e0b' : palette.bodyMain}>
            <circle cx="34" cy="44" r="3" className="calmon-slime-mote" />
            <circle cx="126" cy="42" r="2.6" className="calmon-slime-mote calmon-slime-mote--delay" />
            <circle cx="132" cy="58" r="2" className="calmon-slime-mote" />
          </g>
        )}

        {state === 'SLEEPING' && (
          <g fill={palette.outline} opacity="0.55" fontSize="11" fontWeight="700">
            <text x="116" y="46" className="calmon-slime-mote">z</text>
            <text x="125" y="36" className="calmon-slime-mote calmon-slime-mote--delay">Z</text>
          </g>
        )}
      </svg>
    </div>
  );
};

