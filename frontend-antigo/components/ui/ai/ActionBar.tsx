import React from 'react';
import { ActionBarPrimitive } from '@assistant-ui/react';

export interface ActionBarProps {
  className?: string;
  /** Ações relevantes: regenerar só faz sentido em mensagens do assistente. */
  kind?: 'assistant' | 'user';
}

const buttonClass =
  'inline-flex items-center gap-1 rounded-sm px-2 py-1 text-xs text-ink-muted transition-colors hover:bg-app-secondary hover:text-ink focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Ações por mensagem do runtime (copiar, regenerar, editar). Os botões
 * desabilitam sozinhos quando o runtime não suporta a ação naquele estado.
 */
export const ActionBar: React.FC<ActionBarProps> = ({ className, kind = 'assistant' }) => (
  <ActionBarPrimitive.Root
    role="toolbar"
    aria-label="Ações da mensagem"
    className={`mt-1 flex flex-wrap items-center gap-1 ${className ?? ''}`}
  >
    <ActionBarPrimitive.Copy className={buttonClass} aria-label="Copiar mensagem" title="Copiar">
      Copiar
    </ActionBarPrimitive.Copy>
    {kind === 'assistant' ? (
      <ActionBarPrimitive.Reload
        className={buttonClass}
        aria-label="Regenerar resposta"
        title="Regenerar"
      >
        Regenerar
      </ActionBarPrimitive.Reload>
    ) : null}
    <ActionBarPrimitive.Edit className={buttonClass} aria-label="Editar mensagem" title="Editar">
      Editar
    </ActionBarPrimitive.Edit>
  </ActionBarPrimitive.Root>
);
