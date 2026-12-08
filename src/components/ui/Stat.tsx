import React from 'react';

export interface StatProps extends React.HTMLAttributes<HTMLDivElement> {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
}

/**
 * Cartão compacto de métrica (label + valor + dica opcional).
 */
export const Stat: React.FC<StatProps> = ({
  label,
  value,
  hint,
  icon,
  className = '',
  ...rest
}) => (
  <div className={`ds-stat ${className}`.trim()} {...rest}>
    <span className="ds-stat__label">
      {icon}
      {label}
    </span>
    <span className="ds-stat__value">{value}</span>
    {hint && <span className="ds-stat__hint">{hint}</span>}
  </div>
);
