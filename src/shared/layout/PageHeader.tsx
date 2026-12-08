import React from 'react';

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  meta?: Array<string | React.ReactNode>;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  variant?: 'card' | 'flat';
  className?: string;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  meta,
  actions,
  icon,
  variant = 'card',
  className = '',
}) => {
  const filteredMeta = (meta || []).filter(Boolean);
  const variantClass = variant === 'flat' ? ' calmon-page-header--flat' : '';

  return (
    <header className={`calmon-page-header${variantClass}${className ? ` ${className}` : ''}`}>
      <div className="calmon-page-header__main">
        <div className="calmon-page-header__heading">
          {icon && (
            <span aria-hidden="true" className="calmon-page-header__icon">
              {icon}
            </span>
          )}
          <h1 className="calmon-page-header__title">{title}</h1>
        </div>
        {subtitle && <p className="calmon-page-header__subtitle">{subtitle}</p>}
        {filteredMeta.length > 0 && (
          <div className="calmon-page-header__meta">
            {filteredMeta.map((item, idx) => (
              <React.Fragment key={idx}>
                {idx > 0 && <span aria-hidden="true">·</span>}
                <span>{item}</span>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>
      {actions && <div className="calmon-page-header__actions">{actions}</div>}
    </header>
  );
};
