import React, { useId } from 'react';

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
