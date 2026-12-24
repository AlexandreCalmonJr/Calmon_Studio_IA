import { useCallback, useEffect, useState } from 'react';
import { Cpu, RefreshCw } from 'lucide-react';
import {
  fetchPythonWorkerStatus,
  fetchSessionLanes,
  type PythonWorkerStatus,
  type SessionLaneJob,
} from '../lib/system';
import {
  Alert,
  Badge,
  Button,
  Card,
  Spinner,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableWrap,
  Td,
  Th,
} from './ui';

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2">
      <p className="m-0 text-[10.5px] uppercase tracking-wide text-[#8C877E]">{label}</p>
      <p className="m-0 text-[15px] font-semibold text-[#1E1D1B]">{value}</p>
    </div>
  );
}

/**
 * Runtime Python do cérebro: status do worker, métricas do corpus indexado e
 * filas seriais por sessão (somente leitura).
 */
export function PythonRuntimeCard() {
  const [status, setStatus] = useState<PythonWorkerStatus | null>(null);
  const [jobs, setJobs] = useState<SessionLaneJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [statusRes, lanesRes] = await Promise.allSettled([
      fetchPythonWorkerStatus(),
      fetchSessionLanes(),
    ]);
    if (statusRes.status === 'fulfilled') {
      setStatus(statusRes.value);
      setError(null);
    } else {
      setError(
        statusRes.reason instanceof Error
          ? statusRes.reason.message
          : 'Falha ao consultar o worker Python.'
      );
    }
    if (lanesRes.status === 'fulfilled') setJobs(lanesRes.value.jobs ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const worker = status?.worker;
  const online = worker?.status === 'online';
  const analysis = status?.analysis;

  return (
    <Card
      title="Runtime Python"
      description="Worker do cérebro, corpus indexado e filas seriais por sessão."
      actions={
        <div className="flex items-center gap-2">
          <Badge tone={online ? 'success' : worker ? 'warning' : 'neutral'}>
            {worker ? (online ? 'online' : 'offline') : 'sem dados'}
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            aria-label="Atualizar runtime Python"
            icon={
              loading ? (
                <Spinner label="Atualizando" className="h-3 w-3" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )
            }
          />
        </div>
      }
    >
      {error ? (
        <Alert tone="danger" title="Runtime Python indisponível">
          {error}
        </Alert>
      ) : loading && !status ? (
        <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
          <Spinner label="Carregando runtime Python" />
          Inspecionando worker e filas…
        </div>
      ) : status ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#7A756C]">
            <span className="inline-flex items-center gap-1">
              <Cpu size={12} aria-hidden="true" />
              Python {worker?.python_version ?? 'indisponível'}
            </span>
            <span>· SQLite {worker?.sqlite_version ?? 'indisponível'}</span>
            <span>· FTS5 {worker?.fts5_available ? 'ativo' : 'indisponível'}</span>
            <span>· Vetores {worker?.vector_dimensions ?? '—'}d</span>
            <span>· PID {worker?.pid ?? '—'}</span>
            <span>· {worker?.elapsed_ms ?? '—'} ms</span>
            <span>· workspace {status.workspace_slug ?? '—'}</span>
          </div>

          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Kpi label="Chunks indexados" value={String(analysis?.chunks ?? 0)} />
            <Kpi label="Embeddings" value={String(analysis?.embeddings ?? 0)} />
            <Kpi label="Tokens estimados" value={String(analysis?.estimated_tokens ?? 0)} />
            <Kpi
              label="Tarefas na fila serial"
              value={String(status.lanes.total_executed ?? jobs.length)}
            />
          </div>

          <div>
            <p className="m-0 mb-1.5 text-[12px] font-semibold text-[#1E1D1B]">
              Filas seriais por sessão ({jobs.length})
            </p>
            {jobs.length === 0 ? (
              <p className="m-0 text-[11.5px] text-[#8C877E]">
                Nenhuma mutação registrada na fila ainda.
              </p>
            ) : (
              <TableWrap className="max-h-64 overflow-y-auto rounded-xl border border-[#EAE6DF]">
                <Table>
                  <TableHead>
                    <TableRow>
                      <Th>Tarefa</Th>
                      <Th>Sessão</Th>
                      <Th>Estado</Th>
                      <Th className="text-right">Duração</Th>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {jobs.slice(0, 10).map((job) => (
                      <TableRow key={job.id}>
                        <Td>
                          <div className="font-mono text-[11.5px] text-[#1E1D1B]">
                            {job.job_type}
                          </div>
                          <div className="max-w-[280px] truncate text-[10.5px] text-[#8C877E]">
                            {job.summary}
                          </div>
                        </Td>
                        <Td className="font-mono text-[11px]">{job.session_id}</Td>
                        <Td>
                          <Badge tone={job.status === 'failed' ? 'danger' : 'success'}>
                            {job.status}
                          </Badge>
                        </Td>
                        <Td className="text-right">{job.duration_ms} ms</Td>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            )}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
