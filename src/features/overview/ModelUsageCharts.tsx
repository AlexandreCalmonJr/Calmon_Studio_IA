import React, { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, BarChart3, Coins, RefreshCw } from 'lucide-react';
import { Alert, Button, Segmented, Stat, StatGrid } from '../../components/ui';
import { EmptyState, Section, Toolbar } from '../../components/ui/layout';
import {
  OverviewTelemetryResponse,
  fetchOverviewTelemetry,
} from '../../services/api/system';
import styles from './ModelUsageCharts.module.css';

interface TokenTimelinePoint {
  label: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  model: string;
}

interface ModelUsageBarPoint {
  model: string;
  fullModel: string;
  sucessos: number;
  falhas: number;
  tokensTotais: number;
  latenciaMediaMs: number;
}

/** Cores dos dados dos gráficos (SVG não resolve var() em atributos). */
const CHART = {
  prompt: '#3b82f6',
  completion: '#22c55e',
  failed: '#ef4444',
  axis: '#7c8ca3',
  grid: 'rgba(255, 255, 255, 0.06)',
} as const;

const formatCompactNumber = (value: number): string => {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
};

const shortenModelName = (name: string): string => {
  if (!name) return 'Desconhecido';
  return name.length > 18 ? `${name.slice(0, 16)}…` : name;
};

const formatTimestampLabel = (iso: string, index: number): string => {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return `#${index + 1}`;
  return parsed.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
};

const tooltipContentStyle: React.CSSProperties = {
  backgroundColor: 'var(--bg-elevated)',
  border: '1px solid var(--border-hover)',
  borderRadius: '8px',
  color: 'var(--text-primary)',
  fontSize: '0.78rem',
  boxShadow: 'var(--shadow-md)',
};

export const ModelUsageCharts: React.FC = () => {
  const [telemetry, setTelemetry] = useState<OverviewTelemetryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [modelChartMetric, setModelChartMetric] = useState<'executions' | 'tokens'>('executions');

  const loadTelemetry = async () => {
    setLoading(true);
    try {
      const data = await fetchOverviewTelemetry(100);
      setTelemetry(data);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Não foi possível carregar as métricas de uso de modelos.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTelemetry();
  }, []);

  const tokenTimeline = useMemo<TokenTimelinePoint[]>(() => {
    if (!telemetry?.records?.length) return [];
    const chronological = [...telemetry.records].reverse().slice(-24);
    return chronological.map((rec, idx) => {
      const promptTokens = Number(rec.prompt_tokens) || 0;
      const completionTokens = Number(rec.completion_tokens) || 0;
      return {
        label: formatTimestampLabel(rec.created_at, idx),
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        model: rec.model_name,
      };
    });
  }, [telemetry]);

  const modelUsageData = useMemo<ModelUsageBarPoint[]>(() => {
    if (!telemetry) return [];

    const byModel = new Map<
      string,
      {
        sucessos: number;
        falhas: number;
        tokensTotais: number;
        latencyWeightedSum: number;
        totalCount: number;
      }
    >();

    for (const rec of telemetry.records) {
      const key = rec.model_name || 'desconhecido';
      const current = byModel.get(key) || {
        sucessos: 0,
        falhas: 0,
        tokensTotais: 0,
        latencyWeightedSum: 0,
        totalCount: 0,
      };
      if (rec.status === 'success') current.sucessos += 1;
      else current.falhas += 1;
      current.tokensTotais += (Number(rec.prompt_tokens) || 0) + (Number(rec.completion_tokens) || 0);
      current.latencyWeightedSum += Number(rec.duration_ms) || 0;
      current.totalCount += 1;
      byModel.set(key, current);
    }

    if (byModel.size === 0 && telemetry.model_performance.length > 0) {
      for (const perf of telemetry.model_performance) {
        const key = perf.model_name || 'desconhecido';
        const current = byModel.get(key) || {
          sucessos: 0,
          falhas: 0,
          tokensTotais: 0,
          latencyWeightedSum: 0,
          totalCount: 0,
        };
        const count = Number(perf.total_inferences) || 0;
        current.sucessos += Number(perf.successful) || 0;
        current.falhas += Number(perf.failed) || 0;
        current.tokensTotais += Math.round((Number(perf.average_tokens) || 0) * count);
        current.latencyWeightedSum += (Number(perf.average_latency_ms) || 0) * count;
        current.totalCount += count;
        byModel.set(key, current);
      }
    }

    return Array.from(byModel.entries())
      .map(([modelName, agg]) => ({
        model: shortenModelName(modelName),
        fullModel: modelName,
        sucessos: agg.sucessos,
        falhas: agg.falhas,
        tokensTotais: agg.tokensTotais,
        latenciaMediaMs: agg.totalCount > 0 ? Math.round(agg.latencyWeightedSum / agg.totalCount) : 0,
      }))
      .sort((a, b) => b.sucessos + b.falhas - (a.sucessos + a.falhas))
      .slice(0, 8);
  }, [telemetry]);

  const summary = telemetry?.summary;
  const hasChartData = tokenTimeline.length > 0 || modelUsageData.length > 0;

  return (
    <Section
      panel
      title="Uso de Modelos & Consumo de Tokens"
      subtitle="Telemetria real de inferências e tokens registados para a sua conta."
      actions={
        <Toolbar label="Controles da telemetria de modelos" align="end">
          <Button
            type="button"
            onClick={() => void loadTelemetry()}
            disabled={loading}
            variant="secondary"
            size="sm"
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" />
            <span>{loading ? 'Atualizando…' : 'Atualizar métricas'}</span>
          </Button>
        </Toolbar>
      }
    >
      {error && (
        <Alert tone="danger" title="Telemetria de modelos indisponível.">
          {error}
        </Alert>
      )}

      {!error && summary && (
        <StatGrid>
          <Stat
            label="Tokens consumidos"
            icon={<Coins size={14} aria-hidden="true" />}
            value={summary.total_tokens.toLocaleString('pt-BR')}
          />
          <Stat
            label="Inferências executadas"
            icon={<Activity size={14} aria-hidden="true" />}
            value={
              <>
                {summary.total_inferences.toLocaleString('pt-BR')}{' '}
                <span className={styles.statAside}>
                  ({summary.successful} ok / {summary.failed} falha)
                </span>
              </>
            }
          />
          <Stat
            label="Latência média"
            icon={<BarChart3 size={14} aria-hidden="true" />}
            value={`${Math.round(summary.average_latency_ms)} ms`}
          />
          <Stat label="Custo registado" value={`US$ ${summary.total_cost_usd.toFixed(4)}`} />
        </StatGrid>
      )}

      {loading && !telemetry ? (
        <p role="status" className={styles.loading}>
          Consultando telemetria de modelos e tokens…
        </p>
      ) : !error && !hasChartData ? (
        <EmptyState
          title="Nenhuma inferência registada nesta conta até ao momento."
          description="Os gráficos de consumo de tokens e modelos aparecerão automaticamente após as primeiras execuções."
        />
      ) : !error && hasChartData ? (
        <div className={styles.chartGrid}>
          {/* Gráfico 1: Consumo de Tokens por Execução */}
          <div className={styles.chartCard}>
            <div>
              <h3 className={styles.chartTitle}>Tokens Consumidos (Prompt vs. Resposta)</h3>
              <p className={styles.chartHint}>
                Últimas {tokenTimeline.length} execuções cronológicas
              </p>
            </div>
            <div className={styles.chartCanvas}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={tokenTimeline} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="promptTokensGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={CHART.prompt} stopOpacity={0.35} />
                      <stop offset="95%" stopColor={CHART.prompt} stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="completionTokensGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={CHART.completion} stopOpacity={0.32} />
                      <stop offset="95%" stopColor={CHART.completion} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} />
                  <XAxis dataKey="label" stroke={CHART.axis} fontSize={11} tickLine={false} />
                  <YAxis
                    stroke={CHART.axis}
                    fontSize={11}
                    tickLine={false}
                    tickFormatter={formatCompactNumber}
                  />
                  <Tooltip
                    contentStyle={tooltipContentStyle}
                    formatter={(value, name) => [
                      Number(value || 0).toLocaleString('pt-BR'),
                      name === 'promptTokens' ? 'Tokens de Entrada' : 'Tokens de Resposta',
                    ]}
                  />
                  <Legend
                    wrapperStyle={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}
                    formatter={(value) =>
                      value === 'promptTokens' ? 'Entrada (Prompt)' : 'Saída (Resposta)'
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="promptTokens"
                    stroke={CHART.prompt}
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#promptTokensGradient)"
                  />
                  <Area
                    type="monotone"
                    dataKey="completionTokens"
                    stroke={CHART.completion}
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#completionTokensGradient)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Gráfico 2: Distribuição por Modelo */}
          <div className={styles.chartCard}>
            <div className={styles.chartHeaderRow}>
              <div>
                <h3 className={styles.chartTitle}>Distribuição por Modelo</h3>
                <p className={styles.chartHint}>Comparativo entre modelos utilizados na conta</p>
              </div>
              <Segmented
                aria-label="Métrica do gráfico por modelo"
                size="sm"
                value={modelChartMetric}
                onChange={setModelChartMetric}
                options={[
                  { id: 'executions', label: 'Execuções' },
                  { id: 'tokens', label: 'Tokens' },
                ]}
              />
            </div>

            <div className={styles.chartCanvas}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={modelUsageData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} />
                  <XAxis dataKey="model" stroke={CHART.axis} fontSize={11} tickLine={false} />
                  <YAxis
                    stroke={CHART.axis}
                    fontSize={11}
                    tickLine={false}
                    tickFormatter={formatCompactNumber}
                  />
                  <Tooltip
                    contentStyle={tooltipContentStyle}
                    labelFormatter={(_label, payload) => payload?.[0]?.payload?.fullModel || String(_label)}
                    formatter={(value, name) => [
                      Number(value || 0).toLocaleString('pt-BR'),
                      name === 'sucessos'
                        ? 'Sucessos'
                        : name === 'falhas'
                          ? 'Falhas'
                          : 'Tokens Totais',
                    ]}
                  />
                  <Legend wrapperStyle={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }} />
                  {modelChartMetric === 'executions' ? (
                    <>
                      <Bar dataKey="sucessos" name="Sucessos" stackId="runs" fill={CHART.completion} radius={[4, 4, 0, 0]} />
                      <Bar dataKey="falhas" name="Falhas" stackId="runs" fill={CHART.failed} radius={[4, 4, 0, 0]} />
                    </>
                  ) : (
                    <Bar dataKey="tokensTotais" name="Tokens Totais" fill={CHART.prompt} radius={[4, 4, 0, 0]} />
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      ) : null}
    </Section>
  );
};
