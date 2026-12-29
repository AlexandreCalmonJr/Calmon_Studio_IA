import React from 'react';
import styles from './Grid.module.css';

export type GridMinItemWidth = 'card' | 'panel' | 'wide';
export type GridGap = 'sm' | 'md' | 'lg';

export interface GridProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Largura mínima de cada item (degraus em tokens, não valores soltos). */
  minItemWidth?: GridMinItemWidth;
  gap?: GridGap;
}

/**
 * Grade responsiva do kit: quebra sozinha conforme a largura disponível e usa
 * apenas tokens de espaçamento. Ideal para cards e listas de painéis.
 */
export const Grid: React.FC<GridProps> = ({
  minItemWidth = 'card',
  gap = 'md',
  className = '',
  children,
  ...rest
}) => (
  <div
    className={[styles.grid, className].filter(Boolean).join(' ')}
    data-min={minItemWidth}
    data-gap={gap}
    {...rest}
  >
    {children}
  </div>
);
