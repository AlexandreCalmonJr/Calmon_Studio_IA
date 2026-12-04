import React from 'react';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  icon?: React.ReactNode;
}

/**
 * Selo de categoria ou estado com suporte a ícone + texto.
 */
export const Badge: React.FC<BadgeProps> = ({
  tone = 'neutral',
  icon,
  className = '',
  children,
  ...rest
}) => (
  <span className={`ds-badge ds-badge--${tone} ${className}`.trim()} {...rest}>
    {icon}
    {children}
  </span>
);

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

