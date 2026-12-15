import React from 'react';
import styles from './Toolbar.module.css';

export interface ToolbarProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Nome acessível do toolbar (obrigatório). */
  label: string;
  align?: 'start' | 'end' | 'between';
}

/**
 * Linha de controles com `role="toolbar"` e nome acessível. Quebra em várias
 * linhas em telas estreitas, sem overflow horizontal.
 */
export const Toolbar: React.FC<ToolbarProps> = ({
  label,
  align = 'start',
  className = '',
  children,
  ...rest
}) => (
  <div
    role="toolbar"
    aria-label={label}
    data-align={align}
    className={[styles.toolbar, className].filter(Boolean).join(' ')}
    {...rest}
  >
    {children}
  </div>
);
