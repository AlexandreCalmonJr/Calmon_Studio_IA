import React from 'react';
import styles from './Presence.module.css';

export type PresenceState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error' | 'offline';

export interface PresenceProps {
  state?: PresenceState;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Nome acessível. Sem ele, o orbe é puramente decorativo. */
  label?: string;
  className?: string;
  /** Conteúdo opcional dentro do núcleo (ex.: mascote ou iniciais). */
  children?: React.ReactNode;
}

const STATE_TEXT: Record<PresenceState, string> = {
  idle: 'em espera',
  listening: 'ouvindo',
  thinking: 'pensando',
  speaking: 'falando',
  error: 'com erro',
  offline: 'offline',
};

/**
 * Orbe de identidade do assistente com estado visual (ouvindo, pensando,
 * falando, erro). Anima anel e núcleo; respeita prefers-reduced-motion.
 */
export const Presence: React.FC<PresenceProps> = ({
  state = 'idle',
  size = 'md',
  label,
  className = '',
  children,
}) => {
  const accessibleLabel = label ? `${label} · ${STATE_TEXT[state]}` : undefined;
  return (
    <span
      className={[styles.orb, className].filter(Boolean).join(' ')}
      data-state={state}
      data-size={size}
      data-has-children={children ? true : undefined}
      role={accessibleLabel ? 'img' : undefined}
      aria-label={accessibleLabel}
      aria-hidden={accessibleLabel ? undefined : true}
    >
      <span className={styles.ring} aria-hidden="true" />
      <span className={styles.core} aria-hidden="true">
        {children}
      </span>
      {(state === 'listening' || state === 'speaking') && (
        <span className={styles.bars} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
    </span>
  );
};
