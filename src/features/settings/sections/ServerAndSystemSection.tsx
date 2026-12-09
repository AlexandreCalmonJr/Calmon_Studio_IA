import React, { lazy, Suspense, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Lock,
  Network,
  RefreshCw,
  Server,
  Terminal,
} from 'lucide-react';
import { PageHeader } from '../../../shared/layout/PageHeader';
import { notify } from '../../../shared/common/Toast';
import { emitAppEvent } from '../../../shared/state/appBus';
import { renderSettingToggle } from './settingsUiHelpers';
import { RuntimeMetricsPanel } from './RuntimeMetricsPanel';
import { Button } from '../../../components/ui';

const BrainServerHubView = lazy(() =>
  import('../../brain/BrainServerHubView').then((m) => ({ default: m.BrainServerHubView })),
);

export interface ServerAndSystemSectionProps {
  activeSubTab: 'server' | 'updates';
  serverSubMode: 'diagnostics' | 'brain_server';
  setServerSubMode: (mode: 'diagnostics' | 'brain_server') => void;
  onNavigate?: (tab: string) => void;
  onOpenServerLogs: () => void;
  canManagePacks?: boolean;
}

export const ServerAndSystemSection: React.FC<ServerAndSystemSectionProps> = ({
  activeSubTab,
  serverSubMode,
  setServerSubMode,
  onNavigate,
  onOpenServerLogs,
  canManagePacks = false,
}) => {
  const [serverHost, setServerHost] = useState<'127.0.0.1' | '0.0.0.0'>('127.0.0.1');
  const [serverPort, setServerPort] = useState(8000);
  const [jwtExpirationHours, setJwtExpirationHours] = useState(24);
  const [ollamaEndpoint, setOllamaEndpoint] = useState('http://localhost:11434');
  const [contextWindow, setContextWindow] = useState('8192');
  const [logLevel, setLogLevel] = useState<'INFO' | 'DEBUG' | 'WARNING' | 'ERROR'>('INFO');
  const [testingApi, setTestingApi] = useState(false);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [testingOllama, setTestingOllama] = useState(false);
  const [backingUpDb, setBackingUpDb] = useState(false);

  const [updateChannel, setUpdateChannel] = useState<'stable' | 'beta' | 'dev'>('stable');
  const [autoCheckUpdates, setAutoCheckUpdates] = useState(true);
  const [checkingUpdates, setCheckingUpdates] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/health', { credentials: 'include' })
      .then((res) => {
        if (!cancelled) setApiHealthy(res.ok);
      })
      .catch(() => {
        if (!cancelled) setApiHealthy(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleTestApi = async () => {
    setTestingApi(true);
    try {
      const res = await fetch('/health', { credentials: 'include' });
      setApiHealthy(res.ok);
      if (res.ok) {
        notify('Comunicação com a API FastAPI confirmada: Operacional (200 OK).', 'success');
      } else {
        notify(`A API respondeu com status ${res.status}`, 'warning');
      }
    } catch (e: any) {
      setApiHealthy(false);
      notify(`Erro ao conectar à API: ${e.message}`, 'error');
    } finally {
      setTestingApi(false);
    }
  };

  const handleTestOllama = async () => {
    setTestingOllama(true);
    try {
      const res = await fetch('/api/v1/models', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.detail || 'Ollama local indisponível ou em fallback.', 'warning');
        return;
      }
      const installed = Array.isArray(data.models) ? data.models.length : 0;
      const gateway = data.hybrid_gateway || {};
      const route = gateway.enabled ? `${gateway.provider} · ${gateway.model}` : 'Ollama local';
      notify(
        installed > 0
          ? `Runtime local respondendo — ${installed} modelo(s) instalado(s). Rota ativa: ${route}.`
          : `Runtime local respondendo, mas nenhum modelo instalado. Rota ativa: ${route}.`,
        installed > 0 ? 'success' : 'warning',
      );
    } catch {
      notify('Não foi possível conectar ao Ollama local.', 'warning');
    } finally {
      setTestingOllama(false);
    }
  };

  const handleBackupDb = async () => {
    setBackingUpDb(true);
    try {
      const res = await fetch('/api/v1/system/backup', { method: 'POST', credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        notify(`Backup do banco SQLite gerado com sucesso: ${data.backup_path || 'data/backups'}`, 'success');
      } else {
        notify(data.detail || 'Não foi possível gerar backup.', 'error');
      }
    } catch (e: any) {
      notify(`Erro ao gerar backup: ${e.message}`, 'error');
    } finally {
      setBackingUpDb(false);
    }
  };

  const handleExportDiagnostics = async () => {
    try {
      const response = await fetch('/api/v1/system/health/details', { credentials: 'include' });
      const details = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(details.detail || `O servidor respondeu ${response.status}`);
      }
      const report = {
        timestamp: new Date().toISOString(),
        source: '/api/v1/system/health/details',
        health: details,
      };
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `calmon-server-diagnostics-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify('Diagnóstico real do servidor exportado com sucesso.', 'success');
    } catch (e: any) {
      notify(`Não foi possível exportar o diagnóstico: ${e.message}`, 'error');
    }
  };

  const handleCheckUpdates = () => {
    setCheckingUpdates(false);
    notify(
      'A verificação de atualizações ainda não está disponível nesta instalação. Consulte o repositório para obter a versão mais recente.',
      'warning',
    );
  };

  if (activeSubTab === 'updates') {
    return (
      <>
        <PageHeader
          icon={<RefreshCw size={18} />}
          title="Atualizações do Sistema"
          subtitle="Calmon Studio v3.0.1 · O estado de atualização não é verificado automaticamente nesta instalação."
        />

        <section className="calmon-settings-card">
          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <CheckCircle2 size={15} color="#4ade80" />
                <strong className="calmon-tabular" style={{ fontSize: '0.92rem', color: 'var(--text-primary)' }}>
                  Versão Instalada: v3.0.1
                </strong>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>· Não verificado</span>
              </div>
              <div className="calmon-setting-row__desc">
                A verificação de releases ainda não está ligada ao backend. Consulte o repositório para confirmar atualizações.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              <Button
                type="button"
                onClick={handleCheckUpdates}
                disabled={checkingUpdates}
                variant="secondary"
                size="sm"
              >
                <RefreshCw size={13} className={checkingUpdates ? 'spin' : ''} />
                <span>{checkingUpdates ? 'Verificando…' : 'Verificar Atualizações'}</span>
              </Button>
            </div>
          </div>
        </section>

        <section className="calmon-settings-section">
          <h3 className="calmon-settings-section__title">Canal de Distribuição</h3>
          <div className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Canal de Atualização</div>
                <div className="calmon-setting-row__desc">
                  Escolha a frequência de recebimento de novos recursos.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                <select
                  aria-label="Canal de Atualização"
                  value={updateChannel}
                  onChange={(e) => setUpdateChannel(e.target.value as 'stable' | 'beta' | 'dev')}
                  className="calmon-select"
                  style={{ width: 'auto', minWidth: '190px' }}
                >
                  <option value="stable">Estável (Recomendado)</option>
                  <option value="beta">Beta (Acesso Antecipado)</option>
                  <option value="dev">Desenvolvedor (Canary)</option>
                </select>
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Verificar Automaticamente ao Iniciar</div>
                <div className="calmon-setting-row__desc">
                  Busca releases no repositório em segundo plano e notifica sobre novas versões.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  autoCheckUpdates,
                  () => setAutoCheckUpdates(!autoCheckUpdates),
                  'Verificar Automaticamente ao Iniciar',
                )}
              </div>
            </div>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      <PageHeader
        icon={<Server size={18} />}
        title="Servidor & Cérebro"
        subtitle="Diagnóstico da instância local (Node.js/SQLite) e gerenciamento do Cérebro & Dados."
        meta={[
          <span
            key="fastapi-status"
            className={`calmon-status-pill ${apiHealthy === false ? 'is-error' : 'is-ok'}`}
          >
            <span className="calmon-status-pill__dot" />
            {apiHealthy === null
              ? 'Backend: verificando…'
              : apiHealthy
                ? 'Backend Operacional'
                : 'Backend Indisponível'}
          </span>,
        ]}
        actions={
          <Button
            type="button"
            onClick={handleTestApi}
            disabled={testingApi}
            variant="secondary"
            size="sm"
          >
            <RefreshCw size={13} className={testingApi ? 'spin' : ''} />
            <span>{testingApi ? 'Testando…' : 'Testar Conexão'}</span>
          </Button>
        }
      />

      <div className="calmon-settings-tabs" role="tablist" aria-label="Modo de servidor e cérebro">
        <button
          type="button"
          role="tab"
          aria-selected={serverSubMode === 'diagnostics'}
          onClick={() => setServerSubMode('diagnostics')}
          className={`calmon-settings-tab-btn ${serverSubMode === 'diagnostics' ? 'is-active' : ''}`}
        >
          <Server size={14} />
          <span>Diagnóstico do Servidor</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={serverSubMode === 'brain_server'}
          onClick={() => setServerSubMode('brain_server')}
          className={`calmon-settings-tab-btn ${serverSubMode === 'brain_server' ? 'is-active' : ''}`}
        >
          <Database size={14} />
          <span>Cérebro &amp; Dados</span>
        </button>
      </div>

      {serverSubMode === 'brain_server' ? (
        <div className="calmon-settings-embedded">
          <Suspense
            fallback={
              <div className="calmon-settings-card" style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
                A carregar Cérebro &amp; Dados...
              </div>
            }
          >
            <BrainServerHubView onNavigate={onNavigate} canManagePacks={canManagePacks} />
          </Suspense>
        </div>
      ) : (
        <>
          <div className="calmon-callout calmon-callout--warning" role="note">
            Configuração somente leitura: bind, porta, expiração de sessão, runtime e nível de logs são definidos no arranque do backend por variáveis de ambiente ou arquivo de configuração. Reinicie o servidor para alterar esses parâmetros.
          </div>

          <section className="calmon-settings-section">
            <h3 className="calmon-settings-section__title">
              <Lock size={14} color="var(--accent-light)" />
              <span>Gestão de Acessos & Credenciais</span>
            </h3>

            <div className="calmon-settings-card">
              <div className="calmon-setting-row">
                <div className="calmon-setting-row__info">
                  <div className="calmon-setting-row__title">Gestão de Acessos & Usuários</div>
                  <div className="calmon-setting-row__desc">
                    Crie novas contas, redefina senhas de administrador e controle os tokens de acesso da instância.
                  </div>
                </div>
                <div className="calmon-setting-row__control">
                  <Button
                    type="button"
                    onClick={() => emitAppEvent('calmon:open-access-management')}
                    variant="secondary"
                    size="sm"
                  >
                    Gerir Acessos
                  </Button>
                </div>
              </div>

              <div className="calmon-setting-row">
                <div className="calmon-setting-row__info">
                  <div className="calmon-setting-row__title">Expiração de Sessão & Tokens JWT</div>
                  <div className="calmon-setting-row__desc">
                    Tempo de validade do cookie de autenticação segura antes de solicitar novo login.
                  </div>
                </div>
                <div className="calmon-setting-row__control">
                  <select
                    aria-label="Expiração de Sessão e Tokens JWT"
                    value={jwtExpirationHours}
                    onChange={(e) => setJwtExpirationHours(parseInt(e.target.value, 10))}
                    disabled
                    title="Definido no arranque do backend; não editável no dashboard."
                    className="calmon-select"
                    style={{ width: 'auto', minWidth: '170px' }}
                  >
                    <option value={8}>8 horas</option>
                    <option value={24}>24 horas (Padrão)</option>
                    <option value={168}>7 dias</option>
                    <option value={720}>30 dias</option>
                  </select>
                </div>
              </div>
            </div>
          </section>

          <section className="calmon-settings-section">
            <h3 className="calmon-settings-section__title">
              <Network size={14} color="var(--accent-light)" />
              <span>Conectividade, Portas & Rede</span>
            </h3>

            <div className="calmon-settings-card">
              <div className="calmon-setting-row">
                <div className="calmon-setting-row__info">
                  <div className="calmon-setting-row__title">Endereço de Bind da Instância</div>
                  <div className="calmon-setting-row__desc">
                    <code>127.0.0.1</code> aceita apenas conexões locais. <code>0.0.0.0</code> permite acesso de dispositivos na mesma rede Wi-Fi.
                  </div>
                </div>
                <div className="calmon-setting-row__control">
                  <select
                    aria-label="Endereço de Bind da Instância"
                    value={serverHost}
                    onChange={(e) => setServerHost(e.target.value as '127.0.0.1' | '0.0.0.0')}
                    disabled
                    title="Definido no arranque do backend; não editável no dashboard."
                    className="calmon-select"
                    style={{ width: 'auto', minWidth: '205px' }}
                  >
                    <option value="127.0.0.1">127.0.0.1 (Somente Local)</option>
                    <option value="0.0.0.0">0.0.0.0 (Rede Local / Android)</option>
                  </select>
                </div>
              </div>

              <div
                className="calmon-tabular"
                style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}
              >
                <div className="calmon-settings-subcard">
                  <label htmlFor="server-api-port" style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                    Porta da API FastAPI
                  </label>
                  <input
                    id="server-api-port"
                    type="number"
                    value={serverPort}
                    onChange={(e) => setServerPort(parseInt(e.target.value, 10) || 8000)}
                    readOnly
                    title="Definido no arranque do backend; não editável no dashboard."
                    className="calmon-input"
                    style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, minHeight: '32px', padding: '5px 8px' }}
                  />
                </div>
                <div className="calmon-settings-subcard">
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '6px' }}>
                    Porta do Dashboard Web
                  </span>
                  <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
                    5173
                  </div>
                </div>
                <div className="calmon-settings-subcard">
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '6px' }}>
                    WebSocket de Eventos
                  </span>
                  <div style={{ fontSize: '0.88rem', fontWeight: 600, color: '#4ade80', fontFamily: 'var(--font-mono)' }}>
                    /ws/events (Ativo)
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section className="calmon-settings-section">
            <h3 className="calmon-settings-section__title">
              <Database size={14} color="#4ade80" />
              <span>Banco de Dados SQLite & Armazenamento</span>
            </h3>

            <div className="calmon-settings-card">
              <div className="calmon-setting-row">
                <div className="calmon-setting-row__info">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <code style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                      data/calmon.db
                    </code>
                    <span style={{ fontSize: '0.74rem', fontWeight: 600, color: '#4ade80' }}>
                      WAL Mode Ativo
                    </span>
                  </div>
                  <div className="calmon-setting-row__desc">
                    Banco relacional com transações isoladas por conta, suporte a concorrência assíncrona e migrações automáticas.
                  </div>
                </div>
                <div className="calmon-setting-row__control">
                  <Button
                    type="button"
                    onClick={handleBackupDb}
                    disabled={backingUpDb}
                    variant="secondary"
                    size="sm"
                  >
                    <Download size={13} />
                    <span>{backingUpDb ? 'Gerando…' : 'Backup Físico'}</span>
                  </Button>
                </div>
              </div>
            </div>
          </section>

          <section className="calmon-settings-section">
            <h3 className="calmon-settings-section__title">
              <Cpu size={14} color="var(--accent-light)" />
              <span>Runtime de Inferência Local (Ollama)</span>
            </h3>

            <div className="calmon-settings-card">
              <div className="calmon-setting-row">
                <div className="calmon-setting-row__info">
                  <div className="calmon-setting-row__title">Endpoint do Servidor Ollama</div>
                  <div className="calmon-setting-row__desc">
                    URL do daemon Ollama local onde os modelos GGUF estão carregados.
                  </div>
                </div>
                <div className="calmon-setting-row__control" style={{ flexWrap: 'wrap' }}>
                  <input
                    aria-label="Endpoint do Servidor Ollama"
                    type="text"
                    value={ollamaEndpoint}
                    onChange={(e) => setOllamaEndpoint(e.target.value)}
                    readOnly
                    title="Configurado pelo backend; use Testar Ollama para verificar o runtime ativo."
                    className="calmon-input"
                    style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', width: '210px' }}
                  />
                  <Button
                    type="button"
                    onClick={handleTestOllama}
                    disabled={testingOllama}
                    variant="secondary"
                    size="sm"
                  >
                    <span>{testingOllama ? 'Verificando…' : 'Testar Ollama'}</span>
                  </Button>
                </div>
              </div>

              <div className="calmon-setting-row">
                <div className="calmon-setting-row__info">
                  <div className="calmon-setting-row__title">Janela de Contexto Padrão (Tokens)</div>
                  <div className="calmon-setting-row__desc">
                    Capacidade de memória e histórico que cada especialista mantém na sessão de raciocínio.
                  </div>
                </div>
                <div className="calmon-setting-row__control">
                  <select
                    aria-label="Janela de Contexto Padrão"
                    value={contextWindow}
                    onChange={(e) => setContextWindow(e.target.value)}
                    disabled
                    title="Configurado pelo backend; não editável no dashboard."
                    className="calmon-select"
                    style={{ width: 'auto', minWidth: '185px' }}
                  >
                    <option value="8192">8.192 tokens (Padrão)</option>
                    <option value="16384">16.384 tokens (Médio)</option>
                    <option value="32768">32.768 tokens (Longo)</option>
                  </select>
                </div>
              </div>
            </div>
          </section>

          <RuntimeMetricsPanel />

          <section className="calmon-settings-section">
            <h3 className="calmon-settings-section__title">
              <Terminal size={14} color="#fbbf24" />
              <span>Logs do Servidor & Diagnóstico</span>
            </h3>

            <div className="calmon-settings-card">
              <div className="calmon-setting-row">
                <div className="calmon-setting-row__info">
                  <div className="calmon-setting-row__title">Nível de Detalhe dos Logs (Verbosity)</div>
                  <div className="calmon-setting-row__desc">
                    Controle o nível de detalhe dos registros da API FastAPI no console e em disco.
                  </div>
                </div>
                <div className="calmon-setting-row__control" style={{ flexWrap: 'wrap' }}>
                  <select
                    aria-label="Nível de Detalhe dos Logs"
                    value={logLevel}
                    onChange={(e) => setLogLevel(e.target.value as 'INFO' | 'DEBUG' | 'WARNING' | 'ERROR')}
                    disabled
                    title="Definido no arranque do backend; não editável no dashboard."
                    className="calmon-select"
                    style={{ width: 'auto', minWidth: '115px' }}
                  >
                    <option value="DEBUG">DEBUG</option>
                    <option value="INFO">INFO</option>
                    <option value="WARNING">WARNING</option>
                    <option value="ERROR">ERROR</option>
                  </select>

                  <Button
                    type="button"
                    onClick={onOpenServerLogs}
                    variant="secondary"
                    size="sm"
                  >
                    <span>Ver Logs ao Vivo</span>
                  </Button>

                  <Button
                    type="button"
                    onClick={handleExportDiagnostics}
                    variant="secondary"
                    size="sm"
                  >
                    <Download size={13} />
                    <span>Exportar Diagnóstico</span>
                  </Button>
                </div>
              </div>
            </div>
          </section>
        </>
      )}
    </>
  );
};

