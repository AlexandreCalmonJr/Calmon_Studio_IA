import React, { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, RotateCcw, Sparkles } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  fetchBrainHealth,
  fetchControlPlaneHealth,
  fetchMetricsCost,
  fetchMetricsExport,
  fetchMetricsLoops,
  fetchMetricsSummary,
  fetchMetricsTrace,
  fetchUndoEntries,
  tickProactivity,
  undoLatest,
  type BrainHealth,
  type ControlPlaneHealth,
  type CostSummary,
  type MetricsSummary,
  type UndoEntry,
} from '../../services/api/opsCenter';
import { formatBytes, formatDateTime, JsonBlock, OpsError, OpsKpi, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

export const OpsOverviewPanel: React.FC = () => {
  const [health, setHealth] = useState<ControlPlaneHealth | null>(null);
  const [metrics, setMetrics] = useState<MetricsSummary | null>(null);
  const [brain, setBrain] = useState<BrainHealth | null>(null);
  const [cost, setCost] = useState<CostSummary | null>(null);
  const [undoEntries, setUndoEntries] = useState<UndoEntry[]>([]);
  const [loops, setLoops] = useState<Array<Record<string, unknown>>>([]);
  const [trace, setTrace] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const results = await Promise.allSettled([
      fetchControlPlaneHealth(),
      fetchMetricsSummary(),
      fetchBrainHealth(),
      fetchMetricsCost(),
      fetchUndoEntries(10),
      fetchMetricsLoops(),
      fetchMetricsTrace(8),
    ]);
    if (results[0].status === 'fulfilled') setHealth(results[0].value);
    if (results[1].status === 'fulfilled') setMetrics(results[1].value);
    if (results[2].status === 'fulfilled') setBrain(results[2].value);
    if (results[3].status === 'fulfilled') setCost(results[3].value);
    if (results[4].status === 'fulfilled') setUndoEntries(results[4].value.entries || []);
    if (results[5].status === 'fulfilled') setLoops(results[5].value.loops || []);
    if (results[6].status === 'fulfilled') setTrace(results[6].value.trace || []);
    if (results.every((result) => result.status === 'rejected')) {
      setError('Não foi possível consultar o Control Plane.');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleUndoLatest = async () => {
    setBusy('undo');
    try {
      const outcome = await undoLatest();
      notify(
        outcome?.ok ? 'Última ação desfeita.' : String(outcome?.error || 'Nada para desfazer.'),
        outcome?.ok ? 'success' : 'info'
      );
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao desfazer.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleTick = async () => {
    setBusy('tick');
    try {
      const result = await tickProactivity();
      notify(`Ciclo proativo executado (${JSON.stringify(result).slice(0, 80)}).`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha no ciclo proativo.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleExport = async () => {
    setBusy('export');
    try {
      const data = await fetchMetricsExport(200);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `control-plane-metrics-${Date.now()}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      notify(`${data.count} métrica(s) exportada(s).`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao exportar métricas.', 'error');
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <OpsLoading label="Consultando Control Plane e Cérebro…" />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {error && <OpsError message={error} />}

      <OpsSection
        title="Saúde do Control Plane"
        description="Capacidades registradas, comandos e kill switch."
        actions={
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <Button type="button"
              variant="secondary"
              size="sm" onClick={() => void load()}>
              <RefreshCw size={13} /> Atualizar
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleTick()}
              disabled={busy === 'tick'}
            >
              <Sparkles size={13} /> Ciclo proativo
            </Button>
          </div>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
          <OpsKpi label="Status" value={health?.ok ? 'online' : 'offline'} />
          <OpsKpi label="Capacidades" value={health?.capabilities ?? '—'} />
          <OpsKpi label="Comandos" value={health?.commands ?? '—'} />
          <OpsKpi
            label="Kill switch"
            value={health?.kill_switch_active ? 'ativo' : 'inativo'}
            hint={health?.kill_switch_active ? 'Execuções bloqueadas' : 'Operação normal'}
          />
        </div>
      </OpsSection>

      <OpsSection
        title="Métricas de execução"
        description="Latência, falhas, orçamento e custo estimado das capacidades."
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleExport()}
            disabled={busy === 'export'}
          >
            <Download size={13} /> Exportar JSON
          </Button>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
          <OpsKpi label="Execuções" value={metrics?.total ?? 0} />
          <OpsKpi label="Falhas" value={metrics?.failures ?? 0} />
          <OpsKpi label="P50" value={`${metrics?.p50Ms ?? 0} ms`} />
          <OpsKpi label="P95" value={`${metrics?.p95Ms ?? 0} ms`} />
          <OpsKpi
            label="Orçamento"
            value={`${Math.round((metrics?.budgetCompliance ?? 1) * 100)}%`}
            hint={`${metrics?.budgetExceeded ?? 0} estouro(s)`}
          />
          <OpsKpi label="Loops" value={loops.length} hint="Detecção automática" />
          <OpsKpi
            label="Custo"
            value={
              typeof cost?.estimatedUsd === 'number'
                ? `US$ ${cost.estimatedUsd.toFixed(4)}`
                : '—'
            }
            hint={cost ? `${cost.tokens} tokens · ${cost.records} registro(s)` : undefined}
          />
          <OpsKpi
            label="Orçamento restante"
            value={
              cost && cost.maxBudgetUsd > 0
                ? `US$ ${cost.remainingUsd.toFixed(4)}`
                : 'sem limite'
            }
            hint={cost && cost.maxBudgetUsd > 0 ? `de US$ ${cost.maxBudgetUsd.toFixed(2)}` : undefined}
          />
        </div>

        {metrics && Object.keys(metrics.byStatus).length > 0 && (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {Object.entries(metrics.byStatus).map(([status, count]) => (
              <span key={status} className="badge badge-info">
                {status}: {count}
              </span>
            ))}
          </div>
        )}

        {metrics && metrics.slowest.length > 0 && (
          <div>
            <div style={{ fontSize: '0.75rem', fontWeight: 600, marginBottom: '4px' }}>
              Capacidades mais lentas
            </div>
            <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              {metrics.slowest.map((item) => (
                <li key={`${item.capabilityId}-${item.timestamp}`}>
                  {item.capabilityId}: {item.durationMs} ms ({item.status})
                </li>
              ))}
            </ul>
          </div>
        )}
      </OpsSection>

      <OpsSection
        title="Cérebro e persistência"
        description="Banco local, integridade, workspace ativo e uptime."
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleUndoLatest()}
            disabled={busy === 'undo' || undoEntries.length === 0}
            title={undoEntries.length === 0 ? 'Nenhuma ação para desfazer' : 'Desfazer última ação'}
          >
            <RotateCcw size={13} /> Desfazer última
          </Button>
        }
      >
        {brain ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
            <OpsKpi label="Status" value={brain.status} />
            <OpsKpi label="Modo" value={brain.brain_mode} />
            <OpsKpi label="Workspace" value={brain.active_workspace || '—'} />
            <OpsKpi label="Banco" value={brain.journal_mode} hint={formatBytes(brain.db_size_bytes)} />
            <OpsKpi label="Integridade" value={brain.sqlite_integrity || '—'} />
            <OpsKpi label="Uptime" value={`${Math.round((brain.uptime_seconds || 0) / 60)} min`} />
          </div>
        ) : (
          <OpsError message="Saúde do Cérebro indisponível." />
        )}

        {undoEntries.length > 0 && (
          <div>
            <div style={{ fontSize: '0.75rem', fontWeight: 600, marginBottom: '4px' }}>
              Últimas ações reversíveis
            </div>
            <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
              {undoEntries.slice(0, 5).map((entry) => (
                <li key={entry.id}>
                  {entry.label || entry.id} · {formatDateTime(entry.createdAt)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </OpsSection>

      {trace.length > 0 && (
        <OpsSection title={`Trace recente (${trace.length})`} description="Últimas execuções registradas nas métricas.">
          <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
            {trace.map((row, index) => (
              <li key={`${String(row.capabilityId)}-${index}`}>
                <code style={{ fontSize: '0.7rem' }}>{String(row.capabilityId || '—')}</code>{' '}
                {String(row.status || '—')} · {String(row.durationMs || 0)} ms · {String(row.actor || '—')}
              </li>
            ))}
          </ul>
        </OpsSection>
      )}

      {loops.length > 0 && (
        <OpsSection title="Loops detectados" description="Execuções repetidas que podem indicar agente em ciclo.">
          <JsonBlock value={loops} />
        </OpsSection>
      )}
    </div>
  );
};
