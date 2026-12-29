import React from 'react';
import { Card } from './Card';
import { CardBody } from './CardBody';
import { Skeleton } from './Skeleton';

export const SkeletonCard: React.FC<{ lines?: number }> = ({ lines = 3 }) => (
  <Card aria-busy="true" aria-label="Carregando conteúdo">
    <CardBody className="ds-skeleton-card__body">
      <Skeleton width="42%" height={18} />
      {Array.from({ length: lines }).map((_, idx) => (
        <Skeleton key={idx} width={idx === lines - 1 ? '68%' : '100%'} height={14} />
      ))}
    </CardBody>
  </Card>
);
