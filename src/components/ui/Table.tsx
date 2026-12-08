import React from 'react';

export const Table: React.FC<React.TableHTMLAttributes<HTMLTableElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <table className={`ds-table ${className}`.trim()} {...rest}>
    {children}
  </table>
);

export const TableHead: React.FC<React.HTMLAttributes<HTMLTableSectionElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <thead className={className} {...rest}>
    {children}
  </thead>
);

export const TableBody: React.FC<React.HTMLAttributes<HTMLTableSectionElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <tbody className={className} {...rest}>
    {children}
  </tbody>
);

export interface TableRowProps extends React.HTMLAttributes<HTMLTableRowElement> {
  interactive?: boolean;
  selected?: boolean;
}

export const TableRow: React.FC<TableRowProps> = ({
  interactive = false,
  selected = false,
  className = '',
  children,
  ...rest
}) => {
  const classes = [
    interactive ? 'ds-table__row--interactive' : '',
    selected ? 'ds-table__row--active' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <tr className={classes} {...rest}>
      {children}
    </tr>
  );
};
