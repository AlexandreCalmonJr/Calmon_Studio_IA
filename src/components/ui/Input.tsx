import React, { useId } from 'react';
import { FieldShell, getFieldIds, type BaseFieldProps } from './Field';

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement>,
    BaseFieldProps {}

/**
 * Campo de texto padronizado com label, dica e mensagem de erro acessível.
 */
export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, hint, error, id, containerClassName = '', className = '', ...rest }, ref) => {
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
        <input
          ref={ref}
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`ds-control ${error ? 'ds-control--error' : ''} ${className}`.trim()}
          {...rest}
        />
      </FieldShell>
    );
  }
);
Input.displayName = 'Input';
