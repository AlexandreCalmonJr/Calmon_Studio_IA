import React, { useId } from 'react';
import { FieldShell, getFieldIds, type BaseFieldProps } from './Field';

export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement>,
    BaseFieldProps {}

/**
 * Área de texto padronizada com label e validação acessível.
 */
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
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
        <textarea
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
Textarea.displayName = 'Textarea';
