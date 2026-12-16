import React, { useEffect, useState } from 'react';

export interface ReasoningProps {
  text: string;
  isRunning?: boolean;
  className?: string;
}

/**
 * Raciocínio recolhível do assistente. Abre sozinho enquanto está sendo
 * gerado e permanece aberto (ou fechado) conforme a escolha do usuário depois.
 */
export const Reasoning: React.FC<ReasoningProps> = ({ text, isRunning = false, className }) => {
  const [open, setOpen] = useState(isRunning);

  useEffect(() => {
    if (isRunning) setOpen(true);
  }, [isRunning]);

  if (!text.trim()) return null;

  return (
    <details
      className={`group rounded-md border border-dashed border-line bg-app-secondary px-2 py-1 text-xs text-ink-muted ${className ?? ''}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer select-none font-mono text-xs uppercase tracking-wide text-ink-subtle">
        Raciocínio
        {isRunning ? (
          <span className="ml-2 normal-case text-accent" role="status">
            em andamento…
          </span>
        ) : (
          <span className="ml-2 normal-case text-ink-subtle">· {text.length} caracteres</span>
        )}
      </summary>
      <div className="mt-2 whitespace-pre-wrap leading-relaxed">{text}</div>
    </details>
  );
};
