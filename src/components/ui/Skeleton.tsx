import React from 'react';

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  className?: string;
}

/**
 * Placeholder animado leve para estados de carregamento.
 * Dimensões são repassadas como custom properties para o CSS.
 */
export const Skeleton: React.FC<SkeletonProps> = ({
  width = '100%',
  height = 16,
  className = '',
}) => (
  <span
    aria-hidden="true"
    className={`ds-skeleton ${className}`.trim()}
    style={
      {
        '--skeleton-width': typeof width === 'number' ? `${width}px` : width,
        '--skeleton-height': typeof height === 'number' ? `${height}px` : height,
      } as React.CSSProperties
    }
  />
);
