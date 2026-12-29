import React from 'react';
import { Search, X } from 'lucide-react';

export interface SearchFieldProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  onClear?: () => void;
  containerClassName?: string;
}

/**
 * Campo de busca com ícone e botão de limpar acessível.
 */
export const SearchField = React.forwardRef<HTMLInputElement, SearchFieldProps>(
  ({ onClear, containerClassName = '', className = '', value, ...rest }, ref) => (
    <div className={`ds-search ${containerClassName}`.trim()}>
      <Search size={15} aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        value={value}
        className={`ds-search__input ${className}`.trim()}
        {...rest}
      />
      {onClear && value ? (
        <button
          type="button"
          onClick={onClear}
          className="ds-btn ds-btn--ghost ds-btn--icon ds-btn--sm"
          aria-label="Limpar busca"
        >
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  )
);
SearchField.displayName = 'SearchField';
