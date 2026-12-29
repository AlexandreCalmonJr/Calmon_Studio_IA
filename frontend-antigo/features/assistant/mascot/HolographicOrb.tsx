import React from 'react';
import type { CalmonCoreVisualState } from '../../../services/assistant/core/calmonStateMachine';

export interface HolographicOrbProps {
  state?: CalmonCoreVisualState;
  size?: number;
  audioLevel?: number;
  className?: string;
  label?: string;
}

export const HolographicOrb: React.FC<HolographicOrbProps> = ({
  state = 'IDLE',
  size = 132,
  className = '',
  label = 'Calmon Core',
}) => {
  return (
    <div
      role="img"
      aria-label={`${label} — ${state}`}
      className={`calmon-orb-wrap calmon-orb--${state.toLowerCase()} ${className}`.trim()}
    >
      <svg
        viewBox="0 0 160 160"
        width={size}
        height={size}
        className="calmon-orb-svg"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="calmon-orb-core" cx="50%" cy="45%" r="60%">
            <stop offset="0%" stopColor="var(--orb-highlight)" stopOpacity="0.95" />
            <stop offset="35%" stopColor="var(--orb-color)" stopOpacity="0.9" />
            <stop offset="100%" stopColor="var(--orb-color)" stopOpacity="0.18" />
          </radialGradient>
          <filter id="calmon-orb-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="6" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <circle
          cx="80"
          cy="80"
          r="62"
          fill="none"
          stroke="var(--orb-color)"
          strokeWidth="1.5"
          opacity="0.25"
          className="calmon-orb-ring calmon-orb-ring--outer"
        />
        <circle
          cx="80"
          cy="80"
          r="48"
          fill="none"
          stroke="var(--orb-color)"
          strokeWidth="2"
          strokeDasharray="18 10"
          opacity="0.7"
          className="calmon-orb-ring calmon-orb-ring--spin"
        />
        <circle
          cx="80"
          cy="80"
          r="34"
          fill="url(#calmon-orb-core)"
          filter="url(#calmon-orb-glow)"
          className="calmon-orb-core"
        />
        <circle
          cx="80"
          cy="80"
          r="10"
          fill="var(--orb-highlight)"
          opacity="0.85"
          className="calmon-orb-center"
        />

        {state === 'LISTENING' && (
          <circle
            cx="80"
            cy="80"
            r="72"
            fill="none"
            stroke="var(--orb-color)"
            strokeWidth="1"
            strokeDasharray="4 8"
            opacity="0.45"
            className="calmon-orb-ring calmon-orb-ring--pulse"
          />
        )}
        {state === 'ERROR' && (
          <text x="80" y="86" textAnchor="middle" fontSize="26" fill="var(--orb-color)" fontWeight="700">
            !
          </text>
        )}
        {state === 'SLEEPING' && (
          <text x="118" y="52" fontSize="16" fill="var(--orb-color)" opacity="0.7">
            z
          </text>
        )}
      </svg>
    </div>
  );
};
