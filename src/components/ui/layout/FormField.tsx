import React from 'react';
import styles from './FormField.module.css';

export interface FormFieldAria {
  hintId?: string;
  errorId?: string;
  describedBy?: string;
}

/**
 * IDs de acessibilidade do campo, para ligar o controle a dica/erro:
 * `aria-describedby={getFormFieldAria(id, { hint: true }).describedBy}`.
 */
export const getFormFieldAria = (
  id: string,
  options: { hint?: boolean; error?: boolean } = {}
): FormFieldAria => {
  const hintId = options.hint ? `${id}-hint` : undefined;
  const errorId = options.error ? `${id}-error` : undefined;
  return { hintId, errorId, describedBy: [errorId, hintId].filter(Boolean).join(' ') || undefined };
};

export interface FormFieldProps {
  id: string;
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}

/**
 * Campo do kit CSS Modules: label + controle + dica/erro. O controle recebe
 * `id={id}` e o `aria-describedby` calculado por `getFormFieldAria`.
 */
export const FormField: React.FC<FormFieldProps> = ({
  id,
  label,
  hint,
  error,
  required = false,
  className = '',
  children,
}) => {
  const { hintId, errorId } = getFormFieldAria(id, {
    hint: Boolean(hint),
    error: Boolean(error),
  });

  return (
    <div className={[styles.field, className].filter(Boolean).join(' ')}>
      <label htmlFor={id} className={styles.label}>
        {label}
        {required && (
          <span className={styles.required} aria-hidden="true">
            *
          </span>
        )}
        {required && <span className={styles.srOnly}> (obrigatório)</span>}
      </label>
      {children}
      {error && (
        <span id={errorId} role="alert" className={styles.error}>
          {error}
        </span>
      )}
      {hint && !error && (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      )}
    </div>
  );
};
