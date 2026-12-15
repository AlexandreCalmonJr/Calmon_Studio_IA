import React from 'react';
import styles from './EmptyState.module.css';

export interface EmptyStateProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  compact?: boolean;
}

/**
 * Estado vazio do kit CSS Modules: superfície discreta, sem borda pesada.
 */
export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actions,
  compact = false,
  className = '',
  children,
  ...rest
}) => (
  <div
    className={[styles.empty, compact ? styles.compact : '', className].filter(Boolean).join(' ')}
    {...rest}
  >
    {icon && (
      <span className={styles.icon} aria-hidden="true">
        {icon}
      </span>
    )}
    <p className={styles.title}>{title}</p>
    {description && <p className={styles.description}>{description}</p>}
    {children}
    {actions && <div className={styles.actions}>{actions}</div>}
  </div>
);
