import React from 'react';
import styles from './PageHeader.module.css';

export interface PageHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  meta?: Array<React.ReactNode>;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  headingLevel?: 1 | 2;
  id?: string;
  className?: string;
}

/**
 * Cabeçalho de página do kit CSS Modules. Hierarquia por tipografia e peso,
 * sem cartão nem borda pesada.
 */
export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  meta,
  actions,
  icon,
  headingLevel = 1,
  id,
  className = '',
}) => {
  const Heading = `h${headingLevel}` as 'h1' | 'h2';
  const filteredMeta = (meta || []).filter(Boolean);

  return (
    <header className={[styles.header, className].filter(Boolean).join(' ')}>
      <div className={styles.main}>
        <div className={styles.heading}>
          {icon && (
            <span className={styles.icon} aria-hidden="true">
              {icon}
            </span>
          )}
          <Heading id={id} className={styles.title}>
            {title}
          </Heading>
        </div>
        {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
        {filteredMeta.length > 0 && (
          <div className={styles.meta}>
            {filteredMeta.map((item, index) => (
              <React.Fragment key={index}>
                {index > 0 && <span className={styles.metaDot} aria-hidden="true" />}
                <span>{item}</span>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </header>
  );
};
