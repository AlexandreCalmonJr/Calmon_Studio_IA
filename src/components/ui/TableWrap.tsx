import React from 'react';

export interface TableWrapProps extends React.HTMLAttributes<HTMLDivElement> {
  label?: string;
}

export const TableWrap: React.FC<TableWrapProps> = ({
  label,
  className = '',
  children,
  ...rest
}) => (
  <div
    className={`ds-table-wrap ${className}`.trim()}
    role="region"
    aria-label={label}
    tabIndex={label ? 0 : undefined}
    {...rest}
  >
    {children}
  </div>
);
