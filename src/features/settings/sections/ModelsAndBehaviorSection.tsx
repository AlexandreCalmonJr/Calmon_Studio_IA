import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Cpu, Power } from 'lucide-react';
import { PageHeader } from '../../../shared/layout/PageHeader';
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
import { renderPolicyStatus, renderSettingToggle } from './settingsUiHelpers';
import { Button } from '../../../components/ui';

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
          variant="flat"
          icon={<Cpu size={18} />}
          title="Modelos & Provedores de IA"
          subtitle="Configure chaves de API (OpenAI, Anthropic, Gemini, DeepSeek, Groq), Ollama local e hardware."
          actions={
            <div className="calmon-segmented" role="tablist" aria-label="Sub-seções de Modelos e Provedores">
              <button
                type="button"
                role="tab"
                aria-selected={providersSubMode === 'models'}
                onClick={() => setProvidersSubMode('models')}
                className={`calmon-segmented-btn ${providersSubMode === 'models' ? 'is-active' : ''}`}
              >
                Modelos &amp; Hardware
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={providersSubMode === 'keys'}
                onClick={() => setProvidersSubMode('keys')}
                className={`calmon-segmented-btn ${providersSubMode === 'keys' ? 'is-active' : ''}`}
              >
                Provedores &amp; API Keys
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={providersSubMode === 'keyvault'}
                onClick={() => setProvidersSubMode('keyvault')}
                className={`calmon-segmented-btn ${providersSubMode === 'keyvault' ? 'is-active' : ''}`}
              >
                Cofre de Chaves
              </button>
            </div>
          }
        />

        {providersSubMode === 'keys' && (
          <>
            <section className="calmon-settings-section">
              <h3 className="calmon-settings-section__title">Runtimes Locais</h3>
              <div className="calmon-settings-card">
                <div className="calmon-setting-row">
                  <div className="calmon-setting-row__info">
                    <div className="calmon-setting-row__title">Ollama Local Daemon</div>
                    <div className="calmon-setting-row__desc">
                      <code>http://localhost:11434</code> · Modelos locais gerenciados na aba Modelos &amp; Hardware
                    </div>
                  </div>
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
            </section>

            <section className="calmon-settings-section">
              <h3 className="calmon-settings-section__title">Python Worker / Sidecar de Voz &amp; Embeddings</h3>
              <PythonSidecarCard />
            </section>

            <section className="calmon-settings-section">
              <h3 className="calmon-settings-section__title">Chaves de API de Terceiros (Anthropic, OpenAI, DeepSeek, Groq)</h3>
              <ThirdPartyApiKeysCard />
            </section>
          </>
        )}

        {providersSubMode === 'keyvault' && (
          <section className="calmon-settings-section">
            <h3 className="calmon-settings-section__title">Cofre de Chaves (KeyVault)</h3>
            <KeyVaultManager />
          </section>
        )}

        {providersSubMode === 'models' && (
          <section className="calmon-settings-section">
            <Suspense
              fallback={
                <div className="calmon-settings-card" style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  A carregar Modelos &amp; Hardware...
                </div>
              }
            >
              <ModelManagerView embedded />
            </Suspense>
          </section>
        )}
      </>
    );
  }

  if (activeSubTab === 'behavior') {
    return (
      <>
        <PageHeader
          icon={<Power size={18} />}
          title="Comportamento, Dock & Island"
          subtitle="Configure o Dock flutuante, Dynamic Island, barra lateral e comportamento do aplicativo."
        />

        <section className="calmon-settings-section">
          <h3 className="calmon-settings-section__title">Navegação &amp; Dock macOS</h3>
          <div className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Ativar Dock Flutuante macOS</div>
                <div className="calmon-setting-row__desc">
                  Dock flutuante centralizado no rodapé com Launchpad, favoritos fixados e especialistas instalados.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(agentDockEnabled, handleToggleDock, 'Ativar Dock Flutuante macOS')}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Modo Dock Puro (Ocultar Barra Lateral)</div>
                <div className="calmon-setting-row__desc">
                  Oculta a barra lateral esquerda flutuante para liberar 100% da largura, usando o Dock e o Launchpad (Ctrl+Shift+L).
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  sidebarHiddenPref,
                  handleToggleSidebarHiddenPref,
                  'Modo Dock Puro (Ocultar Barra Lateral)',
                )}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Recolher Dock para Pílula Discreta</div>
                <div className="calmon-setting-row__desc">
                  Mantém o Dock minimizado em uma pílula compacta no rodapé até você expandir novamente.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  dockMinimizedPref,
                  handleToggleDockMinimizedPref,
                  'Recolher Dock para Pílula Discreta',
                )}
              </div>
            </div>
          </div>
        </section>

        <section className="calmon-settings-section">
          <h3 className="calmon-settings-section__title">Dynamic Island</h3>
          <div className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Ativar Dynamic Island</div>
                <div className="calmon-setting-row__desc">
                  Exibe a cápsula de status e telemetria rápida na barra superior do console.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(dynamicIslandEnabled, handleToggleIsland, 'Ativar Dynamic Island')}
              </div>
            </div>
          </div>
        </section>

        <section className="calmon-settings-section">
          <h3 className="calmon-settings-section__title">Cliente Desktop</h3>
          <div className="calmon-callout calmon-callout--warning" role="note">
            Preferências do cliente desktop: o dashboard web não altera o arranque do sistema operacional nem o comportamento da bandeja.
          </div>

          <div className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Iniciar com o sistema</div>
                <div className="calmon-setting-row__desc">
                  Abre o Calmon IA em segundo plano assim que o computador inicializar.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(launchOnStartup, () => setLaunchOnStartup(!launchOnStartup), 'Iniciar com o sistema')}
              </div>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Minimizar para a bandeja</div>
                <div className="calmon-setting-row__desc">
                  Ao fechar a janela, mantém o assistente e os nós em execução silenciosa.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(minimizeToTray, () => setMinimizeToTray(!minimizeToTray), 'Minimizar para a bandeja')}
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
        icon={<Cpu size={18} />}
        title="Uso do Computador"
        subtitle="Políticas de proteção aplicadas pelo backend quando agentes executam scripts, testes e ações no sistema de arquivos."
      />

      <section className="calmon-settings-section">
        <h3 className="calmon-settings-section__title">Segurança & Sandbox do Workspace</h3>
        <div className="calmon-settings-card">
          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Leitura Restrita ao Workspace</div>
              <div className="calmon-setting-row__desc">
                Caminhos absolutos e travessias para fora do projeto ativo são bloqueados pelo executor.
              </div>
            </div>
            {renderPolicyStatus('Aplicado pelo backend')}
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Redação de Segredos</div>
              <div className="calmon-setting-row__desc">
                Chaves e tokens conhecidos são removidos das saídas e dos registos de auditoria.
              </div>
            </div>
            {renderPolicyStatus('Ativa')}
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Aprovação de Comandos no Terminal</div>
              <div className="calmon-setting-row__desc">
                Escritas e execuções exigem aprovação humana no modo ASK e continuam protegidas no modo AUTO.
              </div>
            </div>
            {renderPolicyStatus('Obrigatória')}
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Timeout de Comandos</div>
              <div className="calmon-setting-row__desc">
                Definido por chamada da ferramenta e limitado pelo backend; não é configurável nesta página.
              </div>
            </div>
            {renderPolicyStatus('Por chamada')}
          </div>
        </div>
      </section>

      {onNavigate && (
        <div>
          <Button
            type="button"
            onClick={() => onNavigate('advisor')}
            variant="secondary"
            size="sm"
          >
            <Cpu size={14} />
            <span>Ver Métricas do Host no Hardware Advisor</span>
          </Button>
        </div>
      )}
    </>
  );
};

