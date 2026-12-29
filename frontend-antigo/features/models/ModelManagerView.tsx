import React, { useState, useEffect, useCallback } from 'react';
import {
  Award,
  Cpu,
  DownloadCloud,
  HardDrive,
  Network,
  RefreshCw,
  Sliders,
  Sparkles,
  Swords,
} from 'lucide-react';
import {
  fetchModels,
  fetchCuratedHuggingFaceModels,
  searchHuggingFaceModels,
  fetchAgentModelRecommendations,
  fetchHardwareAdvisor,
  updateProviderConnectivity,
  HardwareAdvisorPayload,
  API_BASE,
} from '../../api';
import { apiFetch } from '../../services/chat/sessionTransport';
import { notify } from '../../shared/common/Toast';
import { HuggingFaceHubSection } from './HuggingFaceHubSection';
import { LocalModelsGrid } from './LocalModelsGrid';
import { AgentRecommendationTable } from './AgentRecommendationTable';
import { ModelQualityPanel } from './ModelQualityPanel';
import { HardwareAdvisorPanel } from './HardwareAdvisorPanel';
import { ModelArenaPanel } from './ModelArenaPanel';
import { HardwareAdvisorView } from '../hardware/HardwareAdvisorView';
import { ProviderDiagnosticsPanel } from './ProviderDiagnosticsPanel';
import { HybridGatewayPanel } from './HybridGatewayPanel';
import { Alert, Badge, Button } from '../../components/ui';
import { Grid, Page, PageHeader, Section, Toolbar } from '../../components/ui/layout';
import styles from './ModelManagerView.module.css';

type ModelsTabId = 'advisor' | 'hardware' | 'arena' | 'hub' | 'local' | 'quality' | 'recommendations' | 'gateway';
type ModelsUiMode = 'simple' | 'advanced';

const SIMPLE_TABS: ReadonlySet<ModelsTabId> = new Set(['advisor', 'local', 'hub']);

function loadModelsUiMode(): ModelsUiMode {
  try {
    return localStorage.getItem('calmon_models_ui_mode') === 'advanced' ? 'advanced' : 'simple';
  } catch {
    return 'simple';
  }
}

interface ModelManagerViewProps {
  embedded?: boolean;
}

export const ModelManagerView: React.FC<ModelManagerViewProps> = ({ embedded = false }) => {
  const [data, setData] = useState<any>(null);
  const [advisor, setAdvisor] = useState<HardwareAdvisorPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [uiMode, setUiMode] = useState<ModelsUiMode>(() => loadModelsUiMode());
  const [activeTab, setActiveTab] = useState<ModelsTabId>('advisor');

  const handleChangeUiMode = (nextMode: ModelsUiMode) => {
    setUiMode(nextMode);
    try {
      localStorage.setItem('calmon_models_ui_mode', nextMode);
    } catch {
      // ignora erro de storage
    }
    if (nextMode === 'simple' && !SIMPLE_TABS.has(activeTab)) {
      setActiveTab('advisor');
    }
  };

  // Estados Hugging Face Hub & Instalação 1-Clique
  const [hfCurated, setHfCurated] = useState<any[]>([]);
  const [hfSearchQuery, setHfSearchQuery] = useState('');
  const [hfSearchResults, setHfSearchResults] = useState<any[]>([]);
  const [isHfSearching, setIsHfSearching] = useState(false);
  const [downloadingModelId, setDownloadingModelId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number>(0);
  const [downloadStatusText, setDownloadStatusText] = useState<string>('');
  const [agentRecommendations, setAgentRecommendations] = useState<Record<string, { model: string; reason: string }>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const results = await Promise.allSettled([
        fetchModels(),
        fetchHardwareAdvisor(),
        fetchCuratedHuggingFaceModels(),
        fetchAgentModelRecommendations(),
      ]);
      const failures: string[] = [];
      const [modelsResult, advisorResult, curatedResult, recommendationsResult] = results;

      if (modelsResult.status === 'fulfilled') setData(modelsResult.value);
      else {
        setData(null);
        failures.push(modelsResult.reason instanceof Error ? modelsResult.reason.message : 'Falha ao consultar modelos.');
      }

      if (advisorResult.status === 'fulfilled') setAdvisor(advisorResult.value);
      else {
        failures.push(
          advisorResult.reason instanceof Error ? advisorResult.reason.message : 'Falha ao consultar Consultor de Hardware.'
        );
      }

      if (curatedResult.status === 'fulfilled') setHfCurated(curatedResult.value);
      else failures.push(curatedResult.reason instanceof Error ? curatedResult.reason.message : 'Falha ao consultar Hugging Face.');

      if (recommendationsResult.status === 'fulfilled') setAgentRecommendations(recommendationsResult.value);
      else failures.push(recommendationsResult.reason instanceof Error ? recommendationsResult.reason.message : 'Falha ao consultar recomendações.');

      setLoadError(failures.length ? failures.join(' ') : null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Falha ao carregar modelos e configurações.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${API_BASE}/auth/me`)
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (cancelled) return;
        const admin = principal?.kind === 'human' && principal?.role === 'admin';
        setIsAdmin(admin);
        setRoleLoaded(true);
        void loadData();
      })
      .catch(() => {
        if (cancelled) return;
        setIsAdmin(false);
        setRoleLoaded(true);
        void loadData();
      });
    return () => {
      cancelled = true;
    };
  }, [loadData]);

  const handleAdvisorUpdated = useCallback(async (next: HardwareAdvisorPayload) => {
    setAdvisor(next);
    try {
      const [curated, modelsRes, recs] = await Promise.all([
        fetchCuratedHuggingFaceModels(),
        fetchModels(),
        fetchAgentModelRecommendations(),
      ]);
      setHfCurated(curated);
      setData(modelsRes);
      setAgentRecommendations(recs);
    } catch {
      // mantém estado atual se atualização secundária falhar
    }
  }, []);

  const handleReconnectHf = async () => {
    try {
      const updated = await updateProviderConnectivity({ huggingface_connected: true });
      await handleAdvisorUpdated(updated);
      notify('Hugging Face Hub reconectado.', 'success');
    } catch (err: any) {
      notify(err.message || 'Falha ao reconectar Hugging Face.', 'error');
    }
  };

  const handleSearchHf = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!hfSearchQuery.trim()) {
      setHfSearchResults([]);
      return;
    }
    setIsHfSearching(true);
    try {
      const results = await searchHuggingFaceModels(hfSearchQuery.trim(), 8);
      setHfSearchResults(results);
      if (results.length === 0) {
        notify('Nenhum modelo compatível encontrado no Hugging Face', 'info');
      }
    } catch (err: any) {
      notify(`Erro ao buscar no Hugging Face: ${err.message}`, 'error');
    } finally {
      setIsHfSearching(false);
    }
  };

  const isModelInstalled = (tag: string) => {
    if (!data?.models || !Array.isArray(data.models)) return false;
    const cleanTag = tag.toLowerCase().replace(/^hf\.co\//, '');
    return data.models.some((m: any) => {
      const mName = (m.name || '').toLowerCase();
      return Boolean(mName) && (mName.includes(cleanTag) || cleanTag.includes(mName));
    });
  };

  const handleInstallModel = async (modelTag: string, displayName: string) => {
    if (!isAdmin) return;
    if (downloadingModelId) {
      notify('Já existe uma instalação em andamento', 'warning');
      return;
    }
    setDownloadingModelId(modelTag);
    setDownloadProgress(5);
    setDownloadStatusText('Conectando ao Hugging Face & Ollama Engine...');
    notify(`Iniciando download de ${displayName}...`, 'info');

    try {
      const response = await apiFetch(`${API_BASE}/models/huggingface/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model_tag: modelTag, display_name: displayName }),
      });

      if (!response.ok || !response.body) {
        throw new Error('Falha ao iniciar stream de instalação');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let terminalEventReceived = false;

      const processEventLine = async (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) return;
        try {
          const eventData = JSON.parse(trimmed.slice(6));
          if (eventData.status === 'downloading') {
            if (eventData.total && eventData.completed) {
              const pct = Math.min(99, Math.round((eventData.completed / eventData.total) * 100));
              setDownloadProgress(pct);
              setDownloadStatusText(`A descarregar camadas: ${pct}% concluído`);
            } else if (typeof eventData.percent === 'number') {
              setDownloadProgress(eventData.percent);
              setDownloadStatusText(`A descarregar: ${eventData.percent}%`);
            }
          } else if (eventData.status === 'success') {
            terminalEventReceived = true;
            setDownloadProgress(100);
            setDownloadStatusText('Modelo instalado e confirmado pelo servidor.');
            notify(`Modelo ${displayName} instalado com sucesso!`, 'success');
            await loadData();
          } else if (eventData.status === 'error') {
            terminalEventReceived = true;
            const message = eventData.message || 'Erro durante a instalação do modelo.';
            setDownloadStatusText(message);
            notify(message, 'error');
          }
        } catch {
          // Ignora heartbeats SSE incompletos
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) await processEventLine(line);
      }

      buffer += decoder.decode();
      if (buffer.trim()) await processEventLine(buffer);
      if (!terminalEventReceived) {
        throw new Error('O stream terminou sem confirmar a instalação do modelo.');
      }
    } catch (err: any) {
      notify(`Falha ao instalar modelo: ${err.message}`, 'error');
    } finally {
      window.setTimeout(() => {
        setDownloadingModelId(null);
        setDownloadProgress(0);
        setDownloadStatusText('');
      }, 3500);
    }
  };

  const localModelsCount = data?.models?.length || 0;
  const onlineModelsCount = Array.isArray(data?.online_models) ? data.online_models.length : 0;
  const activeModelLabel = typeof data?.active_model === 'string' ? data.active_model : '';
  const ollamaReachable =
    typeof data?.ollama_reachable === 'boolean'
      ? data.ollama_reachable
      : advisor?.providers.ollama_connected;
  const activeProfile = advisor?.profiles.find((p) => p.id === advisor.active_profile_id);
  const hfConnected = advisor ? advisor.providers.huggingface_connected : true;
  const geminiConnected = advisor ? advisor.providers.gemini_connected : true;

  const tabInfo: Record<ModelsTabId, { title: string; subtitle: string }> = {
    advisor: {
      title: uiMode === 'simple' ? 'Recomendados' : 'Consultor & Provedores',
      subtitle: 'Hardware deste computador, modelos recomendados e provedores online configurados.',
    },
    hardware: {
      title: 'Diagnóstico de Hardware',
      subtitle: 'Perfis de máquina, GPU/VRAM e limites para rodar modelos.',
    },
    arena: {
      title: 'Modo Arena (A/B)',
      subtitle: 'Compare dois modelos no mesmo prompt antes de escolher.',
    },
    hub: {
      title: 'Hugging Face Hub',
      subtitle: 'Busque e instale modelos no runtime local do Ollama.',
    },
    local: {
      title: 'Modelos locais (Ollama)',
      subtitle: 'Inventário instalado neste computador. Disponível não significa carregado em memória.',
    },
    quality: {
      title: 'Qualidade & Aprendizagem',
      subtitle: 'Avaliação de respostas e evolução dos modelos.',
    },
    recommendations: {
      title: 'Melhor Modelo por Agente',
      subtitle: 'Sugestões por especialista com base no hardware detectado.',
    },
    gateway: {
      title: 'Gateway Híbrido',
      subtitle: 'Roteamento entre modelo local e provedores online.',
    },
  };

  const localTabs: Array<{ id: ModelsTabId; label: string; icon: React.ReactNode; count?: number }> = [
    {
      id: 'local',
      label: uiMode === 'simple' ? 'Instalados' : 'Modelos Locais',
      icon: <Cpu size={14} aria-hidden="true" />,
      count: localModelsCount,
    },
    {
      id: 'hub',
      label: uiMode === 'simple' ? 'Baixar Modelos' : 'Hugging Face Hub',
      icon: <DownloadCloud size={14} aria-hidden="true" />,
    },
  ];

  const onlineTabs: Array<{ id: ModelsTabId; label: string; icon: React.ReactNode }> = [
    {
      id: 'advisor',
      label: uiMode === 'simple' ? 'Recomendados' : 'Consultor & Provedores',
      icon: <Sliders size={14} aria-hidden="true" />,
    },
    ...(uiMode === 'advanced'
      ? ([
          { id: 'gateway', label: 'Gateway Híbrido', icon: <Network size={14} aria-hidden="true" /> },
          { id: 'hardware', label: 'Diagnóstico de Hardware', icon: <HardDrive size={14} aria-hidden="true" /> },
          { id: 'arena', label: 'Modo Arena (A/B)', icon: <Swords size={14} aria-hidden="true" /> },
          { id: 'quality', label: 'Qualidade & Aprendizagem', icon: <Award size={14} aria-hidden="true" /> },
          { id: 'recommendations', label: 'Melhor Modelo por Agente', icon: <Sparkles size={14} aria-hidden="true" /> },
        ] as Array<{ id: ModelsTabId; label: string; icon: React.ReactNode }>)
      : []),
  ];

  const renderTabContent = () => (
    <>
      {activeTab === 'advisor' && (
        <div className={styles.stack}>
          <ProviderDiagnosticsPanel />
          <HardwareAdvisorPanel
            advisor={advisor}
            loading={loading}
            sectionMode="providers_hardware"
            onAdvisorUpdated={(next) => void handleAdvisorUpdated(next)}
            onRecommendationsApplied={() => void loadData()}
          />
        </div>
      )}

      {activeTab === 'hardware' && <HardwareAdvisorView embedded />}

      {activeTab === 'arena' && <ModelArenaPanel installedLocalModels={data?.models || []} />}

      {activeTab === 'hub' && (
        <HuggingFaceHubSection
          curatedModels={hfCurated}
          searchResults={hfSearchResults}
          searchQuery={hfSearchQuery}
          isSearching={isHfSearching}
          downloadingModelId={downloadingModelId}
          downloadProgress={downloadProgress}
          downloadStatusText={downloadStatusText}
          agentRecommendations={agentRecommendations}
          canInstall={isAdmin}
          hfConnected={hfConnected}
          onReconnectHf={() => void handleReconnectHf()}
          isModelInstalled={isModelInstalled}
          onSearchChange={(q) => setHfSearchQuery(q)}
          onSearchSubmit={handleSearchHf}
          onClearSearch={() => {
            setHfSearchResults([]);
            setHfSearchQuery('');
          }}
          onInstallModel={handleInstallModel}
        />
      )}

      {activeTab === 'local' && (
        <LocalModelsGrid models={data?.models} />
      )}

      {activeTab === 'recommendations' && (
        <div className={styles.stack}>
          <HardwareAdvisorPanel
            advisor={advisor}
            loading={loading}
            sectionMode="recommendations_only"
            onAdvisorUpdated={(next) => void handleAdvisorUpdated(next)}
            onRecommendationsApplied={() => void loadData()}
          />
          <AgentRecommendationTable
            recommendations={agentRecommendations}
            isModelInstalled={isModelInstalled}
            onInstallModel={handleInstallModel}
            isInstalling={Boolean(downloadingModelId)}
          />
        </div>
      )}

      {activeTab === 'quality' && <ModelQualityPanel />}

      {activeTab === 'gateway' && <HybridGatewayPanel />}
    </>
  );

  const renderTabButton = (tab: { id: ModelsTabId; label: string; icon: React.ReactNode; count?: number }) => (
    <button
      key={tab.id}
      type="button"
      role="tab"
      aria-selected={activeTab === tab.id}
      data-active={activeTab === tab.id}
      onClick={() => setActiveTab(tab.id)}
      className={styles.tab}
    >
      {tab.icon}
      <span>{tab.label}</span>
      {typeof tab.count === 'number' && <span className={styles.tabCount}>{tab.count}</span>}
    </button>
  );

  return (
    <Page width="wide" className={styles.page}>
      <PageHeader
        headingLevel={embedded ? 2 : 1}
        icon={<Cpu size={18} aria-hidden="true" />}
        title={uiMode === 'simple' ? 'Modelos para o seu Computador' : 'Modelos & Hardware'}
        subtitle={
          uiMode === 'simple'
            ? 'Escolha e instale modelos compatíveis com o seu PC em poucos cliques, sem ajustes técnicos.'
            : 'Hardware real deste computador, Ollama local, Hugging Face, Arena A/B e provedores na nuvem.'
        }
        meta={[
          activeProfile
            ? `${activeProfile.ram_gb} GB RAM · ${activeProfile.gpu_name}${
                activeProfile.vram_gb > 0 ? ` (${activeProfile.vram_gb} GB VRAM)` : ''
              }`
            : `${localModelsCount} modelos locais`,
          `Modelo ativo: ${activeModelLabel || 'auto'}`,
          geminiConnected ? 'Motor Híbrido (Local + Nuvem)' : 'Modo 100% Local',
          hfConnected ? 'Hugging Face ativo' : 'Hugging Face desconectado',
        ]}
        actions={
          <Toolbar label="Modo e atualização de modelos" align="end">
            <div className={styles.segmented} role="group" aria-label="Modo de exibição">
              <button
                type="button"
                onClick={() => handleChangeUiMode('simple')}
                aria-pressed={uiMode === 'simple'}
                data-active={uiMode === 'simple'}
                className={styles.segment}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>Simples</span>
              </button>
              <button
                type="button"
                onClick={() => handleChangeUiMode('advanced')}
                aria-pressed={uiMode === 'advanced'}
                data-active={uiMode === 'advanced'}
                className={styles.segment}
              >
                <Sliders size={13} aria-hidden="true" />
                <span>Avançado</span>
              </button>
            </div>
            <Button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              variant="secondary"
              size="sm"
              title="Recarregar status de modelos e hardware"
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" />
              <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
            </Button>
          </Toolbar>
        }
      />

      {uiMode === 'simple' && (
        <Alert tone="info" title="Guia rápido">
          <span>
            1) Veja o que cabe no seu PC em <strong>Recomendados</strong> · 2) Baixe em{' '}
            <strong>Baixar Modelos</strong> · 3) Confira os prontos em <strong>Instalados</strong>.
          </span>
        </Alert>
      )}

      <Grid minItemWidth="panel" gap="md" className={styles.summaryGrid}>
        <Section
          panel
          headingLevel={3}
          icon={<Cpu size={15} aria-hidden="true" />}
          title="Locais · Ollama"
          subtitle="Executam neste computador"
          actions={
            <Badge tone={ollamaReachable === false ? 'warning' : ollamaReachable ? 'success' : 'neutral'}>
              {ollamaReachable === false ? 'Runtime offline' : ollamaReachable ? 'Runtime conectado' : 'Verificando'}
            </Badge>
          }
        >
          <p className={styles.summaryText}>
            {localModelsCount} modelo(s) instalados e disponíveis no inventário local.
          </p>
          <div className={styles.summaryActions}>
            <Button type="button" variant="ghost" size="xs" onClick={() => setActiveTab('local')}>
              Ver modelos locais
            </Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => setActiveTab('hub')}>
              Baixar modelos
            </Button>
          </div>
        </Section>

        <Section
          panel
          headingLevel={3}
          icon={<Network size={15} aria-hidden="true" />}
          title="Online · Provedores/API"
          subtitle="Chaves e roteamento na nuvem"
          actions={
            <Badge tone={onlineModelsCount > 0 ? 'info' : 'neutral'}>
              {onlineModelsCount} modelo(s)
            </Badge>
          }
        >
          <p className={styles.summaryText}>
            Gemini {geminiConnected ? 'conectado' : 'desconectado'} · Hugging Face{' '}
            {hfConnected ? 'conectado' : 'desconectado'}. Modelos online são opções de roteamento,
            não modelos carregados em memória.
          </p>
          <div className={styles.summaryActions}>
            <Button type="button" variant="ghost" size="xs" onClick={() => setActiveTab('advisor')}>
              Abrir consultor
            </Button>
            {uiMode === 'advanced' && (
              <Button type="button" variant="ghost" size="xs" onClick={() => setActiveTab('gateway')}>
                Gateway híbrido
              </Button>
            )}
          </div>
        </Section>
      </Grid>

      <Section
        className={styles.contentSection}
        title={tabInfo[activeTab].title}
        subtitle={tabInfo[activeTab].subtitle}
        aria-busy={loading}
        actions={
          <Toolbar label="Seções da central de modelos" className={styles.tabsToolbar}>
            <div className={styles.tabGroup}>
              <span className={styles.tabGroupLabel}>Locais · Ollama</span>
              <div role="tablist" aria-label="Modelos locais (Ollama)" className={styles.tabs}>
                {localTabs.map(renderTabButton)}
              </div>
            </div>
            <div className={styles.tabGroup}>
              <span className={styles.tabGroupLabel}>Online · Provedores/API</span>
              <div role="tablist" aria-label="Modelos online e provedores de API" className={styles.tabs}>
                {onlineTabs.map(renderTabButton)}
              </div>
            </div>
          </Toolbar>
        }
      >
        {!roleLoaded ? (
          <p role="status" className={styles.status}>
            A carregar Central de Modelos…
          </p>
        ) : (
          <>
            {loadError && (
              <Alert tone="danger" title="Algumas informações não puderam ser carregadas">
                {loadError}
              </Alert>
            )}
            {renderTabContent()}
          </>
        )}
      </Section>
    </Page>
  );
};
