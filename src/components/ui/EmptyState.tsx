import React from 'react';

export interface EmptyStateProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  compact?: boolean;
}

/**
 * Estado vazio padrão para listas, tabelas e painéis sem dados.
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
    className={`ds-empty ${compact ? 'ds-empty--compact' : ''} ${className}`.trim()}
    {...rest}
  >
    {icon && <span className="ds-empty__icon">{icon}</span>}
    <span className="ds-empty__title">{title}</span>
    {description && <p className="ds-empty__description">{description}</p>}
    {children}
    {actions && <div className="ds-empty__actions">{actions}</div>}
  </div>
);
