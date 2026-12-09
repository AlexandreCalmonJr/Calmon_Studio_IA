import React, { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Clock, Plus, RefreshCw, Sparkles } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  configureProactivity,
  fetchProactivity,
  fetchProactivityQueue,
  queueProactiveCandidate,
  snoozeProactivity,
  tickProactivity,
  type ProactiveCandidate,
  type ProactivityStatus,
} from '../../services/api/opsCenter';
import { JsonBlock, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

export const OpsProactivityPanel: React.FC = () => {
  const [status, setStatus] = useState<ProactivityStatus | null>(null);
  const [queue, setQueue] = useState<{ candidates: ProactiveCandidate[]; preview: unknown } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [snoozeMinutes, setSnoozeMinutes] = useState(30);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statusData, queueData] = await Promise.all([fetchProactivity(), fetchProactivityQueue()]);
      setStatus(statusData);
      setQueue(queueData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar proatividade.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Parameters<typeof configureProactivity>[0], message: string) => {
    setBusy('save');
    try {
      await configureProactivity(patch);
      notify(message, 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao salvar.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleQueue = async () => {
    if (!title.trim()) return;
    setBusy('queue');
    try {
      await queueProactiveCandidate({ title: title.trim(), body: body.trim() || undefined });
      setTitle('');
      setBody('');
      notify('Sugestão enfileirada.', 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao enfileirar.', 'error');
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <OpsLoading label="Carregando proatividade…" />;
  if (error) return <OpsError message={error} />;
  if (!status) return <OpsEmpty>Proatividade indisponível.</OpsEmpty>;

  const prefs = status.preferences;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection
        title="Preferências"
        description="Controle quando o assistente pode sugerir ações proativamente."
        actions={
          <Button type="button"
            variant="secondary"
            size="sm" onClick={() => void load()}>
            <RefreshCw size={13} /> Atualizar
          </Button>
        }
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <span className={`badge ${prefs.enabled ? 'badge-success' : 'badge-warning'}`}>
            {prefs.enabled ? <Bell size={11} /> : <BellOff size={11} />}
            {prefs.enabled ? 'habilitada' : 'desabilitada'}
          </span>
          <span className="badge badge-info">decisão: {status.decision.reason}</span>
          {prefs.snoozed_until && <span className="badge">silenciada até {prefs.snoozed_until}</span>}
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Intervalo mínimo (min)
            <input
              type="number"
              className="calmon-input"
              min={1}
              max={1440}
              value={prefs.min_interval_minutes}
              onChange={(e) =>
                setStatus({ ...status, preferences: { ...prefs, min_interval_minutes: Number(e.target.value) } })
              }
              style={{ width: '120px' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Silêncio inicia (h)
            <input
              type="number"
              className="calmon-input"
              min={0}
              max={23}
              value={prefs.quiet_hours_start}
              onChange={(e) =>
                setStatus({ ...status, preferences: { ...prefs, quiet_hours_start: Number(e.target.value) } })
              }
              style={{ width: '90px' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Silêncio termina (h)
            <input
              type="number"
              className="calmon-input"
              min={0}
              max={23}
              value={prefs.quiet_hours_end}
              onChange={(e) =>
                setStatus({ ...status, preferences: { ...prefs, quiet_hours_end: Number(e.target.value) } })
              }
              style={{ width: '90px' }}
            />
          </label>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'save'}
            onClick={() =>
              void save(
                {
                  min_interval_minutes: prefs.min_interval_minutes,
                  quiet_hours_start: prefs.quiet_hours_start,
                  quiet_hours_end: prefs.quiet_hours_end,
                },
                'Preferências salvas.'
              )
            }
          >
            Salvar
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'save'}
            onClick={() => void save({ enabled: !prefs.enabled }, prefs.enabled ? 'Proatividade desligada.' : 'Proatividade ligada.')}
          >
            {prefs.enabled ? 'Desligar' : 'Ligar'}
          </Button>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Silenciar por (min)
            <input
              type="number"
              className="calmon-input"
              min={1}
              max={1440}
              value={snoozeMinutes}
              onChange={(e) => setSnoozeMinutes(Number(e.target.value))}
              style={{ width: '120px' }}
            />
          </label>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'snooze'}
            onClick={async () => {
              setBusy('snooze');
              try {
                await snoozeProactivity(snoozeMinutes);
                notify('Proatividade silenciada.', 'success');
                await load();
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao silenciar.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Clock size={13} /> Silenciar
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'tick'}
            onClick={async () => {
              setBusy('tick');
              try {
                const result = await tickProactivity();
                notify('Ciclo proativo executado.', 'success');
                setQueue((prev) => (prev ? { ...prev, preview: result } : prev));
                await load();
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha no ciclo.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Sparkles size={13} /> Executar ciclo
          </Button>
        </div>
      </OpsSection>

      <OpsSection title="Fila proativa" description="Sugestões manuais e candidatos gerados pelo sistema.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '1 1 220px' }}>
            Título
            <input
              className="calmon-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex.: revisar build noturno"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '2 1 280px' }}>
            Detalhe
            <input
              className="calmon-input"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Contexto opcional"
            />
          </label>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'queue' || !title.trim()}
            onClick={() => void handleQueue()}
          >
            <Plus size={13} /> Enfileirar
          </Button>
        </div>

        {queue && queue.candidates.length > 0 ? (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {queue.candidates.map((candidate) => (
              <li
                key={candidate.id}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '7px 9px',
                  fontSize: '0.78rem',
                }}
              >
                <strong>{candidate.title}</strong>
                {candidate.body && <div style={{ color: 'var(--text-muted)' }}>{candidate.body}</div>}
                {candidate.dueAt && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Vence em {candidate.dueAt}</div>
                )}
                {candidate.sentAt && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Enviada em {candidate.sentAt}</div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <OpsEmpty>Nenhuma sugestão na fila.</OpsEmpty>
        )}

        {queue?.preview != null && <JsonBlock value={queue.preview} />}
      </OpsSection>
    </div>
  );
};
