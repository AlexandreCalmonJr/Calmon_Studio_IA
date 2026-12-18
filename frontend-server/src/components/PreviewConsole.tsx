import { useMemo, useState } from 'react';
import { Button } from './ui';

export interface ConsoleMessage {
  id: number;
  level: string;
  text: string;
  at: string;
}

const LEVEL_COLOR: Record<string, string> = {
  error: 'text-[#B4473A]',
  warn: 'text-[#8A6A24]',
  info: 'text-[#2F6285]',
  log: 'text-[#4A4640]',
};

type LevelFilter = 'all' | 'warn' | 'error';

const FILTERS: Array<{ id: LevelFilter; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'warn', label: 'Avisos' },
  { id: 'error', label: 'Erros' },
];

/** Lista do console do preview com filtros por nível e contadores. */
export function PreviewConsole({
  messages,
  onClear,
}: {
  messages: ConsoleMessage[];
  onClear: () => void;
}) {
  const [filter, setFilter] = useState<LevelFilter>('all');

  const filtered = useMemo(
    () =>
      messages.filter((message) =>
        filter === 'all'
          ? true
          : filter === 'warn'
            ? message.level === 'warn' || message.level === 'error'
            : message.level === 'error'
      ),
    [messages, filter]
  );

  const counts = useMemo(
    () => ({
      warn: messages.filter((message) => message.level === 'warn').length,
      error: messages.filter((message) => message.level === 'error').length,
    }),
    [messages]
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {FILTERS.map((item) => (
            <Button
              key={item.id}
              variant="chip"
              size="sm"
              active={filter === item.id}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
              {item.id === 'warn' && counts.warn > 0 ? ` (${counts.warn})` : ''}
              {item.id === 'error' && counts.error > 0 ? ` (${counts.error})` : ''}
            </Button>
          ))}
        </div>
        <Button variant="ghost" size="sm" disabled={messages.length === 0} onClick={onClear}>
          Limpar
        </Button>
      </div>

      <div className="max-h-[340px] min-h-[120px] overflow-y-auto thin-scroll rounded-lg border border-[#EAE6DF] bg-[#FDFBF7] p-2 font-mono text-[11px]">
        {filtered.length === 0 ? (
          <span className="text-[#8C877E]">
            {messages.length === 0
              ? 'Sem mensagens do preview.'
              : 'Nenhuma mensagem neste filtro.'}
          </span>
        ) : (
          filtered.map((message) => (
            <div key={message.id} className="flex gap-2 border-b border-[#EFECE5] py-1 last:border-0">
              <span className="shrink-0 text-[#B4AEA2]">{message.at}</span>
              <span className={`${LEVEL_COLOR[message.level] ?? 'text-[#4A4640]'} min-w-0 break-words`}>
                [{message.level}] {message.text}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
