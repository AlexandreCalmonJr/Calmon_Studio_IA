import React from 'react';

export const StatGrid: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <div className={`ds-stat-grid ${className}`.trim()} {...rest}>
    {children}
  </div>
);
