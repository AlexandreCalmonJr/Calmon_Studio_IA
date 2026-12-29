import React from 'react';

export const CardBody: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <div className={`ds-card__body ${className}`.trim()} {...rest}>
    {children}
  </div>
);
