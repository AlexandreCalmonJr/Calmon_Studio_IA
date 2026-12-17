import React, { useCallback, useEffect, useState } from 'react';
import { Activity, History, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Stat, StatGrid } from '../../components/ui';
import {
  DataTable,
  Page,
  PageHeader,
  Section,
  type DataTableColumn,
} from '../../components/ui/layout';
import {
  fetchAgentRunDetail,
  fetchAgentRuns,
  fetchAgentRunStatsApi,
} from '../../api';
import type {
  AgentRunDetailResponse,
  AgentRunRecord,
  AgentRunStatsResponse,
} from '../../api';
import { ExecutionDetailDrawer } from './ExecutionDetailDrawer';
import styles from './ExecutionsView.module.css';

export interface ExecutionsViewProps {
  onNavigate?: (tab: string) => void;
}

const STATUS_TONE: Record<AgentRunRecord['status'], 'success' | 'warning' | 'danger' | 'neutral' | 'accent'> = {
  completed: 'success',
  running: 'accent',
  queued: 'neutral',
  paused: 'warning',
  interrupted: 'warning',
  failed: 'danger',
  // O backend pode devolver estados novos: o Badge cai em neutro.
};

const STATUS_LABEL: Record<string, string> = {
  completed: 'concluída',
  running: 'em execução',
  queued: 'na fila',
  paused: 'pausada',
  interrupted: 'interrompida',
  failed: 'falhou',
};

const formatDate = (value?: string | null): string => {
  if (!value) return '—';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 16).replace('T', ' ') : value;
};

const truncate = (value: string, max = 70): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

/**
 * Agregador de Execution History: execuções duráveis do agente
 * (`/chat/runs`) com métricas do runtime, passos, artefatos e retomada
 * disponível na própria página.
 */
export const ExecutionsView: React.FC<ExecutionsViewProps> = ({ onNavigate }) => {
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [recoverable, setRecoverable] = useState(0);
  const [stats, setStats] = useState<AgentRunStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AgentRunDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, summary] = await Promise.all([
        fetchAgentRuns(undefined, 50),
        fetchAgentRunStatsApi().catch(() => null),
      ]);
      setRuns(list.runs);
      setRecoverable(list.recoverable_count);
      setStats(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar as execuções.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = useCallback(async (runId: string) => {
    setSelectedRunId(runId);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      setDetail(await fetchAgentRunDetail(runId));
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Falha ao carregar a execução.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const columns: Array<DataTableColumn<AgentRunRecord>> = [
    {
      key: 'status',
      header: 'Estado',
      render: (run) => (
        <Badge tone={STATUS_TONE[run.status] ?? 'neutral'}>
          {STATUS_LABEL[run.status] ?? run.status}
        </Badge>
      ),
    },
    { key: 'agent', header: 'Agente', render: (run) => run.agent_name || run.agent_role },
    { key: 'model', header: 'Modelo', render: (run) => run.model_used || 'auto' },
    { key: 'prompt', header: 'Pedido', render: (run) => truncate(run.prompt) },
    {
      key: 'steps',
      header: 'Passos',
      align: 'end',
      render: (run) => `${run.total_steps}`,
    },
    { key: 'started', header: 'Início', align: 'end', render: (run) => formatDate(run.started_at) },
    {
      key: 'open',
      header: '',
      align: 'end',
      render: (run) => (
        <Button type="button" variant="ghost" size="xs" onClick={() => void openDetail(run.id)}>
          Detalhes
        </Button>
      ),
    },
  ];

  return (
    <Page width="wide" className={styles.page}>
      <PageHeader
        icon={<History size={18} aria-hidden />}
        title="Histórico de Execuções"
        subtitle="Execuções duráveis do agente: métricas do runtime, passos, artefatos e execuções retomáveis."
        meta={[
          <Badge key="recoverable" tone={recoverable > 0 ? 'warning' : 'success'}>
            {recoverable} retomável(is)
          </Badge>,
        ]}
        actions={
          <Button type="button" variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden /> Atualizar
          </Button>
        }
      />

      {error ? (
        <Alert tone="danger" title="Falha ao carregar execuções">
          {error}
        </Alert>
      ) : null}

      <StatGrid>
        <Stat label="Execuções" value={stats ? String(stats.total_runs) : '—'} hint="Total durável" icon={<History size={14} aria-hidden />} />
        <Stat label="Concluídas" value={stats ? String(stats.completed_runs) : '—'} hint="Fim com sucesso" />
        <Stat label="Falhas" value={stats ? String(stats.failed_runs) : '—'} hint="Erros registrados" />
        <Stat label="Retomáveis" value={stats ? String(stats.recoverable_runs) : '—'} hint="Checkpoint disponível" />
        <Stat label="Passos Sandbox" value={stats ? String(stats.sandbox_steps) : '—'} hint="Execuções confinadas" />
        <Stat label="Passos MCP" value={stats ? String(stats.mcp_steps) : '—'} hint="Ferramentas MCP" />
        <Stat label="Artefatos" value={stats ? String(stats.artifacts_count) : '—'} hint="Arquivos produzidos" />
        <Stat label="Passo médio" value={stats ? `${Math.round(stats.avg_step_ms)} ms` : '—'} hint="Latência média" icon={<Activity size={14} aria-hidden />} />
      </StatGrid>

      <Section
        panel
        title="Execuções recentes"
        subtitle="Fonte: /api/v1/chat/runs. Abra uma linha para ver passos e artefatos."
      >
        <DataTable
          label="Execuções duráveis do agente"
          rows={runs}
          columns={columns}
          getRowKey={(run) => run.id}
          emptyMessage={loading ? 'Carregando execuções…' : 'Nenhuma execução registrada ainda.'}
        />
        {onNavigate ? (
          <div className={styles.links}>
            <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate('monitoring')}>
              Monitoramento
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate('server_logs')}>
              Logs do servidor
            </Button>
          </div>
        ) : null}
      </Section>

      <ExecutionDetailDrawer
        runId={selectedRunId}
        detail={detail}
        loading={detailLoading}
        error={detailError}
        onClose={() => setSelectedRunId(null)}
      />
    </Page>
  );
};
