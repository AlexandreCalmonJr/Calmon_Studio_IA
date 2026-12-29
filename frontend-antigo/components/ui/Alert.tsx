import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

export interface AlertProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: AlertTone;
  title?: React.ReactNode;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
}

const ALERT_ICONS: Record<AlertTone, React.ReactNode> = {
  info: <Info size={16} aria-hidden="true" />,
  success: <CheckCircle2 size={16} aria-hidden="true" />,
  warning: <AlertTriangle size={16} aria-hidden="true" />,
  danger: <AlertCircle size={16} aria-hidden="true" />,
};

/**
 * Mensagem contextual do Design System: info, sucesso, aviso ou erro.
 * O ícone é decorativo; o texto carrega o significado (WCAG).
 */
export const Alert: React.FC<AlertProps> = ({
  tone = 'info',
  title,
  icon,
  actions,
  className = '',
  children,
  ...rest
}) => {
  const role = tone === 'danger' ? 'alert' : 'status';

  return (
    <div role={role} className={`ds-alert ds-alert--${tone} ${className}`.trim()} {...rest}>
      <span className="ds-alert__icon">{icon ?? ALERT_ICONS[tone]}</span>
      <div className="ds-alert__body">
        {title && <span className="ds-alert__title">{title}</span>}
        {children && <span className="ds-alert__message">{children}</span>}
      </div>
      {actions && <div className="ds-alert__actions">{actions}</div>}
    </div>
  );
};
