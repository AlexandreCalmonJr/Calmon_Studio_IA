import React from 'react';

export interface BaseFieldProps {
  label?: string;
  hint?: string;
  error?: string;
  containerClassName?: string;
}

export interface FieldIds {
  hintId?: string;
  errorId?: string;
  describedBy?: string;
}

/**
 * Calcula os IDs de acessibilidade (dica/erro) de um campo a partir do seu id.
 */
export const getFieldIds = (id: string, hint?: string, error?: string): FieldIds => {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;
  return { hintId, errorId, describedBy };
};

export interface FieldShellProps extends BaseFieldProps {
  id: string;
  children: React.ReactNode;
}

/**
 * Moldura compartilhada de campos: label, controle, erro e dica.
 * O controle é passado como `children` para preservar a semântica nativa.
 */
export const FieldShell: React.FC<FieldShellProps> = ({
  id,
  label,
  hint,
  error,
  containerClassName = '',
  children,
}) => {
  const { hintId, errorId } = getFieldIds(id, hint, error);

  return (
    <div className={`ds-field ${containerClassName}`.trim()}>
      {label && (
        <label htmlFor={id} className="ds-field__label">
          {label}
        </label>
      )}
      {children}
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
};
