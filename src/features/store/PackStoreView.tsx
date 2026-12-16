import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { emitAppEvent, subscribeAppEvent } from '../../shared/state/appBus';
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Compass,
  Cpu,
  Download,
  LayoutGrid,
  Loader2,
  Package,
  Plug,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  type ModulePackCategory,
  type ModulePackWithState,
} from '../../services/store/modulePackEngine';
import {
  PACKS_UPDATED_EVENT,
  fetchModulePacks,
  installModulePack,
  uninstallModulePack,
  type ModulePacksPayload,
} from '../../services/api/packs';
import { fetchAgents, fetchSkills } from '../../api';
import { PackRegistryPanel } from './PackRegistryPanel';
import type { AgentInfo, SkillInfo } from '../../types';
import { AGENT_TEMPLATE_LIBRARY } from '../../services/agents/agentTemplates';
import {
  computeUnifiedStoreSummary,
  countPacksByFilter,
  isSkillActive,
  type PackStoreFilter,
  type UnifiedStoreSection,
} from '../../services/store/unifiedStoreEngine';
import {
  APP_CATEGORY_LABELS,
  APP_CATEGORY_SHORT_LABELS,
  STORE_APPS,
  STORE_APPS_UPDATED_EVENT,
  countStoreAppsByCategory,
  createCustomStoreApp,
  filterStoreApps,
  loadConnectedAppIds,
  loadCustomStoreApps,
  saveConnectedAppIds,
  saveCustomStoreApps,
  type StoreAppCategory,
  type StoreAppItem,
  type StoreAppsUpdatedDetail,
} from '../../services/store/storeAppsCatalog';
import { Modal } from '../../shared/common/Modal';
import { notify } from '../../shared/common/Toast';
import { AgentCoreInspectorModal } from '../agents/AgentCoreInspectorModal';
import { AgentTemplateStoreGrid } from '../agents/AgentTemplateStoreGrid';
import { SkillsCatalogPanel } from '../skills/SkillsCatalogPanel';
import { IntegrationsHubPanel } from '../skills/IntegrationsHubPanel';
import { StoreAppIcon } from './StoreAppIcon';
import { Alert, Button, IconButton, Input, SearchField, Segmented, Select } from '../../components/ui';
import { EmptyState, FormField, Grid, Page, PageHeader } from '../../components/ui/layout';
import styles from './PackStoreView.module.css';

interface PackStoreViewProps {
  onNavigate: (tab: string) => void;
  canManagePacks?: boolean;
  initialSection?: UnifiedStoreSection;
  onOpenAgentChat?: (agentRole: string) => void;
}

const FILTER_OPTIONS: Array<{ id: PackStoreFilter; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'installed', label: 'Instalados' },
  { id: 'custom', label: 'Personalizados' },
  { id: 'engineering', label: 'Engenharia' },
  { id: 'development', label: 'Full-Stack' },
  { id: 'security', label: 'Segurança' },
  { id: 'productivity', label: 'Produtividade' },
  { id: 'infrastructure', label: 'Infra & Voz' },
];

const PACK_CATEGORY_SHORT: Record<ModulePackCategory, string> = {
  engineering: 'ENGENHARIA',
  development: 'FULL-STACK',
  security: 'SEGURANÇA',
  productivity: 'PRODUTIVIDADE',
  infrastructure: 'INFRA & VOZ',
};

function getPackIcon(category: ModulePackCategory) {
  switch (category) {
    case 'engineering':
      return Compass;
    case 'development':
      return Code2;
    case 'security':
      return ShieldCheck;
    case 'productivity':
      return Sparkles;
    default:
      return Cpu;
  }
}

export const PackStoreView: React.FC<PackStoreViewProps> = ({
  onNavigate,
  canManagePacks = false,
  initialSection = 'packs',
  onOpenAgentChat,
}) => {
  const [activeSection, setActiveSection] = useState<UnifiedStoreSection>(initialSection);
  const [payload, setPayload] = useState<ModulePacksPayload | null>(null);
  const [skillsSnapshot, setSkillsSnapshot] = useState<SkillInfo[]>([]);
  const [skillsCountOverride, setSkillsCountOverride] = useState<{ total: number; active: number } | null>(null);
  const [installedAgents, setInstalledAgents] = useState<AgentInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyPackId, setBusyPackId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PackStoreFilter>('all');
  const [expandedPacks, setExpandedPacks] = useState<Record<string, boolean>>({});
  const [inspectingAgent, setInspectingAgent] = useState<{
    role: string;
    name: string;
    handle: string;
  } | null>(null);

  // Apps & Conectores state
  const [appSearch, setAppSearch] = useState('');
  const [appCategory, setAppCategory] = useState<'all' | StoreAppCategory | 'live'>('all');
  const [connectedAppIds, setConnectedAppIds] = useState<string[]>(loadConnectedAppIds);
  const [customApps, setCustomApps] = useState<StoreAppItem[]>(loadCustomStoreApps);
  const [selectedAppForModal, setSelectedAppForModal] = useState<StoreAppItem | null>(null);
  const [showCustomAppModal, setShowCustomAppModal] = useState(false);
  const [appTokenInput, setAppTokenInput] = useState('');
  const [connectingApp, setConnectingApp] = useState(false);
  const [customAppName, setCustomAppName] = useState('');
  const [customAppType, setCustomAppType] = useState<'mcp' | 'webhook' | 'custom_tool'>('mcp');
  const [customAppEndpoint, setCustomAppEndpoint] = useState('');

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  const loadStoreData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [packsData, skillsData, agentsData] = await Promise.all([
        fetchModulePacks(),
        fetchSkills().catch(() => [] as SkillInfo[]),
        fetchAgents().catch(() => [] as AgentInfo[]),
      ]);
      setPayload(packsData);
      setSkillsSnapshot(Array.isArray(skillsData) ? skillsData : []);
      setInstalledAgents(Array.isArray(agentsData) ? agentsData : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o catálogo da loja.');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshCatalogSideEffects = useCallback(() => {
    void fetchAgents()
      .then((agentsData) => {
        if (Array.isArray(agentsData)) {
          setInstalledAgents(agentsData);
        }
      })
      .catch(() => {});
    void fetchSkills()
      .then((skillsData) => {
        if (Array.isArray(skillsData)) {
          setSkillsSnapshot(skillsData);
          setSkillsCountOverride({
            total: skillsData.length,
            active: skillsData.filter(isSkillActive).length,
          });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadStoreData();
    const onAgentsUpdated = () => {
      void fetchAgents()
        .then((agentsData) => {
          if (Array.isArray(agentsData)) {
            setInstalledAgents(agentsData);
          }
        })
        .catch(() => {});
    };
    const onPacksUpdated = (e: Event) => {
      const detail = (e as CustomEvent<ModulePacksPayload>).detail;
      if (detail?.packs) {
        setPayload(detail);
      } else {
        void fetchModulePacks().then(setPayload).catch(() => {});
      }
      refreshCatalogSideEffects();
    };
    const onStoreAppsUpdated = (e: Event) => {
      const detail = (e as CustomEvent<StoreAppsUpdatedDetail>).detail;
      setConnectedAppIds(detail?.connectedAppIds ?? loadConnectedAppIds());
      setCustomApps(detail?.customApps ?? loadCustomStoreApps());
    };
    const unsubAgents = subscribeAppEvent('calmon:agents-updated', onAgentsUpdated);
    window.addEventListener(PACKS_UPDATED_EVENT, onPacksUpdated);
    window.addEventListener(STORE_APPS_UPDATED_EVENT, onStoreAppsUpdated);
    return () => {
      unsubAgents();
      window.removeEventListener(PACKS_UPDATED_EVENT, onPacksUpdated);
      window.removeEventListener(STORE_APPS_UPDATED_EVENT, onStoreAppsUpdated);
    };
  }, [loadStoreData, refreshCatalogSideEffects]);

  const handleInstall = async (pack: ModulePackWithState) => {
    const agentNames = (pack.agents || []).map((a: any) => a.proper_name || a.name || a.role).filter(Boolean);
    if (agentNames.length > 0) {
      const confirmed = window.confirm(
        `Instalar "${pack.name}"? Isso provisionará ${agentNames.length} agente(s): ${agentNames.join(', ')}.`
      );
      if (!confirmed) return;
    }
    setBusyPackId(pack.id);
    setError(null);
    setFeedback(null);
    try {
      const updated = await installModulePack(pack.id);
      setPayload(updated);
      setFeedback(
        `Pacote "${pack.name}" instalado: ${pack.tabs.length} módulos liberados na barra lateral e ${pack.agents.length} agente(s) provisionado(s) com núcleo próprio.`
      );
      emitAppEvent("calmon:agents-updated");
      refreshCatalogSideEffects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível instalar o pacote.');
    } finally {
      setBusyPackId(null);
    }
  };

  const handleUninstall = async (pack: ModulePackWithState) => {
    const confirmed = window.confirm(`Desinstalar "${pack.name}"?`);
    if (!confirmed) return;
    setBusyPackId(pack.id);
    setError(null);
    setFeedback(null);
    try {
      const updated = await uninstallModulePack(pack.id);
      setPayload(updated);
      setFeedback(
        `Pacote "${pack.name}" removido da barra lateral. Você pode reinstalá-lo a qualquer momento em 1 clique.`
      );
      emitAppEvent("calmon:agents-updated");
      refreshCatalogSideEffects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível remover o pacote.');
    } finally {
      setBusyPackId(null);
    }
  };

  const allStoreApps = useMemo(() => [...STORE_APPS, ...customApps], [customApps]);

  const connectedStoreApps = useMemo(
    () => allStoreApps.filter((a) => connectedAppIds.includes(a.id)),
    [allStoreApps, connectedAppIds]
  );

  const filteredApps = useMemo(
    () =>
      appCategory === 'live'
        ? []
        : filterStoreApps(allStoreApps, { query: appSearch, category: appCategory }),
    [allStoreApps, appSearch, appCategory]
  );

  const appCategoryCounts = useMemo(() => countStoreAppsByCategory(allStoreApps), [allStoreApps]);

  const updateConnectedApps = (nextIds: string[]) => {
    const saved = saveConnectedAppIds(nextIds);
    setConnectedAppIds(saved);
  };

  const handleOpenAppModal = (app: StoreAppItem) => {
    setAppTokenInput('');
    setSelectedAppForModal(app);
  };

  const confirmAppConnection = () => {
    if (!selectedAppForModal || connectingApp) return;
    setConnectingApp(true);
    try {
      const wasConnected = connectedAppIds.includes(selectedAppForModal.id);
      updateConnectedApps([...connectedAppIds, selectedAppForModal.id]);
      notify(
        wasConnected
          ? `Configuração de "${selectedAppForModal.name}" atualizada.`
          : `App "${selectedAppForModal.name}" conectado com sucesso!`,
        'success'
      );
      setAppTokenInput('');
      setSelectedAppForModal(null);
    } finally {
      setConnectingApp(false);
    }
  };

  const disconnectApp = (appId: string) => {
    updateConnectedApps(connectedAppIds.filter((id) => id !== appId));
    notify('App desconectado com sucesso!', 'info');
    setAppTokenInput('');
    setSelectedAppForModal(null);
  };

  const removeCustomApp = (app: StoreAppItem) => {
    const nextCustom = saveCustomStoreApps(customApps.filter((c) => c.id !== app.id));
    setCustomApps(nextCustom);
    updateConnectedApps(connectedAppIds.filter((id) => id !== app.id));
    if (selectedAppForModal?.id === app.id) {
      setSelectedAppForModal(null);
    }
    notify(`Conector "${app.name}" removido.`, 'info');
  };

  const closeCustomAppModal = () => {
    setShowCustomAppModal(false);
    setCustomAppName('');
    setCustomAppType('mcp');
    setCustomAppEndpoint('');
  };

  const handleSaveCustomConnector = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customAppName.trim() || !customAppEndpoint.trim()) {
      notify('Informe o nome e o comando/endpoint do conector.', 'error');
      return;
    }
    const newApp = createCustomStoreApp({
      name: customAppName,
      connectionType: customAppType,
      endpoint: customAppEndpoint,
    });
    const nextCustom = saveCustomStoreApps([...customApps, newApp]);
    setCustomApps(nextCustom);
    updateConnectedApps([...connectedAppIds, newApp.id]);
    setAppSearch('');
    if (appCategory !== 'all' && appCategory !== newApp.category) {
      setAppCategory('all');
    }
    notify(`Conector "${newApp.name}" cadastrado e conectado com sucesso!`, 'success');
    closeCustomAppModal();
  };

  const packsList = payload?.packs || [];
  const packFilterCounts = useMemo(() => countPacksByFilter(packsList), [packsList]);

  const filteredPacks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return packsList.filter((pack) => {
      if (categoryFilter === 'installed' && !pack.installed) return false;
      if (categoryFilter === 'custom' && !pack.is_custom) return false;
      if (
        categoryFilter !== 'all' &&
        categoryFilter !== 'installed' &&
        categoryFilter !== 'custom' &&
        pack.category !== categoryFilter
      ) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        pack.name,
        pack.tagline,
        pack.description,
        pack.category_label,
        ...pack.skills,
        ...pack.agents.map((a) => `${a.proper_name} ${a.name} ${a.handle}`),
        ...pack.study_tracks.map((t) => t.title),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [packsList, search, categoryFilter]);

  const handleSkillsCountChange = useCallback((total: number, active: number) => {
    setSkillsCountOverride({ total, active });
  }, []);

  const summary = payload?.summary;
  const unifiedSummary = useMemo(() => {
    const base = computeUnifiedStoreSummary({
      packs: packsList,
      skills: skillsSnapshot,
      templatesCount: AGENT_TEMPLATE_LIBRARY.length,
      connectedAppsCount: connectedStoreApps.length,
      totalAppsCount: allStoreApps.length,
    });
    if (skillsCountOverride) {
      return {
        ...base,
        totalSkills: skillsCountOverride.total,
        activeSkills: skillsCountOverride.active,
        totalCatalogItems:
          base.totalPacks + skillsCountOverride.total + base.totalTemplates + allStoreApps.length,
      };
    }
    return base;
  }, [packsList, skillsSnapshot, skillsCountOverride, connectedStoreApps.length, allStoreApps.length]);

  return (
    <div className={styles.layout}>
      {/* Navegação Lateral da Loja Unificada (Padrão Split-Pane) */}
      <aside className={styles.nav} aria-label="Navegação da Loja Unificada">
        <PageHeader headingLevel={2} title="Loja Unificada" className={styles.navHeader} />

        <nav className={styles.navList} aria-label="Departamentos da Loja Unificada">
          <div className={styles.navGroup}>
            <p className={styles.navGroupTitle}>Explorar</p>

            <button
              type="button"
              aria-current={activeSection === 'packs' ? 'page' : undefined}
              onClick={() => setActiveSection('packs')}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <Package size={15} aria-hidden="true" />
                <span className={styles.navItemText}>Pacotes & Núcleos</span>
              </span>
              <span className={styles.navCount}>{unifiedSummary.totalPacks}</span>
            </button>

            <button
              type="button"
              aria-current={activeSection === 'apps' ? 'page' : undefined}
              onClick={() => setActiveSection('apps')}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <LayoutGrid size={15} aria-hidden="true" />
                <span className={styles.navItemText}>Apps & Conectores</span>
              </span>
              <span className={styles.navCount}>{allStoreApps.length}</span>
            </button>

            <button
              type="button"
              aria-current={activeSection === 'templates' ? 'page' : undefined}
              onClick={() => setActiveSection('templates')}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <Bot size={15} aria-hidden="true" />
                <span className={styles.navItemText}>Agentes</span>
              </span>
              <span className={styles.navCount}>{unifiedSummary.totalTemplates}</span>
            </button>

            <button
              type="button"
              aria-current={activeSection === 'skills' ? 'page' : undefined}
              onClick={() => setActiveSection('skills')}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <BookOpen size={15} aria-hidden="true" />
                <span className={styles.navItemText}>Habilidades</span>
              </span>
              <span className={styles.navCount}>{unifiedSummary.totalSkills}</span>
            </button>
          </div>

          {connectedStoreApps.length > 0 && (
            <div className={styles.navGroup}>
              <p className={styles.navGroupTitle}>
                Seus apps ({connectedStoreApps.length})
              </p>
              {connectedStoreApps.map((app) => (
                <button
                  key={app.id}
                  type="button"
                  onClick={() => {
                    setActiveSection('apps');
                    handleOpenAppModal(app);
                  }}
                  className={styles.navItem}
                >
                  <span className={styles.navAppLabel}>
                    <StoreAppIcon iconType={app.iconType} size={18} />
                    <span className={styles.navItemText}>{app.name}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </nav>

        {/* Rodapé da Sub-Navegação: Atalhos Rápidos */}
        <div className={styles.navFooter}>
          <button
            type="button"
            className={styles.navItem}
            onClick={() => onNavigate('agents')}
          >
            <span className={styles.navItemLabel}>
              <Cpu size={14} aria-hidden="true" />
              <span>Central de Agentes</span>
            </span>
          </button>
          <button
            type="button"
            className={styles.navItem}
            onClick={() => onNavigate('architecture')}
          >
            <span className={styles.navItemLabel}>
              <Compass size={14} aria-hidden="true" />
              <span>Agente de Arquitetura</span>
            </span>
          </button>
          {canManagePacks && (
            <button
              type="button"
              className={styles.navItem}
              onClick={() => onNavigate('pack_studio')}
            >
              <span className={styles.navItemLabel}>
                <Wrench size={14} aria-hidden="true" />
                <span>Estúdio de Pacotes</span>
              </span>
            </button>
          )}
        </div>
      </aside>

      {/* Área Principal de Catálogo */}
      <div className={styles.content}>
        <Page width="catalog">
          {/* DEPARTMENT 1: PACOTES & NÚCLEOS */}
          {activeSection === 'packs' && (
            <>
              <PageHeader
                icon={<Package size={16} aria-hidden="true" />}
                title="Pacotes & Núcleos Modulares"
                subtitle="Instale pacotes modulares com telas exclusivas, agentes especialistas com núcleo próprio, habilidades e trilhas de estudo."
                meta={[
                  <span key="installed">
                    {summary ? `${summary.installedCount}/${summary.totalPacks}` : `${unifiedSummary.installedPacks}/${unifiedSummary.totalPacks}`} instalados
                  </span>,
                  <span key="cores">
                    {summary?.bundledAgentsCount ?? 0} núcleos próprios
                  </span>,
                  <span key="tracks">
                    {(summary?.unlockedModulesCount ?? 0) + (summary?.studyTracksCount ?? 0)} módulos & trilhas
                  </span>,
                ]}
                actions={
                  canManagePacks ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => onNavigate('pack_studio')}
                    >
                      <Wrench size={14} />
                      <span>Estúdio de Pacotes</span>
                    </Button>
                  ) : undefined
                }
              />

              <div className={styles.controls}>
                <SearchField
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onClear={() => setSearch('')}
                  placeholder="Buscar pacote, agente (ex.: Arquiteto, Vetor), módulo ou trilha..."
                  aria-label="Buscar pacotes modulares"
                  containerClassName={styles.searchField}
                />

                <Segmented
                  options={FILTER_OPTIONS.map((opt) => ({
                    id: opt.id,
                    label: `${opt.label} (${packFilterCounts[opt.id] ?? 0})`,
                  }))}
                  value={categoryFilter}
                  onChange={setCategoryFilter}
                  aria-label="Filtrar pacotes por categoria"
                  className={styles.storeSegmented}
                />
              </div>

              {error && <Alert tone="danger">{error}</Alert>}

              {feedback && <Alert tone="success">{feedback}</Alert>}

              {loading ? (
                <EmptyState
                  icon={<Loader2 size={18} className="spin" aria-hidden="true" />}
                  title="Carregando catálogo"
                  description="Carregando catálogo modular..."
                />
              ) : filteredPacks.length === 0 ? (
                <EmptyState
                  icon={<Package size={24} aria-hidden="true" />}
                  title="Nenhum pacote encontrado"
                  description="Limpe a busca ou troque o filtro de categoria para ver todos os pacotes disponíveis."
                  actions={
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setSearch('');
                        setCategoryFilter('all');
                      }}
                    >
                      Mostrar todos os pacotes
                    </Button>
                  }
                />
              ) : (
                <Grid minItemWidth="wide" gap="lg">
                  {filteredPacks.map((pack) => {
                    const isBusy = busyPackId === pack.id;
                    const isExpanded = Boolean(expandedPacks[pack.id]);
                    const PackIcon = getPackIcon(pack.category);

                    return (
                      <article
                        key={pack.id}
                        className={styles.storeCard}
                        data-installed={pack.installed || undefined}
                        data-pack-id={pack.id}
                      >
                        {/* Cabeçalho do Card */}
                        <div className={styles.storeCardHeader}>
                          <div className={styles.storeCardIdentity}>
                            <div
                              className={styles.storeIconBadge}
                              data-category={pack.category}
                              aria-hidden="true"
                            >
                              <PackIcon size={18} />
                            </div>
                            <div className={styles.storeCardTitles}>
                              <div className={styles.storeCardTitleRow}>
                                <h3 className={styles.storeCardTitle}>{pack.name}</h3>
                                {pack.is_custom && (
                                  <span className={styles.storeCardHandle}>custom</span>
                                )}
                              </div>
                              <div className={styles.storeCardSubtitle}>
                                v{pack.version} · {pack.agents.length} agente(s) · {pack.tabs.length} módulo(s)
                              </div>
                            </div>
                          </div>

                          <span
                            className={styles.storeCardBadge}
                            data-active={pack.installed || undefined}
                          >
                            {pack.installed ? 'INSTALADO' : PACK_CATEGORY_SHORT[pack.category]}
                          </span>
                        </div>

                        {/* Descrição */}
                        <p className={styles.storeCardDesc}>{pack.description || pack.tagline}</p>

                        {/* Meta compacta: Agentes + Trigger de Expansão */}
                        <div className={styles.storeCardMetaLine}>
                          <span className={styles.ellipsis}>
                            {pack.agents.map((a) => `${a.proper_name} (${a.handle})`).join(' · ')}
                          </span>

                          <button
                            type="button"
                            className={styles.packExpandBtn}
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedPacks((prev) => ({ ...prev, [pack.id]: !prev[pack.id] }))
                            }
                          >
                            <span>
                              {isExpanded ? 'Ocultar specs' : `${pack.study_tracks.length} trilhas · ${pack.skills.length} skills`}
                            </span>
                            {isExpanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                          </button>
                        </div>

                        {/* Detalhes Expandidos (Módulos, Inspeção de Núcleo, Trilhas e MCP) */}
                        {isExpanded && (
                          <div className={styles.storeCardExpand}>
                            <div className={styles.packSpecRow}>
                              <span className={styles.packSpecLabel}>Módulos desbloqueados</span>
                              <div className={styles.packLinkList}>
                                {pack.tabs.map((tabId, idx) => {
                                  const label = pack.tab_labels[tabId] || tabId;
                                  return (
                                    <React.Fragment key={tabId}>
                                      {idx > 0 && (
                                        <span className={styles.packSep} aria-hidden="true">
                                          ·
                                        </span>
                                      )}
                                      {pack.installed ? (
                                        <button
                                          type="button"
                                          className={styles.inlineLink}
                                          onClick={() => onNavigate(tabId)}
                                        >
                                          {label}
                                        </button>
                                      ) : (
                                        <span className={styles.mutedItem}>{label}</span>
                                      )}
                                    </React.Fragment>
                                  );
                                })}
                              </div>
                            </div>

                            <div className={styles.packSpecRow}>
                              <span className={styles.packSpecLabel}>
                                Agentes com núcleo próprio ({pack.agents.length})
                              </span>
                              <div className={styles.packAgentList}>
                                {pack.agents.map((ag) => (
                                  <div key={ag.role} className={styles.packAgentRow}>
                                    <div>
                                      <strong>{ag.proper_name}</strong>{' '}
                                      <span className={styles.coreHandle}>{ag.handle}</span>
                                      <span className={styles.packSep} aria-hidden="true">
                                        {' · '}
                                      </span>
                                      <span className={styles.mutedItem}>{ag.name}</span>
                                    </div>
                                    {pack.installed && (
                                      <button
                                        type="button"
                                        className={styles.inlineLink}
                                        onClick={() =>
                                          setInspectingAgent({
                                            role: ag.role,
                                            name: `${ag.proper_name} — ${ag.name}`,
                                            handle: ag.handle,
                                          })
                                        }
                                      >
                                        Inspecionar núcleo
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>

                            {pack.study_tracks.length > 0 && (
                              <div className={styles.packDetailGroup}>
                                <span className={styles.packSpecLabel}>Trilhas para Conhecimento</span>
                                <ul className={styles.packUl}>
                                  {pack.study_tracks.map((track) => (
                                    <li key={track.id}>
                                      <strong>{track.title}</strong> — {track.summary}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}

                            <div className={styles.packDetailGroup}>
                              <span className={styles.packSpecLabel}>Habilidades & Presets MCP</span>
                              <p className={styles.packInlineProse}>{pack.skills.join(' · ')}</p>
                              <p className={styles.packInlineProse}>
                                MCP: {pack.mcp_presets.join(', ')}
                              </p>
                            </div>
                          </div>
                        )}

                        {/* Rodapé de Ações */}
                        <div className={styles.storeCardFooter}>
                          {pack.installed ? (
                            <>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className={styles.storeCardPrimaryBtn}
                                onClick={() => onNavigate(pack.tabs[0] || 'agents')}
                              >
                                <ArrowUpRight size={14} aria-hidden="true" />
                                <span>Abrir {pack.tab_labels[pack.tabs[0]] || 'módulo'}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="danger-ghost"
                                size="sm"
                                className={styles.storeCardSecondaryBtn}
                                disabled={isBusy}
                                onClick={() => void handleUninstall(pack)}
                              >
                                {isBusy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}
                                <span>{isBusy ? 'Removendo...' : 'Remover'}</span>
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className={styles.storeCardPrimaryBtn}
                                disabled={isBusy}
                                onClick={() => void handleInstall(pack)}
                              >
                                {isBusy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
                                <span>{isBusy ? 'Instalando...' : `Instalar ${pack.name}`}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className={styles.storeCardSecondaryBtn}
                                onClick={() =>
                                  setExpandedPacks((prev) => ({ ...prev, [pack.id]: !prev[pack.id] }))
                                }
                              >
                                <span>{isExpanded ? 'Fechar' : 'Detalhes'}</span>
                              </Button>
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </Grid>
              )}

              <div className={styles.registryBlock}>
                <PackRegistryPanel />
              </div>
            </>
          )}

          {/* DEPARTMENT 2: APPS & CONECTORES MCP */}
          {activeSection === 'apps' && (
            <>
              <PageHeader
                icon={<LayoutGrid size={16} aria-hidden="true" />}
                title="Apps & Conectores MCP"
                subtitle="Conecte ferramentas, cofres, repositórios GitHub, tokens do Figma, Context Sets e servidores MCP com que seus agentes trabalham."
                meta={[
                  <span key="conn">{connectedStoreApps.length} conectados</span>,
                  <span key="total">{allStoreApps.length} disponíveis</span>,
                ]}
                actions={
                  <Button
                    type="button"
                    onClick={() => setShowCustomAppModal(true)}
                    variant="primary"
                    size="sm"
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Adicionar personalizado</span>
                  </Button>
                }
              />

              <div className={styles.controls}>
                <SearchField
                  value={appSearch}
                  onChange={(e) => setAppSearch(e.target.value)}
                  onClear={() => setAppSearch('')}
                  placeholder="Buscar apps, integrações e servidores MCP..."
                  aria-label="Buscar apps e conectores"
                  containerClassName={styles.searchField}
                />

                <Segmented
                  options={[
                    { id: 'all' as const, label: `Todos (${appCategoryCounts.all})` },
                    { id: 'productivity' as const, label: `Produtividade (${appCategoryCounts.productivity})` },
                    { id: 'documents' as const, label: `Documentos (${appCategoryCounts.documents})` },
                    { id: 'development' as const, label: `Desenvolvimento (${appCategoryCounts.development})` },
                    { id: 'ai' as const, label: `IA & MCP (${appCategoryCounts.ai})` },
                    { id: 'live' as const, label: 'Integrações ao Vivo' },
                  ]}
                  value={appCategory}
                  onChange={setAppCategory}
                  aria-label="Categorias de apps e conectores"
                  className={styles.storeSegmented}
                />
              </div>

              {appCategory !== 'live' && (
                <>
                  {filteredApps.length === 0 ? (
                    <EmptyState
                      icon={<LayoutGrid size={24} aria-hidden="true" />}
                      title="Nenhum conector encontrado"
                      description="Ajuste o termo de busca ou adicione um conector MCP/REST personalizado."
                      actions={
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          onClick={() => {
                            setAppSearch('');
                            setAppCategory('all');
                          }}
                        >
                          Mostrar todos os apps
                        </Button>
                      }
                    />
                  ) : (
                    <Grid minItemWidth="wide" gap="lg">
                      {filteredApps.map((app) => {
                        const isConnected = connectedAppIds.includes(app.id);
                        return (
                          <article
                            key={app.id}
                            className={styles.storeCard}
                            data-installed={isConnected || undefined}
                          >
                            <div className={styles.storeCardHeader}>
                              <div className={styles.storeCardIdentity}>
                                <StoreAppIcon iconType={app.iconType} size={40} />
                                <div className={styles.storeCardTitles}>
                                  <div className={styles.storeCardTitleRow}>
                                    <h3 className={styles.storeCardTitle}>{app.name}</h3>
                                    {app.isCustom && (
                                      <span className={styles.storeCardHandle}>
                                        {app.connectionType?.toUpperCase() || 'MCP'}
                                      </span>
                                    )}
                                  </div>
                                  <div className={styles.storeCardSubtitle}>
                                    {APP_CATEGORY_LABELS[app.category]}
                                  </div>
                                </div>
                              </div>

                              <span
                                className={styles.storeCardBadge}
                                data-active={isConnected || undefined}
                              >
                                {isConnected ? 'CONECTADO' : APP_CATEGORY_SHORT_LABELS[app.category]}
                              </span>
                            </div>

                            <p className={styles.storeCardDesc}>{app.description}</p>

                            <div className={styles.storeCardFooter}>
                              <Button
                                type="button"
                                onClick={() => handleOpenAppModal(app)}
                                variant="secondary"
                                size="sm"
                                className={styles.storeCardPrimaryBtn}
                              >
                                {isConnected ? (
                                  <>
                                    <Check size={13} className={styles.successIcon} strokeWidth={2.5} aria-hidden="true" />
                                    <span>Configurar</span>
                                  </>
                                ) : (
                                  <>
                                    <Plus size={14} aria-hidden="true" />
                                    <span>Conectar</span>
                                  </>
                                )}
                              </Button>

                              {app.isCustom ? (
                                <IconButton
                                  type="button"
                                  onClick={() => removeCustomApp(app)}
                                  variant="danger-ghost"
                                  size="xs"
                                  icon={<Trash2 size={13} aria-hidden="true" />}
                                  title={`Remover conector ${app.name}`}
                                  aria-label={`Remover conector ${app.name}`}
                                />
                              ) : isConnected ? (
                                <Button
                                  type="button"
                                  onClick={() => disconnectApp(app.id)}
                                  variant="ghost"
                                  size="sm"
                                  className={styles.storeCardSecondaryBtn}
                                >
                                  <span>Desconectar</span>
                                </Button>
                              ) : null}
                            </div>
                          </article>
                        );
                      })}
                    </Grid>
                  )}
                </>
              )}

              {(appCategory === 'all' || appCategory === 'live') && (
                <div className={appCategory === 'all' && filteredApps.length > 0 ? styles.sectionDivider : undefined}>
                  <IntegrationsHubPanel
                    embedded
                    onSkillImported={() => {
                      void fetchSkills()
                        .then((s) => {
                          const list = Array.isArray(s) ? s : [];
                          setSkillsSnapshot(list);
                          setSkillsCountOverride({
                            total: list.length,
                            active: list.filter(isSkillActive).length,
                          });
                        })
                        .catch(() => {});
                    }}
                  />
                </div>
              )}
            </>
          )}

          {/* DEPARTMENT 3: AGENTES (TEMPLATES PRONTOS EM 1 CLIQUE) */}
          {activeSection === 'templates' && (
            <>
              <PageHeader
                icon={<Bot size={16} aria-hidden="true" />}
                title="Catálogo de Agentes IA"
                subtitle="Agentes autônomos com papéis formais, habilidades configuradas e personalidades prontas para instalar na sua equipe em 1 clique."
                meta={[
                  <span key="tpl">{AGENT_TEMPLATE_LIBRARY.length} especialistas prontos</span>,
                  <span key="inst">{installedAgents.length} instalados na equipe</span>,
                ]}
                actions={
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigate('agents')}
                  >
                    <Cpu size={14} aria-hidden="true" />
                    <span>Central de Agentes</span>
                  </Button>
                }
              />

              <AgentTemplateStoreGrid
                variant="store"
                installedAgents={installedAgents}
                onRefreshAgents={async () => {
                  const updated = await fetchAgents().catch(() => null);
                  if (Array.isArray(updated)) {
                    setInstalledAgents(updated);
                  }
                }}
                onOpenChat={(agent) => {
                  if (onOpenAgentChat) {
                    onOpenAgentChat(agent.role);
                  } else {
                    onNavigate('chat');
                  }
                }}
              />
            </>
          )}

          {/* DEPARTMENT 4: HABILIDADES (SKILLS) UNIFICADAS */}
          {activeSection === 'skills' && (
            <SkillsCatalogPanel
              variant="store"
              onOpenGitHubImport={() => onNavigate('github_import')}
              onSkillsCountChange={handleSkillsCountChange}
            />
          )}
        </Page>
      </div>

      {/* Inspetor de Núcleo de Agente */}
      {inspectingAgent && (
        <AgentCoreInspectorModal
          isOpen={Boolean(inspectingAgent)}
          agentRole={inspectingAgent.role}
          agentName={inspectingAgent.name}
          agentHandle={inspectingAgent.handle}
          onClose={() => setInspectingAgent(null)}
        />
      )}

      {/* Modal: Conectar / Gerenciar App */}
      <Modal
        isOpen={Boolean(selectedAppForModal)}
        onClose={() => setSelectedAppForModal(null)}
        title={selectedAppForModal?.name || 'Conector'}
        subtitle={
          selectedAppForModal && connectedAppIds.includes(selectedAppForModal.id)
            ? 'Conector ativo e sincronizado'
            : 'Conectar nova ferramenta'
        }
        icon={selectedAppForModal ? <StoreAppIcon iconType={selectedAppForModal.iconType} size={32} /> : undefined}
        maxWidth="sm"
        footer={
          selectedAppForModal ? (
            <div className={styles.modalFooter}>
              {connectedAppIds.includes(selectedAppForModal.id) && (
                <Button
                  type="button"
                  onClick={() => disconnectApp(selectedAppForModal.id)}
                  variant="danger"
                  size="sm"
                  className={styles.modalFooterStart}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>Desconectar</span>
                </Button>
              )}

              <Button
                type="button"
                onClick={() => setSelectedAppForModal(null)}
                variant="secondary"
                size="sm"
              >
                Cancelar
              </Button>

              <Button
                type="button"
                disabled={connectingApp}
                onClick={confirmAppConnection}
                variant="primary"
                size="sm"
              >
                {connectingApp
                  ? 'Conectando...'
                  : connectedAppIds.includes(selectedAppForModal.id)
                    ? 'Atualizar conexão'
                    : 'Salvar & Conectar'}
              </Button>
            </div>
          ) : undefined
        }
      >
        {selectedAppForModal && (
          <div className={styles.modalContent}>
            <p className={styles.modalText}>
              {selectedAppForModal.description}. Autorize o Calmon Studio a interagir com este serviço através das suas chaves de API ou webhook seguro.
            </p>

            {selectedAppForModal.isCustom && selectedAppForModal.endpoint && (
              <div className={styles.endpointCard}>
                <div className={styles.endpointLabel}>
                  Endpoint / Comando ({selectedAppForModal.connectionType?.toUpperCase() || 'MCP'})
                </div>
                <code className={styles.endpointCode}>
                  {selectedAppForModal.endpoint}
                </code>
              </div>
            )}

            <FormField
              id="store-app-token-input"
              label="Token de Acesso / Chave de API / Webhook URL"
              hint="As credenciais são criptografadas e persistidas no cofre isolado da sua conta."
            >
              <Input
                id="store-app-token-input"
                type="password"
                placeholder="Insira o token ou webhook..."
                value={appTokenInput}
                onChange={(e) => setAppTokenInput(e.target.value)}
                aria-describedby="store-app-token-input-hint"
              />
            </FormField>
          </div>
        )}
      </Modal>

      {/* Modal: Adicionar Conector Personalizado */}
      <Modal
        isOpen={showCustomAppModal}
        onClose={closeCustomAppModal}
        title="Adicionar Conector Personalizado"
        subtitle="Integre servidores MCP externos, webhooks customizados ou APIs REST aos seus agentes."
        icon={<Plug size={18} aria-hidden="true" />}
        maxWidth="sm"
      >
        <form onSubmit={handleSaveCustomConnector} className={styles.connectorForm}>
          <FormField id="custom-app-name" label="Nome da Ferramenta" required>
            <Input
              id="custom-app-name"
              type="text"
              placeholder="Ex: Minha API Interna, Notion MCP..."
              value={customAppName}
              onChange={(e) => setCustomAppName(e.target.value)}
              required
            />
          </FormField>

          <FormField id="custom-app-type" label="Tipo de Conexão">
            <Select
              id="custom-app-type"
              value={customAppType}
              onChange={(e) => setCustomAppType(e.target.value as 'mcp' | 'webhook' | 'custom_tool')}
            >
              <option value="mcp">Servidor MCP (Model Context Protocol via Stdio / SSE)</option>
              <option value="webhook">Webhook / Endpoint REST</option>
              <option value="custom_tool">Script Python / Shell Sandboxed</option>
            </Select>
          </FormField>

          <FormField id="custom-app-endpoint" label="Comando de Inicialização ou Endpoint URL" required>
            <Input
              id="custom-app-endpoint"
              type="text"
              placeholder="Ex: npx -y @modelcontextprotocol/server-postgres ou https://api.exemplo.com/mcp"
              value={customAppEndpoint}
              onChange={(e) => setCustomAppEndpoint(e.target.value)}
              className={styles.monoInput}
              required
            />
          </FormField>

          <div className={styles.formActions}>
            <Button
              type="button"
              onClick={closeCustomAppModal}
              variant="secondary"
              size="sm"
            >
              Cancelar
            </Button>
            <Button type="submit"
              variant="primary"
              size="sm">
              Adicionar Conector
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
