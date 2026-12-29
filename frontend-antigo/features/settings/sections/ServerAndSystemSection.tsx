import React, { lazy, Suspense, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  RefreshCw,
  Server,
  Terminal,
} from 'lucide-react';
import { Alert, Button, Segmented, Switch } from '../../../components/ui';
import { FormField, Grid, PageHeader, Section, Toolbar } from '../../../components/ui/layout';
import { notify } from '../../../shared/common/Toast';
import { emitAppEvent } from '../../../shared/state/appBus';
import { RuntimeMetricsPanel } from './RuntimeMetricsPanel';
import styles from './ServerAndSystemSection.module.css';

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
          icon={<RefreshCw size={18} aria-hidden />}
          title="Atualizações do Sistema"
          subtitle="Calmon Studio v3.0.1 · O estado de atualização não é verificado automaticamente nesta instalação."
        />

        <Section panel title="Versão instalada" subtitle="Distribuição atual do Calmon Studio.">
          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.versionLine}>
                <CheckCircle2 size={15} aria-hidden className={styles.successIcon} />
                <strong className={styles.versionValue}>Versão Instalada: v3.0.1</strong>
                <span className={styles.versionNote}>· Não verificado</span>
              </span>
              <span className={styles.rowDesc}>
                A verificação de releases ainda não está ligada ao backend. Consulte o repositório para
                confirmar atualizações.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Button
                type="button"
                onClick={handleCheckUpdates}
                disabled={checkingUpdates}
                variant="secondary"
                size="sm"
              >
                <RefreshCw size={13} className={checkingUpdates ? 'spin' : ''} aria-hidden />
                <span>{checkingUpdates ? 'Verificando…' : 'Verificar Atualizações'}</span>
              </Button>
            </div>
          </div>
        </Section>

        <Section title="Canal de Distribuição" subtitle="Frequência de recebimento de novos recursos.">
          <FormField id="updates-channel" label="Canal de Atualização" hint="Escolha a frequência de recebimento de novos recursos.">
            <select
              id="updates-channel"
              value={updateChannel}
              onChange={(e) => setUpdateChannel(e.target.value as 'stable' | 'beta' | 'dev')}
              className="ds-control"
            >
              <option value="stable">Estável (Recomendado)</option>
              <option value="beta">Beta (Acesso Antecipado)</option>
              <option value="dev">Desenvolvedor (Canary)</option>
            </select>
          </FormField>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Verificar Automaticamente ao Iniciar</span>
              <span className={styles.rowDesc}>
                Busca releases no repositório em segundo plano e notifica sobre novas versões.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={autoCheckUpdates}
                onChange={() => setAutoCheckUpdates(!autoCheckUpdates)}
                aria-label="Verificar Automaticamente ao Iniciar"
              />
            </div>
          </div>
        </Section>
      </>
    );
  }

  return (
    <>
      <PageHeader
        icon={<Server size={18} aria-hidden />}
        title="Servidor & Cérebro"
        subtitle="Diagnóstico da instância local (Node.js/SQLite) e gerenciamento do Cérebro & Dados."
        meta={[
          <span key="backend-status" className={styles.statusPill} data-state={apiHealthy === false ? 'error' : 'ok'}>
            <span className={styles.statusDot} aria-hidden />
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
            <RefreshCw size={13} className={testingApi ? 'spin' : ''} aria-hidden />
            <span>{testingApi ? 'Testando…' : 'Testar Conexão'}</span>
          </Button>
        }
      />

      <div className={styles.modeTabs}>
        <Segmented
          aria-label="Modo de servidor e cérebro"
          size="sm"
          value={serverSubMode}
          onChange={setServerSubMode}
          options={[
            { id: 'diagnostics', label: 'Diagnóstico do Servidor', icon: <Server size={14} aria-hidden /> },
            { id: 'brain_server', label: 'Cérebro & Dados', icon: <Database size={14} aria-hidden /> },
          ]}
        />
      </div>

      {serverSubMode === 'brain_server' ? (
        <div className={styles.embedded}>
          <Suspense
            fallback={
              <p role="status" className={styles.fallback}>
                A carregar Cérebro &amp; Dados...
              </p>
            }
          >
            <BrainServerHubView onNavigate={onNavigate} canManagePacks={canManagePacks} />
          </Suspense>
        </div>
      ) : (
        <>
          <Alert tone="warning" title="Configuração somente leitura">
            Bind, porta, expiração de sessão, runtime e nível de logs são definidos no arranque do
            backend por variáveis de ambiente ou arquivo de configuração. Reinicie o servidor para
            alterar esses parâmetros.
          </Alert>

          <Section title="Gestão de Acessos & Credenciais" subtitle="Contas, senhas e tokens da instância.">
            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Gestão de Acessos & Usuários</span>
                <span className={styles.rowDesc}>
                  Crie novas contas, redefina senhas de administrador e controle os tokens de acesso da instância.
                </span>
              </div>
              <div className={styles.rowControl}>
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

            <FormField
              id="server-jwt-expiration"
              label="Expiração de Sessão & Tokens JWT"
              hint="Tempo de validade do cookie de autenticação segura antes de solicitar novo login."
            >
              <select
                id="server-jwt-expiration"
                value={jwtExpirationHours}
                onChange={(e) => setJwtExpirationHours(parseInt(e.target.value, 10))}
                disabled
                title="Definido no arranque do backend; não editável no dashboard."
                className="ds-control"
              >
                <option value={8}>8 horas</option>
                <option value={24}>24 horas (Padrão)</option>
                <option value={168}>7 dias</option>
                <option value={720}>30 dias</option>
              </select>
            </FormField>
          </Section>

          <Section title="Conectividade, Portas & Rede" subtitle="Endereço de bind e portas locais da instância.">
            <FormField
              id="server-bind-host"
              label="Endereço de Bind da Instância"
              hint="127.0.0.1 aceita apenas conexões locais. 0.0.0.0 permite acesso de dispositivos na mesma rede Wi-Fi."
            >
              <select
                id="server-bind-host"
                value={serverHost}
                onChange={(e) => setServerHost(e.target.value as '127.0.0.1' | '0.0.0.0')}
                disabled
                title="Definido no arranque do backend; não editável no dashboard."
                className="ds-control"
              >
                <option value="127.0.0.1">127.0.0.1 (Somente Local)</option>
                <option value="0.0.0.0">0.0.0.0 (Rede Local / Android)</option>
              </select>
            </FormField>

            <Grid minItemWidth="panel" gap="md">
              <FormField id="server-api-port" label="Porta da API FastAPI">
                <input
                  id="server-api-port"
                  type="number"
                  value={serverPort}
                  onChange={(e) => setServerPort(parseInt(e.target.value, 10) || 8000)}
                  readOnly
                  title="Definido no arranque do backend; não editável no dashboard."
                  className="ds-control"
                />
              </FormField>
              <div className={styles.infoCard}>
                <span className={styles.infoLabel}>Porta do Dashboard Web</span>
                <span className={styles.infoValue}>5173</span>
              </div>
              <div className={styles.infoCard}>
                <span className={styles.infoLabel}>WebSocket de Eventos</span>
                <span className={styles.infoValue}>/ws/events (Ativo)</span>
              </div>
            </Grid>
          </Section>

          <Section title="Banco de Dados SQLite & Armazenamento" subtitle="Persistência local e backup físico.">
            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.versionLine}>
                  <code className={styles.code}>data/calmon.db</code>
                  <span className={styles.successText}>WAL Mode Ativo</span>
                </span>
                <span className={styles.rowDesc}>
                  Banco relacional com transações isoladas por conta, suporte a concorrência assíncrona
                  e migrações automáticas.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Button
                  type="button"
                  onClick={handleBackupDb}
                  disabled={backingUpDb}
                  variant="secondary"
                  size="sm"
                >
                  <Download size={13} aria-hidden />
                  <span>{backingUpDb ? 'Gerando…' : 'Backup Físico'}</span>
                </Button>
              </div>
            </div>
          </Section>

          <Section title="Runtime de Inferência Local (Ollama)" subtitle="Daemon local e janela de contexto.">
            <FormField
              id="server-ollama-endpoint"
              label="Endpoint do Servidor Ollama"
              hint="URL do daemon Ollama local onde os modelos GGUF estão carregados."
            >
              <input
                id="server-ollama-endpoint"
                type="text"
                value={ollamaEndpoint}
                onChange={(e) => setOllamaEndpoint(e.target.value)}
                readOnly
                title="Configurado pelo backend; use Testar Ollama para verificar o runtime ativo."
                className="ds-control"
              />
            </FormField>

            <Toolbar label="Ações do runtime local">
              <Button
                type="button"
                onClick={handleTestOllama}
                disabled={testingOllama}
                variant="secondary"
                size="sm"
              >
                <span>{testingOllama ? 'Verificando…' : 'Testar Ollama'}</span>
              </Button>
            </Toolbar>

            <FormField
              id="server-context-window"
              label="Janela de Contexto Padrão (Tokens)"
              hint="Capacidade de memória e histórico que cada especialista mantém na sessão de raciocínio."
            >
              <select
                id="server-context-window"
                value={contextWindow}
                onChange={(e) => setContextWindow(e.target.value)}
                disabled
                title="Configurado pelo backend; não editável no dashboard."
                className="ds-control"
              >
                <option value="8192">8.192 tokens (Padrão)</option>
                <option value="16384">16.384 tokens (Médio)</option>
                <option value="32768">32.768 tokens (Longo)</option>
              </select>
            </FormField>
          </Section>

          <RuntimeMetricsPanel />

          <Section title="Logs do Servidor & Diagnóstico" subtitle="Verbosity e exportação de evidências.">
            <FormField
              id="server-log-level"
              label="Nível de Detalhe dos Logs (Verbosity)"
              hint="Controle o nível de detalhe dos registros da API FastAPI no console e em disco."
            >
              <select
                id="server-log-level"
                value={logLevel}
                onChange={(e) => setLogLevel(e.target.value as 'INFO' | 'DEBUG' | 'WARNING' | 'ERROR')}
                disabled
                title="Definido no arranque do backend; não editável no dashboard."
                className="ds-control"
              >
                <option value="DEBUG">DEBUG</option>
                <option value="INFO">INFO</option>
                <option value="WARNING">WARNING</option>
                <option value="ERROR">ERROR</option>
              </select>
            </FormField>

            <Toolbar label="Ações de logs e diagnóstico">
              <Button type="button" onClick={onOpenServerLogs} variant="secondary" size="sm">
                <Terminal size={13} aria-hidden />
                <span>Ver Logs ao Vivo</span>
              </Button>
              <Button type="button" onClick={handleExportDiagnostics} variant="secondary" size="sm">
                <Download size={13} aria-hidden />
                <span>Exportar Diagnóstico</span>
              </Button>
            </Toolbar>
          </Section>
        </>
      )}
    </>
  );
};
