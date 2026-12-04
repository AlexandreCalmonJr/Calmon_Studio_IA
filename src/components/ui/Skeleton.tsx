import React from 'react';
import { Card, CardBody } from './Card';

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  className?: string;
}

/**
 * Placeholder animado leve para estados de carregamento.
 */
export const Skeleton: React.FC<SkeletonProps> = ({
  width = '100%',
  height = 16,
  className = '',
}) => (
  <span
    aria-hidden="true"
    className={`ds-skeleton ${className}`.trim()}
    style={{ width, height }}
  />
);

export const SkeletonCard: React.FC<{ lines?: number }> = ({ lines = 3 }) => (
  <Card aria-busy="true" aria-label="Carregando conteúdo">
    <CardBody style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Skeleton width="42%" height={18} />
      {Array.from({ length: lines }).map((_, idx) => (
        <Skeleton key={idx} width={idx === lines - 1 ? '68%' : '100%'} height={14} />
      ))}
    </CardBody>
  </Card>
);

