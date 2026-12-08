import React from 'react';

export interface CardHeaderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}

export const CardHeader: React.FC<CardHeaderProps> = ({
  title,
  subtitle,
  actions,
  className = '',
  ...rest
}) => (
  <div className={`ds-card__header ${className}`.trim()} {...rest}>
    <div className="ds-card__heading">
      <h3 className="ds-card__title">{title}</h3>
      {subtitle && <p className="ds-card__subtitle">{subtitle}</p>}
    </div>
    {actions && <div className="ds-card__actions">{actions}</div>}
  </div>
);
