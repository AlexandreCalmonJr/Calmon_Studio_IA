import React, { useCallback, useState } from 'react';
import { Play, RefreshCw, Square, Terminal } from 'lucide-react';
import {
  fetchPythonSidecarStatus,
  startPythonSidecar,
  stopPythonSidecar,
  type PythonSidecarStatus,
} from '../../services/api/system';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';
import { usePollingWhileVisible } from '../../hooks/usePollingWhileVisible';

const STATE_LABELS: Record<PythonSidecarStatus['state'], string> = {
  disabled: 'Desativado',
  external: 'Externo',
  starting: 'Iniciando…',
  running: 'Rodando',
  unavailable: 'Indisponível',
  stopped: 'Parado',
};

const STATE_COLORS: Record<PythonSidecarStatus['state'], string> = {
  disabled: 'var(--text-muted)',
  external: '#3b82f6',
  starting: '#f59e0b',
  running: '#22c55e',
  unavailable: '#ef4444',
  stopped: 'var(--text-muted)',
};

function describeStatus(status: PythonSidecarStatus | null): string {
  if (!status) return 'Consultando o supervisor…';
  if (status.state === 'running') {
    return `Rodando em ${status.url}${status.pid ? ` · pid ${status.pid}` : ''}`;
  }
  if (status.state === 'external') {
    return `Já ativo em ${status.url} (iniciado fora do app)`;
  }
  if (status.state === 'starting') return 'Subindo o processo Python…';
  if (status.state === 'disabled') return 'Autostart desligado · inicie manualmente se precisar';
  if (status.state === 'unavailable') {
    return status.lastError || 'Python/uvicorn não encontrado neste ambiente';
  }
  return 'Parado · o app usa apenas o fallback (Edge Neural/voz nativa)';
}

export const PythonSidecarCard: React.FC = () => {
  const [status, setStatus] = useState<PythonSidecarStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchPythonSidecarStatus());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar o sidecar Python.');
    }
  }, []);

  // Status a cada 6 s; pausa com a página oculta e retoma ao voltar.
  usePollingWhileVisible(() => void refresh(), 6000, { immediate: true });

  const run = async (action: 'start' | 'stop') => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = action === 'start' ? await startPythonSidecar() : await stopPythonSidecar();
      setStatus(next);
      if (action === 'start') {
        notify(
          next.state === 'running' || next.state === 'external'
            ? 'Sidecar Python iniciado.'
            : 'Sidecar Python não conseguiu iniciar (veja o detalhe).',
          next.state === 'unavailable' ? 'error' : 'success'
        );
      } else {
        notify('Sidecar Python encerrado.', 'success');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao controlar o sidecar Python.';
      setError(message);
      notify(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const state = status?.state || 'unavailable';
  const canStart = !busy && state !== 'running' && state !== 'starting';
  const canStop = !busy && (state === 'running' || state === 'starting');

  return (
    <div className="calmon-settings-card">
      <div className="calmon-setting-row">
        <div className="calmon-setting-row__info">
          <div className="calmon-setting-row__title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Terminal size={14} />
            Servidor Python (sidecar)
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: 999,
                color: STATE_COLORS[state],
                border: `1px solid ${STATE_COLORS[state]}`,
              }}
            >
              {STATE_LABELS[state]}
            </span>
          </div>
          <div className="calmon-setting-row__desc">
            {describeStatus(status)}
            {status?.restarts ? ` · reinícios: ${status.restarts}` : ''}
          </div>
          {error && (
            <div className="calmon-setting-row__desc" style={{ color: 'var(--danger, #ef4444)' }}>
              {error}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Button
            type="button"
            onClick={() => void run('start')}
            disabled={!canStart}
            variant="secondary"
            size="xs"
            title="Iniciar o sidecar Python"
          >
            <Play size={12} /> Iniciar
          </Button>
          <Button
            type="button"
            onClick={() => void run('stop')}
            disabled={!canStop}
            variant="secondary"
            size="xs"
            title="Encerrar o sidecar Python"
          >
            <Square size={12} /> Parar
          </Button>
          <Button
            type="button"
            onClick={() => void refresh()}
            disabled={busy}
            variant="ghost"
            size="xs"
            title="Atualizar status"
          >
            <RefreshCw size={12} />
          </Button>
        </div>
      </div>
      <div className="calmon-setting-row">
        <div className="calmon-setting-row__desc">
          Roda junto com o Node ao iniciar o app. Habilita TTS local (Kokoro/Piper), embeddings ONNX
          (all-MiniLM-L6-v2), transcrição e ferramentas de hardware. Sem ele, o app continua funcionando
          com Edge Neural e voz nativa.
        </div>
      </div>
    </div>
  );
};
