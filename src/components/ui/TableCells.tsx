import React from 'react';

export const TableHeaderCell: React.FC<React.ThHTMLAttributes<HTMLTableCellElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <th className={className} {...rest}>
    {children}
  </th>
);

export interface TableCellProps extends React.TdHTMLAttributes<HTMLTableCellElement> {
  truncate?: boolean;
  numeric?: boolean;
  align?: 'left' | 'center' | 'right';
}

export const TableCell: React.FC<TableCellProps> = ({
  truncate = false,
  numeric = false,
  align,
  className = '',
  children,
  ...rest
}) => {
  const classes = [
    truncate ? 'ds-table__cell--truncate' : '',
    numeric ? 'ds-table__cell--num' : '',
    align === 'right' ? 'ds-table__cell--right' : '',
    align === 'center' ? 'ds-table__cell--center' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <td className={classes} {...rest}>
      {truncate ? <div className="ds-table__truncate">{children}</div> : children}
    </td>
  );
};
