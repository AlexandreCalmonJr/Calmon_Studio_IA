import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, Clock, Database, ListOrdered, RefreshCw, ServerCog } from 'lucide-react';
import { Button } from '../../../components/ui';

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

  useEffect(() => {
    void loadMetrics();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadMetrics();
    }, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [loadMetrics]);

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

  const cards = [
    {
      label: 'Uptime do Servidor',
      value: metrics ? formatUptime(metrics.uptime_seconds) : '—',
      hint: 'Tempo desde o último boot do Node',
      color: 'var(--accent-light)',
      icon: <Clock size={17} />,
    },
    {
      label: 'Latência Média HTTP',
      value: totalRequests > 0 ? formatLatency(weightedLatency) : '—',
      hint: `${totalRequests.toLocaleString('pt-BR')} requisição(ões) medidas`,
      color: weightedLatency > 500 ? '#fbbf24' : '#4ade80',
      icon: <Activity size={17} />,
    },
    {
      label: 'Erros HTTP (4xx/5xx)',
      value: `${totalErrors}`,
      hint: totalRequests > 0 ? `${errorRate.toFixed(1)}% das requisições` : 'Sem requisições medidas',
      color: totalErrors > 0 ? '#f87171' : '#4ade80',
      icon: <AlertTriangle size={17} />,
    },
    {
      label: 'Leitura SQLite (p95)',
      value: sqliteP95 !== null ? formatLatency(sqliteP95) : '—',
      hint: `Orçamento: ${SQLITE_P95_BUDGET_MS} ms por leitura`,
      color:
        sqliteP95 === null
          ? 'var(--text-muted)'
          : sqliteP95 > SQLITE_P95_BUDGET_MS
            ? '#f87171'
            : sqliteP95 > SQLITE_P95_BUDGET_MS / 2
              ? '#fbbf24'
              : '#4ade80',
      icon: <Database size={17} />,
    },
    {
      label: 'Python Sidecar',
      value: sidecarLabel,
      hint: worker
        ? `${workerCalls} chamada(s) · ${workerFailures} falha(s)`
        : 'Sem contadores do worker',
      color: sidecarHealthy ? '#4ade80' : sidecar ? '#fbbf24' : 'var(--text-muted)',
      icon: <ServerCog size={17} />,
    },
    {
      label: 'Fila do Worker',
      value: queue ? `${queue.queued}` : '—',
      hint: queue
        ? `${queue.running}/${queue.max_workers} em execução · ${queue.completed} concluído(s)`
        : 'Worker offline ou sem amostra',
      color: queue
        ? queue.queued > queue.max_workers * 2
          ? '#f87171'
          : queue.queued > 0
            ? '#fbbf24'
            : '#4ade80'
        : 'var(--text-muted)',
      icon: <ListOrdered size={17} />,
    },
  ];

  return (
    <section className="calmon-settings-section" aria-labelledby="runtime-metrics-title">
      <h3 className="calmon-settings-section__title" id="runtime-metrics-title">
        <Activity size={14} color="var(--accent-light)" />
        <span>Métricas de Runtime (Latência, Erros &amp; Fila)</span>
      </h3>

      <div className="calmon-settings-card">
        <div className="calmon-settings-card-header">
          <div>
            <div className="calmon-setting-row__title">Observabilidade do Control Plane</div>
            <div className="calmon-setting-row__desc">
              Agregados por rota desde o último boot. Atualiza automaticamente a cada{' '}
              {REFRESH_INTERVAL_MS / 1000}s; nenhum dado sai desta instância.
            </div>
          </div>
          <Button
            type="button"
            onClick={() => void loadMetrics()}
            disabled={loading}
            variant="secondary"
            size="sm"
            aria-label="Atualizar métricas de runtime"
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
            <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
          </Button>
        </div>

        {error && (
          <div className="calmon-callout calmon-callout--warning" role="alert">
            Não foi possível ler as métricas: {error}
          </div>
        )}

        <div className="calmon-kpi-strip">
          {cards.map((card) => (
            <div key={card.label} className="calmon-kpi-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)' }}>
                <span style={{ color: card.color, display: 'inline-flex' }}>{card.icon}</span>
                <span style={{ fontSize: '0.76rem', fontWeight: 600 }}>{card.label}</span>
              </div>
              <div className="calmon-kpi-card__value" style={{ color: card.color }}>
                {card.value}
              </div>
              <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>{card.hint}</div>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gap: '6px' }}>
          <div className="calmon-setting-row__title" style={{ fontSize: '0.86rem' }}>
            Rotas mais chamadas
          </div>
          <div className="calmon-setting-row__desc">
            Latência média por rota nas últimas requisições observadas.
          </div>
        </div>

        {routes.length === 0 ? (
          <div className="calmon-setting-row__desc" style={{ padding: '12px 0' }}>
            Nenhuma requisição medida desde o boot deste servidor.
          </div>
        ) : (
          <div className="calmon-table-wrap" style={{ overflowX: 'auto' }}>
            <table className="calmon-table calmon-tabular">
              <caption className="sr-only">Métricas de latência e erro por rota HTTP</caption>
              <thead>
                <tr>
                  <th scope="col">Rota</th>
                  <th scope="col">Requisições</th>
                  <th scope="col">Erros</th>
                  <th scope="col">Latência média</th>
                  <th scope="col">Pico</th>
                  <th scope="col">Último status</th>
                </tr>
              </thead>
              <tbody>
                {routes.map((route) => (
                  <tr key={route.route}>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                      {route.route}
                    </td>
                    <td>{route.count.toLocaleString('pt-BR')}</td>
                    <td style={{ color: route.errors > 0 ? '#f87171' : 'var(--text-secondary)' }}>
                      {route.errors}
                    </td>
                    <td
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '0.78rem',
                        color: route.avgLatencyMs > 500 ? '#fbbf24' : 'var(--text-primary)',
                      }}
                    >
                      {formatLatency(route.avgLatencyMs)}
                    </td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                      {formatLatency(route.maxLatencyMs)}
                    </td>
                    <td style={{ color: route.lastStatus >= 400 ? '#f87171' : '#4ade80' }}>
                      {route.lastStatus}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {worker && (workerFailures > 0 || worker.lastError) && (
          <div className="calmon-setting-row__desc" role="status">
            Worker Python: {workerFailures} falha(s) de {workerCalls} chamada(s) (
            {workerFailureRate.toFixed(1)}%)
            {worker.lastError ? ` · último erro: ${worker.lastError}` : ''}
          </div>
        )}

        {sidecar && !sidecarHealthy && (
          <div className="calmon-setting-row__desc" role="status">
            Sidecar em estado “{sidecarLabel}”
            {sidecar.restarts > 0 ? ` · ${sidecar.restarts} reinício(s)` : ''}
            {sidecar.lastError ? ` · ${sidecar.lastError}` : ''}
          </div>
        )}
      </div>
    </section>
  );
};
