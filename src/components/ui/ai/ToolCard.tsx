import React from 'react';

export type ToolCardStatus = 'running' | 'complete' | 'incomplete' | 'error';

export interface ToolCardProps {
  toolName: string;
  argsText?: string;
  result?: unknown;
  status?: ToolCardStatus;
  className?: string;
}

const STATUS_LABEL: Record<ToolCardStatus, string> = {
  running: 'executando…',
  complete: 'concluída',
  incomplete: 'interrompida',
  error: 'erro',
};

function formatPayload(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Cartão de uma tool call: nome, argumentos e resultado, recolhível. */
export const ToolCard: React.FC<ToolCardProps> = ({
  toolName,
  argsText,
  result,
  status = 'complete',
  className,
}) => {
  const resultText = formatPayload(result);

  return (
    <details
      className={`rounded-md border border-line bg-app-secondary px-2 py-1 text-xs ${className ?? ''}`}
    >
      <summary className="cursor-pointer select-none font-mono text-ink">
        {toolName}
        <span className="ml-2 text-ink-subtle">· {STATUS_LABEL[status]}</span>
      </summary>
      {argsText ? (
        <div className="mt-2">
          <span className="font-mono text-ink-subtle">Argumentos</span>
          <pre className="m-0 mt-1 overflow-x-auto whitespace-pre-wrap text-ink-muted">
            {argsText}
          </pre>
        </div>
      ) : null}
      {resultText ? (
        <div className="mt-2">
          <span className="font-mono text-ink-subtle">Resultado</span>
          <pre className="m-0 mt-1 overflow-x-auto whitespace-pre-wrap text-ink-muted">
            {resultText}
          </pre>
        </div>
      ) : null}
    </details>
  );
};
