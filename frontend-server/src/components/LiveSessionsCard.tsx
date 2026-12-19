import { useCallback, useEffect, useState } from 'react';
import { Radio, RefreshCw } from 'lucide-react';
import {
  closeLiveSession,
  fetchLiveSessions,
  interruptLiveSession,
  setLiveSessionMode,
  setLiveSessionMuted,
  type LiveSessionMode,
  type LiveSessionSummary,
} from '../lib/liveSessions';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Spinner,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableWrap,
  Td,
  Th,
} from './ui';

const MODE_LABEL: Record<LiveSessionMode, string> = {
  live: 'Mãos Livres',
  discreet: 'Discrição',
  focus: 'Foco',
};

function statusTone(status: LiveSessionSummary['status']): 'success' | 'warning' | 'neutral' {
  if (status === 'active') return 'success';
  if (status === 'closed') return 'neutral';
  return 'warning';
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/** Sessões do Modo Live no control plane com ações rápidas de operação. */
export function LiveSessionsCard() {
  const [sessions, setSessions] = useState<LiveSessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchLiveSessions();
      setSessions(data.sessions);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao listar sessões ao vivo.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na ação da sessão.');
    } finally {
      void load();
    }
  };

  const open = sessions.filter((session) => session.status !== 'closed');

  return (
    <Card
      title="Sessões ao vivo"
      description="Modo Live aberto no control plane; atualiza a cada 5 s."
      actions={
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void load()}
          aria-label="Atualizar sessões ao vivo"
          icon={<RefreshCw size={13} aria-hidden="true" />}
        />
      }
    >
      {error ? (
        <Alert tone="warning" title="Falha ao ler sessões">
          {error}
        </Alert>
      ) : null}

      {loading && sessions.length === 0 ? (
        <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
          <Spinner label="Carregando sessões" />
          Carregando sessões…
        </div>
      ) : open.length === 0 ? (
        <EmptyState
          icon={<Radio size={18} aria-hidden="true" />}
          title="Nenhuma sessão ao vivo"
          description="Abra o Modo Live para criar uma sessão de voz."
        />
      ) : (
        <TableWrap className="rounded-xl border border-[#EAE6DF]">
          <Table>
            <TableHead>
              <TableRow>
                <Th>Sessão</Th>
                <Th>Modo</Th>
                <Th>Transporte</Th>
                <Th>Estado</Th>
                <Th className="text-right">Ações</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {open.map((session) => (
                <TableRow key={session.id}>
                  <Td>
                    <div className="flex flex-col">
                      <span className="font-mono text-[11px] text-[#1E1D1B]">{session.id}</span>
                      <span className="text-[10.5px] text-[#8C877E]">
                        {session.userId} · desde {formatTime(session.createdAt)}
                      </span>
                    </div>
                  </Td>
                  <Td>
                    <select
                      value={session.mode}
                      onChange={(event) =>
                        void act(() =>
                          setLiveSessionMode(session.id, event.target.value as LiveSessionMode)
                        )
                      }
                      aria-label={`Modo da sessão ${session.id}`}
                      className="h-7 rounded-lg border border-[#E5E0D6] bg-white px-1.5 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                    >
                      {(Object.keys(MODE_LABEL) as LiveSessionMode[]).map((mode) => (
                        <option key={mode} value={mode}>
                          {MODE_LABEL[mode]}
                        </option>
                      ))}
                    </select>
                  </Td>
                  <Td>
                    <span className="text-[11.5px] text-[#4A4640]">{session.transport}</span>
                  </Td>
                  <Td>
                    <Badge tone={statusTone(session.status)}>{session.status}</Badge>
                  </Td>
                  <Td className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          void act(() =>
                            setLiveSessionMuted(session.id, session.status !== 'muted')
                          )
                        }
                      >
                        {session.status === 'muted' ? 'Retomar' : 'Silenciar'}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void act(() => interruptLiveSession(session.id))}
                      >
                        Interromper
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void act(() => closeLiveSession(session.id))}
                      >
                        Encerrar
                      </Button>
                    </div>
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableWrap>
      )}
    </Card>
  );
}
