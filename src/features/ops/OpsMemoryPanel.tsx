import React, { useCallback, useEffect, useState } from 'react';
import { Eye, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  fetchControlContext,
  fetchMemorySummaries,
  redactControlText,
  snapshotControlContext,
  summarizeSession,
  type ControlContext,
  type MemorySummary,
} from '../../services/api/opsCenter';
import { formatDateTime, JsonBlock, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

export const OpsMemoryPanel: React.FC = () => {
  const [summaries, setSummaries] = useState<MemorySummary[]>([]);
  const [context, setContext] = useState<ControlContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [redactInput, setRedactInput] = useState('');
  const [redactResult, setRedactResult] = useState<unknown>(null);
  const [snapshotResult, setSnapshotResult] = useState<unknown>(null);
  const [sessionId, setSessionId] = useState('');
  const [turnsText, setTurnsText] = useState('');
  const [summarizeResult, setSummarizeResult] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summariesData, contextData] = await Promise.all([
        fetchMemorySummaries(20),
        fetchControlContext(),
      ]);
      setSummaries(summariesData.summaries || []);
      setContext(contextData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar memória e contexto.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRedact = async () => {
    if (!redactInput.trim()) return;
    setBusy('redact');
    try {
      setRedactResult(await redactControlText(redactInput));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao redigir.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleSummarize = async () => {
    if (!sessionId.trim()) return;
    setBusy('summarize');
    try {
      const turns = turnsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const match = /^(user|assistant)\s*:\s*(.+)$/i.exec(line);
          return match
            ? { role: match[1].toLowerCase() as 'user' | 'assistant', content: match[2] }
            : { role: 'user' as const, content: line };
        });
      setSummarizeResult(await summarizeSession({ session_id: sessionId.trim(), turns, force: true }));
      await load();
      notify('Sessão resumida.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao resumir.', 'error');
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <OpsLoading label="Carregando memória e contexto…" />;
  if (error) return <OpsError message={error} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection
        title="Contexto atual"
        description="Última captura de app, janela e texto usada pelo assistente."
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
              onClick={async () => {
                setBusy('snapshot');
                try {
                  const result = await snapshotControlContext({ app: 'calmon-studio', window_title: document.title });
                  setSnapshotResult(result);
                  notify('Contexto capturado.', 'success');
                  await load();
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Falha ao capturar contexto.', 'error');
                } finally {
                  setBusy(null);
                }
              }}
              disabled={busy === 'snapshot'}
            >
              <Eye size={13} /> Capturar agora
            </Button>
          </div>
        }
      >
        {context?.available ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{context.summary}</div>
            {context.snapshot && <JsonBlock value={context.snapshot} />}
          </div>
        ) : context ? (
          <OpsEmpty>{context.summary}</OpsEmpty>
        ) : (
          <OpsEmpty>Nenhum contexto capturado ainda.</OpsEmpty>
        )}
        {snapshotResult !== null && <JsonBlock value={snapshotResult} />}
      </OpsSection>

      <OpsSection title="Redigir PII" description="Remove dados sensíveis antes de enviar texto a um provedor.">
        <textarea
          className="calmon-input"
          value={redactInput}
          onChange={(e) => setRedactInput(e.target.value)}
          rows={3}
          placeholder="Cole CPF, e-mail, telefone ou token para redigir…"
        />
        <div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'redact' || !redactInput.trim()}
            onClick={() => void handleRedact()}
          >
            <ShieldCheck size={13} /> Redigir
          </Button>
        </div>
        {redactResult !== null && <JsonBlock value={redactResult} />}
      </OpsSection>

      <OpsSection
        title={`Resumos de sessão (${summaries.length})`}
        description="Memória longa persistida pelo Control Plane."
      >
        {summaries.length === 0 ? (
          <OpsEmpty>Nenhum resumo persistido.</OpsEmpty>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {summaries.map((item) => (
              <li
                key={item.sessionId}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '7px 9px',
                  fontSize: '0.78rem',
                }}
              >
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <code style={{ fontSize: '0.72rem' }}>{item.sessionId}</code>
                  {typeof item.turnCount === 'number' && <span className="badge">{item.turnCount} turnos</span>}
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    {formatDateTime(item.updatedAt)}
                  </span>
                </div>
                <div style={{ color: 'var(--text-secondary)' }}>{item.summary}</div>
              </li>
            ))}
          </ul>
        )}
      </OpsSection>

      <OpsSection title="Resumir sessão manualmente" description="Uma linha por turno: `user: …` ou `assistant: …`.">
        <input
          className="calmon-input"
          value={sessionId}
          onChange={(e) => setSessionId(e.target.value)}
          placeholder="session_id"
          aria-label="ID da sessão para resumir"
        />
        <textarea
          className="calmon-input"
          value={turnsText}
          onChange={(e) => setTurnsText(e.target.value)}
          rows={4}
          placeholder={'user: precisamos revisar o build\nassistant: vou checar os logs'}
        />
        <div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'summarize' || !sessionId.trim()}
            onClick={() => void handleSummarize()}
          >
            <Sparkles size={13} /> Resumir
          </Button>
        </div>
        {summarizeResult !== null && <JsonBlock value={summarizeResult} />}
      </OpsSection>
    </div>
  );
};
