import React, { useState } from 'react';
import { Activity, Lock, PackageSearch, Play, Volume2 } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import { fetchGitHistory } from '../../services/api/workspace';
import {
  checkAllowedApp,
  clampSystemVolume,
  fetchLockCommand,
  fetchSystemDiagnostics,
  fetchWorkspaceSymbols,
  searchWinget,
  validateWinget,
} from '../../services/api/opsCenter';
import { JsonBlock, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

export const OpsSystemToolsPanel: React.FC = () => {
  const [busy, setBusy] = useState<string | null>(null);
  const [appName, setAppName] = useState('notepad');
  const [appResult, setAppResult] = useState<unknown>(null);
  const [volume, setVolume] = useState(50);
  const [volumeResult, setVolumeResult] = useState<unknown>(null);
  const [wingetQuery, setWingetQuery] = useState('');
  const [wingetResults, setWingetResults] = useState<Array<Record<string, unknown>>>([]);
  const [wingetId, setWingetId] = useState('');
  const [wingetValidation, setWingetValidation] = useState<unknown>(null);
  const [lockCommand, setLockCommand] = useState<unknown>(null);
  const [diagnostics, setDiagnostics] = useState<unknown>(null);
  const [symbolsPath, setSymbolsPath] = useState('');
  const [symbols, setSymbols] = useState<unknown>(null);
  const [gitProjectId, setGitProjectId] = useState('');
  const [gitHistory, setGitHistory] = useState<unknown>(null);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection title="Validar aplicativo" description="Confere se um executável está na allowlist de inicialização.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input className="calmon-input" value={appName} onChange={(e) => setAppName(e.target.value)} placeholder="Ex.: notepad" style={{ flex: '1 1 220px' }} />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'app' || !appName.trim()}
            onClick={async () => {
              setBusy('app');
              try {
                setAppResult(await checkAllowedApp(appName.trim()));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao validar app.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            Validar
          </Button>
        </div>
        {appResult !== null && <JsonBlock value={appResult} />}
      </OpsSection>

      <OpsSection title="Volume do sistema" description="Aplica o clamp seguro de volume (0–100).">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="range" min={0} max={100} value={volume} onChange={(e) => setVolume(Number(e.target.value))} aria-label="Volume" />
          <span className="calmon-tabular" style={{ fontFamily: 'var(--font-mono)' }}>{volume}%</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'volume'}
            onClick={async () => {
              setBusy('volume');
              try {
                setVolumeResult(await clampSystemVolume(volume));
                notify('Volume ajustado.', 'success');
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao ajustar volume.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Volume2 size={13} /> Aplicar
          </Button>
        </div>
        {volumeResult !== null && <JsonBlock value={volumeResult} />}
      </OpsSection>

      <OpsSection title="Winget" description="Busca pacotes e valida o identificador antes de instalar.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input className="calmon-input" value={wingetQuery} onChange={(e) => setWingetQuery(e.target.value)} placeholder="Ex.: vscode" style={{ flex: '1 1 220px' }} />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'winget' || !wingetQuery.trim()}
            onClick={async () => {
              setBusy('winget');
              try {
                const result = await searchWinget(wingetQuery.trim());
                setWingetResults(result.results || []);
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha na busca winget.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <PackageSearch size={13} /> Buscar
          </Button>
        </div>
        {wingetResults.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {wingetResults.slice(0, 10).map((item, index) => {
              const id = String(item.Id || item.id || '');
              return (
                <li
                  key={`${id}-${index}`}
                  style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.75rem' }}
                >
                  <code style={{ fontSize: '0.7rem' }}>{id || '—'}</code>
                  <span style={{ color: 'var(--text-muted)' }}>{String(item.Name || item.name || '')}</span>
                  {id && (
                    <Button type="button"
                      variant="ghost"
                      size="xs" onClick={() => setWingetId(id)}>
                      usar ID
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input className="calmon-input" value={wingetId} onChange={(e) => setWingetId(e.target.value)} placeholder="ID do pacote" style={{ flex: '1 1 220px' }} />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'validate' || !wingetId.trim()}
            onClick={async () => {
              setBusy('validate');
              try {
                setWingetValidation(await validateWinget(wingetId.trim()));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao validar pacote.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            Validar ID
          </Button>
        </div>
        {wingetValidation !== null && <JsonBlock value={wingetValidation} />}
      </OpsSection>

      <OpsSection title="Bloqueio e diagnóstico" description="Comando de lock da estação e diagnóstico Windows em modo usuário.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'lock'}
            onClick={async () => {
              setBusy('lock');
              try {
                setLockCommand(await fetchLockCommand());
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao obter comando.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Lock size={13} /> Comando de bloqueio
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'diagnostics'}
            onClick={async () => {
              setBusy('diagnostics');
              try {
                setDiagnostics(await fetchSystemDiagnostics());
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha no diagnóstico.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Activity size={13} /> Rodar diagnóstico
          </Button>
        </div>
        {lockCommand !== null && <JsonBlock value={lockCommand} />}
        {diagnostics !== null && <JsonBlock value={diagnostics} />}
      </OpsSection>

      <OpsSection title="Histórico Git do projeto" description="Commits recentes de um projeto do Workspace.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            className="calmon-input"
            value={gitProjectId}
            onChange={(e) => setGitProjectId(e.target.value)}
            placeholder="ID do projeto"
            style={{ flex: '1 1 260px' }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'git' || !gitProjectId.trim()}
            onClick={async () => {
              setBusy('git');
              try {
                setGitHistory(await fetchGitHistory(gitProjectId.trim()));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao carregar histórico Git.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Play size={13} /> Carregar histórico
          </Button>
        </div>
        {gitHistory !== null && <JsonBlock value={gitHistory} />}
      </OpsSection>

      <OpsSection title="Símbolos do workspace" description="Índice de símbolos via worker Python (fallback local).">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            className="calmon-input"
            value={symbolsPath}
            onChange={(e) => setSymbolsPath(e.target.value)}
            placeholder="Caminho relativo do projeto (opcional)"
            style={{ flex: '1 1 260px' }}
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'symbols'}
            onClick={async () => {
              setBusy('symbols');
              try {
                setSymbols(await fetchWorkspaceSymbols(symbolsPath.trim() ? { project_path: symbolsPath.trim() } : {}));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao indexar símbolos.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Play size={13} /> Indexar
          </Button>
        </div>
        {symbols !== null && <JsonBlock value={symbols} />}
      </OpsSection>
    </div>
  );
};
