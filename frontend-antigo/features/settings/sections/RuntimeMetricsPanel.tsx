import React, { useCallback, useRef, useState } from 'react';
import { Activity, AlertTriangle, Clock, Database, ListOrdered, RefreshCw, ServerCog } from 'lucide-react';
import { Alert, Badge, Button } from '../../../components/ui';
import { DataTable, Grid, Section, type DataTableColumn } from '../../../components/ui/layout';
import { usePollingWhileVisible } from '../../../hooks/usePollingWhileVisible';
import styles from './RuntimeMetricsPanel.module.css';

interface RouteMetric {
  route: string;
  count: number;
  errors: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  lastStatus: number;
}

interface SidecarStatus {
  state: string;
  url: string;
  pid: number | null;
  restarts: number;
  lastError: string | null;
}

interface PythonWorkerMetrics {
  calls: number;
  failures: number;
  lastError: string | null;
  lastFailureAt: number | null;
}

interface PythonWorkerQueueStats {
  max_workers: number;
  max_records: number;
  tracked_jobs: number;
  queued: number;
  running: number;
  completed: number;
  failed: number;
  measured_at: number;
}

interface SystemMetrics {
  uptime_seconds: number;
  python_sidecar: SidecarStatus | null;
  python_worker_metrics: PythonWorkerMetrics;
  python_worker_queue: PythonWorkerQueueStats | null;
  route_metrics: RouteMetric[];
  sqlite_read_latency: {
    measuredAt: string;
    iterations: number;
    overallP95Ms: number;
    scenarios: Array<{ name: string; p95Ms: number }>;
  } | null;
}

const SQLITE_P95_BUDGET_MS = 20;

const SIDECAR_LABELS: Record<string, string> = {
  running: 'Operacional',
  external: 'Externo',
  starting: 'Iniciando',
  disabled: 'Desativado',
  degraded: 'Degradado',
  stopped: 'Parado',
  unavailable: 'Indisponível',
};

function formatUptime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}min`;
  if (minutes > 0) return `${minutes}min`;
  return `${seconds}s`;
}

function formatLatency(value: number): string {
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ms`;
}

const REFRESH_INTERVAL_MS = 15_000;

type MetricTone = 'accent' | 'success' | 'warning' | 'danger' | 'neutral';

export const RuntimeMetricsPanel: React.FC = () => {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const loadMetrics = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const res = await fetch('/api/v1/system/metrics', { credentials: 'include' });
      if (!res.ok) {
        throw new Error(`O servidor respondeu ${res.status}`);
      }
      const data = (await res.json()) as SystemMetrics;
      setMetrics(data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao carregar métricas.');
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  // Refresh imediato + poll de 15 s pausado com a página oculta.
  usePollingWhileVisible(() => void loadMetrics(), REFRESH_INTERVAL_MS, { immediate: true });

  const routes = metrics?.route_metrics ?? [];
  const totalRequests = routes.reduce((acc, r) => acc + r.count, 0);
  const totalErrors = routes.reduce((acc, r) => acc + r.errors, 0);
  const weightedLatency =
    totalRequests > 0
      ? routes.reduce((acc, r) => acc + r.avgLatencyMs * r.count, 0) / totalRequests
      : 0;
  const errorRate = totalRequests > 0 ? (totalErrors / totalRequests) * 100 : 0;
  const worker = metrics?.python_worker_metrics;
  const workerCalls = worker?.calls ?? 0;
  const workerFailures = worker?.failures ?? 0;
  const workerFailureRate = workerCalls > 0 ? (workerFailures / workerCalls) * 100 : 0;
  const sidecar = metrics?.python_sidecar;
  const sidecarLabel = sidecar ? SIDECAR_LABELS[sidecar.state] ?? sidecar.state : 'Desconhecido';
  const sidecarHealthy = sidecar?.state === 'running' || sidecar?.state === 'external';
  const sqliteP95 = metrics?.sqlite_read_latency?.overallP95Ms ?? null;
  const queue = metrics?.python_worker_queue;

  const cards: Array<{ label: string; value: string; hint: string; tone: MetricTone; icon: React.ReactNode }> = [
    {
      label: 'Uptime do Servidor',
      value: metrics ? formatUptime(metrics.uptime_seconds) : '—',
      hint: 'Tempo desde o último boot do Node',
      tone: 'accent',
      icon: <Clock size={17} aria-hidden />,
    },
    {
      label: 'Latência Média HTTP',
      value: totalRequests > 0 ? formatLatency(weightedLatency) : '—',
      hint: `${totalRequests.toLocaleString('pt-BR')} requisição(ões) medidas`,
      tone: weightedLatency > 500 ? 'warning' : 'success',
      icon: <Activity size={17} aria-hidden />,
    },
    {
      label: 'Erros HTTP (4xx/5xx)',
      value: `${totalErrors}`,
      hint: totalRequests > 0 ? `${errorRate.toFixed(1)}% das requisições` : 'Sem requisições medidas',
      tone: totalErrors > 0 ? 'danger' : 'success',
      icon: <AlertTriangle size={17} aria-hidden />,
    },
    {
      label: 'Leitura SQLite (p95)',
      value: sqliteP95 !== null ? formatLatency(sqliteP95) : '—',
      hint: `Orçamento: ${SQLITE_P95_BUDGET_MS} ms por leitura`,
      tone:
        sqliteP95 === null
          ? 'neutral'
          : sqliteP95 > SQLITE_P95_BUDGET_MS
            ? 'danger'
            : sqliteP95 > SQLITE_P95_BUDGET_MS / 2
              ? 'warning'
              : 'success',
      icon: <Database size={17} aria-hidden />,
    },
    {
      label: 'Python Sidecar',
      value: sidecarLabel,
      hint: worker
        ? `${workerCalls} chamada(s) · ${workerFailures} falha(s)`
        : 'Sem contadores do worker',
      tone: sidecarHealthy ? 'success' : sidecar ? 'warning' : 'neutral',
      icon: <ServerCog size={17} aria-hidden />,
    },
    {
      label: 'Fila do Worker',
      value: queue ? `${queue.queued}` : '—',
      hint: queue
        ? `${queue.running}/${queue.max_workers} em execução · ${queue.completed} concluído(s)`
        : 'Worker offline ou sem amostra',
      tone: queue
        ? queue.queued > queue.max_workers * 2
          ? 'danger'
          : queue.queued > 0
            ? 'warning'
            : 'success'
        : 'neutral',
      icon: <ListOrdered size={17} aria-hidden />,
    },
  ];

  const routeColumns: Array<DataTableColumn<RouteMetric>> = [
    {
      key: 'route',
      header: 'Rota',
      render: (route) => <span className={styles.mono}>{route.route}</span>,
    },
    {
      key: 'count',
      header: 'Requisições',
      align: 'end',
      render: (route) => <span className={styles.tabular}>{route.count.toLocaleString('pt-BR')}</span>,
    },
    {
      key: 'errors',
      header: 'Erros',
      align: 'end',
      render: (route) => (
        <span className={styles.tone} data-tone={route.errors > 0 ? 'danger' : 'neutral'}>
          {route.errors}
        </span>
      ),
    },
    {
      key: 'avg',
      header: 'Latência média',
      align: 'end',
      render: (route) => (
        <span className={styles.mono} data-tone={route.avgLatencyMs > 500 ? 'warning' : 'neutral'}>
          {formatLatency(route.avgLatencyMs)}
        </span>
      ),
    },
    {
      key: 'max',
      header: 'Pico',
      align: 'end',
      render: (route) => <span className={styles.mono}>{formatLatency(route.maxLatencyMs)}</span>,
    },
    {
      key: 'status',
      header: 'Último status',
      align: 'end',
      render: (route) => (
        <Badge tone={route.lastStatus >= 400 ? 'danger' : 'success'}>{route.lastStatus}</Badge>
      ),
    },
  ];

  return (
    <Section
      panel
      icon={<Activity size={14} aria-hidden />}
      title="Métricas de Runtime (Latência, Erros & Fila)"
      subtitle={`Agregados por rota desde o último boot. Atualiza automaticamente a cada ${REFRESH_INTERVAL_MS / 1000}s; nenhum dado sai desta instância.`}
      actions={
        <Button
          type="button"
          onClick={() => void loadMetrics()}
          disabled={loading}
          variant="secondary"
          size="sm"
          aria-label="Atualizar métricas de runtime"
        >
          <RefreshCw size={13} className={loading ? 'spin' : ''} aria-hidden />
          <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
        </Button>
      }
    >
      {error && (
        <Alert tone="warning" title="Falha ao ler métricas">
          Não foi possível ler as métricas: {error}
        </Alert>
      )}

      <Grid minItemWidth="panel" gap="sm">
        {cards.map((card) => (
          <div key={card.label} className={styles.metricCard} data-tone={card.tone}>
            <span className={styles.metricLabel}>
              <span className={styles.metricIcon}>{card.icon}</span>
              {card.label}
            </span>
            <span className={styles.metricValue}>{card.value}</span>
            <span className={styles.metricHint}>{card.hint}</span>
          </div>
        ))}
      </Grid>

      <div className={styles.tableHeader}>
        <span className={styles.tableTitle}>Rotas mais chamadas</span>
        <span className={styles.tableDesc}>
          Latência média por rota nas últimas requisições observadas.
        </span>
      </div>

      <DataTable
        label="Métricas de latência e erro por rota HTTP"
        columns={routeColumns}
        rows={routes}
        getRowKey={(route) => route.route}
        emptyMessage="Nenhuma requisição medida desde o boot deste servidor."
        dense
      />

      {worker && (workerFailures > 0 || worker.lastError) && (
        <Alert tone="warning" title="Worker Python">
          {workerFailures} falha(s) de {workerCalls} chamada(s) ({workerFailureRate.toFixed(1)}%)
          {worker.lastError ? ` · último erro: ${worker.lastError}` : ''}
        </Alert>
      )}

      {sidecar && !sidecarHealthy && (
        <Alert tone="warning" title={`Sidecar em estado “${sidecarLabel}”`}>
          {sidecar.restarts > 0 ? `${sidecar.restarts} reinício(s)` : 'Sem reinícios registrados'}
          {sidecar.lastError ? ` · ${sidecar.lastError}` : ''}
        </Alert>
      )}
    </Section>
  );
};
