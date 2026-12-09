import React, { useCallback, useEffect, useState } from 'react';
import { Mic, MicOff, PhoneCall, Radio, RefreshCw, Square } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  closeLiveSession,
  fetchLiveSessions,
  interruptLiveSession,
  openLiveSession,
  setLiveSessionMode,
  setLiveSessionMuted,
  type LiveSession,
} from '../../services/api/opsCenter';
import { formatDateTime, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

export const OpsLiveSessionsPanel: React.FC = () => {
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'live' | 'discreet' | 'focus'>('live');
  const [transport, setTransport] = useState<'webrtc' | 'websocket' | 'fallback'>('websocket');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchLiveSessions();
      setSessions(data.sessions || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao listar sessões.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, action: () => Promise<unknown>, message: string) => {
    setBusyId(id);
    try {
      await action();
      notify(message, 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha na ação da sessão.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection
        title="Sessões ao vivo"
        description="Abra uma sessão de transporte ao vivo, altere o modo e interrompa a fala."
        actions={
          <Button type="button"
            variant="secondary"
            size="sm" onClick={() => void load()}>
            <RefreshCw size={13} /> Atualizar
          </Button>
        }
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Modo
            <select
              className="calmon-input"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="live">live</option>
              <option value="discreet">discreet</option>
              <option value="focus">focus</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Transporte
            <select
              className="calmon-input"
              value={transport}
              onChange={(e) => setTransport(e.target.value as typeof transport)}
            >
              <option value="websocket">websocket</option>
              <option value="webrtc">webrtc</option>
              <option value="fallback">fallback</option>
            </select>
          </label>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() =>
              void act('new', () => openLiveSession({ mode, transport }), 'Sessão ao vivo aberta.')
            }
          >
            <PhoneCall size={13} /> Abrir sessão
          </Button>
        </div>
      </OpsSection>

      {loading ? (
        <OpsLoading label="Carregando sessões…" />
      ) : error ? (
        <OpsError message={error} />
      ) : (
        <OpsSection title={`Sessões (${sessions.length})`}>
          {sessions.length === 0 ? (
            <OpsEmpty>Nenhuma sessão ao vivo aberta.</OpsEmpty>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {sessions.map((session) => {
                const isMuted = session.status === 'muted';
                return (
                <li
                  key={session.id}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <Radio size={13} />
                    <code style={{ fontSize: '0.75rem' }}>{session.id}</code>
                    <span className="badge badge-info">{session.mode || 'live'}</span>
                    <span className="badge">{session.transport || '—'}</span>
                    <span className={`badge ${session.status === 'active' ? 'badge-success' : ''}`}>
                      {session.status}
                    </span>
                    {isMuted && <span className="badge badge-warning">mudo</span>}
                  </div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    Aberta em {formatDateTime(session.createdAt)}
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={busyId === session.id}
                      onClick={() =>
                        void act(
                          session.id,
                          () => setLiveSessionMuted(session.id, !isMuted),
                          isMuted ? 'Sessão ativada.' : 'Sessão silenciada.'
                        )
                      }
                    >
                      {isMuted ? <Mic size={12} /> : <MicOff size={12} />}
                      {isMuted ? 'Ativar' : 'Silenciar'}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={busyId === session.id}
                      onClick={() => void act(session.id, () => interruptLiveSession(session.id), 'Fala interrompida.')}
                    >
                      <Square size={12} /> Interromper
                    </Button>
                    <select
                      className="calmon-input"
                      value={session.mode || 'live'}
                      disabled={busyId === session.id}
                      onChange={(e) =>
                        void act(
                          session.id,
                          () => setLiveSessionMode(session.id, e.target.value as 'live' | 'discreet' | 'focus'),
                          'Modo atualizado.'
                        )
                      }
                      aria-label={`Modo da sessão ${session.id}`}
                    >
                      <option value="live">live</option>
                      <option value="discreet">discreet</option>
                      <option value="focus">focus</option>
                    </select>
                    <Button
                      type="button"
                      variant="danger-ghost"
                      size="sm"
                      disabled={busyId === session.id}
                      onClick={() => void act(session.id, () => closeLiveSession(session.id), 'Sessão encerrada.')}
                    >
                      Encerrar
                    </Button>
                  </div>
                </li>
                );
              })}
            </ul>
          )}
        </OpsSection>
      )}
    </div>
  );
};
