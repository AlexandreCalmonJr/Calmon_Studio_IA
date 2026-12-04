import React from 'react';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
  subtle?: boolean;
}

/**
 * Superfície padrão de cartão do Design System Calmon Core.
 */
export const Card: React.FC<CardProps> = ({
  interactive = false,
  subtle = false,
  className = '',
  children,
  ...rest
}) => {
  const classes = [
    'ds-card',
    interactive ? 'ds-card--interactive' : '',
    subtle ? 'ds-card--subtle' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} {...rest}>
      {children}
    </div>
  );
};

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
    <div style={{ minWidth: 0 }}>
      <h3 className="ds-card__title">{title}</h3>
      {subtitle && <p className="ds-card__subtitle">{subtitle}</p>}
    </div>
    {actions && <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{actions}</div>}
  </div>
);

export const CardBody: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <div className={`ds-card__body ${className}`.trim()} {...rest}>
    {children}
  </div>
);

export const CardFooter: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <div className={`ds-card__footer ${className}`.trim()} {...rest}>
    {children}
  </div>
);

export const Panel: React.FC<CardProps> = ({ subtle = true, ...rest }) => (
  <Card subtle={subtle} {...rest} />
);

