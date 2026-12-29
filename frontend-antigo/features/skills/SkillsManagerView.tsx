import React, { useState, useEffect, useMemo } from 'react';
import { emitAppEvent, subscribeAppEvent } from '../../shared/state/appBus';
import {
  LayoutGrid,
  Bot,
  BookOpen,
  RefreshCw,
  Check,
  Plus,
  Trash2,
  Upload,
  Plug,
  GitBranch,
} from 'lucide-react';
import {
  fetchSkills,
  toggleSkill,
  fetchAgents,
  fetchPonytailStatus,
  savePonytailLevel,
  deleteUserSkill,
} from '../../api';
import { SkillInfo, AgentInfo } from '../../types';
import { SkillCard } from './SkillCard';
import { SkillAgentModal } from './SkillAgentModal';
import { CreateSkillModal } from './CreateSkillModal';
import { SkillDetailsModal } from './SkillDetailsModal';
import { IntegrationsHubPanel } from './IntegrationsHubPanel';
import { notify } from '../../shared/common/Toast';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';
import { Modal } from '../../shared/common/Modal';
import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';
import { AGENT_TEMPLATE_LIBRARY } from '../../services/agents/agentTemplates';
import { AgentTemplateStoreGrid } from '../agents/AgentTemplateStoreGrid';
import {
  STORE_APPS,
  STORE_APPS_UPDATED_EVENT,
  createCustomStoreApp,
  loadConnectedAppIds,
  loadCustomStoreApps,
  saveConnectedAppIds,
  saveCustomStoreApps,
  type StoreAppItem,
  type StoreAppsUpdatedDetail,
} from '../../services/store/storeAppsCatalog';
import { StoreAppIcon } from '../store/StoreAppIcon';
import { Alert, Button, Input, SearchField, Segmented, Select } from '../../components/ui';
import { EmptyState, FormField, Grid, Page, PageHeader, Section, Toolbar } from '../../components/ui/layout';
import styles from './SkillsManagerView.module.css';

export type { StoreAppItem };

export interface SkillsManagerViewProps {
  initialTab?: 'apps' | 'agents' | 'skills' | 'integrations';
  onOpenGitHubImport?: () => void;
}

const normalizePonytailLevel = (raw?: string | null): 'off' | 'lite' | 'senior' | 'ultra' => {
  const val = String(raw || '').toLowerCase();
  if (val === 'off' || val === 'lite' || val === 'senior' || val === 'ultra') return val;
  if (val === 'strict') return 'senior';
  return 'senior';
};

export const SkillsManagerView: React.FC<SkillsManagerViewProps> = ({
  initialTab = 'apps',
  onOpenGitHubImport,
}) => {
  // Aba da Loja: Apps, Agentes, Habilidades ou Integrações & Context Sets
  const [activeStoreTab, setActiveStoreTab] = useState<'apps' | 'agents' | 'skills' | 'integrations'>(initialTab);

  useEffect(() => {
    setActiveStoreTab(initialTab);
  }, [initialTab]);

  // Estado das Habilidades
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [canManageSkills, setCanManageSkills] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [ponytailError, setPonytailError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryTab, setCategoryTab] = useState<'all' | 'arch' | 'sec' | 'qa' | 'custom'>('all');
  const [domainFilter, setDomainFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [skillAgentFilter, setSkillAgentFilter] = useState<string>('all');
  const [editingSkill, setEditingSkill] = useState<SkillInfo | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createModalTab, setCreateModalTab] = useState<'create' | 'import'>('create');
  const [viewingSkillDetails, setViewingSkillDetails] = useState<SkillInfo | null>(null);
  const [pendingDeleteSkill, setPendingDeleteSkill] = useState<{ id: string; name: string } | null>(null);
  const [deletingSkill, setDeletingSkill] = useState(false);

  // Estado do Modo Ponytail (Senior YAGNI)
  const [ponytailLevel, setPonytailLevel] = useState<string>('senior');
  const [savingPonytail, setSavingPonytail] = useState<boolean>(false);

  // Estado da Loja de Apps
  const [appSearchQuery, setAppSearchQuery] = useState('');
  const [connectedApps, setConnectedApps] = useState<string[]>(loadConnectedAppIds);
  const [customApps, setCustomApps] = useState<StoreAppItem[]>(loadCustomStoreApps);
  const [selectedAppForModal, setSelectedAppForModal] = useState<StoreAppItem | null>(null);
  const [showCustomAppModal, setShowCustomAppModal] = useState(false);
  const [appTokenInput, setAppTokenInput] = useState('');
  const [connectingApp, setConnectingApp] = useState(false);
  const [customAppName, setCustomAppName] = useState('');
  const [customAppType, setCustomAppType] = useState<'mcp' | 'webhook' | 'custom_tool'>('mcp');
  const [customAppEndpoint, setCustomAppEndpoint] = useState('');

  const saveConnectedApps = (list: string[]) => {
    setConnectedApps(saveConnectedAppIds(list));
  };

  const handleToggleConnect = (app: StoreAppItem) => {
    setAppTokenInput('');
    setSelectedAppForModal(app);
  };

  const confirmAppConnection = () => {
    if (!selectedAppForModal || connectingApp) return;
    setConnectingApp(true);
    try {
      const wasConnected = connectedApps.includes(selectedAppForModal.id);
      const next = Array.from(new Set([...connectedApps, selectedAppForModal.id]));
      saveConnectedApps(next);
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
    const next = connectedApps.filter((id) => id !== appId);
    saveConnectedApps(next);
    notify('App desconectado com sucesso!', 'info');
    setAppTokenInput('');
    setSelectedAppForModal(null);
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
    const created = createCustomStoreApp({
      name: customAppName,
      connectionType: customAppType,
      endpoint: customAppEndpoint,
    });
    setCustomApps(saveCustomStoreApps([...customApps, created]));
    saveConnectedApps([...connectedApps, created.id]);
    setAppSearchQuery('');
    notify(`Conector "${created.name}" cadastrado e conectado com sucesso!`, 'success');
    closeCustomAppModal();
  };

  const loadData = async () => {
    setLoading(true);
    const [skillsResult, agentsResult, ponytailResult] = await Promise.allSettled([
      fetchSkills(),
      fetchAgents(),
      fetchPonytailStatus(),
    ]);
    if (skillsResult.status === 'fulfilled') {
      setSkills(skillsResult.value);
      setCatalogError(null);
    } else {
      setCatalogError(
        skillsResult.reason instanceof Error
          ? skillsResult.reason.message
          : 'Falha ao carregar catálogo de habilidades.'
      );
    }
    if (agentsResult.status === 'fulfilled') {
      setAgents(agentsResult.value);
      setAgentsError(null);
    } else {
      setAgentsError(
        agentsResult.reason instanceof Error
          ? agentsResult.reason.message
          : 'Falha ao carregar agentes disponíveis.'
      );
    }
    if (ponytailResult.status === 'fulfilled') {
      setPonytailLevel(normalizePonytailLevel(ponytailResult.value.level));
      setPonytailError(null);
    } else {
      setPonytailError(
        ponytailResult.reason instanceof Error
          ? ponytailResult.reason.message
          : 'Falha ao carregar política Ponytail.'
      );
    }
    setLoading(false);
  };

  const handleDeleteSkill = (skillId: string, skillName: string) => {
    if (!canManageSkills) return;
    setPendingDeleteSkill({ id: skillId, name: skillName });
  };

  const confirmDeleteSkill = async () => {
    if (!canManageSkills || !pendingDeleteSkill) return;
    const { id: skillId, name: skillName } = pendingDeleteSkill;
    setDeletingSkill(true);
    try {
      const result = await deleteUserSkill(skillId);
      if (result?.status !== 'deleted' && !result?.deleted) {
        throw new Error('A habilidade não foi encontrada na sua conta.');
      }
      notify(`Habilidade "${skillName}" excluída com sucesso!`, 'success');
      setPendingDeleteSkill(null);
      await loadData();
    } catch (err: any) {
      notify(`Erro ao excluir habilidade: ${err.message}`, 'error');
    } finally {
      setDeletingSkill(false);
    }
  };

  const handlePonytailChange = async (newLevel: string) => {
    if (!isAdmin) return;
    setSavingPonytail(true);
    try {
      await savePonytailLevel(newLevel);
      setPonytailLevel(newLevel);
      notify(`Modo Ponytail atualizado para '${newLevel.toUpperCase()}'!`, 'success');
    } catch (err: any) {
      notify(`Erro ao alterar modo Ponytail: ${err.message}`, 'error');
    } finally {
      setSavingPonytail(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${API_BASE}/auth/me`)
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (cancelled) return;
        const human = principal?.kind === 'human';
        setIsAdmin(human && principal?.role === 'admin');
        setCanManageSkills(human && (principal?.role === 'admin' || principal?.role === 'developer'));
        setRoleLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setIsAdmin(false);
          setCanManageSkills(false);
          setRoleLoaded(true);
        }
      });
    loadData();
    const onAgentsUpdated = () => {
      loadData();
    };
    const onStoreAppsUpdated = (e: Event) => {
      const detail = (e as CustomEvent<StoreAppsUpdatedDetail>).detail;
      setConnectedApps(detail?.connectedAppIds ?? loadConnectedAppIds());
      setCustomApps(detail?.customApps ?? loadCustomStoreApps());
    };
    const unsubAgents = subscribeAppEvent('calmon:agents-updated', onAgentsUpdated);
    window.addEventListener(STORE_APPS_UPDATED_EVENT, onStoreAppsUpdated);
    return () => {
      cancelled = true;
      unsubAgents();
      window.removeEventListener(STORE_APPS_UPDATED_EVENT, onStoreAppsUpdated);
    };
  }, []);

  const handleToggle = async (skillId: string) => {
    if (!canManageSkills) return;
    try {
      await toggleSkill(skillId);
      await loadData();
    } catch (e) {
      notify(
        `Não foi possível alterar a habilidade: ${e instanceof Error ? e.message : 'erro desconhecido'}`,
        'error'
      );
    }
  };

  const domains = useMemo(() => {
    const set = new Set<string>();
    skills.forEach((s) => set.add(s.domain));
    return Array.from(set).sort();
  }, [skills]);

  const filteredSkills = useMemo(() => {
    return skills.filter((s) => {
      const q = searchQuery.toLowerCase();
      const matchSearch =
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q);

      const matchDomain = domainFilter === 'all' || s.domain === domainFilter;

      let matchCategory = true;
      if (categoryTab === 'arch') {
        matchCategory = ['web', 'backend', 'flutter', 'architecture', 'mobile'].includes(s.domain.toLowerCase());
      } else if (categoryTab === 'sec') {
        matchCategory =
          ['security', 'cve', 'devsecops', 'auth'].includes(s.domain.toLowerCase()) || s.id.includes('sec');
      } else if (categoryTab === 'qa') {
        matchCategory =
          ['qa', 'testing', 'test', 'tdd'].includes(s.domain.toLowerCase()) || s.id.includes('test');
      } else if (categoryTab === 'custom') {
        matchCategory =
          s.origin === 'user_created' || Boolean(s.origin?.includes('imported')) || s.id.startsWith('user_');
      }

      const isAct = s.is_approved && !s.is_revoked;
      const matchStatus =
        statusFilter === 'all' ||
        (statusFilter === 'active' && isAct) ||
        (statusFilter === 'inactive' && !isAct);

      const matchAgent =
        skillAgentFilter === 'all' || (s.assigned_agents || []).includes(skillAgentFilter);

      return matchSearch && matchDomain && matchStatus && matchCategory && matchAgent;
    });
  }, [skills, searchQuery, domainFilter, statusFilter, categoryTab, skillAgentFilter]);

  const activeCount = skills.filter((s) => s.is_approved && !s.is_revoked).length;

  const renderAppIcon = (iconType: string, size = 38) => (
    <StoreAppIcon iconType={iconType} size={size} />
  );

  const allStoreApps = useMemo(() => [...STORE_APPS, ...customApps], [customApps]);

  // Filtragem de apps na aba "Apps"
  const appsFiltered = useMemo(() => {
    const q = appSearchQuery.toLowerCase().trim();
    return allStoreApps.filter(
      (a) => !q || a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q)
    );
  }, [allStoreApps, appSearchQuery]);

  const appSections = useMemo(
    () =>
      [
        { id: 'productivity', title: 'Produtividade', items: appsFiltered.filter((a) => a.category === 'productivity') },
        { id: 'documents', title: 'Documentos', items: appsFiltered.filter((a) => a.category === 'documents') },
        {
          id: 'development',
          title: 'Desenvolvimento & Código',
          items: appsFiltered.filter((a) => a.category === 'development'),
        },
        {
          id: 'ai',
          title: 'Inteligência Artificial & MCP',
          items: appsFiltered.filter((a) => a.category === 'ai'),
        },
      ].filter((section) => section.items.length > 0),
    [appsFiltered]
  );

  const connectedStoreApps = useMemo(
    () => allStoreApps.filter((a) => connectedApps.includes(a.id)),
    [allStoreApps, connectedApps]
  );

  return (
    <div className={styles.layout}>
      {/* Sub-navegação lateral responsiva da Loja */}
      <aside className={styles.nav} aria-label="Navegação da Loja e Habilidades">
        <PageHeader headingLevel={2} title="Loja & Habilidades" className={styles.navHeader} />

        <nav className={styles.navList} aria-label="Seções da Loja e Habilidades">
          <div className={styles.navGroup}>
            <p className={styles.navGroupTitle}>Explorar</p>
            <button
              type="button"
              onClick={() => setActiveStoreTab('apps')}
              aria-current={activeStoreTab === 'apps' ? 'page' : undefined}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <LayoutGrid size={15} aria-hidden="true" />
                <span>Apps</span>
              </span>
              <span className={styles.navCount}>{allStoreApps.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveStoreTab('agents')}
              aria-current={activeStoreTab === 'agents' ? 'page' : undefined}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <Bot size={15} aria-hidden="true" />
                <span>Agentes</span>
              </span>
              <span className={styles.navCount}>{AGENT_TEMPLATE_LIBRARY.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveStoreTab('skills')}
              aria-current={activeStoreTab === 'skills' ? 'page' : undefined}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <BookOpen size={15} aria-hidden="true" />
                <span>Habilidades</span>
              </span>
              <span className={styles.navCount}>{skills.length}</span>
            </button>

            <button
              type="button"
              data-testid="store-tab-integrations"
              onClick={() => setActiveStoreTab('integrations')}
              aria-current={activeStoreTab === 'integrations' ? 'page' : undefined}
              className={styles.navItem}
            >
              <span className={styles.navItemLabel}>
                <Plug size={15} aria-hidden="true" />
                <span>Integrações & Context Sets</span>
              </span>
            </button>
          </div>

          {connectedStoreApps.length > 0 && (
            <div className={styles.navGroup}>
              <p className={styles.navGroupTitle}>Seus apps ({connectedStoreApps.length})</p>
              {connectedStoreApps.map((app) => (
                <button
                  key={app.id}
                  type="button"
                  onClick={() => setSelectedAppForModal(app)}
                  className={styles.navItem}
                >
                  <span className={styles.navAppLabel}>
                    {renderAppIcon(app.iconType, 18)}
                    <span className={styles.navAppName}>{app.name}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </nav>
      </aside>

      {/* Área Principal */}
      <div className={styles.content}>
        {/* VIEW 1: APPS */}
        {activeStoreTab === 'apps' && (
          <Page width="catalog">
            <PageHeader
              title="Apps & Conectores"
              subtitle="Conecte as ferramentas, cofres e servidores MCP com que seus agentes trabalham."
              icon={<LayoutGrid size={16} aria-hidden="true" />}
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

            <Toolbar label="Buscar apps e conectores">
              <SearchField
                value={appSearchQuery}
                onChange={(e) => setAppSearchQuery(e.target.value)}
                onClear={() => setAppSearchQuery('')}
                placeholder="Buscar apps e conectores..."
                aria-label="Buscar apps e conectores"
                containerClassName={styles.searchField}
              />
            </Toolbar>

            {appSections.length === 0 ? (
              <EmptyState
                icon={<LayoutGrid size={26} aria-hidden="true" />}
                title="Nenhum conector encontrado"
                description="Ajuste o termo de busca ou adicione um conector MCP/REST personalizado."
              />
            ) : (
              appSections.map((section) => (
                <Section
                  key={section.id}
                  title={
                    <>
                      {section.title}
                      <span className={styles.sectionCount}>· {section.items.length}</span>
                    </>
                  }
                >
                  <Grid minItemWidth="card">
                    {section.items.map((app) => {
                      const isConnected = connectedApps.includes(app.id);
                      return (
                        <div key={app.id} className={styles.appCard}>
                          <div className={styles.appCardIdentity}>
                            {renderAppIcon(app.iconType, 38)}
                            <div className={styles.appCardText}>
                              <div className={styles.appName}>{app.name}</div>
                              <div className={styles.appDesc}>{app.description}</div>
                            </div>
                          </div>

                          {isConnected ? (
                            <Button
                              type="button"
                              onClick={() => handleToggleConnect(app)}
                              variant="success"
                              size="xs"
                              className={styles.shrink0}
                            >
                              <Check size={13} strokeWidth={2.5} aria-hidden="true" />
                              <span>Conectado</span>
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              onClick={() => handleToggleConnect(app)}
                              variant="secondary"
                              size="xs"
                              className={styles.shrink0}
                            >
                              <Plus size={13} aria-hidden="true" />
                              <span>Conectar</span>
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </Grid>
                </Section>
              ))
            )}
          </Page>
        )}

        {/* VIEW 2: AGENTES (Biblioteca Unificada Pronta em 1 Clique) */}
        {activeStoreTab === 'agents' && (
          <Page width="catalog">
            <PageHeader
              title="Loja de Agentes IA Prontos"
              subtitle="Todos os agentes — do dia a dia à engenharia, dados e segurança — já prontos com habilidades configuradas. Instale em 1 clique e desinstale os que não usar."
              icon={<Bot size={16} aria-hidden="true" />}
              meta={[
                <span key="tpl">{AGENT_TEMPLATE_LIBRARY.length} templates prontos</span>,
                <span key="active">{agents.length} instalados na sua equipe</span>,
              ]}
            />

            <AgentTemplateStoreGrid
              installedAgents={agents}
              onRefreshAgents={loadData}
              onOpenChat={(ag) => {
                emitAppEvent("calmon:open-agent-chat", { agentId: ag.role, agentName: ag.proper_name || ag.name });
              }}
            />
          </Page>
        )}

        {/* VIEW 3: HABILIDADES DOS AGENTES */}
        {activeStoreTab === 'skills' && (
          <Page width="catalog" className={styles.skillsContainer}>
            {!roleLoaded && (
              <Alert tone="info">A verificar permissões do Gestor de Habilidades…</Alert>
            )}

            <PageHeader
              title="Habilidades dos Agentes"
              subtitle="Capacidades modulares, ferramentas e diretrizes especializadas que você pode anexar diretamente aos seus agentes instalados."
              icon={<BookOpen size={16} aria-hidden="true" />}
              meta={[
                <span key="active">
                  <strong className={styles.metaStrong}>
                    {activeCount}/{skills.length}
                  </strong>{' '}
                  ativas
                </span>,
                <span key="spec">{agents.length} agentes instalados</span>,
              ]}
              actions={
                <>
                  {canManageSkills && (
                    <>
                      <Button
                        type="button"
                        onClick={() => {
                          setCreateModalTab('create');
                          setShowCreateModal(true);
                        }}
                        variant="primary"
                        size="sm"
                      >
                        <Plus size={14} aria-hidden="true" />
                        <span>Nova Habilidade</span>
                      </Button>

                      <Button
                        type="button"
                        onClick={() => {
                          setCreateModalTab('import');
                          setShowCreateModal(true);
                        }}
                        variant="secondary"
                        size="sm"
                      >
                        <Upload size={14} aria-hidden="true" />
                        <span>Importar Habilidade</span>
                      </Button>
                    </>
                  )}

                  {onOpenGitHubImport && (
                    <Button
                      type="button"
                      onClick={onOpenGitHubImport}
                      variant="secondary"
                      size="sm"
                    >
                      <GitBranch size={14} aria-hidden="true" />
                      <span>Importar do GitHub</span>
                    </Button>
                  )}

                  <Button
                    type="button"
                    onClick={() => loadData()}
                    variant="secondary"
                    size="sm"
                  >
                    <RefreshCw size={13} className={loading ? 'spin' : ''} aria-hidden="true" />
                    <span>{loading ? 'Atualizando...' : 'Atualizar'}</span>
                  </Button>
                </>
              }
            />

            {catalogError && (
              <Alert tone="danger" title="Catálogo de habilidades indisponível">
                {catalogError}
              </Alert>
            )}
            {agentsError && (
              <Alert tone="warning">Agentes indisponíveis: {agentsError}</Alert>
            )}
            {ponytailError && (
              <Alert tone="warning">Política Ponytail indisponível: {ponytailError}</Alert>
            )}

            {/* Política Ponytail */}
            <Section
              panel
              title="Modo Ponytail (The Laziest Senior Developer)"
              subtitle="Política global de minimalismo técnico: reaproveitar código existente, usar standard library e evitar dependências redundantes."
              actions={
                <span
                  className={styles.ponytailBadge}
                  data-active={ponytailLevel !== 'off' || undefined}
                >
                  · {ponytailLevel !== 'off' ? 'YAGNI Ativo' : 'Desativado'}
                </span>
              }
            >
              <div className={styles.settingRow}>
                <label htmlFor="ponytail-level-select" className={styles.controlLabel}>
                  Nível:
                </label>
                {isAdmin ? (
                  <Select
                    id="ponytail-level-select"
                    value={ponytailLevel}
                    disabled={savingPonytail}
                    onChange={(e) => handlePonytailChange(e.target.value)}
                    aria-label="Nível do modo Ponytail"
                    className={styles.ponytailSelect}
                  >
                    <option value="off">Desativado (Criação Livre)</option>
                    <option value="lite">Ponytail Leve (Evita Pacotes)</option>
                    <option value="senior">Ponytail Sênior (YAGNI & DRY Padrão)</option>
                    <option value="ultra">Ponytail Ultra (Minimalismo Radical)</option>
                  </Select>
                ) : (
                  <span className={styles.ponytailValue}>
                    {ponytailLevel.toUpperCase()} · definido pelo administrador
                  </span>
                )}
              </div>
            </Section>

            {/* Categorias de Skills */}
            <Toolbar label="Categorias de habilidades">
              <Segmented
                options={[
                  { id: 'all' as const, label: `Todas (${skills.length})` },
                  { id: 'arch' as const, label: 'Arquitetura & Clean Code' },
                  { id: 'sec' as const, label: 'Cibersegurança & OWASP' },
                  { id: 'qa' as const, label: 'QA & Testes' },
                  { id: 'custom' as const, label: 'Customizadas' },
                ]}
                value={categoryTab}
                onChange={setCategoryTab}
                aria-label="Categorias de habilidades"
                className={styles.categoryTabs}
              />
            </Toolbar>

            {/* Barra de Filtros e Busca de Skills */}
            <Toolbar label="Filtros de habilidades" align="between">
              <SearchField
                placeholder="Buscar por nome, ID ou descrição da skill..."
                aria-label="Buscar habilidades"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onClear={() => setSearchQuery('')}
                containerClassName={styles.searchField}
              />

              <div className={styles.filtersGroup}>
                <Select
                  value={domainFilter}
                  onChange={(e) => setDomainFilter(e.target.value)}
                  aria-label="Filtrar por domínio"
                  className={styles.filterSelect}
                >
                  <option value="all">Todos os Domínios</option>
                  {domains.map((dom) => (
                    <option key={dom} value={dom}>
                      {dom.toUpperCase()}
                    </option>
                  ))}
                </Select>

                <Select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                  aria-label="Filtrar por status"
                  className={styles.filterSelect}
                >
                  <option value="all">Todos os Status</option>
                  <option value="active">Apenas Ativas</option>
                  <option value="inactive">Apenas Desativadas</option>
                </Select>

                <Select
                  value={skillAgentFilter}
                  onChange={(e) => setSkillAgentFilter(e.target.value)}
                  aria-label="Filtrar por agente"
                  className={styles.filterSelect}
                >
                  <option value="all">Todos os Agentes</option>
                  {agents.map((ag) => (
                    <option key={ag.role} value={ag.role}>
                      {ag.proper_name || ag.name || ag.role}
                    </option>
                  ))}
                </Select>
              </div>
            </Toolbar>

            {/* Grid de Skills */}
            {loading ? (
              <EmptyState
                icon={<RefreshCw size={22} className="spin" aria-hidden="true" />}
                title="Carregando catálogo"
                description="Carregando catálogo de skills e vinculações..."
              />
            ) : catalogError ? (
              <Alert tone="danger">
                O catálogo não pôde ser carregado. Atualize a página ou tente novamente.
              </Alert>
            ) : filteredSkills.length === 0 ? (
              <EmptyState
                icon={<BookOpen size={28} aria-hidden="true" />}
                title="Nenhuma skill encontrada com os filtros selecionados"
                description="Limpe a busca ou altere a categoria para visualizar outras habilidades disponíveis."
              />
            ) : (
              <Grid minItemWidth="card">
                {filteredSkills.map((skill) => (
                  <SkillCard
                    key={skill.id}
                    skill={skill}
                    agents={agents}
                    onToggle={handleToggle}
                    onEditAgents={(s) => setEditingSkill(s)}
                    onViewInstructions={(s) => setViewingSkillDetails(s)}
                    onDelete={canManageSkills ? handleDeleteSkill : undefined}
                    canManageSkills={canManageSkills}
                    isAdmin={isAdmin}
                  />
                ))}
              </Grid>
            )}
          </Page>
        )}

        {/* VIEW 4: INTEGRAÇÕES REAIS & CONTEXT SETS */}
        {activeStoreTab === 'integrations' && (
          <IntegrationsHubPanel onSkillImported={loadData} />
        )}
      </div>

      {/* Modal: Conectar / Gerenciar App */}
      <Modal
        isOpen={Boolean(selectedAppForModal)}
        onClose={() => setSelectedAppForModal(null)}
        title={selectedAppForModal?.name || 'Conector'}
        subtitle={
          selectedAppForModal && connectedApps.includes(selectedAppForModal.id)
            ? 'Conector ativo e sincronizado'
            : 'Conectar nova ferramenta'
        }
        icon={selectedAppForModal ? renderAppIcon(selectedAppForModal.iconType, 32) : undefined}
        maxWidth="sm"
        footer={
          selectedAppForModal ? (
            <div className={styles.modalFooter}>
              {connectedApps.includes(selectedAppForModal.id) && (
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
                {connectingApp ? 'Conectando...' : 'Salvar & Conectar'}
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

      {/* Modal de Detalhes e Diretrizes da Skill */}
      {viewingSkillDetails && (
        <SkillDetailsModal
          isOpen={true}
          onClose={() => setViewingSkillDetails(null)}
          skill={viewingSkillDetails}
          onEditAgents={(s) => setEditingSkill(s)}
          canManageSkills={canManageSkills}
        />
      )}

      {/* Modal de Vinculação de Agentes da Skill */}
      {canManageSkills && editingSkill && (
        <SkillAgentModal
          isOpen={true}
          onClose={() => setEditingSkill(null)}
          skill={editingSkill}
          agents={agents}
          onSaved={loadData}
        />
      )}

      {/* Modal de Criação / Importação de Skill ECC */}
      {canManageSkills && showCreateModal && (
        <CreateSkillModal
          isOpen={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          agents={agents}
          onSkillCreated={loadData}
          initialTab={createModalTab}
        />
      )}

      <ConfirmDialog
        isOpen={Boolean(pendingDeleteSkill)}
        title="Excluir habilidade"
        description={
          pendingDeleteSkill ? (
            <>
              Tem certeza que deseja excluir a habilidade <strong>{pendingDeleteSkill.name}</strong>? Esta ação não pode ser desfeita.
            </>
          ) : null
        }
        confirmLabel="Excluir"
        tone="danger"
        isLoading={deletingSkill}
        onConfirm={confirmDeleteSkill}
        onCancel={() => setPendingDeleteSkill(null)}
      />
    </div>
  );
};
