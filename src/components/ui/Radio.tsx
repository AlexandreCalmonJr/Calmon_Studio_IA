import React, { useId } from 'react';

export interface RadioProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: React.ReactNode;
  hint?: string;
}

export const Radio = React.forwardRef<HTMLInputElement, RadioProps>(
  ({ label, hint, id, className = '', ...rest }, ref) => {
    const autoId = useId();
    const fieldId = id || autoId;
    return (
      <label htmlFor={fieldId} className={`ds-check ${className}`.trim()}>
        <input ref={ref} id={fieldId} type="radio" className="ds-check__input" {...rest} />
        <span className="ds-check__text">
          <span className="ds-check__label">{label}</span>
          {hint && <span className="ds-field__hint">{hint}</span>}
        </span>
      </label>
    );
  }
);
Radio.displayName = 'Radio';
