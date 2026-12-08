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
