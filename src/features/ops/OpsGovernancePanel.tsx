import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Check, Play, RefreshCw, Server, ShieldCheck, Terminal } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  callMcp,
  fetchAutonomy,
  fetchMcpInfo,
  fetchMetricsTrace,
  invokeControlPlaneCapability,
  setAutonomyOverride,
  type AutonomyRecommendation,
  type McpInfo,
} from '../../services/api/opsCenter';
import { JsonBlock, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

const SAMPLE_MCP_REQUESTS: Record<string, Record<string, unknown>> = {
  initialize: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
  'tools/list': { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
};

export const OpsGovernancePanel: React.FC = () => {
  const [overrides, setOverrides] = useState<Array<{ capabilityId: string; override: string }>>([]);
  const [recommendations, setRecommendations] = useState<AutonomyRecommendation[]>([]);
  const [mcpInfo, setMcpInfo] = useState<McpInfo | null>(null);
  const [trace, setTrace] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [capabilityId, setCapabilityId] = useState('');
  const [override, setOverride] = useState<'autonomous' | 'ask_approval'>('ask_approval');
  const [invokeInput, setInvokeInput] = useState('{}');
  const [invokeResult, setInvokeResult] = useState<unknown>(null);
  const [mcpRequest, setMcpRequest] = useState(JSON.stringify(SAMPLE_MCP_REQUESTS.initialize, null, 2));
  const [mcpResult, setMcpResult] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const results = await Promise.allSettled([fetchAutonomy(), fetchMcpInfo(), fetchMetricsTrace(10)]);
    if (results[0].status === 'fulfilled') {
      setOverrides(results[0].value.overrides || []);
      setRecommendations(results[0].value.recommendations || []);
    }
    if (results[1].status === 'fulfilled') setMcpInfo(results[1].value);
    if (results[2].status === 'fulfilled') setTrace(results[2].value.trace || []);
    if (results.every((result) => result.status === 'rejected')) {
      setError('Não foi possível consultar governança e MCP.');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleApply = async (id: string, value: 'autonomous' | 'ask_approval') => {
    setBusy(`autonomy:${id}`);
    try {
      await setAutonomyOverride(id, value);
      notify(`Autonomia de ${id} definida como ${value}.`, 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao salvar autonomia.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleInvoke = async () => {
    if (!capabilityId.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(invokeInput || '{}');
    } catch {
      notify('O input da capacidade precisa ser JSON válido.', 'warning');
      return;
    }
    setBusy('invoke');
    try {
      const result = await invokeControlPlaneCapability({
        capability_id: capabilityId.trim(),
        input: parsed,
        source: 'ui',
      });
      setInvokeResult(result);
      notify(`Capacidade: ${String((result as { status?: unknown }).status || 'executada')}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao invocar capacidade.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleMcp = async () => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(mcpRequest || '{}');
    } catch {
      notify('O payload MCP precisa ser JSON válido.', 'warning');
      return;
    }
    setBusy('mcp');
    try {
      setMcpResult(await callMcp(parsed));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao chamar o MCP.', 'error');
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <OpsLoading label="Carregando autonomia, MCP e trace…" />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {error && <OpsError message={error} />}

      <OpsSection
        title="Autonomia por capacidade"
        description="Define se uma capacidade executa sozinha ou pede aprovação humana."
        actions={
          <Button type="button"
            variant="secondary"
            size="sm" onClick={() => void load()}>
            <RefreshCw size={13} /> Atualizar
          </Button>
        }
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '1 1 260px' }}>
            Capacidade
            <input
              className="calmon-input"
              value={capabilityId}
              onChange={(e) => setCapabilityId(e.target.value)}
              placeholder="studio.workflows.create"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Nível
            <select
              className="calmon-input"
              value={override}
              onChange={(e) => setOverride(e.target.value as 'autonomous' | 'ask_approval')}
            >
              <option value="ask_approval">ask_approval</option>
              <option value="autonomous">autonomous</option>
            </select>
          </label>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'override' || !capabilityId.trim()}
            onClick={async () => {
              setBusy('override');
              try {
                await setAutonomyOverride(capabilityId.trim(), override);
                notify('Autonomia atualizada.', 'success');
                await load();
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao salvar.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <ShieldCheck size={13} /> Salvar
          </Button>
        </div>

        {overrides.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {overrides.map((item) => (
              <li
                key={item.capabilityId}
                style={{
                  display: 'flex',
                  gap: '8px',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  fontSize: '0.75rem',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '7px',
                  padding: '6px 9px',
                }}
              >
                <code style={{ fontSize: '0.7rem' }}>{item.capabilityId}</code>
                <span className={`badge ${item.override === 'autonomous' ? 'badge-warning' : 'badge-info'}`}>
                  {item.override}
                </span>
              </li>
            ))}
          </ul>
        )}

        {recommendations.length > 0 && (
          <div>
            <div style={{ fontSize: '0.75rem', fontWeight: 600, marginBottom: '4px' }}>Recomendações</div>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {recommendations.slice(0, 12).map((item) => (
                <li
                  key={item.capabilityId}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '7px',
                    padding: '6px 9px',
                    fontSize: '0.74rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '3px',
                  }}
                >
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <code style={{ fontSize: '0.7rem' }}>{item.capabilityId}</code>
                    <span className={`badge ${item.recommended === 'autonomous' ? 'badge-success' : 'badge-info'}`}>
                      sugere {item.recommended}
                    </span>
                    <span className="badge">{item.executions} exec.</span>
                    <span className="badge">{item.failures} falha(s)</span>
                  </div>
                  <div style={{ color: 'var(--text-muted)' }}>{item.reason}</div>
                  {item.current !== item.recommended && (
                    <div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        disabled={busy === `autonomy:${item.capabilityId}`}
                        onClick={() => void handleApply(item.capabilityId, item.recommended)}
                      >
                        <Check size={11} /> Aplicar
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {overrides.length === 0 && recommendations.length === 0 && (
          <OpsEmpty>Sem histórico suficiente para recomendar autonomia.</OpsEmpty>
        )}
      </OpsSection>

      <OpsSection
        title="Invocar capacidade"
        description="Atalho para testar uma capacidade do catálogo com um input JSON."
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            className="calmon-input"
            value={capabilityId}
            onChange={(e) => setCapabilityId(e.target.value)}
            placeholder="Capacidade (ex.: studio.knowledge.search)"
            style={{ flex: '1 1 260px' }}
            aria-label="Capacidade a invocar"
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'invoke' || !capabilityId.trim()}
            onClick={() => void handleInvoke()}
          >
            <Play size={13} /> Invocar
          </Button>
        </div>
        <textarea
          className="calmon-input"
          value={invokeInput}
          onChange={(e) => setInvokeInput(e.target.value)}
          rows={4}
          spellCheck={false}
          style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem' }}
          aria-label="Input JSON da capacidade"
        />
        {invokeResult !== null && <JsonBlock value={invokeResult} />}
      </OpsSection>

      <OpsSection
        title="Servidor MCP"
        description={
          mcpInfo
            ? `${mcpInfo.server} · protocolo ${mcpInfo.protocolVersion} · ${mcpInfo.tools} ferramentas`
            : 'Transporte JSON-RPC do Control Plane.'
        }
        actions={
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {Object.entries(SAMPLE_MCP_REQUESTS).map(([label, payload]) => (
              <Button
                key={label}
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setMcpRequest(JSON.stringify(payload, null, 2))}
              >
                <Terminal size={11} /> {label}
              </Button>
            ))}
          </div>
        }
      >
        <textarea
          className="calmon-input"
          value={mcpRequest}
          onChange={(e) => setMcpRequest(e.target.value)}
          rows={6}
          spellCheck={false}
          style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem' }}
          aria-label="Payload JSON-RPC do MCP"
        />
        <div>
          <Button type="button"
            variant="secondary"
            size="sm" disabled={busy === 'mcp'} onClick={() => void handleMcp()}>
            <Server size={13} /> Chamar MCP
          </Button>
        </div>
        {mcpResult !== null && <JsonBlock value={mcpResult} />}
      </OpsSection>

      <OpsSection
        title={`Trace recente (${trace.length})`}
        description="Últimas execuções com status, ator, risco e latência."
      >
        {trace.length === 0 ? (
          <OpsEmpty>Sem execuções registradas.</OpsEmpty>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {trace.map((row, index) => (
              <div
                key={`${String(row.capabilityId)}-${index}`}
                style={{
                  display: 'flex',
                  gap: '8px',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  fontSize: '0.74rem',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '7px',
                  padding: '5px 8px',
                }}
              >
                <Activity size={11} />
                <code style={{ fontSize: '0.7rem' }}>{String(row.capabilityId || '—')}</code>
                <span className={`badge ${row.status === 'executed' ? 'badge-success' : 'badge-warning'}`}>
                  {String(row.status || '—')}
                </span>
                <span className="badge">{String(row.risk || '—')}</span>
                <span style={{ color: 'var(--text-muted)' }}>{String(row.durationMs || 0)} ms</span>
                <span style={{ color: 'var(--text-muted)' }}>{String(row.actor || '—')}</span>
              </div>
            ))}
          </div>
        )}
      </OpsSection>
    </div>
  );
};
