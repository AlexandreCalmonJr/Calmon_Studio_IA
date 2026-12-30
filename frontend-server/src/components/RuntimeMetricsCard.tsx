import { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { fetchAssistantMetrics, fetchSystemMetrics, type AssistantProviderTelemetry, type SystemMetrics } from '../lib/system';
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

const SQLITE_P95_BUDGET_MS = 20;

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

const formatLatency = (value: number): string =>
  `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ms`;

const TONE_TEXT: Record<'success' | 'warning' | 'danger' | 'neutral' | 'accent', string> = {
  success: 'text-[#3A7D52]',
  warning: 'text-[#8A6A24]',
  danger: 'text-[#B4473A]',
  neutral: 'text-[#1E1D1B]',
  accent: 'text-[#B5663F]',
};

function Metric({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  hint: string;
  tone?: 'success' | 'warning' | 'danger' | 'neutral' | 'accent';
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2">
      <span className="text-[10.5px] uppercase tracking-wide text-[#8C877E]">{label}</span>
      <span className={`text-[14px] font-semibold ${TONE_TEXT[tone]}`}>{value}</span>
      <span className="text-[10.5px] text-[#9A948A]">{hint}</span>
    </div>
  );
}

/** Métricas disponíveis do runtime Rust: latência e erros HTTP por rota. */
export function RuntimeMetricsCard() {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [providerTelemetry, setProviderTelemetry] = useState<AssistantProviderTelemetry | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [runtimeResult, assistantResult] = await Promise.allSettled([
        fetchSystemMetrics(),
        fetchAssistantMetrics(),
      ]);
      if (runtimeResult.status === 'rejected') throw runtimeResult.reason;
      setMetrics(runtimeResult.value);
      setProviderTelemetry(
        assistantResult.status === 'fulfilled'
          ? assistantResult.value.providerTelemetry ?? null
          : null
      );
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar métricas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const routes = metrics?.route_metrics ?? [];
  const totalRequests = routes.reduce((acc, route) => acc + route.count, 0);
  const totalErrors = routes.reduce((acc, route) => acc + route.errors, 0);
  const weightedLatency =
    totalRequests > 0
      ? routes.reduce((acc, route) => acc + route.avgLatencyMs * route.count, 0) / totalRequests
      : 0;
  const sqliteP95 = metrics?.sqlite_read_latency?.overallP95Ms ?? null;
  const queue = metrics?.python_worker_queue;
  const worker = metrics?.python_worker_metrics;
  const sidecarState = metrics?.python_sidecar?.state;

  return (
    <Card
      title="Métricas de runtime"
      description="Medições locais do Axum desde o último boot; dados não coletados são indicados como indisponíveis."
      actions={
        <div className="flex items-center gap-2">
          <Activity size={15} aria-hidden="true" className="text-[#8C877E]" />
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            aria-label="Atualizar métricas de runtime"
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
        <Alert tone="warning" title="Falha ao ler métricas">
          {error}
        </Alert>
      ) : null}

      {loading && !metrics ? (
        <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
          <Spinner label="Carregando métricas" />
          Carregando métricas…
        </div>
      ) : metrics ? (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
            <Metric
              label="Uptime do servidor"
              value={formatUptime(metrics.uptime_seconds)}
              hint="Desde o último boot do Axum"
            />
            <Metric
              label="Latência média HTTP"
              value={totalRequests > 0 ? formatLatency(weightedLatency) : 'indisponível'}
              hint={`${totalRequests.toLocaleString('pt-BR')} requisição(ões) medidas`}
              tone={totalRequests === 0 ? 'neutral' : weightedLatency > 500 ? 'warning' : 'success'}
            />
            <Metric
              label="Erros HTTP (4xx/5xx)"
              value={String(totalErrors)}
              hint={totalRequests > 0 ? `${((totalErrors / totalRequests) * 100).toFixed(1)}% das requisições` : 'Sem requisições medidas'}
              tone={totalErrors > 0 ? 'danger' : 'success'}
            />
            <Metric
              label="Leitura SQLite (p95)"
              value={sqliteP95 !== null ? formatLatency(sqliteP95) : 'indisponível'}
              hint={`Orçamento: ${SQLITE_P95_BUDGET_MS} ms por leitura`}
              tone={
                sqliteP95 === null
                  ? 'neutral'
                  : sqliteP95 > SQLITE_P95_BUDGET_MS
                    ? 'danger'
                    : sqliteP95 > SQLITE_P95_BUDGET_MS / 2
                      ? 'warning'
                      : 'success'
              }
            />
            <Metric
              label="Python sidecar"
              value={sidecarState ?? 'indisponível'}
              hint={worker ? `${worker.calls ?? 0} chamadas · ${worker.failures ?? 0} falhas · média ${formatLatency(worker.avgLatencyMs ?? 0)}` : 'Sem contadores do worker'}
              tone={sidecarState === 'running' || sidecarState === 'external' ? 'success' : sidecarState ? 'warning' : 'neutral'}
            />
            <Metric
              label="Fila do worker"
              value={queue ? String(queue.queued ?? 0) : 'indisponível'}
              hint={
                queue
                  ? `${queue.running ?? 0}/${queue.max_workers ?? 0} em execução · ${queue.completed ?? 0} concluídos · ${queue.failed ?? 0} falhas`
                  : 'Worker offline ou sem amostra'
              }
              tone={!queue ? 'neutral' : (queue.queued ?? 0) > 0 ? 'warning' : 'success'}
            />
          </div>

          <div>
            <p className="m-0 mb-1.5 text-[12px] font-semibold text-[#1E1D1B]">Rotas mais chamadas</p>
            <TableWrap className="rounded-xl border border-[#EAE6DF]">
              <Table>
                <TableHead>
                  <TableRow>
                    <Th>Rota</Th>
                    <Th className="text-right">Req.</Th>
                    <Th className="text-right">Erros</Th>
                    <Th className="text-right">Média</Th>
                    <Th className="text-right">Pico</Th>
                    <Th className="text-right">Último</Th>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {routes.length === 0 ? (
                    <TableRow>
                      <Td colSpan={6} className="text-[#8C877E]">
                        Nenhuma requisição medida desde o boot deste servidor.
                      </Td>
                    </TableRow>
                  ) : (
                    routes.map((route) => (
                      <TableRow key={route.route}>
                        <Td className="font-mono text-[11.5px]">{route.route}</Td>
                        <Td className="text-right">{route.count.toLocaleString('pt-BR')}</Td>
                        <Td className="text-right">{route.errors}</Td>
                        <Td className="text-right">{formatLatency(route.avgLatencyMs)}</Td>
                        <Td className="text-right">{formatLatency(route.maxLatencyMs)}</Td>
                        <Td className="text-right">
                          <Badge tone={route.lastStatus >= 400 ? 'danger' : 'success'}>
                            {route.lastStatus}
                          </Badge>
                        </Td>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableWrap>
          </div>

          {providerTelemetry ? (
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <p className="m-0 text-[12px] font-semibold text-[#1E1D1B]">Inferência por modelo</p>
                <span className="text-[10.5px] text-[#8C877E]">
                  {providerTelemetry.sample_count} amostra(s) · {providerTelemetry.fallback_total} failover(s) · últimas 500 execuções
                </span>
              </div>
              <TableWrap className="rounded-xl border border-[#EAE6DF]">
                <Table>
                  <TableHead>
                    <TableRow>
                      <Th>Modelo</Th>
                      <Th className="text-right">Pedidos</Th>
                      <Th className="text-right">Falhas</Th>
                      <Th className="text-right">Failover</Th>
                      <Th className="text-right">p50</Th>
                      <Th className="text-right">p95</Th>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {Object.entries(providerTelemetry.models).length === 0 ? (
                      <TableRow>
                        <Td colSpan={6} className="text-[#8C877E]">
                          Ainda não há execuções de inferência medidas.
                        </Td>
                      </TableRow>
                    ) : (
                      Object.entries(providerTelemetry.models).map(([model, item]) => (
                        <TableRow key={model}>
                          <Td className="max-w-[220px] truncate font-mono text-[11px]">{model}</Td>
                          <Td className="text-right">{item.requests}</Td>
                          <Td className="text-right">{item.failures}</Td>
                          <Td className="text-right">{item.fallbacks}</Td>
                          <Td className="text-right">{formatLatency(item.latency_ms.p50)}</Td>
                          <Td className="text-right">{formatLatency(item.latency_ms.p95)}</Td>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TableWrap>
            </div>
          ) : null}

          {worker && ((worker.failures ?? 0) > 0 || worker.lastError) ? (
            <Alert tone="warning" title="Worker Python">
              {worker.failures ?? 0} falha(s) de {worker.calls ?? 0} chamada(s)
              {worker.lastError ? ` · último erro: ${worker.lastError}` : ''}
            </Alert>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
