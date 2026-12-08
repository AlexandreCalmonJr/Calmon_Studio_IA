import React from 'react';

export interface SectionProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  headingLevel?: 2 | 3 | 4;
  bodyClassName?: string;
}

/**
 * Bloco de conteúdo com cabeçalho opcional. Substitui combinações ad-hoc de
 * `div` + `h2` + toolbar espalhadas pelas telas.
 */
export const Section: React.FC<SectionProps> = ({
  title,
  subtitle,
  actions,
  icon,
  headingLevel = 2,
  className = '',
  bodyClassName = '',
  children,
  ...rest
}) => {
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  const hasHeader = Boolean(title || subtitle || actions);

  return (
    <section className={`ds-section ${className}`.trim()} {...rest}>
      {hasHeader && (
        <div className="ds-section__header">
          <div className="ds-section__heading">
            {title && (
              <Heading className="ds-section__title">
                {icon}
                {title}
              </Heading>
            )}
            {subtitle && <p className="ds-section__subtitle">{subtitle}</p>}
          </div>
          {actions && <div className="ds-section__actions">{actions}</div>}
        </div>
      )}
      {children && <div className={`ds-section__body ${bodyClassName}`.trim()}>{children}</div>}
    </section>
  );
};
