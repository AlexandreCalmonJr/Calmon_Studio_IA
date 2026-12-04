import React from 'react';
import { ChevronRight } from 'lucide-react';

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  className?: string;
}

/**
 * Navegação estrutural (Breadcrumb) acessível.
 */
export const Breadcrumb: React.FC<BreadcrumbProps> = ({ items, className = '' }) => {
  if (items.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className={`ds-breadcrumb ${className}`.trim()}>
      <ol className="ds-breadcrumb__list">
        {items.map((item, idx) => {
          const isLast = idx === items.length - 1;
          return (
            <li key={`${item.label}-${idx}`} className="ds-breadcrumb__item">
              {item.onClick && !isLast ? (
                <button type="button" onClick={item.onClick} className="ds-breadcrumb__link">
                  {item.label}
                </button>
              ) : (
                <span aria-current={isLast ? 'page' : undefined} className="ds-breadcrumb__current">
                  {item.label}
                </span>
              )}
              {!isLast && <ChevronRight size={13} aria-hidden="true" className="ds-breadcrumb__sep" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};

