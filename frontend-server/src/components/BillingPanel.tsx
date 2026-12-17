import { useEffect, useState } from 'react';
import { Alert, Badge, Card } from './ui';
import {
  fetchHybridConfig,
  fetchTelemetrySummary,
  type HybridConfigView,
  type TelemetrySummary,
} from '../lib/billing';

const number = (value?: number, digits = 0): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('pt-BR', { maximumFractionDigits: digits })
    : '—';

const usd = (value?: number): string =>
  typeof value === 'number' && Number.isFinite(value) ? `$${value.toFixed(4)}` : '—';

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[#EAE6DF] bg-white px-3.5 py-3">
      <div className="text-[11px] text-[#8C877E]">{label}</div>
      <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-[#1E1D1B]">{value}</div>
    </div>
  );
}

/**
 * Aba Planos & Faturamento: modelo de cobrança local-first, orçamento do
 * gateway híbrido e consumo real de tokens/custo.
 */
export function BillingPanel() {
  const [summary, setSummary] = useState<TelemetrySummary | null>(null);
  const [gateway, setGateway] = useState<HybridConfigView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([fetchTelemetrySummary(), fetchHybridConfig()]).then(([tel, cfg]) => {
      if (cancelled) return;
      if (tel.status === 'fulfilled') setSummary(tel.value.summary ?? null);
      if (cfg.status === 'fulfilled') setGateway(cfg.value);
      const failure = [tel, cfg].find((item) => item.status === 'rejected');
      if (failure && failure.status === 'rejected') {
        setError(
          failure.reason instanceof Error ? failure.reason.message : 'Falha ao carregar consumo.'
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const spent = gateway?.current_spend_usd ?? 0;
  const budget = gateway?.max_budget_usd ?? 0;
  const percent = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <Alert tone="danger" title="Falha ao carregar consumo">
          {error}
        </Alert>
      ) : null}

      <Card
        title="Plano atual"
        description="Modelo de cobrança desta instância."
        actions={<Badge tone="success">Local-first</Badge>}
      >
        <p className="m-0 text-[12.5px] text-[#4A4640]">
          Sem mensalidade da plataforma: você paga apenas o provedor de IA que escolher (ou nada, usando
          modelos locais). Conta única, sem organizações ou assentos.
        </p>
      </Card>

      <Card
        title="Orçamento do gateway híbrido"
        description="Limite de gasto configurado em Modelos & Hardware."
        actions={
          gateway ? (
            <Badge tone={gateway.enabled ? 'accent' : 'neutral'}>
              {gateway.enabled ? gateway.provider_name || 'ativo' : 'desativado'}
            </Badge>
          ) : null
        }
      >
        <div className="flex items-baseline justify-between text-[13px]">
          <span className="font-semibold tabular-nums text-[#1E1D1B]">
            {usd(spent)} <span className="text-[11.5px] font-normal text-[#7A756C]">/ {usd(budget)}</span>
          </span>
          <span className="text-[11px] text-[#6E6A63]">{percent}% do teto</span>
        </div>
        <div
          role="progressbar"
          aria-label="Orçamento do gateway híbrido"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#EAE6DF]"
        >
          <div className="h-full rounded-full bg-[#B49A86]" style={{ width: `${percent}%` }} />
        </div>
        <p className="m-0 mt-2 text-[11px] text-[#8C877E]">
          Modelo padrão: <span className="font-mono">{gateway?.default_model || '—'}</span>
        </p>
      </Card>

      <Card title="Uso & custos" description="Telemetria real de inferências registradas nesta conta.">
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          <Stat label="Inferências" value={number(summary?.total_inferences)} />
          <Stat label="Tokens" value={number(summary?.total_tokens)} />
          <Stat label="Custo" value={usd(summary?.total_cost_usd)} />
          <Stat label="Latência média" value={`${number(summary?.average_latency_ms)} ms`} />
          <Stat label="Sucesso" value={number(summary?.successful)} />
          <Stat label="Falhas" value={number(summary?.failed)} />
        </div>
        <p className="m-0 mt-2 text-[11px] text-[#8C877E]">
          Detalhe completo de logs e histórico em Configurações › Auditoria & Logs.
        </p>
      </Card>
    </div>
  );
}
