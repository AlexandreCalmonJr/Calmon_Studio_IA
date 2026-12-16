import React from 'react';
import styles from './Composer.module.css';

export interface ComposerProps extends React.HTMLAttributes<HTMLDivElement> {
  /** `hero` no estado vazio, `dock` fixado na base da conversa. */
  variant?: 'hero' | 'dock';
  dragging?: boolean;
  header?: React.ReactNode;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
}

/**
 * Superfície do compositor do AI Studio: cápsula plana com foco em anel suave,
 * cabeçalho de chips, área de texto/anexos e barra de ferramentas.
 * Só apresentação; eventos e conteúdo vêm de quem consome.
 */
export const Composer: React.FC<ComposerProps> = ({
  variant = 'dock',
  dragging = false,
  header,
  toolbar,
  footer,
  className = '',
  children,
  ...rest
}) => (
  <div
    className={[styles.shell, className].filter(Boolean).join(' ')}
    data-variant={variant}
    data-dragging={dragging || undefined}
    {...rest}
  >
    {header && <div className={styles.header}>{header}</div>}
    <div className={styles.body}>{children}</div>
    {toolbar && <div className={styles.toolbar}>{toolbar}</div>}
    {footer && <div className={styles.footer}>{footer}</div>}
  </div>
);
