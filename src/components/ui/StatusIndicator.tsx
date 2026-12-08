import React from 'react';
import { Badge, type BadgeTone } from './Badge';

export interface StatusIndicatorProps {
  tone?: BadgeTone;
  label: string;
  className?: string;
}

/**
 * Indicador de status acessível: combina ponto visual com rótulo textual obrigatório.
 */
export const StatusIndicator: React.FC<StatusIndicatorProps> = ({
  tone = 'neutral',
  label,
  className = '',
}) => (
  <Badge
    tone={tone}
    className={className}
    icon={<span className="ds-status-dot" aria-hidden="true" />}
  >
    {label}
  </Badge>
);
