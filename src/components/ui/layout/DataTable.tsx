import React from 'react';
import { EmptyState } from './EmptyState';
import styles from './DataTable.module.css';

export interface DataTableColumn<Row> {
  key: string;
  header: React.ReactNode;
  render: (row: Row, index: number) => React.ReactNode;
  align?: 'start' | 'center' | 'end';
  className?: string;
}

export interface DataTableProps<Row> {
  /** Nome acessível da tabela (caption visualmente oculta). */
  label: string;
  columns: Array<DataTableColumn<Row>>;
  rows: Row[];
  getRowKey?: (row: Row, index: number) => React.Key;
  emptyMessage?: React.ReactNode;
  dense?: boolean;
  className?: string;
}

/**
 * Tabela simples e tipada do kit CSS Modules. O contêiner rola na horizontal
 * quando necessário, evitando overflow da página.
 */
export function DataTable<Row>({
  label,
  columns,
  rows,
  getRowKey,
  emptyMessage,
  dense = false,
  className = '',
}: DataTableProps<Row>) {
  const resolveRowKey = getRowKey ?? ((_row: Row, index: number) => index);

  return (
    <div className={[styles.wrap, className].filter(Boolean).join(' ')}>
      <table className={styles.table} data-dense={dense || undefined}>
        <caption className={styles.caption}>{label}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                data-align={column.align ?? 'start'}
                className={column.className}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className={styles.emptyCell}>
                {emptyMessage ? (
                  <p className={styles.emptyMessage}>{emptyMessage}</p>
                ) : (
                  <EmptyState
                    compact
                    title="Nenhum registro"
                    description="Nada para exibir por aqui ainda."
                  />
                )}
              </td>
            </tr>
          ) : (
            rows.map((row, index) => (
              <tr key={resolveRowKey(row, index)}>
                {columns.map((column) => (
                  <td
                    key={column.key}
                    data-align={column.align ?? 'start'}
                    className={column.className}
                  >
                    {column.render(row, index)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
