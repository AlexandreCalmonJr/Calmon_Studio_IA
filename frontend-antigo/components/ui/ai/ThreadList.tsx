import React from 'react';

export interface ThreadListEntry {
  id: string;
  title: string;
  updatedAt?: string;
  messageCount?: number;
  pinned?: boolean;
}

export interface ThreadListProps {
  threads: readonly ThreadListEntry[];
  activeThreadId: string | null;
  loading?: boolean;
  error?: string | null;
  /** Bloqueia a troca de thread enquanto uma resposta está em andamento. */
  disabled?: boolean;
  onSelectThread: (threadId: string) => void;
  onNewThread: () => void;
  onRefresh?: () => void;
  className?: string;
}

/** Data curta determinística (UTC) para o histórico não divergir no SSR. */
export function formatThreadDate(value?: string): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return '';
  return new Date(parsed).toISOString().slice(0, 10);
}

const iconButtonClass =
  'rounded-sm px-2 py-0.5 text-xs text-ink-muted transition-colors hover:bg-app hover:text-ink focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Lista de conversas do backend para a thread AI-native. Apresentacional:
 * carregamento, erro e seleção vêm do hook `useCalmonThreads`.
 */
export const ThreadList: React.FC<ThreadListProps> = ({
  threads,
  activeThreadId,
  loading = false,
  error = null,
  disabled = false,
  onSelectThread,
  onNewThread,
  onRefresh,
  className,
}) => (
  <nav
    aria-label="Histórico de conversas"
    className={`flex min-h-0 flex-col gap-2 border-r border-line bg-app-secondary p-2 ${className ?? ''}`}
  >
    <div className="flex items-center justify-between gap-2 px-1">
      <h3 className="m-0 text-xs font-semibold uppercase tracking-wide text-ink-muted">
        Conversas
      </h3>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onNewThread}
          aria-label="Nova conversa"
          title="Nova conversa"
          className={iconButtonClass}
          disabled={disabled}
        >
          + Nova
        </button>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            aria-label="Atualizar conversas"
            title="Atualizar conversas"
            className={iconButtonClass}
            disabled={loading}
          >
            ↻
          </button>
        ) : null}
      </div>
    </div>

    {error ? (
      <div role="alert" className="rounded-md border border-danger px-2 py-1 text-xs text-danger-text">
        <p className="m-0">{error}</p>
        {onRefresh ? (
          <button type="button" onClick={onRefresh} className={`${iconButtonClass} mt-1`}>
            Tentar novamente
          </button>
        ) : null}
      </div>
    ) : null}

    {loading && threads.length === 0 ? (
      <p role="status" className="m-0 px-1 text-xs text-ink-muted">
        Carregando conversas…
      </p>
    ) : null}

    {!loading && !error && threads.length === 0 ? (
      <p className="m-0 px-1 text-xs text-ink-muted">Nenhuma conversa salva ainda.</p>
    ) : null}

    <ul
      aria-busy={loading}
      className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1 overflow-y-auto p-0"
    >
      {threads.map((thread) => {
        const active = thread.id === activeThreadId;
        const date = formatThreadDate(thread.updatedAt);
        const count = thread.messageCount ?? 0;
        return (
          <li key={thread.id}>
            <button
              type="button"
              onClick={() => onSelectThread(thread.id)}
              disabled={disabled && !active}
              aria-current={active ? 'page' : undefined}
              className={`flex w-full flex-col gap-0.5 rounded-md border px-2 py-1 text-left transition-colors focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? 'border-accent bg-accent-soft text-ink'
                  : 'border-transparent text-ink-muted hover:bg-app hover:text-ink'
              }`}
            >
              <span className="truncate text-sm">
                {thread.pinned ? (
                  <>
                    <span aria-hidden="true">★ </span>
                    <span className="sr-only">Fixada: </span>
                  </>
                ) : null}
                {thread.title}
              </span>
              <span className="flex items-center justify-between gap-2 text-xs text-ink-subtle">
                <span>{count > 0 ? `${count} mensagens` : 'Sem mensagens'}</span>
                {date ? <time dateTime={thread.updatedAt}>{date}</time> : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  </nav>
);
