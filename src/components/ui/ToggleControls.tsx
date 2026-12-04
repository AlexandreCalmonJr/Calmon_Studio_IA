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

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
}

/**
 * Interruptor acessível (`role="switch"`).
 */
export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  id,
  'aria-label': ariaLabel,
}) => {
  const autoId = useId();
  const switchId = id || autoId;

  return (
    <div className="ds-switch-row">
      <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={!label ? ariaLabel : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`ds-switch ${checked ? 'ds-switch--on' : ''}`.trim()}
      >
        <span className="ds-switch__thumb" aria-hidden="true" />
      </button>
      {label && (
        <label htmlFor={switchId} className="ds-check__label">
          {label}
        </label>
      )}
    </div>
  );
};

