import React, { useCallback, useEffect, useState } from 'react';
import { CheckCheck, Plus, Play, RefreshCw, Send, X, Workflow } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import { fetchAgents } from '../../services/api/agents';
import type { AgentInfo } from '../../types';
import {
  ackAutomationOutboxItem,
  decideAutomation,
  fetchAutomationOutbox,
  fetchAutomationRuns,
  fetchAutomations,
  runAutomation,
  type AutomationItem,
  type AutomationOutboxItem,
  type AutomationOutboxStatus,
  type AutomationRun,
} from '../../services/api/opsCenter';
import { formatDateTime, JsonBlock, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

const TRIGGER_TYPES = ['cron', 'manual', 'webhook', 'evento'] as const;

function newAutomationDraft() {
  return {
    id: `auto_${Date.now().toString(36)}`,
    triggerType: 'cron' as (typeof TRIGGER_TYPES)[number],
    actionPt: '',
    agentId: '',
  };
}

export const OpsAutomationsPanel: React.FC = () => {
  const [automations, setAutomations] = useState<AutomationItem[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [outbox, setOutbox] = useState<AutomationOutboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [draft, setDraft] = useState(newAutomationDraft);
  const [installedAgents, setInstalledAgents] = useState<AgentInfo[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [automationsData, runsData, outboxData] = await Promise.all([
        fetchAutomations(),
        fetchAutomationRuns(),
        fetchAutomationOutbox(),
      ]);
      setAutomations(automationsData.automations || []);
      setRuns(runsData.runs || []);
      setOutbox(outboxData.actions || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar automações.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    fetchAgents()
      .then((list) => setInstalledAgents(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, []);

  const handleRun = async (id: string) => {
    setBusyId(id);
    try {
      const outcome = await runAutomation(id);
      const execution = (outcome as { execution?: { status?: string; summaryPt?: string } }).execution;
      notify(execution?.summaryPt || 'Automação executada.', execution?.status === 'failed' ? 'error' : 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao executar automação.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async () => {
    if (!draft.id.trim() || !draft.actionPt.trim()) {
      notify('Informe um ID e a ação da automação.', 'warning');
      return;
    }
    setBusyId('create');
    try {
      const result = await decideAutomation({
        id: draft.id.trim(),
        decision: 'approve',
        triggerType: draft.triggerType,
        actionPt: draft.actionPt.trim(),
      });
      if (draft.agentId) {
        try {
          localStorage.setItem(`calmon_automation_agent_${draft.id.trim()}`, draft.agentId);
        } catch {}
      }
      notify(result.messagePt || 'Automação autorizada e registrada.', 'success');
      setDraft(newAutomationDraft());
      setShowCreate(false);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao criar automação.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleAck = async (id: string, status: AutomationOutboxStatus) => {
    setBusyId(`outbox:${id}`);
    try {
      await ackAutomationOutboxItem(id, status);
      notify(status === 'failed' ? 'Ação marcada como falha.' : 'Ação confirmada.', 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao confirmar ação.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <OpsLoading label="Carregando automações…" />;
  if (error) return <OpsError message={error} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection
        title={`Automações (${automations.length})`}
        description="Regras aprovadas no HUD/Chat. Só automações aprovadas podem ser executadas manualmente."
        actions={
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setShowCreate((value) => !value)}
            >
              <Plus size={13} /> {showCreate ? 'Fechar' : 'Nova'}
            </Button>
            <Button type="button"
              variant="secondary"
              size="sm" onClick={() => void load()}>
              <RefreshCw size={13} /> Atualizar
            </Button>
          </div>
        }
      >
        {showCreate && (
          <div
            style={{
              border: '1px solid var(--border-subtle)',
              borderRadius: '8px',
              padding: '10px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ fontSize: '0.75rem', fontWeight: 600 }}>Criar automação aprovada</div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '1 1 220px' }}>
                ID
                <input
                  className="calmon-input"
                  value={draft.id}
                  onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                  placeholder="auto_minha_regra"
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '0 1 160px' }}>
                Gatilho
                <select
                  className="calmon-input"
                  value={draft.triggerType}
                  onChange={(e) =>
                    setDraft({ ...draft, triggerType: e.target.value as (typeof TRIGGER_TYPES)[number] })
                  }
                >
                  {TRIGGER_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '1 1 220px' }}>
              Agente responsável (opcional)
              <select
                className="calmon-input"
                value={draft.agentId}
                onChange={(e) => setDraft({ ...draft, agentId: e.target.value })}
              >
                <option value="">Nenhum</option>
                {installedAgents.map((ag) => (
                  <option key={ag.role} value={ag.role}>
                    {ag.name || ag.role}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
              Ação (em português)
              <textarea
                className="calmon-input"
                rows={3}
                value={draft.actionPt}
                onChange={(e) => setDraft({ ...draft, actionPt: e.target.value })}
                placeholder="Toda sexta às 18h, resumir as notas da semana."
              />
            </label>
            <div style={{ display: 'flex', gap: '6px' }}>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={busyId === 'create'}
                onClick={() => void handleCreate()}
              >
                {busyId === 'create' ? 'Salvando…' : 'Autorizar automação'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShowCreate(false);
                  setDraft(newAutomationDraft());
                }}
              >
                <X size={12} /> Cancelar
              </Button>
            </div>
          </div>
        )}

        {automations.length === 0 ? (
          <OpsEmpty>
            Nenhuma automação registrada. Aprove uma sugestão no Assistente/Chat ou crie uma acima.
          </OpsEmpty>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {automations.map((automation) => (
              <li
                key={automation.id}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '8px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <Workflow size={13} />
                  <code style={{ fontSize: '0.72rem' }}>{automation.id}</code>
                  <span className={`badge ${automation.status === 'approved' ? 'badge-success' : 'badge-warning'}`}>
                    {automation.status}
                  </span>
                  <span className="badge">{automation.trigger_type}</span>
                  {(() => {
                    let agentId = '';
                    try {
                      agentId = localStorage.getItem(`calmon_automation_agent_${automation.id}`) || '';
                    } catch {}
                    const agent = installedAgents.find((a) => a.role === agentId);
                    return agent ? <span className="badge">{agent.name || agent.role}</span> : null;
                  })()}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  {automation.rule_text || 'Sem descrição da regra.'}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                  Última execução: {formatDateTime(automation.last_run_at)} · Decidida em{' '}
                  {formatDateTime(automation.decided_at)}
                </div>
                <div>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={automation.status !== 'approved' || busyId === automation.id}
                    onClick={() => void handleRun(automation.id)}
                  >
                    <Play size={12} /> Executar agora
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </OpsSection>

      <OpsSection
        title={`Outbox de dispositivo (${outbox.length})`}
        description="Ações aguardando execução pelo HUD/desktop. Confirme o resultado de cada uma."
      >
        {outbox.length === 0 ? (
          <OpsEmpty>Nenhuma ação pendente na outbox.</OpsEmpty>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {outbox.map((action) => (
              <li
                key={action.id}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '8px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <Send size={13} />
                  <code style={{ fontSize: '0.72rem' }}>{action.id}</code>
                  <span className="badge badge-warning">{action.actionKind}</span>
                  <span className="badge">{action.automationId || 'sem automação'}</span>
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    {formatDateTime(action.createdAt)}
                  </span>
                </div>
                {action.payload && <JsonBlock value={action.payload} />}
                {action.payload && typeof (action.payload as any).error === 'string' && (
                  <div style={{ fontSize: '0.72rem', color: '#f87171' }}>
                    Erro: {(action.payload as any).error}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={busyId === `outbox:${action.id}`}
                    onClick={() => void handleAck(action.id, 'delivered')}
                  >
                    <Send size={11} /> Marcar entregue
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="xs"
                    disabled={busyId === `outbox:${action.id}`}
                    onClick={() => void handleAck(action.id, 'acked')}
                  >
                    <CheckCheck size={11} /> Confirmar execução
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busyId === `outbox:${action.id}`}
                    onClick={() => void handleAck(action.id, 'failed')}
                  >
                    <X size={11} /> Falhou
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </OpsSection>

      <OpsSection title={`Execuções recentes (${runs.length})`}>
        {runs.length === 0 ? (
          <OpsEmpty>Nenhuma execução registrada.</OpsEmpty>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.74rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
                <th style={{ padding: '4px 6px' }}>Quando</th>
                <th style={{ padding: '4px 6px' }}>Automação</th>
                <th style={{ padding: '4px 6px' }}>Status</th>
                <th style={{ padding: '4px 6px' }}>Resumo</th>
                <th style={{ padding: '4px 6px' }}>Ação</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '5px 6px', whiteSpace: 'nowrap' }}>{formatDateTime(run.fired_at)}</td>
                  <td style={{ padding: '5px 6px' }}>
                    <code style={{ fontSize: '0.7rem' }}>{run.automation_id}</code>
                  </td>
                  <td style={{ padding: '5px 6px' }}>
                    <span className={`badge ${run.status === 'failed' ? 'badge-danger' : 'badge-success'}`}>
                      {run.status}
                    </span>
                  </td>
                  <td style={{ padding: '5px 6px' }}>{run.summary_pt || run.action_kind}</td>
                  <td style={{ padding: '5px 6px' }}>
                    <Button type="button" variant="ghost" size="xs" onClick={() => void handleRun(run.automation_id)} disabled={busyId === run.automation_id}>
                      Reexecutar
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </OpsSection>
    </div>
  );
};
