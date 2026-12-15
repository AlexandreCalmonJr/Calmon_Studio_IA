import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Cpu, Power } from 'lucide-react';
import { Alert, Badge, Button, Segmented, Switch } from '../../../components/ui';
import { PageHeader, Section, Toolbar } from '../../../components/ui/layout';
import { notify } from '../../../shared/common/Toast';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import {
  DOCK_MINIMIZED_UPDATED_EVENT,
  SIDEBAR_HIDDEN_UPDATED_EVENT,
  loadDockMinimized,
  loadSidebarHidden,
  saveDockMinimized,
  saveSidebarHidden,
} from '../../../services/system/navigationShell';
import { KeyVaultManager } from '../../models/KeyVaultManager';
import { ThirdPartyApiKeysCard } from '../ThirdPartyApiKeysCard';
import { PythonSidecarCard } from '../PythonSidecarCard';
import styles from './ModelsAndBehaviorSection.module.css';

const ModelManagerView = lazy(() =>
  import('../../models/ModelManagerView').then((m) => ({ default: m.ModelManagerView })),
);

export interface ModelsAndBehaviorSectionProps {
  activeSubTab: 'providers' | 'behavior' | 'computer';
  providersSubMode: 'models' | 'keys' | 'keyvault';
  setProvidersSubMode: (mode: 'models' | 'keys' | 'keyvault') => void;
  onNavigate?: (tab: string) => void;
}

export const ModelsAndBehaviorSection: React.FC<ModelsAndBehaviorSectionProps> = ({
  activeSubTab,
  providersSubMode,
  setProvidersSubMode,
  onNavigate,
}) => {
  const [testingOllama, setTestingOllama] = useState(false);
  const [launchOnStartup, setLaunchOnStartup] = useState(true);
  const [minimizeToTray, setMinimizeToTray] = useState(true);

  const [dynamicIslandEnabled, setDynamicIslandEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(getAccountStorageKey('calmon_pref_dynamic_island'));
      return v !== null ? v !== 'false' : true;
    } catch {
      return true;
    }
  });
  const [agentDockEnabled, setAgentDockEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(getAccountStorageKey('calmon_pref_agent_dock'));
      return v !== null ? v !== 'false' : true;
    } catch {
      return true;
    }
  });
  const [sidebarHiddenPref, setSidebarHiddenPref] = useState<boolean>(() => loadSidebarHidden());
  const [dockMinimizedPref, setDockMinimizedPref] = useState<boolean>(() => loadDockMinimized());

  useEffect(() => {
    const syncLayout = () => {
      try {
        const dockVal = localStorage.getItem(getAccountStorageKey('calmon_pref_agent_dock'));
        setAgentDockEnabled(dockVal !== null ? dockVal !== 'false' : true);
      } catch {}
      setSidebarHiddenPref(loadSidebarHidden());
      setDockMinimizedPref(loadDockMinimized());
    };
    window.addEventListener('calmon_ui_preferences_changed', syncLayout);
    window.addEventListener(SIDEBAR_HIDDEN_UPDATED_EVENT, syncLayout);
    window.addEventListener(DOCK_MINIMIZED_UPDATED_EVENT, syncLayout);
    return () => {
      window.removeEventListener('calmon_ui_preferences_changed', syncLayout);
      window.removeEventListener(SIDEBAR_HIDDEN_UPDATED_EVENT, syncLayout);
      window.removeEventListener(DOCK_MINIMIZED_UPDATED_EVENT, syncLayout);
    };
  }, []);

  const handleToggleIsland = () => {
    const nextVal = !dynamicIslandEnabled;
    setDynamicIslandEnabled(nextVal);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_pref_dynamic_island'), String(nextVal));
      window.dispatchEvent(new Event('calmon_ui_preferences_changed'));
    } catch {}
    notify(`Dynamic Island ${nextVal ? 'ativada' : 'ocultada'}.`, 'info');
  };

  const handleToggleDock = () => {
    const nextVal = !agentDockEnabled;
    setAgentDockEnabled(nextVal);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_pref_agent_dock'), String(nextVal));
      window.dispatchEvent(new Event('calmon_ui_preferences_changed'));
    } catch {}
    notify(`Dock macOS ${nextVal ? 'ativado' : 'ocultado'}.`, 'info');
  };

  const handleToggleSidebarHiddenPref = () => {
    const nextVal = saveSidebarHidden(!sidebarHiddenPref);
    setSidebarHiddenPref(nextVal);
    notify(
      nextVal
        ? 'Modo Dock Puro ativado (barra lateral oculta).'
        : 'Barra lateral flutuante restaurada.',
      'info',
    );
  };

  const handleToggleDockMinimizedPref = () => {
    const nextVal = saveDockMinimized(!dockMinimizedPref);
    setDockMinimizedPref(nextVal);
    notify(
      nextVal
        ? 'Dock macOS recolhido para pílula discreta.'
        : 'Dock macOS expandido no rodapé.',
      'info',
    );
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

  if (activeSubTab === 'providers') {
    return (
      <>
        <PageHeader
          icon={<Cpu size={18} aria-hidden />}
          title="Modelos & Provedores de IA"
          subtitle="Configure chaves de API (OpenAI, Anthropic, Gemini, DeepSeek, Groq), Ollama local e hardware."
          actions={
            <Segmented
              aria-label="Sub-seções de Modelos e Provedores"
              size="sm"
              value={providersSubMode}
              onChange={setProvidersSubMode}
              options={[
                { id: 'models', label: 'Modelos & Hardware' },
                { id: 'keys', label: 'Provedores & API Keys' },
                { id: 'keyvault', label: 'Cofre de Chaves' },
              ]}
            />
          }
        />

        {providersSubMode === 'keys' && (
          <>
            <Section panel title="Runtimes Locais" subtitle="Daemon local de inferência.">
              <div className={styles.row}>
                <div className={styles.rowInfo}>
                  <span className={styles.rowTitle}>Ollama Local Daemon</span>
                  <span className={styles.rowDesc}>
                    <code className={styles.code}>http://localhost:11434</code> · Modelos locais gerenciados
                    na aba Modelos &amp; Hardware
                  </span>
                </div>
                <div className={styles.rowControl}>
                  <Button
                    type="button"
                    onClick={handleTestOllama}
                    disabled={testingOllama}
                    variant="secondary"
                    size="xs"
                  >
                    {testingOllama ? 'Verificando…' : 'Verificar Runtime'}
                  </Button>
                </div>
              </div>
            </Section>

            <Section title="Python Worker / Sidecar de Voz & Embeddings">
              <PythonSidecarCard />
            </Section>

            <Section title="Chaves de API de Terceiros (Anthropic, OpenAI, DeepSeek, Groq)">
              <ThirdPartyApiKeysCard />
            </Section>
          </>
        )}

        {providersSubMode === 'keyvault' && (
          <Section title="Cofre de Chaves (KeyVault)">
            <KeyVaultManager />
          </Section>
        )}

        {providersSubMode === 'models' && (
          <Section>
            <Suspense fallback={<Alert tone="info">A carregar Modelos &amp; Hardware...</Alert>}>
              <ModelManagerView embedded />
            </Suspense>
          </Section>
        )}
      </>
    );
  }

  if (activeSubTab === 'behavior') {
    return (
      <>
        <PageHeader
          icon={<Power size={18} aria-hidden />}
          title="Comportamento, Dock & Island"
          subtitle="Configure o Dock flutuante, Dynamic Island, barra lateral e comportamento do aplicativo."
        />

        <Section panel title="Navegação & Dock macOS">
          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Ativar Dock Flutuante macOS</span>
              <span className={styles.rowDesc}>
                Dock flutuante centralizado no rodapé com Launchpad, favoritos fixados e especialistas
                instalados.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={agentDockEnabled}
                onChange={handleToggleDock}
                aria-label="Ativar Dock Flutuante macOS"
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Modo Dock Puro (Ocultar Barra Lateral)</span>
              <span className={styles.rowDesc}>
                Oculta a barra lateral esquerda flutuante para liberar 100% da largura, usando o Dock e o
                Launchpad (Ctrl+Shift+L).
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={sidebarHiddenPref}
                onChange={handleToggleSidebarHiddenPref}
                aria-label="Modo Dock Puro (Ocultar Barra Lateral)"
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Recolher Dock para Pílula Discreta</span>
              <span className={styles.rowDesc}>
                Mantém o Dock minimizado em uma pílula compacta no rodapé até você expandir novamente.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={dockMinimizedPref}
                onChange={handleToggleDockMinimizedPref}
                aria-label="Recolher Dock para Pílula Discreta"
              />
            </div>
          </div>
        </Section>

        <Section panel title="Dynamic Island">
          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Ativar Dynamic Island</span>
              <span className={styles.rowDesc}>
                Exibe a cápsula de status e telemetria rápida na barra superior do console.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={dynamicIslandEnabled}
                onChange={handleToggleIsland}
                aria-label="Ativar Dynamic Island"
              />
            </div>
          </div>
        </Section>

        <Section panel title="Cliente Desktop" subtitle="Preferências do aplicativo desktop.">
          <Alert tone="warning">
            Preferências do cliente desktop: o dashboard web não altera o arranque do sistema
            operacional nem o comportamento da bandeja.
          </Alert>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Iniciar com o sistema</span>
              <span className={styles.rowDesc}>
                Abre o Calmon IA em segundo plano assim que o computador inicializar.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={launchOnStartup}
                onChange={() => setLaunchOnStartup(!launchOnStartup)}
                aria-label="Iniciar com o sistema"
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Minimizar para a bandeja</span>
              <span className={styles.rowDesc}>
                Ao fechar a janela, mantém o assistente e os nós em execução silenciosa.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={minimizeToTray}
                onChange={() => setMinimizeToTray(!minimizeToTray)}
                aria-label="Minimizar para a bandeja"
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
        icon={<Cpu size={18} aria-hidden />}
        title="Uso do Computador"
        subtitle="Políticas de proteção aplicadas pelo backend quando agentes executam scripts, testes e ações no sistema de arquivos."
      />

      <Section panel title="Segurança & Sandbox do Workspace">
        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Leitura Restrita ao Workspace</span>
            <span className={styles.rowDesc}>
              Caminhos absolutos e travessias para fora do projeto ativo são bloqueados pelo executor.
            </span>
          </div>
          <Badge tone="success">Aplicado pelo backend</Badge>
        </div>

        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Redação de Segredos</span>
            <span className={styles.rowDesc}>
              Chaves e tokens conhecidos são removidos das saídas e dos registos de auditoria.
            </span>
          </div>
          <Badge tone="success">Ativa</Badge>
        </div>

        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Aprovação de Comandos no Terminal</span>
            <span className={styles.rowDesc}>
              Escritas e execuções exigem aprovação humana no modo ASK e continuam protegidas no modo AUTO.
            </span>
          </div>
          <Badge tone="success">Obrigatória</Badge>
        </div>

        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Timeout de Comandos</span>
            <span className={styles.rowDesc}>
              Definido por chamada da ferramenta e limitado pelo backend; não é configurável nesta página.
            </span>
          </div>
          <Badge tone="neutral">Por chamada</Badge>
        </div>
      </Section>

      {onNavigate && (
        <Toolbar label="Ações de hardware">
          <Button type="button" onClick={() => onNavigate('advisor')} variant="secondary" size="sm">
            <Cpu size={14} aria-hidden />
            <span>Ver Métricas do Host no Hardware Advisor</span>
          </Button>
        </Toolbar>
      )}
    </>
  );
};
