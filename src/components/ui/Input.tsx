import React, { useId } from 'react';

interface BaseFieldProps {
  label?: string;
  hint?: string;
  error?: string;
  containerClassName?: string;
}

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
    const hintId = hint ? `${fieldId}-hint` : undefined;
    const errorId = error ? `${fieldId}-error` : undefined;
    const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

    return (
      <div className={`ds-field ${containerClassName}`.trim()}>
        {label && (
          <label htmlFor={fieldId} className="ds-field__label">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`ds-control ${error ? 'ds-control--error' : ''} ${className}`.trim()}
          {...rest}
        />
        {error && (
          <span id={errorId} role="alert" className="ds-field__error">
            {error}
          </span>
        )}
        {hint && !error && (
          <span id={hintId} className="ds-field__hint">
            {hint}
          </span>
        )}
      </div>
    );
  }
);
Input.displayName = 'Input';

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
    const hintId = hint ? `${fieldId}-hint` : undefined;
    const errorId = error ? `${fieldId}-error` : undefined;
    const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

    return (
      <div className={`ds-field ${containerClassName}`.trim()}>
        {label && (
          <label htmlFor={fieldId} className="ds-field__label">
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`ds-control ${error ? 'ds-control--error' : ''} ${className}`.trim()}
          {...rest}
        />
        {error && (
          <span id={errorId} role="alert" className="ds-field__error">
            {error}
          </span>
        )}
        {hint && !error && (
          <span id={hintId} className="ds-field__hint">
            {hint}
          </span>
        )}
      </div>
    );
  }
);
Textarea.displayName = 'Textarea';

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
    const hintId = hint ? `${fieldId}-hint` : undefined;
    const errorId = error ? `${fieldId}-error` : undefined;
    const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

    return (
      <div className={`ds-field ${containerClassName}`.trim()}>
        {label && (
          <label htmlFor={fieldId} className="ds-field__label">
            {label}
          </label>
        )}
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
        {error && (
          <span id={errorId} role="alert" className="ds-field__error">
            {error}
          </span>
        )}
        {hint && !error && (
          <span id={hintId} className="ds-field__hint">
            {hint}
          </span>
        )}
      </div>
    );
  }
);
Select.displayName = 'Select';

