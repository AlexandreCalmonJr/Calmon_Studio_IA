import React, { useState, useEffect, useMemo } from 'react';
import { emitAppEvent, subscribeAppEvent } from '../../shared/state/appBus';
import { BookOpen, Bot, Code2, Compass, Cpu, GitBranch, Package, Play, Plus, RefreshCw, Search, SlidersHorizontal, Sparkles, Store, Trash2, X } from 'lucide-react';
import { AgentInfo, getAgentLabel, getModelLabel } from '../../types';
import { deleteAgent, fetchAgents, updateAgentConfig } from '../../api';
import { notify } from '../../shared/common/Toast';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';
import { AgentActionsModal } from './AgentActionsModal';
import { AgentCreatorModal } from './AgentCreatorModal';
import { AgentCoreInspectorModal } from './AgentCoreInspectorModal';
import { AgentPackageEditorModal } from './AgentPackageEditorModal';
import { AgentPlayground } from './AgentPlayground';
import { AgentRouteModal } from './AgentRouteModal';
import { AgentSchemaModeView } from './AgentSchemaModeView';
import { AgentSkillsModal } from './AgentSkillsModal';
import { AgentTemplateStoreGrid } from './AgentTemplateStoreGrid';
import { MascotAvatar } from '../../shared/common/MascotAvatar';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { AGENT_TEMPLATE_LIBRARY, canUninstallAgent } from '../../services/agents/agentTemplates';
import { Alert, Button, IconButton } from '../../components/ui';
import { EmptyState, Grid, Page, PageHeader, Section, Toolbar } from '../../components/ui/layout';
import {
  fetchAllAgentCores,
  PACKS_UPDATED_EVENT,
  type AgentCoreEnvelope,
} from '../../services/api/packs';
import styles from './AgentCenterView.module.css';

type AgentCategory = 'all' | 'studies' | 'creative' | 'security' | 'business' | 'dev';
type AgentCenterSection = 'installed' | 'schema' | 'store';

interface AgentCenterViewProps {
  onOpenGitHubImport?: () => void;
  onOpenPackStore?: () => void;
  onOpenArchitecture?: () => void;
}

const CATEGORY_FILTERS: Array<{ id: AgentCategory; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'studies', label: 'Estudos & Pesquisa' },
  { id: 'creative', label: 'Criativo & Docs' },
  { id: 'security', label: 'Segurança' },
  { id: 'business', label: 'Finanças' },
  { id: 'dev', label: 'Engenharia' },
];

export const AgentCenterView: React.FC<AgentCenterViewProps> = ({
  onOpenGitHubImport,
  onOpenPackStore,
  onOpenArchitecture,
}) => {
  const { assistantName, experienceMode } = useAssistantIdentity();
  const isSimpleMode = experienceMode === 'simple';
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentCoresByRole, setAgentCoresByRole] = useState<Record<string, AgentCoreEnvelope>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [section, setSection] = useState<AgentCenterSection>('installed');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<AgentCategory>('all');

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentInfo | null>(null);
  const [selectedPlaygroundAgent, setSelectedPlaygroundAgent] = useState<AgentInfo | null>(null);
  const [selectedActionsAgent, setSelectedActionsAgent] = useState<AgentInfo | null>(null);
  const [selectedRouteAgent, setSelectedRouteAgent] = useState<AgentInfo | null>(null);
  const [selectedSkillsAgent, setSelectedSkillsAgent] = useState<AgentInfo | null>(null);
  const [selectedCoreAgent, setSelectedCoreAgent] = useState<AgentInfo | null>(null);
  const [selectedPackageAgent, setSelectedPackageAgent] = useState<AgentInfo | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<AgentInfo | null>(null);
  const [uninstalling, setUninstalling] = useState(false);

  const handleConfirmUninstall = async () => {
    if (!pendingUninstall) return;
    setUninstalling(true);
    try {
      const label = pendingUninstall.proper_name || pendingUninstall.name || getAgentLabel(pendingUninstall.role);
      await deleteAgent(pendingUninstall.role);
      notify(`${label} foi desinstalado da sua equipe.`, 'info');
      setPendingUninstall(null);
      await loadAgents();
      emitAppEvent("calmon:agents-updated");
    } catch (err: any) {
      notify(err?.message || 'Não foi possível desinstalar este agente.', 'error');
    } finally {
      setUninstalling(false);
    }
  };

  const handleResetAgentToHybrid = async (role: string) => {
    try {
      await updateAgentConfig(role, {
        preferred_model: 'auto',
        routing_policy: 'auto_hybrid',
        change_summary: 'Restaurado para Modo Híbrido padrão',
      });
      notify(`Especialista '${getAgentLabel(role)}' restaurado para o Modo Híbrido.`, 'success');
      await loadAgents();
    } catch (err: any) {
      notify(`Erro ao restaurar especialista: ${err.message}`, 'error');
    }
  };

  const loadAgents = async () => {
    setLoading(true);
    try {
      const [data, coresList] = await Promise.all([
        fetchAgents(),
        fetchAllAgentCores().catch(() => [] as AgentCoreEnvelope[]),
      ]);
      setAgents(data);
      const nextMap: Record<string, AgentCoreEnvelope> = {};
      for (const item of coresList) {
        if (item?.core?.agent_role) {
          nextMap[item.core.agent_role] = item;
        }
      }
      setAgentCoresByRole(nextMap);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Falha ao carregar o catálogo de agentes.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAgents();
    const onAgentsUpdated = () => {
      void loadAgents();
    };
    const unsubAgents = subscribeAppEvent('calmon:agents-updated', onAgentsUpdated);
    window.addEventListener(PACKS_UPDATED_EVENT, onAgentsUpdated);
    return () => {
      unsubAgents();
      window.removeEventListener(PACKS_UPDATED_EVENT, onAgentsUpdated);
    };
  }, []);

  const filteredAgents = useMemo(() => {
    return agents.filter((ag) => {
      const q = search.toLowerCase().trim();
      const matchSearch =
        !q ||
        (ag.proper_name || '').toLowerCase().includes(q) ||
        (ag.handle || '').toLowerCase().includes(q) ||
        ag.name.toLowerCase().includes(q) ||
        ag.role.toLowerCase().includes(q) ||
        getAgentLabel(ag.role).toLowerCase().includes(q) ||
        ag.mission.toLowerCase().includes(q);

      if (!matchSearch) return false;
      if (categoryFilter === 'all') return true;
      return (ag.category || 'dev') === categoryFilter;
    });
  }, [agents, search, categoryFilter]);

  const openCreateModal = () => {
    setEditingAgent(null);
    setCreatorOpen(true);
  };

  const openEditModal = (agent: AgentInfo) => {
    setEditingAgent(agent);
    setCreatorOpen(true);
  };

  const sectionTabs: Array<{ id: AgentCenterSection; label: string; icon: React.ReactNode }> = [
    { id: 'installed', label: `Meus Agentes (${agents.length})`, icon: <Bot size={14} aria-hidden="true" /> },
    { id: 'schema', label: `Modo Schema (${agents.length})`, icon: <Code2 size={14} aria-hidden="true" /> },
    { id: 'store', label: `Loja de Agentes Prontos (${AGENT_TEMPLATE_LIBRARY.length})`, icon: <Sparkles size={14} aria-hidden="true" /> },
  ];

  return (
    <Page className={styles.page}>
      <PageHeader
        icon={<Bot size={18} aria-hidden="true" />}
        title={isSimpleMode ? `Equipe de ${assistantName}` : 'Central de Agentes & Loja de Templates'}
        subtitle={
          isSimpleMode
            ? `Instale agentes prontos com habilidades configuradas em 1 clique ou remova os que você não usa — sem precisar preencher formulários.`
            : 'Instale templates prontos com habilidades pré-configuradas, desinstale agentes que não usa ou crie especialistas sob medida com mascote e roteamento.'
        }
        meta={[
          `${agents.length} especialista(s) instalados`,
          `${AGENT_TEMPLATE_LIBRARY.length} templates prontos na loja`,
        ]}
        actions={
          <Toolbar label="Ações da central de agentes" align="end">
            <Button
              type="button"
              onClick={loadAgents}
              disabled={loading}
              variant="secondary"
              size="sm"
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" />
              <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
            </Button>
            <Button type="button" onClick={openCreateModal} variant="secondary" size="sm">
              <Plus size={14} aria-hidden="true" />
              <span>Criar do zero</span>
            </Button>
            {onOpenArchitecture && (
              <Button type="button" onClick={onOpenArchitecture} variant="secondary" size="sm">
                <Compass size={14} aria-hidden="true" />
                <span>Agente de Arquitetura</span>
              </Button>
            )}
            {onOpenPackStore && (
              <Button type="button" onClick={onOpenPackStore} variant="secondary" size="sm">
                <Package size={14} aria-hidden="true" />
                <span>Loja de Pacotes</span>
              </Button>
            )}
            {onOpenGitHubImport && (
              <Button type="button" onClick={onOpenGitHubImport} variant="secondary" size="sm">
                <GitBranch size={14} aria-hidden="true" />
                <span>Importar do GitHub</span>
              </Button>
            )}
            <Button
              type="button"
              onClick={() => setSection(section === 'store' ? 'installed' : 'store')}
              variant="primary"
              size="sm"
            >
              <Store size={14} aria-hidden="true" />
              <span>{section === 'store' ? 'Ver meus instalados' : 'Loja de Agentes Prontos'}</span>
            </Button>
          </Toolbar>
        }
      />

      {/* Alternador principal: instalados, modo schema ou loja. */}
      <div className={styles.tabs} role="tablist" aria-label="Seções da central de agentes">
        {sectionTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={section === tab.id}
            data-active={section === tab.id}
            onClick={() => setSection(tab.id)}
            className={styles.tab}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {loadError && (
        <Alert
          tone="danger"
          title="Não foi possível carregar os agentes"
          actions={
            <Button type="button" onClick={loadAgents} variant="ghost" size="xs">
              Tentar novamente
            </Button>
          }
        >
          {loadError}
        </Alert>
      )}

      {section === 'store' ? (
        <AgentTemplateStoreGrid
          installedAgents={agents}
          onRefreshAgents={loadAgents}
          onOpenChat={(ag) => {
            emitAppEvent("calmon:open-agent-chat", { agentId: ag.role, agentName: ag.proper_name || ag.name });
          }}
        />
      ) : section === 'schema' ? (
        <AgentSchemaModeView
          agents={agents}
          agentCoresByRole={agentCoresByRole}
          onCoreSaved={(role, envelope) => {
            setAgentCoresByRole((prev) => ({ ...prev, [role]: envelope }));
            void loadAgents();
          }}
          onOpenFullInspector={(agent) => setSelectedCoreAgent(agent)}
        />
      ) : (
        <Section
          title="Especialistas instalados"
          subtitle="Cada agente traz mascote, motor de roteamento e habilidades próprias."
          aria-busy={loading}
        >
          {/* Busca e categorias */}
          <Toolbar label="Filtros de especialistas" align="between" className={styles.filters}>
            <div className={styles.search}>
              <Search size={14} aria-hidden="true" />
              <input
                type="text"
                placeholder="Buscar por nome próprio (Kira, Clara, Newton...), @handle ou missão..."
                aria-label="Filtrar especialistas"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={styles.searchInput}
              />
              {search && (
                <IconButton
                  size="xs"
                  variant="ghost"
                  onClick={() => setSearch('')}
                  aria-label="Limpar busca"
                  icon={<X size={12} aria-hidden="true" />}
                />
              )}
            </div>

            <div className={styles.tabs} role="tablist" aria-label="Categorias de agentes">
              {CATEGORY_FILTERS.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={categoryFilter === cat.id}
                  data-active={categoryFilter === cat.id}
                  onClick={() => setCategoryFilter(cat.id)}
                  className={styles.tab}
                >
                  {cat.id === 'all' ? `${cat.label} (${agents.length})` : cat.label}
                </button>
              ))}
            </div>
          </Toolbar>

          {filteredAgents.length === 0 && !loading && !loadError && (
            <EmptyState
              icon={<Bot size={22} aria-hidden="true" />}
              title={
                agents.length === 0
                  ? 'Nenhum especialista encontrado.'
                  : 'Nenhum especialista corresponde aos filtros selecionados.'
              }
              actions={
                <>
                  <Button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setCategoryFilter('all');
                    }}
                    variant="secondary"
                    size="xs"
                  >
                    Limpar filtros
                  </Button>
                  <Button type="button" onClick={() => setSection('store')} variant="primary" size="xs">
                    Explorar Loja de Agentes Prontos
                  </Button>
                </>
              }
            />
          )}

          <Grid minItemWidth="card" gap="md" className={styles.agentGrid}>
            {filteredAgents.map((agent) => {
              const isOnlineModel =
                agent.routing_policy === 'online_only' ||
                (agent.preferred_model || '').toLowerCase().startsWith('gemini-');
              const modeLabel =
                agent.routing_policy === 'local_only'
                  ? 'LOCAL · Ollama'
                  : isOnlineModel
                    ? 'ONLINE · Gemini'
                    : 'HÍBRIDO · Local/Gemini';
              const modelDisplay = getModelLabel(agent.preferred_model);
              const properName = agent.proper_name || getAgentLabel(agent.role);
              const handleLabel = agent.handle || `@${agent.role.split('_')[0]}`;
              const core = agentCoresByRole[agent.role];

              return (
                <article key={agent.role} className={styles.card}>
                  <div>
                    <div className={styles.cardHeader}>
                      <MascotAvatar
                        mascot={agent.mascot}
                        role={agent.role}
                        name={properName}
                        size={46}
                      />
                      <div className={styles.identity}>
                        <div className={styles.nameRow}>
                          <h3 className={styles.name}>{properName}</h3>
                          <span className={styles.handle}>{handleLabel}</span>
                        </div>
                        <div className={styles.role}>{agent.name || getAgentLabel(agent.role)}</div>
                      </div>
                    </div>

                    <p className={styles.mission}>{agent.mission}</p>

                    {(() => {
                      const matchedTpl = AGENT_TEMPLATE_LIBRARY.find(
                        (t) =>
                          t.templateId === agent.template_id ||
                          t.role === agent.role ||
                          t.handle.toLowerCase() === handleLabel.toLowerCase()
                      );
                      const skillLabels =
                        agent.installed_skills && agent.installed_skills.length > 0
                          ? agent.installed_skills
                          : matchedTpl
                            ? matchedTpl.skills.map((sk) => sk.name)
                            : [];
                      if (skillLabels.length === 0) return null;
                      return (
                        <div className={styles.skills}>
                          {skillLabels.slice(0, 3).map((label) => (
                            <span key={label} className={styles.skill}>
                              {label}
                            </span>
                          ))}
                          {skillLabels.length > 3 && (
                            <span className={styles.skillMore}>+{skillLabels.length - 3} habilidades</span>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <div className={styles.meta}>
                    <div className={styles.metaRow}>
                      <span className={styles.metaLabel}>Motor</span>
                      <span className={styles.metaValue} data-online={isOnlineModel}>
                        {modeLabel}
                      </span>
                    </div>

                    <div className={styles.metaRow}>
                      <span className={styles.metaLabel}>Modelo</span>
                      <span className={styles.metaModel}>{modelDisplay}</span>
                    </div>

                    {core && (
                      <div className={styles.coreInfo}>
                        <span>Núcleo: {core.readiness.orchestrationLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className={styles.mono}>{core.core.max_steps} passos</span>
                        <span aria-hidden="true">·</span>
                        <span className={styles.mono}>${core.core.daily_budget_usd}/dia</span>
                      </div>
                    )}

                    <div className={styles.scaleInfo}>
                      <span>{agent.strict_focus ? 'Foco estrito' : 'Escopo flexível'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{agent.is_read_only ? 'Somente leitura' : 'Pode propor ações'}</span>
                      <span aria-hidden="true">·</span>
                      <span className={styles.mono}>v{agent.version || 1}</span>
                    </div>
                  </div>

                  <div className={styles.actions}>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className={styles.action}
                      onClick={() => setSelectedCoreAgent(agent)}
                      aria-label={`Configurar núcleo de ${properName} (${handleLabel})`}
                    >
                      <Cpu size={13} aria-hidden="true" />
                      <span>Núcleo</span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className={styles.actionWide}
                      onClick={() => setSelectedPackageAgent(agent)}
                      aria-label={`Editar pacote SOUL, MEMORY, SKILL e referências de ${properName}`}
                    >
                      <Package size={13} aria-hidden="true" />
                      <span>Pacote</span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className={styles.actionWide}
                      onClick={() => setSelectedSkillsAgent(agent)}
                    >
                      <BookOpen size={13} aria-hidden="true" />
                      <span>Habilidades</span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className={styles.action}
                      onClick={() => openEditModal(agent)}
                    >
                      <SlidersHorizontal size={13} aria-hidden="true" />
                      <span>Editar</span>
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      className={styles.action}
                      onClick={() => setSelectedPlaygroundAgent(agent)}
                    >
                      <Play size={13} aria-hidden="true" />
                      <span>Testar</span>
                    </Button>
                    {canUninstallAgent(agent) && (
                      <IconButton
                        variant="ghost"
                        size="xs"
                        className={styles.dangerAction}
                        title={`Desinstalar ${properName}`}
                        aria-label={`Desinstalar ${properName}`}
                        onClick={() => setPendingUninstall(agent)}
                        icon={<Trash2 size={14} aria-hidden="true" />}
                      />
                    )}
                  </div>
                </article>
              );
            })}
          </Grid>
        </Section>
      )}

      <ConfirmDialog
        isOpen={Boolean(pendingUninstall)}
        title={`Desinstalar ${pendingUninstall?.proper_name || pendingUninstall?.name || 'agente'}?`}
        description={
          <>
            O especialista{' '}
            <strong>
              {pendingUninstall?.proper_name || pendingUninstall?.name}
            </strong>{' '}
            será removido da sua equipe ativa. Se quiser usar novamente depois, basta reinstalá-lo em
            1 clique na aba <strong>Loja de Agentes Prontos</strong>.
          </>
        }
        confirmLabel="Desinstalar agente"
        cancelLabel="Cancelar"
        tone="danger"
        isLoading={uninstalling}
        onCancel={() => setPendingUninstall(null)}
        onConfirm={handleConfirmUninstall}
      />

      {creatorOpen && (
        <AgentCreatorModal
          isOpen={creatorOpen}
          editingAgent={editingAgent}
          allAgents={agents}
          onClose={() => {
            setCreatorOpen(false);
            setEditingAgent(null);
          }}
          onSaved={loadAgents}
        />
      )}

      {selectedActionsAgent && (
        <AgentActionsModal
          isOpen={true}
          agent={selectedActionsAgent}
          onClose={() => setSelectedActionsAgent(null)}
          onOpenConfig={() => openEditModal(selectedActionsAgent)}
          onOpenPlayground={() => setSelectedPlaygroundAgent(selectedActionsAgent)}
          onResetToHybridDefault={() => handleResetAgentToHybrid(selectedActionsAgent.role)}
        />
      )}

      {selectedPlaygroundAgent && (
        <AgentPlayground
          isOpen={true}
          agent={selectedPlaygroundAgent}
          onClose={() => setSelectedPlaygroundAgent(null)}
        />
      )}

      {selectedRouteAgent && (
        <AgentRouteModal
          isOpen={true}
          agent={selectedRouteAgent}
          onClose={() => setSelectedRouteAgent(null)}
          onSaved={loadAgents}
        />
      )}

      {selectedSkillsAgent && (
        <AgentSkillsModal
          isOpen={true}
          agent={selectedSkillsAgent}
          onClose={() => setSelectedSkillsAgent(null)}
          onSaved={loadAgents}
        />
      )}

      {selectedPackageAgent && (
        <AgentPackageEditorModal
          isOpen={true}
          agentRole={selectedPackageAgent.role}
          agentName={selectedPackageAgent.proper_name || selectedPackageAgent.name}
          onClose={() => setSelectedPackageAgent(null)}
          onSaved={() => {
            void loadAgents();
          }}
        />
      )}

      {selectedCoreAgent && (
        <AgentCoreInspectorModal
          isOpen={true}
          agentRole={selectedCoreAgent.role}
          agentName={selectedCoreAgent.proper_name || selectedCoreAgent.name}
          agentHandle={selectedCoreAgent.handle}
          onClose={() => setSelectedCoreAgent(null)}
          onSaved={(updatedCore, updatedReadiness) => {
            setAgentCoresByRole((prev) => ({
              ...prev,
              [updatedCore.agent_role]: {
                core: updatedCore,
                readiness: updatedReadiness,
              },
            }));
            void loadAgents();
          }}
        />
      )}
    </Page>
  );
};
