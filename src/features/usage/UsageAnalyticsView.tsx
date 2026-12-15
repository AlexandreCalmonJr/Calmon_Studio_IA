import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Cpu,
  HardDrive,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  BarChart3,
} from 'lucide-react';
import {
  fetchOverviewTelemetry,
  fetchResources,
  InferenceTelemetryDetail,
  InferenceTelemetrySummary,
  ModelPerformanceSummary,
} from '../../services/api/system';
import { TeamQuotasSection } from './TeamQuotasSection';
import { Alert, Button } from '../../components/ui';
import {
  EmptyState,
  Grid,
  Page,
  PageHeader,
  Section,
  Toolbar,
} from '../../components/ui/layout';
import { usePollingWhileVisible } from '../../hooks/usePollingWhileVisible';
import styles from './UsageAnalyticsView.module.css';

type Metric = 'Custo' | 'Tokens' | 'Latência';
type OpenMenu = 'agent' | 'metric' | 'period' | null;

interface UsagePoint {
  day: string;
  value: number;
}

interface ProviderUsage {
  id: string;
  name: string;
  models: string[];
  inferences: number;
  successful: number;
  tokens: number;
  cost: number;
  averageLatencyMs: number;
}

const PERIOD_DAYS: Record<string, number> = {
  '7 dias': 7,
  '30 dias': 30,
  '90 dias': 90,
  'Este ano': 365,
};

const formatInteger = (value: number) => Math.round(value).toLocaleString('pt-BR');

const formatUsd = (value: number) =>
  value >= 1 ? `US$ ${value.toFixed(2)}` : `US$ ${value.toFixed(4)}`;

const formatCompact = (value: number) => {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} mi`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)} mil`;
  return formatInteger(value);
};

interface UsageAnalyticsViewProps {
  embedded?: boolean;
}

export const UsageAnalyticsView: React.FC<UsageAnalyticsViewProps> = ({ embedded = false }) => {
  const [selectedAgent, setSelectedAgent] = useState('Todos os agentes');
  const [selectedMetric, setSelectedMetric] = useState<Metric>('Custo');
  const [selectedPeriod, setSelectedPeriod] = useState('30 dias');
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [loading, setLoading] = useState(false);
  const [cpuUsage, setCpuUsage] = useState<number | null>(null);
  const [ramUsage, setRamUsage] = useState<number | null>(null);
  const [expandedProvider, setExpandedProvider] = useState<string | null>(null);
  const [summary, setSummary] = useState<InferenceTelemetrySummary | null>(null);
  const [records, setRecords] = useState<InferenceTelemetryDetail[]>([]);
  const [modelPerformance, setModelPerformance] = useState<ModelPerformanceSummary[]>([]);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);
  const filterBarRef = useRef<HTMLDivElement | null>(null);

  const loadHardwareMetrics = async () => {
    try {
      const resources = await fetchResources();
      setCpuUsage(
        typeof resources.cpu_percent === 'number' ? Math.round(resources.cpu_percent) : null
      );
      setRamUsage(
        typeof resources.ram_percent === 'number' ? Math.round(resources.ram_percent) : null
      );
    } catch (e) {
      console.warn('Falha ao obter telemetria de hardware:', e);
      setCpuUsage(null);
      setRamUsage(null);
    }
  };

  const loadTelemetry = async () => {
    setLoading(true);
    try {
      const telemetry = await fetchOverviewTelemetry(500);
      setSummary(telemetry.summary);
      setRecords(telemetry.records);
      setModelPerformance(telemetry.model_performance);
      setTelemetryError(null);
    } catch (e) {
      setTelemetryError(
        e instanceof Error ? e.message : 'Falha ao carregar a telemetria de inferência.'
      );
    } finally {
      setLoading(false);
    }
  };

  const refresh = async () => {
    await Promise.all([loadHardwareMetrics(), loadTelemetry()]);
  };

  // Poll de 30 s pausado com a aba oculta; ao voltar, atualiza na hora (como antes).
  usePollingWhileVisible(
    () => {
      void loadHardwareMetrics();
      void loadTelemetry();
    },
    30000,
    { immediate: true, refreshOnResume: true }
  );

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (filterBarRef.current && !filterBarRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  const agentOptions = useMemo(() => {
    const roles = new Set<string>();
    for (const record of records) {
      roles.add(record.agent_role || 'Não atribuído');
    }
    return ['Todos os agentes', ...Array.from(roles).sort()];
  }, [records]);

  const filteredRecords = useMemo(() => {
    const days = PERIOD_DAYS[selectedPeriod] ?? 30;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    return records.filter((record) => {
      const timestamp = Date.parse(record.created_at);
      if (Number.isFinite(timestamp) && timestamp < cutoff) return false;
      if (
        selectedAgent !== 'Todos os agentes' &&
        (record.agent_role || 'Não atribuído') !== selectedAgent
      ) {
        return false;
      }
      return true;
    });
  }, [records, selectedAgent, selectedPeriod]);

  const totals = useMemo(() => {
    let inputTokens = 0;
    let outputTokens = 0;
    let cost = 0;
    let successfulDuration = 0;
    let successfulCount = 0;
    let successful = 0;
    for (const record of filteredRecords) {
      inputTokens += Number(record.prompt_tokens || 0);
      outputTokens += Number(record.completion_tokens || 0);
      cost += Number(record.cost_usd || 0);
      if (record.status === 'success') {
        successful += 1;
        if (Number(record.duration_ms) > 0) {
          successfulDuration += Number(record.duration_ms);
          successfulCount += 1;
        }
      }
    }
    return {
      inputTokens,
      outputTokens,
      tokens: inputTokens + outputTokens,
      cost,
      inferences: filteredRecords.length,
      successRate: filteredRecords.length
        ? Math.round((successful / filteredRecords.length) * 1000) / 10
        : 0,
      averageLatencyMs: successfulCount ? successfulDuration / successfulCount : 0,
    };
  }, [filteredRecords]);

  // Série diária calculada exclusivamente a partir das inferências reais.
  const series = useMemo<UsagePoint[]>(() => {
    const days = PERIOD_DAYS[selectedPeriod] ?? 30;
    const buckets = new Map<string, { total: number; count: number }>();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const date = new Date(today);
      date.setDate(date.getDate() - offset);
      buckets.set(date.toISOString().slice(0, 10), { total: 0, count: 0 });
    }

    for (const record of filteredRecords) {
      const timestamp = Date.parse(record.created_at);
      if (!Number.isFinite(timestamp)) continue;
      const key = new Date(timestamp).toISOString().slice(0, 10);
      const bucket = buckets.get(key);
      if (!bucket) continue;
      const value =
        selectedMetric === 'Custo'
          ? Number(record.cost_usd || 0)
          : selectedMetric === 'Tokens'
            ? Number(record.prompt_tokens || 0) + Number(record.completion_tokens || 0)
            : Number(record.duration_ms || 0);
      bucket.total += value;
      bucket.count += 1;
    }

    return Array.from(buckets.entries()).map(([key, bucket]) => {
      const date = new Date(`${key}T00:00:00`);
      return {
        day: date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }),
        value:
          selectedMetric === 'Latência'
            ? bucket.count
              ? bucket.total / bucket.count
              : 0
            : bucket.total,
      };
    });
  }, [filteredRecords, selectedMetric, selectedPeriod]);

  const chartMax = useMemo(
    () => Math.max(...series.map((point) => point.value), 0),
    [series]
  );

  const chart = useMemo(() => {
    const coords = series.map((point, index) => ({
      x: series.length <= 1 ? 0 : (index / (series.length - 1)) * 800,
      y: chartMax > 0 ? 92 - (point.value / chartMax) * 70 : 92,
    }));
    const line = coords
      .map((coord, index) => `${index === 0 ? 'M' : 'L'} ${coord.x.toFixed(1)} ${coord.y.toFixed(1)}`)
      .join(' ');
    return {
      line,
      area: line ? `${line} L 800 95 L 0 95 Z` : '',
      last: coords[coords.length - 1],
    };
  }, [series, chartMax]);

  const providers = useMemo<ProviderUsage[]>(() => {
    const groups = new Map<string, ProviderUsage & { duration: number; durationCount: number }>();
    for (const record of filteredRecords) {
      const id = record.provider || 'desconhecido';
      const group =
        groups.get(id) ||
        {
          id,
          name: id === 'ollama' ? 'Ollama (local)' : id,
          models: [],
          inferences: 0,
          successful: 0,
          tokens: 0,
          cost: 0,
          averageLatencyMs: 0,
          duration: 0,
          durationCount: 0,
        };
      group.inferences += 1;
      group.tokens += Number(record.prompt_tokens || 0) + Number(record.completion_tokens || 0);
      group.cost += Number(record.cost_usd || 0);
      if (!group.models.includes(record.model_name)) group.models.push(record.model_name);
      if (record.status === 'success') {
        group.successful += 1;
        if (Number(record.duration_ms) > 0) {
          group.duration += Number(record.duration_ms);
          group.durationCount += 1;
        }
      }
      groups.set(id, group);
    }
    return Array.from(groups.values())
      .map((group) => ({
        ...group,
        averageLatencyMs: group.durationCount ? group.duration / group.durationCount : 0,
      }))
      .sort((a, b) => b.inferences - a.inferences);
  }, [filteredRecords]);

  const mainValue =
    selectedMetric === 'Custo'
      ? formatUsd(totals.cost)
      : selectedMetric === 'Tokens'
        ? `${formatInteger(totals.tokens)} tokens`
        : totals.averageLatencyMs > 0
          ? `${(totals.averageLatencyMs / 1000).toFixed(2)} s`
          : '—';

  const fastestModel = useMemo(() => {
    const withLatency = modelPerformance.filter(
      (entry) => Number(entry.average_latency_ms) > 0
    );
    return withLatency.sort(
      (a, b) => Number(a.average_latency_ms) - Number(b.average_latency_ms)
    )[0]?.model_name;
  }, [modelPerformance]);

  const menuButton = (
    menu: Exclude<OpenMenu, null>,
    label: string,
    value: string,
    items: string[],
    onSelect: (item: string) => void,
    menuLabel: string,
  ) => (
    <div className={styles.menuWrap}>
      <Button
        type="button"
        onClick={() => setOpenMenu((prev) => (prev === menu ? null : menu))}
        aria-expanded={openMenu === menu}
        aria-haspopup="menu"
        variant="secondary"
        size="xs"
        className={openMenu === menu ? 'is-active' : undefined}
      >
        <span className={styles.menuLabel}>{label}:</span>
        <span>{value}</span>
        <ChevronDown size={12} aria-hidden />
      </Button>

      {openMenu === menu && (
        <div className={styles.popover} role="menu" aria-label={menuLabel}>
          <p className={styles.popoverLabel}>{menuLabel}</p>
          {items.map((item) => (
            <Button
              key={item}
              type="button"
              role="menuitemradio"
              aria-checked={value === item}
              onClick={() => {
                onSelect(item);
                setOpenMenu(null);
              }}
              variant="ghost"
              size="xs"
              block
              className={`ds-btn--start ${value === item ? 'is-active' : ''}`}
            >
              {item}
            </Button>
          ))}
        </div>
      )}
    </div>
  );

  const content = (
    <>
      <div ref={filterBarRef} className={styles.filterBar}>
        <Toolbar label="Filtros de uso e custos">
          {menuButton('agent', 'Agente', selectedAgent, agentOptions, setSelectedAgent, 'Filtrar por especialista')}
          {menuButton(
            'metric',
            'Métrica',
            selectedMetric,
            ['Custo', 'Tokens', 'Latência'],
            (item) => setSelectedMetric(item as Metric),
            'Série temporal',
          )}
          {menuButton(
            'period',
            'Período',
            selectedPeriod,
            Object.keys(PERIOD_DAYS),
            setSelectedPeriod,
            'Janela de análise',
          )}
        </Toolbar>

        <p className={`${styles.filterStatus} ${styles.tabular}`}>
          Taxa de sucesso:{' '}
          <strong>{totals.inferences ? `${totals.successRate}%` : '—'}</strong>
          {fastestModel ? ` · mais rápido: ${fastestModel}` : ''}
        </p>
      </div>

      {telemetryError && (
        <Alert tone="danger" title="Telemetria indisponível">
          {telemetryError}
        </Alert>
      )}

      <Section panel aria-label="Métrica principal e série temporal">
        <div className={styles.heroTop}>
          <div>
            <p className={styles.heroLabel}>
              {selectedMetric} acumulado · {selectedPeriod}
            </p>
            <p className={`${styles.heroValue} ${styles.tabular}`}>{mainValue}</p>
          </div>
          <p className={`${styles.heroSummary} ${styles.tabular}`}>
            {formatInteger(totals.inferences)} inferências · {formatCompact(totals.tokens)} tokens
          </p>
        </div>

        <div className={styles.chartBox}>
          {totals.inferences === 0 && (
            <p className={styles.chartEmpty}>Sem inferências registadas neste período.</p>
          )}
          <svg
            className={styles.chart}
            viewBox="0 0 800 100"
            preserveAspectRatio="none"
            role="img"
            aria-label={`Gráfico temporal de ${selectedMetric}`}
          >
            <defs>
              <linearGradient id="usageGradient" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" className={styles.gradientTop} />
                <stop offset="100%" className={styles.gradientBottom} />
              </linearGradient>
            </defs>

            <line x1="0" y1="20" x2="800" y2="20" className={styles.gridLine} />
            <line x1="0" y1="60" x2="800" y2="60" className={styles.gridLine} />
            <line x1="0" y1="95" x2="800" y2="95" className={styles.axisLine} />

            {chart.area && <path d={chart.area} fill="url(#usageGradient)" />}
            {chart.line && <path d={chart.line} className={styles.chartLine} />}
            {chart.last && (
              <circle cx={chart.last.x} cy={chart.last.y} r="4.2" className={styles.chartDot} />
            )}
          </svg>

          <div className={`${styles.chartAxis} ${styles.tabular}`} aria-hidden="true">
            <span>{series[0]?.day}</span>
            <span>{series[Math.floor(series.length / 3)]?.day}</span>
            <span>{series[Math.floor((series.length * 2) / 3)]?.day}</span>
            <span>Hoje</span>
          </div>
        </div>
      </Section>

      <Section title={`Totais de Execução (${selectedPeriod})`} subtitle="Somatório real das inferências filtradas.">
        <Grid minItemWidth="panel" gap="md">
          {[
            { label: 'Inferências', value: formatInteger(totals.inferences) },
            { label: 'Tokens de entrada', value: formatInteger(totals.inputTokens) },
            { label: 'Tokens de saída', value: formatInteger(totals.outputTokens) },
            { label: 'Custo total', value: formatUsd(totals.cost) },
            {
              label: 'Latência média',
              value: totals.averageLatencyMs > 0 ? `${(totals.averageLatencyMs / 1000).toFixed(2)} s` : '—',
            },
          ].map((item) => (
            <div key={item.label} className={styles.kpiCard}>
              <span className={styles.kpiLabel}>{item.label}</span>
              <span className={`${styles.kpiValue} ${styles.tabular}`}>{item.value}</span>
            </div>
          ))}
        </Grid>
      </Section>

      <Section title="Detalhamento por Provedor" subtitle="Consumo agrupado pelas chamadas reais do período.">
        {providers.length === 0 ? (
          <EmptyState
            compact
            title="Nenhuma chamada a provedores registada neste período."
            description="Ajuste o período ou o agente para ver outro recorte."
          />
        ) : (
          <div className={styles.providerList}>
            {providers.map((provider) => {
              const isExpanded = expandedProvider === provider.id;
              return (
                <div key={provider.id} className={styles.providerCard}>
                  <button
                    type="button"
                    className={styles.providerTrigger}
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedProvider(isExpanded ? null : provider.id)}
                  >
                    <span className={styles.providerInfo}>
                      <ChevronRight
                        size={14}
                        aria-hidden
                        className={styles.providerChevron}
                        data-expanded={isExpanded}
                      />
                      <span className={styles.providerNameGroup}>
                        <span className={styles.providerName}>{provider.name}</span>
                        <span className={`${styles.providerTokens} ${styles.tabular}`}>
                          {formatCompact(provider.tokens)} tokens
                        </span>
                      </span>
                    </span>

                    <span className={`${styles.providerMeta} ${styles.tabular}`}>
                      <span className={styles.providerCost}>{formatUsd(provider.cost)}</span>
                      <span className={styles.providerCalls}>
                        {formatInteger(provider.inferences)} chamadas
                      </span>
                    </span>
                  </button>

                  {isExpanded && (
                    <div className={styles.providerBody}>
                      <p className={styles.providerModels}>
                        <strong>Modelos:</strong> {provider.models.join(', ') || '—'}
                      </p>
                      <Grid minItemWidth="panel" gap="sm">
                        <div className={styles.subCard}>
                          <span className={styles.subCardLabel}>Inferências</span>
                          <span className={`${styles.subCardValue} ${styles.tabular}`}>
                            {formatInteger(provider.inferences)}
                          </span>
                        </div>
                        <div className={styles.subCard}>
                          <span className={styles.subCardLabel}>Taxa de sucesso</span>
                          <span className={`${styles.subCardValue} ${styles.tabular}`}>
                            {provider.inferences
                              ? `${Math.round((provider.successful / provider.inferences) * 1000) / 10}%`
                              : '—'}
                          </span>
                        </div>
                        <div className={styles.subCard}>
                          <span className={styles.subCardLabel}>Latência média</span>
                          <span className={`${styles.subCardValue} ${styles.tabular}`}>
                            {provider.averageLatencyMs > 0
                              ? `${(provider.averageLatencyMs / 1000).toFixed(2)} s`
                              : '—'}
                          </span>
                        </div>
                        <div className={styles.subCard}>
                          <span className={styles.subCardLabel}>Custo registado</span>
                          <span className={`${styles.subCardValue} ${styles.tabular}`}>
                            {formatUsd(provider.cost)}
                          </span>
                        </div>
                      </Grid>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <p className={`${styles.sourceNote} ${styles.tabular}`}>
          Fonte: <code>/api/v1/system/inference-telemetry</code> (janela das 500 inferências mais
          recentes da conta).
          {summary ? ` Total histórico: ${formatInteger(summary.total_inferences)} inferências.` : ''}
        </p>
      </Section>

      <TeamQuotasSection />
    </>
  );

  if (embedded) {
    return <div className={styles.embedded}>{content}</div>;
  }

  return (
    <Page width="catalog">
      <PageHeader
        icon={<BarChart3 size={18} aria-hidden />}
        title="Uso e Custos"
        subtitle="Telemetria real de inferências, tokens e custos da sua conta, além de métricas de hardware."
        meta={[
          <span key="cpu" className={styles.hardwareMeta}>
            <Cpu size={13} aria-hidden />
            CPU {cpuUsage === null ? '—' : `${cpuUsage}%`}
          </span>,
          <span key="ram" className={styles.hardwareMeta}>
            <HardDrive size={13} aria-hidden />
            RAM {ramUsage === null ? '—' : `${ramUsage}%`}
          </span>,
          `${formatInteger(totals.inferences)} inferências (${selectedPeriod})`,
        ]}
        actions={
          <Button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            variant="secondary"
            size="sm"
            aria-label="Atualizar telemetria"
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden />
            <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
          </Button>
        }
      />
      {content}
    </Page>
  );
};
