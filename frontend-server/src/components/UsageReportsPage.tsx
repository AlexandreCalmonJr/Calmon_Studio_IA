import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Download, ShieldCheck } from 'lucide-react';
import { Alert, EmptyState, Spinner } from './ui';
import {
  USAGE_SOURCE_LABELS,
  buildAreaPath,
  buildDailyUsageSeries,
  buildSmoothPath,
  formatCompact,
  formatCount,
  formatDuration,
  formatPercent,
  formatUsd,
  groupAgentUsage,
  loadUsageReports,
  scaleChartPoints,
  summarizeTelemetry,
  type UsageReportsLoadResult,
  type UsageSource,
} from '../lib/usage';

const CHART_WIDTH = 600;
const EMPTY_RESULT: UsageReportsLoadResult = { data: {}, errors: {} };

const formatLatencyAxis = (value: number): string =>
  value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`;

/**
 * Relatórios & Métricas de Uso: layout do protótipo alimentado por telemetria
 * de inferência, cotas da conta e recursos do anfitrião (`/system/inference-telemetry`,
 * `/usage/quotas`, `/system/resources`).
 */
export function UsageReportsPage() {
  const [result, setResult] = useState<UsageReportsLoadResult>(EMPTY_RESULT);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setResult(await loadUsageReports());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const telemetry = result.data.telemetry;
  const quotas = result.data.quotas;
  const resources = result.data.resources;

  const totals = useMemo(() => summarizeTelemetry(telemetry ?? []), [telemetry]);
  const daily = useMemo(() => buildDailyUsageSeries(telemetry ?? []), [telemetry]);
  const agents = useMemo(() => groupAgentUsage(telemetry ?? []), [telemetry]);

  const tokenValues = daily.map((point) => point.tokens);
  const tokenMax = tokenValues.length ? Math.max(...tokenValues) : 0;
  const tokenPoints = scaleChartPoints(tokenValues, CHART_WIDTH, 20, 140);
  const tokenLine = buildSmoothPath(tokenPoints);
  const tokenArea = buildAreaPath(tokenPoints, 160);
  const tokenAxis = [tokenMax, (tokenMax * 2) / 3, tokenMax / 3, 0];

  const latencyValues = daily.flatMap((point) => (point.averageLatencyMs === null ? [] : [point.averageLatencyMs]));
  const latencyMax = latencyValues.length ? Math.max(...latencyValues) : 0;
  const latencyPoints = scaleChartPoints(latencyValues, CHART_WIDTH, 40, 150, false);
  const latencyLine = buildSmoothPath(latencyPoints);
  const latencyAxis = [latencyMax, (latencyMax * 2) / 3, latencyMax / 3];

  const hasDaily = daily.length > 0;
  const xAxisDays = hasDaily
    ? [0, 0.25, 0.5, 0.75, 1].map((fraction) => daily[Math.round(fraction * (daily.length - 1))])
    : [];

  const telemetryMissing = !telemetry && Boolean(result.errors.telemetry);
  const telemetryValue = (value: string): string => (loading ? '…' : telemetryMissing ? '—' : value);
  const telemetryDetail = (detail: string): string =>
    loading ? 'Carregando telemetria' : telemetryMissing ? 'Telemetria indisponível' : detail;

  const stat = (label: string, caption: string, value: string, detail: string) => ({ label, caption, value, detail });
  const stats = [
    stat('Consumo de Tokens Locais', 'Total de Tokens Processados', telemetryValue(formatCompact(totals.tokens)),
      telemetryDetail(`${formatCompact(totals.promptTokens)} prompt • ${formatCompact(totals.completionTokens)} geração • ${formatUsd(totals.costUsd)}`)),
    stat('Atividades Executadas', 'Execuções de Agentes & Fluxos', telemetryValue(formatCount(totals.inferences)),
      telemetryDetail(totals.inferences > 0
        ? `Taxa de sucesso: ${formatPercent(totals.successRate)} • ${formatCount(totals.failed)} falha(s)`
        : 'Sem execuções registradas')),
    stat('Latência Média', 'Tempo Médio de Resposta', telemetryValue(formatDuration(totals.averageLatencyMs)),
      telemetryDetail(totals.tokensPerSecond !== null
        ? `~${totals.tokensPerSecond.toFixed(1)} tok/s de geração`
        : 'Sem medições de latência')),
    stat('Economia Local', 'Economia Estimada', loading ? '…' : formatUsd(quotas?.evaluation?.cost_remaining_usd),
      loading ? 'Carregando cotas' : quotas
        ? `${formatUsd(quotas.usage?.cost_month_usd)} de ${formatUsd(quotas.quota?.monthly_cost_limit_usd)} no mês • ${formatPercent(quotas.evaluation?.cost_percent, 0)} usado`
        : 'Cota mensal indisponível'),
  ];

  const hardware = [
    { label: 'Média de Uso GPU VRAM', value: '—', percent: 0 },
    {
      label: 'Média de Uso RAM',
      value: resources?.ram_percent !== undefined
        ? `${formatPercent(resources.ram_percent, 0)} (${((resources.ram_used_mb ?? 0) / 1024).toFixed(1)} GB / ${((resources.ram_total_mb ?? 0) / 1024).toFixed(1)} GB)`
        : '—',
      percent: resources?.ram_percent ?? 0,
    },
  ];

  const telemetryFallback = loading ? (
    <p className="m-0 mt-3 flex items-center gap-2 text-[11.5px] text-[#8C877E]">
      <Spinner label="Carregando telemetria" /> Carregando telemetria…
    </p>
  ) : (
    <EmptyState className="mt-3" title="Sem dados de telemetria"
      description={result.errors.telemetry ?? 'Os gráficos aparecem quando houver chamadas de modelo.'} />
  );

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Relatórios &amp; Métricas de Uso</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Relatórios e Métricas de Uso
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Análise de consumo de tokens locais, atividade de agentes, latência e eficiência de
              hardware.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {loading ? <Spinner label="Carregando relatórios de uso" /> : null}
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <Download className="h-3.5 w-3.5" /> Exportar Relatório (PDF / CSV)
            </button>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              Últimos 30 Dias <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {(Object.keys(result.errors) as UsageSource[]).map((source) => (
          <Alert key={source} tone="danger" title={`Fonte indisponível: ${USAGE_SOURCE_LABELS[source]}`}>
            {result.errors[source]}
          </Alert>
        ))}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {stats.map((stat) => (
            <div key={stat.label} className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
              <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">{stat.label}</p>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{stat.caption}</p>
              <p className="m-0 mt-1.5 text-[20px] font-semibold leading-tight text-[#1E1D1B]">
                {stat.value}
              </p>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{stat.detail}</p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Uso de Tokens Locais (Últimos 30 dias)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Consumo diário acumulado em milhões de tokens
            </p>
            {hasDaily ? (
              <>
                <div className="mt-3 flex gap-2">
                  <div className="flex flex-col justify-between text-[10px] text-[#8C877E]">
                    {tokenAxis.map((value, index) => <span key={index}>{formatCompact(value)}</span>)}
                  </div>
                  <svg viewBox="0 0 600 160" className="h-[150px] min-w-0 flex-1" role="img"
                    aria-label="Gráfico de uso de tokens locais nos últimos 30 dias" preserveAspectRatio="none">
                    <defs>
                      <linearGradient id="tokensFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#D98A6C" stopOpacity="0.28" />
                        <stop offset="100%" stopColor="#D98A6C" stopOpacity="0.03" />
                      </linearGradient>
                    </defs>
                    {[20, 60, 100, 140].map((y) => (
                      <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="#EAE6DF" strokeDasharray="4 4" />
                    ))}
                    <path d={tokenArea} fill="url(#tokensFill)" />
                    <path d={tokenLine} fill="none" stroke="#D98A6C" strokeWidth="2" />
                  </svg>
                </div>
                <div className="ml-7 mt-1 flex justify-between text-[10px] text-[#8C877E]">
                  {xAxisDays.map((point, index) => (
                    <span key={`${point.day}-${index}`}>{point.label}</span>
                  ))}
                </div>
              </>
            ) : telemetryFallback}
            <div className="mt-2 flex gap-4 text-[10.5px] text-[#6E6A63]">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#D98A6C]" /> Prompt (Local)
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#E8C4B2]" /> Geração (Local)
              </span>
            </div>
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Atividade por Agente (Top Execuções)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Participação no volume total de tarefas e tokens
            </p>
            {agents.length > 0 ? (
              <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
                {agents.slice(0, 5).map((agent) => (
                  <li key={agent.role}>
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="text-[#4A4640]">
                        {agent.label}: <span className="text-[#8C877E]">{agent.runs} execuções</span>
                      </span>
                      <span className="tabular-nums text-[#6E6A63]">{Math.round(agent.share)}%</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#EAE6DF]">
                      <div className="h-full rounded-full bg-[#D9CBB8]" style={{ width: `${agent.share}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : telemetryFallback}
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Tendência de Latência &amp; Desempenho (ms)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Tempo de resposta por prompt ao longo do mês
            </p>
            {latencyValues.length > 0 ? (
              <div className="mt-3 flex gap-2">
                <div className="flex flex-col justify-between text-[10px] text-[#8C877E]">
                  {latencyAxis.map((value, index) => <span key={index}>{formatLatencyAxis(value)}</span>)}
                </div>
                <svg viewBox="0 0 600 160" className="h-[130px] min-w-0 flex-1" role="img"
                  aria-label="Tendência de latência ao longo do mês" preserveAspectRatio="none">
                  {[40, 100, 150].map((y) => (
                    <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="#EAE6DF" strokeDasharray="4 4" />
                  ))}
                  <path d={latencyLine} fill="none" stroke="#C9B8A4" strokeWidth="2" />
                  {latencyPoints.map((point, index) => (
                    <circle key={index} cx={point.x} cy={point.y} r="3" fill="#FDFBF7" stroke="#C9B8A4" strokeWidth="1.5" />
                  ))}
                </svg>
              </div>
            ) : telemetryFallback}
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Eficiência de Hardware &amp; Recursos
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Média de alocação de recursos locais durante inferência
            </p>
            <div className="mt-3 flex flex-col gap-3">
              {hardware.map((item) => (
                <div key={item.label}>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-[#4A4640]">{item.label}</span>
                    <span className="text-[#6E6A63]">{item.value}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#EAE6DF]">
                    <div className="h-full rounded-full bg-[#D9CBB8]" style={{ width: `${item.percent}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EFECE5] pt-2.5 text-[11.5px] text-[#4A4640]">
              <span>Temperatura Média GPU: <strong className="font-medium">—</strong></span>
              <span>Temperatura Média CPU: <strong className="font-medium">—</strong></span>
            </div>
            <p className="m-0 mt-1.5 flex items-center gap-1 text-[11px] text-[#6E6A63]">
              <ShieldCheck className="h-3 w-3 text-[#3A7D52]" aria-hidden="true" />
              Velocidade Média de Geração:{' '}
              {totals.tokensPerSecond !== null ? `${totals.tokensPerSecond.toFixed(1)} tokens/segundo` : '—'}
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
