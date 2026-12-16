import React from 'react';
import styles from './Chip.module.css';

export type ChipTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'muted';

export interface ChipProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: ChipTone;
  icon?: React.ReactNode;
  /** Usa a fonte monoespaçada (modelos, tokens, custo). */
  mono?: boolean;
}

/**
 * Selo compacto de metadado (modelo, agente, ferramenta, token, custo).
 * Aparência de "AI chip": pílula plana, sem sombra, com tom semântico por token.
 */
export const Chip: React.FC<ChipProps> = ({
  tone = 'neutral',
  icon,
  mono = false,
  className = '',
  children,
  ...rest
}) => (
  <span
    className={[styles.chip, className].filter(Boolean).join(' ')}
    data-tone={tone}
    data-mono={mono || undefined}
    {...rest}
  >
    {icon ? (
      <span className={styles.icon} aria-hidden="true">
        {icon}
      </span>
    ) : null}
    <span className={styles.label}>{children}</span>
  </span>
);
