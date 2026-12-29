import React, { useId } from 'react';
import styles from './Section.module.css';

export interface SectionProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  headingLevel?: 2 | 3 | 4;
  /** Adiciona superfície, borda e padding ao bloco. */
  panel?: boolean;
  bodyClassName?: string;
}

/**
 * Bloco de conteúdo do kit CSS Modules, com cabeçalho opcional e nível de
 * título configurável para manter a hierarquia correta.
 */
export const Section: React.FC<SectionProps> = ({
  title,
  subtitle,
  actions,
  icon,
  headingLevel = 2,
  panel = false,
  className = '',
  bodyClassName = '',
  children,
  ...rest
}) => {
  const headingId = useId();
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  const hasHeader = Boolean(title || subtitle || actions);

  return (
    <section
      className={[styles.section, panel ? styles.panel : '', className].filter(Boolean).join(' ')}
      aria-labelledby={title ? headingId : undefined}
      {...rest}
    >
      {hasHeader && (
        <div className={styles.header}>
          <div className={styles.headingGroup}>
            {title && (
              <Heading id={headingId} className={styles.title}>
                {icon && (
                  <span className={styles.icon} aria-hidden="true">
                    {icon}
                  </span>
                )}
                {title}
              </Heading>
            )}
            {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
          </div>
          {actions && <div className={styles.actions}>{actions}</div>}
        </div>
      )}
      <div className={[styles.body, bodyClassName].filter(Boolean).join(' ')}>{children}</div>
    </section>
  );
};
