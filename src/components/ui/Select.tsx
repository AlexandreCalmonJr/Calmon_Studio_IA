import React, { useId } from 'react';
import { FieldShell, getFieldIds, type BaseFieldProps } from './Field';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement>,
    BaseFieldProps {
  options?: SelectOption[];
}

/**
 * Select padronizado com suporte a `options` ou `children`.
 */
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  (
    {
      label,
      hint,
      error,
      id,
      options,
      children,
      containerClassName = '',
      className = '',
      ...rest
    },
    ref
  ) => {
    const autoId = useId();
    const fieldId = id || autoId;
    const { describedBy } = getFieldIds(fieldId, hint, error);

    return (
      <FieldShell
        id={fieldId}
        label={label}
        hint={hint}
        error={error}
        containerClassName={containerClassName}
      >
        <select
          ref={ref}
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`ds-control ${error ? 'ds-control--error' : ''} ${className}`.trim()}
          {...rest}
        >
          {options
            ? options.map((opt) => (
                <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                  {opt.label}
                </option>
              ))
            : children}
        </select>
      </FieldShell>
    );
  }
);
Select.displayName = 'Select';
