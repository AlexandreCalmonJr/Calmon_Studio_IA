import { useCallback, useEffect, useState } from 'react';
import { History, RefreshCw } from 'lucide-react';
import {
  fetchAgentRunStats,
  fetchAgentRuns,
  type AgentRunRecord,
  type AgentRunStatsResponse,
} from '../lib/executions';
import { RunDetailModal } from './RunDetailModal';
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

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral' | 'accent'> = {
  completed: 'success',
  running: 'accent',
  queued: 'neutral',
  paused: 'warning',
  interrupted: 'warning',
  failed: 'danger',
};

const STATUS_LABEL: Record<string, string> = {
  completed: 'concluída',
  running: 'em execução',
  queued: 'na fila',
  paused: 'pausada',
  interrupted: 'interrompida',
  failed: 'falhou',
};

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed)
    ? new Date(parsed).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
    : value;
}

function truncate(value: string, max = 70): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-[#EAE6DF] bg-white px-3 py-2">
      <p className="m-0 text-[10.5px] uppercase tracking-wide text-[#8C877E]">{label}</p>
      <p className="m-0 text-[15px] font-semibold text-[#1E1D1B]">{value}</p>
      {hint ? <p className="m-0 text-[10.5px] text-[#9A948A]">{hint}</p> : null}
    </div>
  );
}

/**
 * Histórico de Execuções: execuções duráveis do agente (/chat/runs) com métricas
 * do runtime e detalhe por execução (passos e artefatos).
 */
export function ExecutionsPage() {
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [recoverable, setRecoverable] = useState(0);
  const [stats, setStats] = useState<AgentRunStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<Partial<Record<'runs' | 'stats', string>>>({});
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrors({});
    const [listRes, statsRes] = await Promise.allSettled([
      fetchAgentRuns(50),
      fetchAgentRunStats(),
    ]);
    const next: Partial<Record<'runs' | 'stats', string>> = {};
    const reason = (error: unknown, fallback: string) =>
      error instanceof Error ? error.message : fallback;
    if (listRes.status === 'fulfilled') {
      setRuns(listRes.value.runs);
      setRecoverable(listRes.value.recoverable_count);
    } else {
      next.runs = reason(listRes.reason, 'Falha ao carregar as execuções.');
    }
    if (statsRes.status === 'fulfilled') setStats(statsRes.value);
    else next.stats = reason(statsRes.reason, 'Falha ao carregar as métricas.');
    setErrors(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const statValue = (value: number | undefined, format?: (input: number) => string) => {
    if (stats && typeof value === 'number') return format ? format(value) : String(value);
    return loading ? '…' : 'indisponível';
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll">
      <div className="px-4 md:px-7 pt-5 pb-4 border-b border-[#EAE6DF]">
        <div className="max-w-[1260px] mx-auto flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Execuções
            </h1>
            <div className="text-[12px] text-[#7A756C] mt-1 flex items-center gap-1.5 flex-wrap">
              <span>Trabalho</span>
              <span>/</span>
              <span className="font-medium text-[#1E1D1B]">Execuções</span>
              <span className="mx-1 text-[#CFC9BD]">|</span>
              <Badge tone={recoverable > 0 ? 'warning' : 'success'}>
                {recoverable} retomável(is)
              </Badge>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            aria-label="Atualizar execuções"
            icon={
              loading ? (
                <Spinner label="Atualizando" className="h-3 w-3" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )
            }
          >
            Atualizar
          </Button>
        </div>
      </div>

      <div className="px-4 md:px-7 py-5 max-w-[1260px] mx-auto flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Execuções" value={statValue(stats?.total_runs)} hint="Total durável" />
          <Stat label="Concluídas" value={statValue(stats?.completed_runs)} hint="Fim com sucesso" />
          <Stat label="Falhas" value={statValue(stats?.failed_runs)} hint="Erros registrados" />
          <Stat label="Retomáveis" value={statValue(stats?.recoverable_runs)} hint="Checkpoint disponível" />
          <Stat label="Passos Sandbox" value={statValue(stats?.sandbox_steps)} hint="Execuções confinadas" />
          <Stat label="Passos MCP" value={statValue(stats?.mcp_steps)} hint="Ferramentas MCP" />
          <Stat label="Artefatos" value={statValue(stats?.artifacts_count)} hint="Arquivos produzidos" />
          <Stat
            label="Passo médio"
            value={statValue(stats?.avg_step_ms, (ms) => `${Math.round(ms)} ms`)}
            hint="Latência média"
          />
        </div>

        {errors.runs ? (
          <Alert tone="danger" title="Falha ao carregar execuções">
            {errors.runs}
          </Alert>
        ) : null}

        {errors.stats ? (
          <Alert tone="danger" title="Falha ao carregar métricas">
            {errors.stats}
          </Alert>
        ) : null}

        <Card
          title="Execuções recentes"
          description="Fonte: /api/v1/chat/runs. Abra uma linha para ver passos e artefatos."
          actions={<History size={15} aria-hidden="true" className="text-[#8C877E]" />}
          padding="sm"
        >
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-[12px] text-[#8C877E]" role="status">
              <Spinner label="Carregando execuções" />
              Carregando execuções…
            </div>
          ) : runs.length === 0 ? (
            <EmptyState
              icon={<History size={24} aria-hidden="true" />}
              title={errors.runs ? 'Execuções indisponíveis' : 'Nenhuma execução registrada'}
              description={
                errors.runs
                  ? 'Não foi possível carregar a lista agora. Use Atualizar para tentar novamente.'
                  : 'As execuções duráveis dos agentes aparecem aqui assim que rodarem.'
              }
            />
          ) : (
            <TableWrap>
              <Table>
                <caption className="sr-only">Execuções duráveis do agente</caption>
                <TableHead>
                  <TableRow>
                    <Th>Estado</Th>
                    <Th>Agente</Th>
                    <Th>Modelo</Th>
                    <Th>Pedido</Th>
                    <Th className="text-right">Passos</Th>
                    <Th className="text-right">Início</Th>
                    <Th>
                      <span className="sr-only">Ações</span>
                    </Th>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow key={run.id}>
                      <Td>
                        <Badge tone={STATUS_TONE[run.status] ?? 'neutral'}>
                          {STATUS_LABEL[run.status] ?? run.status}
                        </Badge>
                      </Td>
                      <Td>{run.agent_name || run.agent_role}</Td>
                      <Td>{run.model_used || 'auto'}</Td>
                      <Td className="max-w-[320px] truncate" title={run.prompt}>
                        {truncate(run.prompt)}
                      </Td>
                      <Td className="text-right">{run.total_steps}</Td>
                      <Td className="text-right whitespace-nowrap">{formatDate(run.started_at)}</Td>
                      <Td className="text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setSelectedRunId(run.id)}
                          aria-label={`Ver detalhes da execução ${run.id.slice(0, 8)}`}
                        >
                          Detalhes
                        </Button>
                      </Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableWrap>
          )}
        </Card>
      </div>

      {selectedRunId ? (
        <RunDetailModal runId={selectedRunId} onClose={() => setSelectedRunId(null)} />
      ) : null}
    </main>
  );
}
