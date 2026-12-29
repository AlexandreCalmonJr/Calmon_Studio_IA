import React from 'react';

export const CardFooter: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <div className={`ds-card__footer ${className}`.trim()} {...rest}>
    {children}
  </div>
);
