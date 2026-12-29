import React from 'react';
import styles from './Page.module.css';

export type PageWidth = 'narrow' | 'catalog' | 'wide' | 'fluid';

export interface PageProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Largura máxima do conteúdo. `fluid` ocupa toda a área útil. */
  width?: PageWidth;
}

/**
 * Contêiner de página do kit CSS Modules: coluna com gap consistente e
 * largura máxima alinhada aos tokens de conteúdo.
 */
export const Page: React.FC<PageProps> = ({ width = 'wide', className = '', children, ...rest }) => (
  <div className={[styles.page, className].filter(Boolean).join(' ')} data-width={width} {...rest}>
    {children}
  </div>
);
