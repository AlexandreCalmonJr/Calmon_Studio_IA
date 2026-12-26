import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  Boxes,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  FileText,
  Filter,
  GitBranch,
  Shapes,
  Globe,
  HardDrive,
  Layers,
  Mail,
  MessageSquare,
  Plug,
  Plus,
  Settings2,
  ShieldCheck,
  Trash2,
  Users,
  type LucideIcon,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Field,
  Modal,
  SearchField,
  SelectInput,
  Spinner,
  Switch,
  Textarea,
  TextInput,
} from './ui';
import { fetchAgents, type AgentSummary } from '../lib/agents';
import {
  categoryOf,
  clearOAuthCredentials,
  createContextSet,
  deleteContextSet,
  fetchIntegrationsStore,
  fetchOAuthStatus,
  formatSyncDate,
  matchesConnectorQuery,
  oauthProviderOfConnector,
  oauthRedirectUri,
  oauthStartUrl,
  saveIntegration,
  saveOAuthCredentials,
  updateContextSetAgents,
  type ContextSet,
  type ContextSetInput,
  type ContextSetSourceType,
  type IntegrationConnector,
  type OAuthCredentialStatus,
} from '../lib/integrationsStore';

type StatusFilter = 'Todos' | 'Ativos' | 'Disponíveis';

const STATUS_FILTERS: StatusFilter[] = ['Todos', 'Ativos', 'Disponíveis'];

const CONNECTOR_ICON: Record<string, LucideIcon> = {
  github: GitBranch,
  figma: Shapes,
  huggingface: Boxes,
  google: Globe,
  gmail: Mail,
  google_drive: HardDrive,
  google_calendar: CalendarDays,
  slack: MessageSquare,
  notion: FileText,
  outlook: Mail,
};

const SOURCE_TYPES: ContextSetSourceType[] = ['markdown', 'pdf', 'github', 'figma', 'docs'];

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

const connectorIcon = (connector: IntegrationConnector): LucideIcon =>
  CONNECTOR_ICON[connector.id] ?? Plug;

interface ConnectorMeta {
  developer: string;
  authLabel: string;
  /** Sugestões do "Experimente" do detalhe do conector. */
  examples: string[];
}

const CONNECTOR_META: Record<string, ConnectorMeta> = {
  github: {
    developer: 'GitHub',
    authLabel: 'OAuth (app próprio) ou token',
    examples: [
      'Resuma os pull requests abertos do meu repositório',
      'Revise este diff antes de eu publicar',
    ],
  },
  figma: {
    developer: 'Figma',
    authLabel: 'Token de acesso pessoal',
    examples: ['Exporte o frame atual como especificação', 'Liste os componentes do arquivo'],
  },
  huggingface: {
    developer: 'Hugging Face',
    authLabel: 'Token de acesso',
    examples: ['Encontre um modelo de embedding leve', 'Explique o card deste modelo'],
  },
  google: {
    developer: 'Google',
    authLabel: 'OAuth (app próprio)',
    examples: ['Quais reuniões tenho amanhã?', 'Resuma meus e-mails não lidos'],
  },
  gmail: {
    developer: 'Google',
    authLabel: 'OAuth com a conta Google',
    examples: ['Resuma os e-mails não lidos de hoje', 'Redija uma resposta para o último e-mail'],
  },
  google_drive: {
    developer: 'Google',
    authLabel: 'OAuth com a conta Google',
    examples: ['Encontre o contrato mais recente no Drive', 'Resuma esta planilha do Drive'],
  },
  google_calendar: {
    developer: 'Google',
    authLabel: 'OAuth com a conta Google',
    examples: ['O que tenho na agenda amanhã?', 'Crie um evento de 30 min amanhã às 10h'],
  },
  slack: {
    developer: 'Slack',
    authLabel: 'OAuth do workspace',
    examples: ['Resuma os canais que me mencionaram', 'Envie um aviso para #geral'],
  },
  notion: {
    developer: 'Notion',
    authLabel: 'OAuth do workspace',
    examples: ['Busque a página de roadmap no Notion', 'Crie uma nota a partir desta conversa'],
  },
  outlook: {
    developer: 'Microsoft',
    authLabel: 'OAuth da conta Microsoft',
    examples: ['Resuma os e-mails de hoje', 'Quais compromissos tenho esta semana?'],
  },
};

const CONNECTOR_META_FALLBACK: ConnectorMeta = {
  developer: 'Calmon Studio',
  authLabel: 'Token de acesso',
  examples: [],
};

const connectorMeta = (connector: IntegrationConnector): ConnectorMeta =>
  CONNECTOR_META[connector.id] ?? CONNECTOR_META_FALLBACK;

/**
 * Loja de extensões: conectores de integração reais (`/integrations`) e
 * context sets do backend, com o layout da loja unificada.
 */
export function StorePage() {
  const [connectors, setConnectors] = useState<IntegrationConnector[]>([]);
  const [contextSets, setContextSets] = useState<ContextSet[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; message: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('Todos');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('Todos');
  const [configTarget, setConfigTarget] = useState<IntegrationConnector | null>(null);
  const [connectTarget, setConnectTarget] = useState<IntegrationConnector | null>(null);
  const [contextModalOpen, setContextModalOpen] = useState(false);
  const [deleteContextTarget, setDeleteContextTarget] = useState<ContextSet | null>(null);
  const [deletingContext, setDeletingContext] = useState(false);
  const [agentsTarget, setAgentsTarget] = useState<ContextSet | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [store, agentList] = await Promise.all([
        fetchIntegrationsStore(),
        fetchAgents().catch(() => [] as AgentSummary[]),
      ]);
      setConnectors(Array.isArray(store.connectors) ? store.connectors : []);
      setContextSets(Array.isArray(store.context_sets) ? store.context_sets : []);
      setAgents(Array.isArray(agentList) ? agentList : []);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar o catálogo da Loja.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Retorno do OAuth (`/?oauth=github`): avisa e limpa a query.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const provider = params.get('oauth');
    if (!provider) return;
    setFeedback({
      tone: 'success',
      message: `Autorização OAuth concluída (${provider}). Confira o estado do conector.`,
    });
    params.delete('oauth');
    const query = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, []);

  const categories = useMemo(
    () => Array.from(new Set(connectors.map(categoryOf))),
    [connectors]
  );
  const tabs = useMemo(() => ['Todos', ...categories, 'Ativos'], [categories]);

  const filtered = useMemo(
    () =>
      connectors.filter((connector) => {
        const matchesTab =
          activeTab === 'Todos'
            ? true
            : activeTab === 'Ativos'
              ? connector.connected
              : categoryOf(connector) === activeTab;
        const matchesStatus =
          statusFilter === 'Todos'
            ? true
            : statusFilter === 'Ativos'
              ? connector.connected
              : !connector.connected;
        return matchesTab && matchesStatus && matchesConnectorQuery(connector, search);
      }),
    [connectors, activeTab, statusFilter, search]
  );

  const installedCount = connectors.filter((connector) => connector.connected).length;

  // "Seus plugins" + grupos por categoria para os disponíveis.
  const installedConnectors = useMemo(
    () => filtered.filter((connector) => connector.connected),
    [filtered]
  );
  const availableGroups = useMemo(() => {
    const groups = new Map<string, IntegrationConnector[]>();
    for (const connector of filtered) {
      if (connector.connected) continue;
      const category = categoryOf(connector);
      groups.set(category, [...(groups.get(category) ?? []), connector]);
    }
    return Array.from(groups.entries());
  }, [filtered]);

  const handleToggleInstall = async (connector: IntegrationConnector) => {
    if (busyId) return;
    setBusyId(connector.id);
    setFeedback(null);
    try {
      const updated = await saveIntegration(connector.id, { connected: !connector.connected });
      setConnectors((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      setFeedback({
        tone: 'success',
        message: updated.connected
          ? `"${updated.name}" instalado e conectado.`
          : `"${updated.name}" desconectado.`,
      });
    } catch (reason) {
      setFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Não foi possível atualizar a extensão.'),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleConnectorSaved = (updated: IntegrationConnector) => {
    setConnectors((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    setConfigTarget(null);
    setFeedback({ tone: 'success', message: `"${updated.name}" atualizado.` });
  };

  const handleContextCreated = (created: ContextSet) => {
    setContextSets((prev) => [created, ...prev]);
    setContextModalOpen(false);
    setFeedback({ tone: 'success', message: `Context set "${created.name}" criado.` });
  };

  const handleDeleteContext = async () => {
    if (!deleteContextTarget || deletingContext) return;
    setDeletingContext(true);
    try {
      await deleteContextSet(deleteContextTarget.id);
      setContextSets((prev) => prev.filter((item) => item.id !== deleteContextTarget.id));
      setFeedback({ tone: 'success', message: `Context set "${deleteContextTarget.name}" removido.` });
      setDeleteContextTarget(null);
    } catch (reason) {
      setFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Não foi possível remover o context set.'),
      });
    } finally {
      setDeletingContext(false);
    }
  };

  const clearFilters = () => {
    setSearch('');
    setActiveTab('Todos');
    setStatusFilter('Todos');
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-[#EAE6DF] px-7 py-3.5 text-[13px]">
        <span className="text-[#7A756C]">Estúdio</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Loja Unificada</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto thin-scroll">
        <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-5 px-7 py-5">
          {/* Cabeçalho com busca e filtro à direita */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h1 className="m-0 text-[21px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
                Loja Unificada
              </h1>
              <p className="m-0 mt-1 text-[12.5px] text-[#7A756C]">
                Explore extensões, integrações e ferramentas para potencializar seus fluxos e
                agentes.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="w-[230px]">
                <SearchField
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Buscar extensões..."
                  aria-label="Buscar extensões"
                />
              </div>

              <div className="relative w-[148px] shrink-0">
                <Filter
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6E6A63]"
                  aria-hidden="true"
                />
                <SelectInput
                  aria-label="Filtrar extensões por situação"
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
                  className="appearance-none pl-8 pr-7 text-[12px]"
                >
                  {STATUS_FILTERS.map((option) => (
                    <option key={option} value={option}>
                      {option === 'Todos' ? 'Filtrar por' : option}
                    </option>
                  ))}
                </SelectInput>
                <ChevronDown
                  className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7A756C]"
                  aria-hidden="true"
                />
              </div>
            </div>
          </div>

          {/* Abas sublinhadas por categoria */}
          <div className="thin-scroll flex items-center gap-6 overflow-x-auto border-b border-[#EAE6DF]">
            {tabs.map((tab) => {
              const active = activeTab === tab;
              const count =
                tab === 'Todos'
                  ? connectors.length
                  : tab === 'Ativos'
                    ? installedCount
                    : connectors.filter((connector) => categoryOf(connector) === tab).length;
              return (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setActiveTab(tab)}
                  className={`cursor-pointer whitespace-nowrap border-b-2 pb-2.5 text-[12.5px] transition-colors ${
                    active
                      ? 'border-[#1E1D1B] font-semibold text-[#1E1D1B]'
                      : 'border-transparent text-[#6E6A63] hover:text-[#1E1D1B]'
                  }`}
                >
                  {tab} ({count})
                </button>
              );
            })}
          </div>

          {feedback ? <Alert tone={feedback.tone}>{feedback.message}</Alert> : null}
          {error ? (
            <Alert tone="danger" title="Não foi possível carregar a Loja">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{error}</span>
                <Button variant="secondary" size="sm" onClick={() => void load()}>
                  Tentar novamente
                </Button>
              </div>
            </Alert>
          ) : null}

          {/* Grade de extensões */}
          {loading ? (
            <EmptyState
              icon={<Spinner label="Carregando catálogo da Loja" />}
              title="Carregando catálogo"
              description="Buscando integrações e contextos no servidor..."
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<Plug className="h-6 w-6" aria-hidden="true" />}
              title={
                connectors.length === 0 ? 'Nenhuma extensão disponível' : 'Nenhuma extensão encontrada'
              }
              description={
                connectors.length === 0
                  ? 'O servidor não retornou conectores de integração.'
                  : 'Limpe a busca ou troque os filtros para ver todas as extensões.'
              }
              action={
                connectors.length === 0 ? (
                  <Button variant="secondary" size="sm" onClick={() => void load()}>
                    Recarregar
                  </Button>
                ) : (
                  <Button variant="secondary" size="sm" onClick={clearFilters}>
                    Limpar filtros
                  </Button>
                )
              }
            />
          ) : (
            <div className="flex flex-col gap-6 pb-2">
              {installedConnectors.length > 0 ? (
                <StoreSection title="Seus plugins" count={installedConnectors.length}>
                  {installedConnectors.map((connector) => (
                    <ConnectorRow
                      key={connector.id}
                      connector={connector}
                      busy={busyId === connector.id}
                      onToggle={() =>
                        oauthProviderOfConnector(connector)
                          ? setConnectTarget(connector)
                          : void handleToggleInstall(connector)
                      }
                      onOpen={() => setConfigTarget(connector)}
                    />
                  ))}
                </StoreSection>
              ) : null}
              {availableGroups.map(([category, items]) => (
                <StoreSection key={category} title={category} count={items.length}>
                  {items.map((connector) => (
                    <ConnectorRow
                      key={connector.id}
                      connector={connector}
                      busy={busyId === connector.id}
                      onToggle={() =>
                        oauthProviderOfConnector(connector)
                          ? setConnectTarget(connector)
                          : void handleToggleInstall(connector)
                      }
                      onOpen={() => setConfigTarget(connector)}
                    />
                  ))}
                </StoreSection>
              ))}
            </div>
          )}

          {/* Context sets */}
          <section className="flex flex-col gap-3 pb-8">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="m-0 text-[15px] font-semibold text-[#1E1D1B]">Context Sets</h2>
                <p className="m-0 mt-0.5 text-[12px] text-[#7A756C]">
                  Pacotes de contexto acopláveis aos especialistas.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus className="h-3 w-3" />}
                onClick={() => setContextModalOpen(true)}
              >
                Novo contexto
              </Button>
            </div>

            {contextSets.length === 0 ? (
              <p className="m-0 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-4 py-5 text-[12px] text-[#8C877E]">
                Nenhum context set criado ainda.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {contextSets.map((context) => (
                  <div
                    key={context.id}
                    className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4 shadow-[0_1px_2px_rgba(30,29,27,0.02)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#EAE6DF] bg-[#F6F3EC]">
                          <Layers className="h-4 w-4 text-[#4A4640]" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <p className="m-0 truncate text-[12.5px] font-semibold text-[#1E1D1B]" title={context.name}>
                            {context.name}
                          </p>
                          <p className="m-0 text-[10.5px] text-[#8C877E]">
                            {context.source_type} • ~{context.token_estimate} tokens
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => setAgentsTarget(context)}
                          aria-label={`Editar agentes de ${context.name}`}
                          title="Agentes autorizados"
                          className="rounded-md p-1 text-[#8C877E] hover:bg-[#F3F0EA] hover:text-[#1E1D1B] transition-colors"
                        >
                          <Users className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteContextTarget(context)}
                          aria-label={`Excluir contexto ${context.name}`}
                          title="Excluir context set"
                          className="rounded-md p-1 text-[#8C877E] hover:bg-[#F3F0EA] hover:text-[#B4473A] transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="m-0 mt-2 line-clamp-2 text-[11.5px] leading-snug text-[#4A4640]">
                      {context.description}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1">
                      {context.allowed_agents.slice(0, 3).map((agent) => (
                        <Badge key={agent} tone="neutral">
                          {agent}
                        </Badge>
                      ))}
                      {context.allowed_agents.length > 3 ? (
                        <span className="text-[10px] text-[#8C877E]">
                          +{context.allowed_agents.length - 3}
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {connectTarget ? (
        <ConnectorConnectModal
          connector={connectTarget}
          onClose={() => setConnectTarget(null)}
          onConfigure={() => {
            const target = connectTarget;
            setConnectTarget(null);
            setConfigTarget(target);
          }}
          onConnected={handleConnectorSaved}
        />
      ) : null}

      {configTarget ? (
        <ConnectorConfigModal
          connector={configTarget}
          agents={agents}
          onClose={() => setConfigTarget(null)}
          onSaved={handleConnectorSaved}
        />
      ) : null}

      {contextModalOpen ? (
        <ContextSetModal
          agents={agents}
          onClose={() => setContextModalOpen(false)}
          onCreated={handleContextCreated}
        />
      ) : null}

      {agentsTarget ? (
        <ContextAgentsModal
          context={agentsTarget}
          agents={agents}
          onClose={() => setAgentsTarget(null)}
          onSaved={(updated) => {
            setContextSets((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
            setAgentsTarget(null);
            setFeedback({ tone: 'success', message: `Agentes de "${updated.name}" atualizados.` });
          }}
        />
      ) : null}

      {deleteContextTarget ? (
        <Modal
          title="Excluir context set?"
          description={deleteContextTarget.name}
          onClose={() => {
            if (!deletingContext) setDeleteContextTarget(null);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setDeleteContextTarget(null)} disabled={deletingContext}>
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleDeleteContext()}
                disabled={deletingContext}
              >
                {deletingContext ? 'Excluindo…' : 'Excluir'}
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
            O context set sai do servidor e deixa de estar disponível para os agentes autorizados.
          </p>
        </Modal>
      ) : null}
    </div>
  );
}

function StoreSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">{title}</h2>
        <span className="rounded-full border border-[#E5E0D6] bg-[#F3F0EA] px-1.5 py-0.5 text-[10px] font-medium text-[#7A756C]">
          {count}
        </span>
      </div>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

/**
 * Linha de plugin no estilo da referência (ChatGPT/Claude): ícone, nome com
 * selo de verificação, categoria e a ação rápida (instalar) ou "Gerenciar".
 */
function ConnectorRow({
  connector,
  busy,
  onToggle,
  onOpen,
}: {
  connector: IntegrationConnector;
  busy: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const Icon = connectorIcon(connector);
  // `connected` é o conector ativo no backend; conta vinculada exige credencial.
  const linked = connector.connected && Boolean(connector.masked_token);
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-4 py-3 transition-colors hover:border-[#D6CFC3]">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#EAE6DF] bg-[#F6F3EC]">
        <Icon className="h-4 w-4 stroke-[1.7] text-[#4A4640]" aria-hidden="true" />
      </div>

      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A6C]/60"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-[13px] font-semibold text-[#1E1D1B]">
            {connector.name}
          </span>
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#8C877E]" aria-hidden="true" />
          <Badge tone="neutral">{categoryOf(connector)}</Badge>
          {linked ? (
            <Badge tone="success">Conectado</Badge>
          ) : connector.connected ? (
            <Badge tone="warning">Ativo · sem conta</Badge>
          ) : null}
        </span>
        <span className="mt-0.5 line-clamp-2 block text-[11.5px] leading-snug text-[#7A756C]">
          {connector.tagline}
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-1.5">
        {connector.connected ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<Settings2 className="h-3.5 w-3.5" />}
            onClick={onOpen}
          >
            {linked ? 'Gerenciar' : 'Conectar'}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Instalar ${connector.name}`}
            title={`Instalar ${connector.name}`}
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={onToggle}
            disabled={busy}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Modal de conexão no estilo da referência: apresenta o serviço e o uso dos
 * dados e só então abre a página de login do provedor (OAuth) - nunca pede
 * token para conectores OAuth.
 */
function ConnectorConnectModal({
  connector,
  onClose,
  onConfigure,
  onConnected,
}: {
  connector: IntegrationConnector;
  onClose: () => void;
  onConfigure: () => void;
  onConnected: (connector: IntegrationConnector) => void;
}) {
  const provider = oauthProviderOfConnector(connector);
  const [status, setStatus] = useState<OAuthCredentialStatus | null>(null);
  const [loading, setLoading] = useState(Boolean(provider));
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    if (!provider) return;
    let active = true;
    setLoading(true);
    fetchOAuthStatus(provider)
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason, 'Falha ao consultar as credenciais OAuth.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [provider]);

  useEffect(
    () => () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    },
    []
  );

  /** Abre a página do provedor e acompanha o callback até o conector conectar. */
  const connect = () => {
    if (!provider) return;
    window.open(oauthStartUrl(provider, connector.id), '_blank');
    setWaiting(true);
    const deadline = Date.now() + 120_000;
    if (pollRef.current !== null) window.clearInterval(pollRef.current);
    pollRef.current = window.setInterval(() => {
      if (Date.now() > deadline) {
        if (pollRef.current !== null) window.clearInterval(pollRef.current);
        pollRef.current = null;
        setWaiting(false);
        return;
      }
      void fetchIntegrationsStore()
        .then((store) => {
          const updated = (store.connectors ?? []).find((item) => item.id === connector.id);
          if (updated?.connected && updated.masked_token) {
            if (pollRef.current !== null) window.clearInterval(pollRef.current);
            pollRef.current = null;
            setWaiting(false);
            onConnected(updated);
          }
        })
        .catch(() => undefined);
    }, 2_500);
  };

  const Icon = connectorIcon(connector);
  const providerLabel =
    provider === 'google'
      ? 'Google'
      : provider === 'microsoft'
        ? 'Microsoft'
        : provider === 'slack'
          ? 'Slack'
          : provider === 'notion'
            ? 'Notion'
            : 'GitHub';

  return (
    <Modal
      title={connector.name}
      onClose={onClose}
      size="sm"
      footer={
        <div className="flex flex-col gap-2">
          <Button
            variant="primary"
            className="w-full"
            onClick={connect}
            disabled={!status?.configured || waiting || loading}
          >
            {waiting ? 'Aguardando autorização…' : `Conectar ao ${providerLabel}`}
          </Button>
          <Button className="w-full" onClick={onClose}>
            Cancelar
          </Button>
        </div>
      }
    >
      <div className="flex flex-col items-center gap-2 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#EAE6DF] bg-[#F6F3EC]">
          <Icon className="h-6 w-6 text-[#4A4640]" aria-hidden="true" />
        </div>
        <h3 className="m-0 text-[15px] font-semibold text-[#1E1D1B]">{connector.name}</h3>
        <p className="m-0 text-[12px] text-[#7A756C]">{connector.tagline}</p>
        <p className="m-0 text-[11px] text-[#8C877E]">Por {providerLabel}</p>
      </div>

      <div className="mt-4 flex flex-col gap-2 text-[11.5px] leading-relaxed text-[#4A4640]">
        <p className="m-0">
          O Calmon Studio vai usar a sua conta {providerLabel} para acessar os dados deste
          conector, com as permissões que você aprovar na tela do {providerLabel}.
        </p>
        <p className="m-0">
          O acesso fica guardado apenas no servidor local desta instalação e nunca é exibido de
          volta. Você pode desconectar quando quiser em Loja › Gerenciar.
        </p>
      </div>

      <div className="mt-3 flex flex-col gap-2">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {!loading && status && !status.configured ? (
          <Alert tone="warning" title="Credenciais OAuth não configuradas">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Cadastre o Client ID e o Client Secret de {providerLabel} para abrir a página de
                conexão.
              </span>
              <Button size="sm" variant="secondary" onClick={onConfigure}>
                Configurar
              </Button>
            </div>
          </Alert>
        ) : null}
        {waiting ? (
          <p className="m-0 text-[10.5px] text-[#8C6822]">
            Conclua o login na janela do {providerLabel}; esta tela detecta a conexão sozinha.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function ConnectorConfigModal({
  connector,
  agents,
  onClose,
  onSaved,
}: {
  connector: IntegrationConnector;
  agents: AgentSummary[];
  onClose: () => void;
  onSaved: (connector: IntegrationConnector) => void;
}) {
  const [token, setToken] = useState('');
  const [targetRef, setTargetRef] = useState(connector.target_ref ?? '');
  const [allowedAgents, setAllowedAgents] = useState<string[]>(connector.allowed_agents ?? []);
  const [connected, setConnected] = useState(Boolean(connector.connected));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const oauthProvider = oauthProviderOfConnector(connector);
  const [oauthStatus, setOauthStatus] = useState<OAuthCredentialStatus | null>(null);
  const [oauthLoading, setOauthLoading] = useState(Boolean(oauthProvider));
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthError, setOauthError] = useState('');
  const [oauthWaiting, setOauthWaiting] = useState(false);
  const oauthPollRef = useRef<number | null>(null);
  const [agentsExpanded, setAgentsExpanded] = useState(false);

  const stopOAuthPolling = () => {
    if (oauthPollRef.current !== null) {
      window.clearInterval(oauthPollRef.current);
      oauthPollRef.current = null;
    }
    setOauthWaiting(false);
  };

  useEffect(
    () => () => {
      if (oauthPollRef.current !== null) window.clearInterval(oauthPollRef.current);
    },
    []
  );

  /** Abre a autorização e acompanha o conector até o callback gravar o token. */
  const startOAuth = () => {
    if (!oauthProvider) return;
    window.open(oauthStartUrl(oauthProvider, connector.id), '_blank');
    if (oauthPollRef.current !== null) return;
    setOauthWaiting(true);
    const baselineToken = connector.masked_token;
    const baselineSynced = connector.last_synced_at ?? null;
    const deadline = Date.now() + 120_000;
    oauthPollRef.current = window.setInterval(() => {
      if (Date.now() > deadline) {
        stopOAuthPolling();
        return;
      }
      void fetchIntegrationsStore()
        .then((store) => {
          const updated = (store.connectors ?? []).find((item) => item.id === oauthProvider);
          if (!updated) return;
          const changed =
            updated.masked_token !== baselineToken ||
            (updated.last_synced_at ?? null) !== baselineSynced;
          if (updated.connected && changed) {
            stopOAuthPolling();
            onSaved(updated);
          }
        })
        .catch(() => undefined);
    }, 2_500);
  };

  useEffect(() => {
    if (!oauthProvider) return;
    let active = true;
    setOauthLoading(true);
    fetchOAuthStatus(oauthProvider)
      .then((status) => {
        if (active) setOauthStatus(status);
      })
      .catch((reason: unknown) => {
        if (active) setOauthError(errorMessage(reason, 'Falha ao consultar as credenciais OAuth.'));
      })
      .finally(() => {
        if (active) setOauthLoading(false);
      });
    return () => {
      active = false;
    };
  }, [oauthProvider]);

  const saveOAuth = async () => {
    if (!oauthProvider || oauthBusy) return;
    const clientId = oauthClientId.trim();
    const clientSecret = oauthClientSecret.trim();
    if (!clientId || !clientSecret) {
      setOauthError('Informe Client ID e Client Secret.');
      return;
    }
    setOauthBusy(true);
    setOauthError('');
    try {
      setOauthStatus(await saveOAuthCredentials(oauthProvider, clientId, clientSecret));
      setOauthClientId('');
      setOauthClientSecret('');
    } catch (reason) {
      setOauthError(errorMessage(reason, 'Falha ao salvar as credenciais OAuth.'));
    } finally {
      setOauthBusy(false);
    }
  };

  const clearOAuth = async () => {
    if (!oauthProvider || oauthBusy) return;
    setOauthBusy(true);
    setOauthError('');
    try {
      setOauthStatus(await clearOAuthCredentials(oauthProvider));
    } catch (reason) {
      setOauthError(errorMessage(reason, 'Falha ao remover as credenciais OAuth.'));
    } finally {
      setOauthBusy(false);
    }
  };

  const toggleAgent = (role: string) => {
    setAllowedAgents((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role]
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const updated = await saveIntegration(connector.id, {
        connected,
        target_ref: targetRef.trim(),
        allowed_agents: allowedAgents,
        ...(token.trim() ? { token: token.trim() } : {}),
      });
      onSaved(updated);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao salvar a configuração da extensão.'));
    } finally {
      setSaving(false);
    }
  };

  const Icon = connectorIcon(connector);
  const meta = connectorMeta(connector);

  return (
    <Modal
      size="lg"
      className="max-w-[880px]"
      title={
        <span className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#EAE6DF] bg-[#F6F3EC]">
            <Icon className="h-4 w-4 text-[#4A4640]" aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-1.5 text-[15px] font-semibold text-[#1E1D1B]">
              {connector.name}
              <CheckCircle2 className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
            </span>
            <span className="text-[11px] font-normal text-[#7A756C]">
              {meta.developer} · {categoryOf(connector)}
            </span>
          </span>
        </span>
      }
      description={connector.tagline}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button size="sm" variant="primary" type="submit" form="connector-config-form" disabled={saving}>
            {saving ? 'Salvando…' : 'Salvar'}
          </Button>
        </div>
      }
    >
      <form
        id="connector-config-form"
        onSubmit={submit}
        className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_230px]"
      >
        <div className="flex min-w-0 flex-col gap-4">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <p className="m-0 text-[12px] leading-relaxed text-[#4A4640]">{connector.tagline}</p>

          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8C877E]">
                Conector
              </span>
              <Badge
                tone={
                  connected
                    ? token.trim() || connector.masked_token
                      ? 'success'
                      : 'warning'
                    : 'neutral'
                }
              >
                {connected
                  ? token.trim() || connector.masked_token
                    ? 'Conectado'
                    : 'Ativo · sem conta'
                  : 'Não conectado'}
              </Badge>
            </div>

            <dl className="m-0 mt-3 flex flex-col gap-2.5 text-[11.5px]">
              <div className="flex items-start gap-3">
                <dt className="w-[86px] shrink-0 text-[#8C877E]">URL</dt>
                <dd className="m-0 min-w-0 flex-1 break-all font-mono text-[11px] text-[#2C2A27]">
                  {targetRef.trim() || 'Não definida'}
                </dd>
              </div>
              <div className="flex items-start gap-3">
                <dt className="w-[86px] shrink-0 text-[#8C877E]">Ferramentas</dt>
                <dd className="m-0 flex min-w-0 flex-1 flex-wrap items-center gap-1">
                  {allowedAgents.length === 0 ? (
                    <span className="text-[#8C877E]">Todos os agentes</span>
                  ) : (
                    (agentsExpanded ? allowedAgents : allowedAgents.slice(0, 4)).map((role) => (
                      <Badge key={role} tone="neutral">
                        {role}
                      </Badge>
                    ))
                  )}
                  {allowedAgents.length > 4 ? (
                    <button
                      type="button"
                      onClick={() => setAgentsExpanded((value) => !value)}
                      className="cursor-pointer text-[10.5px] font-medium text-[#B4765A] hover:underline"
                    >
                      {agentsExpanded
                        ? 'Mostrar menos'
                        : `Mostrar tudo (${allowedAgents.length})`}
                    </button>
                  ) : null}
                </dd>
              </div>
              <div className="flex items-start gap-3">
                <dt className="w-[86px] shrink-0 text-[#8C877E]">Login</dt>
                <dd className="m-0 min-w-0 flex-1 text-[#2C2A27]">
                  {token.trim() || connector.masked_token ? 'Obrigatório' : 'Opcional'}
                </dd>
              </div>
              <div className="flex items-start gap-3">
                <dt className="w-[86px] shrink-0 text-[#8C877E]">Última sync</dt>
                <dd className="m-0 min-w-0 flex-1 text-[#2C2A27]">
                  {formatSyncDate(connector.last_synced_at)}
                </dd>
              </div>
            </dl>

            <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#EAE6DF] pt-3">
              <span className="text-[12px] text-[#2C2A27]">Extensão conectada</span>
              <Switch
                checked={connected}
                onChange={setConnected}
                label="Extensão conectada"
                disabled={saving}
              />
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8C877E]">
              Configuração
            </span>
        {oauthProvider ? null : (
          <Field
            label="Token / segredo"
            htmlFor="connector-token"
            hint={
              connector.masked_token
                ? `Guardado: ${connector.masked_token}. Deixe vazio para manter.`
                : 'Opcional para provedores públicos.'
            }
          >
            <TextInput
              id="connector-token"
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Cole o token de acesso"
              disabled={saving}
              autoComplete="off"
            />
          </Field>
        )}
        <Field
          label="Destino / referência"
          htmlFor="connector-target"
          hint="Repositório, URL da API ou identificador usado pelo conector."
        >
          <TextInput
            id="connector-target"
            value={targetRef}
            onChange={(event) => setTargetRef(event.target.value)}
            placeholder="ex.: owner/repo ou https://api.exemplo"
            disabled={saving}
          />
        </Field>
        {oauthProvider ? (
          <div className="rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[#1E1D1B]">
                Credenciais OAuth (suas)
              </span>
              <span className="text-[10px] text-[#8C877E]">
                {oauthLoading
                  ? 'verificando…'
                  : oauthStatus?.configured
                    ? oauthStatus.source === 'user'
                      ? `configuradas (${oauthStatus.client_id_masked})`
                      : 'vindas do ambiente'
                    : 'não configuradas'}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <TextInput
                aria-label="OAuth client id"
                value={oauthClientId}
                onChange={(event) => setOauthClientId(event.target.value)}
                placeholder="Client ID"
                disabled={oauthBusy}
                autoComplete="off"
              />
              <TextInput
                aria-label="OAuth client secret"
                type="password"
                value={oauthClientSecret}
                onChange={(event) => setOauthClientSecret(event.target.value)}
                placeholder="Client Secret"
                disabled={oauthBusy}
                autoComplete="off"
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="secondary" onClick={() => void saveOAuth()} disabled={oauthBusy}>
                {oauthBusy ? 'Salvando…' : 'Salvar credenciais'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={startOAuth}
                disabled={!oauthStatus?.configured || oauthBusy}
              >
                {oauthWaiting ? 'Aguardando autorização…' : 'Abrir autorização'}
              </Button>
              {oauthStatus?.source === 'user' ? (
                <Button size="sm" variant="ghost" onClick={() => void clearOAuth()} disabled={oauthBusy}>
                  Remover
                </Button>
              ) : null}
            </div>
            <p className="m-0 mt-1.5 break-all text-[10px] leading-snug text-[#8C877E]">
              Callback a registrar no provedor:{' '}
              <span className="font-mono">{oauthRedirectUri(oauthProvider)}</span>
            </p>
            {oauthWaiting ? (
              <p className="m-0 mt-1 text-[10px] text-[#8C6822]">
                Conclua a autorização na janela aberta; esta tela atualiza sozinha.
              </p>
            ) : null}
            <p className="m-0 mt-1 text-[10px] text-[#8C877E]">
              Ficam apenas na memória desta instalação; o segredo nunca é devolvido pela API.
            </p>
            {oauthError ? <p className="m-0 mt-1 text-[10px] text-[#B4473A]">{oauthError}</p> : null}
          </div>
        ) : null}
        <Field label="Agentes autorizados" htmlFor="connector-agents">
          <div
            id="connector-agents"
            className="flex max-h-[180px] flex-col gap-1 overflow-y-auto rounded-xl border border-[#E5E0D6] bg-white p-2 thin-scroll"
          >
            {agents.length === 0 ? (
              <span className="text-[11px] text-[#8C877E]">Nenhum agente no catálogo.</span>
            ) : (
              agents.map((agent) => {
                const role = agent.role;
                const checked = allowedAgents.includes(role);
                return (
                  <label
                    key={role}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-[11.5px] text-[#2C2A27] hover:bg-[#F7F5F0]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAgent(role)}
                      disabled={saving}
                      className="accent-[#1E1D1B]"
                    />
                    <span className="truncate">
                      {agent.proper_name || agent.name || role}
                    </span>
                    <span className="ml-auto shrink-0 text-[10px] text-[#8C877E]">{role}</span>
                  </label>
                );
              })
            )}
          </div>
        </Field>
          </div>
        </div>

        <aside className="flex min-w-0 flex-col gap-4 text-[11.5px]">
          <div className="flex flex-col gap-0.5">
            <span className="text-[#8C877E]">Desenvolvedor</span>
            <span className="flex items-center gap-1 font-medium text-[#1E1D1B]">
              {meta.developer}
              <CheckCircle2 className="h-3 w-3 text-[#8C877E]" aria-hidden="true" />
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[#8C877E]">Autorização</span>
            <span className="text-[#2C2A27]">{meta.authLabel}</span>
            {oauthProvider ? (
              <span className="text-[10.5px] text-[#8C877E]">
                {oauthLoading
                  ? 'verificando…'
                  : oauthStatus?.configured
                    ? 'OAuth configurado'
                    : 'OAuth não configurado'}
              </span>
            ) : null}
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[#8C877E]">Categoria</span>
            <span>
              <Badge tone="neutral">{categoryOf(connector)}</Badge>
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[#8C877E]">Agentes autorizados</span>
            <span className="text-[#2C2A27]">
              {allowedAgents.length === 0 ? 'Todos' : `${allowedAgents.length} selecionado(s)`}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[#8C877E]">Segurança e acesso</span>
            <span className="flex items-start gap-1 text-[#2C2A27]">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7A756C]" aria-hidden="true" />
              Token fica no servidor local e nunca é devolvido pela API.
            </span>
          </div>
          {meta.examples.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[#8C877E]">Experimente</span>
              {meta.examples.map((example) => (
                <span
                  key={example}
                  className="rounded-lg border border-[#EAE6DF] bg-[#F6F3EC] px-2 py-1.5 text-[10.5px] leading-snug text-[#4A4640]"
                >
                  “{example}”
                </span>
              ))}
            </div>
          ) : null}
        </aside>
      </form>
    </Modal>
  );
}

function ContextSetModal({
  agents,
  onClose,
  onCreated,
}: {
  agents: AgentSummary[];
  onClose: () => void;
  onCreated: (context: ContextSet) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [sourceType, setSourceType] = useState<ContextSetSourceType>('markdown');
  const [allowedAgents, setAllowedAgents] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const toggleAgent = (role: string) => {
    setAllowedAgents((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role]
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !content.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      const input: ContextSetInput = {
        name: name.trim(),
        content: content.trim(),
        description: description.trim() || undefined,
        source_type: sourceType,
        allowed_agents: allowedAgents.length > 0 ? allowedAgents : undefined,
      };
      onCreated(await createContextSet(input));
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao criar o context set.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Novo context set"
      description="Pacote de contexto acoplável aos especialistas"
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form="context-set-form"
            disabled={saving || !name.trim() || !content.trim()}
          >
            {saving ? 'Criando…' : 'Criar contexto'}
          </Button>
        </div>
      }
    >
      <form id="context-set-form" onSubmit={submit} className="flex flex-col gap-3">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <Field label="Nome" htmlFor="context-name">
          <TextInput
            id="context-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="ex.: Guia de marca"
            disabled={saving}
          />
        </Field>
        <Field label="Descrição" htmlFor="context-description">
          <TextInput
            id="context-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Para que serve este contexto"
            disabled={saving}
          />
        </Field>
        <Field label="Conteúdo" htmlFor="context-content" hint="Texto injetado no contexto dos agentes.">
          <Textarea
            id="context-content"
            rows={5}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="Cole aqui o conteúdo do contexto…"
            disabled={saving}
            className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2"
          />
        </Field>
        <Field label="Origem" htmlFor="context-source-type">
          <SelectInput
            id="context-source-type"
            value={sourceType}
            onChange={(event) => setSourceType(event.target.value as ContextSetSourceType)}
            disabled={saving}
          >
            {SOURCE_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field label="Agentes autorizados" htmlFor="context-agents">
          <div
            id="context-agents"
            className="flex max-h-[150px] flex-col gap-1 overflow-y-auto rounded-xl border border-[#E5E0D6] bg-white p-2 thin-scroll"
          >
            {agents.map((agent) => (
              <label
                key={agent.role}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-[11.5px] text-[#2C2A27] hover:bg-[#F7F5F0]"
              >
                <input
                  type="checkbox"
                  checked={allowedAgents.includes(agent.role)}
                  onChange={() => toggleAgent(agent.role)}
                  disabled={saving}
                  className="accent-[#1E1D1B]"
                />
                <span className="truncate">{agent.proper_name || agent.name || agent.role}</span>
              </label>
            ))}
          </div>
        </Field>
      </form>
    </Modal>
  );
}

function ContextAgentsModal({
  context,
  agents,
  onClose,
  onSaved,
}: {
  context: ContextSet;
  agents: AgentSummary[];
  onClose: () => void;
  onSaved: (context: ContextSet) => void;
}) {
  const [selected, setSelected] = useState<string[]>(context.allowed_agents ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const toggle = (role: string) => {
    setSelected((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role]
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      onSaved(await updateContextSetAgents(context.id, selected));
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao atualizar os agentes do context set.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Agentes do context set"
      description={context.name}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form="context-agents-form"
            disabled={saving}
          >
            {saving ? 'Salvando…' : 'Salvar agentes'}
          </Button>
        </div>
      }
    >
      <form id="context-agents-form" onSubmit={submit} className="flex flex-col gap-3">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <div className="flex max-h-[280px] flex-col gap-1 overflow-y-auto rounded-xl border border-[#E5E0D6] bg-white p-2 thin-scroll">
          {agents.length === 0 ? (
            <span className="text-[11px] text-[#8C877E]">Nenhum agente no catálogo.</span>
          ) : (
            agents.map((agent) => (
              <label
                key={agent.role}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-[11.5px] text-[#2C2A27] hover:bg-[#F7F5F0]"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(agent.role)}
                  onChange={() => toggle(agent.role)}
                  disabled={saving}
                  className="accent-[#1E1D1B]"
                />
                <span className="truncate">{agent.proper_name || agent.name || agent.role}</span>
                <span className="ml-auto shrink-0 text-[10px] text-[#8C877E]">{agent.role}</span>
              </label>
            ))
          )}
        </div>
      </form>
    </Modal>
  );
}
