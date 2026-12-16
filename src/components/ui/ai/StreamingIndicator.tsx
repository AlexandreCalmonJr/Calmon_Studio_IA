import React from 'react';
import styles from './StreamingIndicator.module.css';

export interface StreamingIndicatorProps {
  /** Texto curto do estado (ex.: "Pensando…"). */
  label?: string;
  active?: boolean;
  tone?: 'default' | 'muted';
  className?: string;
}

/**
 * Indicador de streaming: pulso de três pontos + cursor piscante.
 * É um live region educado para anunciar o estado sem repetir cada token.
 */
export const StreamingIndicator: React.FC<StreamingIndicatorProps> = ({
  label = 'Pensando…',
  active = true,
  tone = 'default',
  className = '',
}) => (
  <span
    className={[styles.root, className].filter(Boolean).join(' ')}
    data-tone={tone}
    role="status"
    aria-live="polite"
    aria-busy={active}
  >
    <span className={styles.dots} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
    <span className={styles.label}>{label}</span>
    {active && <span className={styles.cursor} aria-hidden="true" />}
  </span>
);
