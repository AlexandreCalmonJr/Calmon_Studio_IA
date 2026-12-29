import React, { useId } from 'react';

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: React.ReactNode;
  hint?: string;
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ label, hint, id, className = '', ...rest }, ref) => {
    const autoId = useId();
    const fieldId = id || autoId;
    return (
      <label htmlFor={fieldId} className={`ds-check ${className}`.trim()}>
        <input ref={ref} id={fieldId} type="checkbox" className="ds-check__input" {...rest} />
        <span className="ds-check__text">
          <span className="ds-check__label">{label}</span>
          {hint && <span className="ds-field__hint">{hint}</span>}
        </span>
      </label>
    );
  }
);
Checkbox.displayName = 'Checkbox';
