import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Code2,
  FileText,
  Globe,
  Image,
  MessageSquare,
  Palette,
  Pencil,
  Plus,
  Rocket,
  Search,
  Shield,
  Sparkles,
  User,
  Users,
} from 'lucide-react';
import { Alert, EmptyState, Spinner } from './ui';
import {
  fetchAgents,
  fetchUsageQuota,
  type AgentSummary,
  type UsageQuotaSnapshot,
} from '../lib/agents';
import { fetchHybridConfig } from '../lib/billing';
import { fetchModelsInventory, type ModelsInventory } from '../lib/models';

type DirectoryTab = 'Todos' | 'Meus Agentes' | 'Modelos';

type AgentIcon =
  | 'rocket'
  | 'shield'
  | 'code'
  | 'chat'
  | 'globe'
  | 'palette'
  | 'sparkles'
  | 'file'
  | 'image';

type AgentOrigin = 'Criado por você' | 'Global';

const DIRECTORY_TABS: DirectoryTab[] = ['Todos', 'Meus Agentes', 'Modelos'];

const CATEGORY_LABELS: Record<string, string> = {
  orchestration: 'Orquestração',
  security: 'Segurança',
  studies: 'Estudos',
  creative: 'Criativo',
  business: 'Negócios',
  dev: 'Engenharia',
  data: 'Dados',
};

const CATEGORY_ICONS: Record<string, AgentIcon> = {
  orchestration: 'sparkles',
  security: 'shield',
  studies: 'chat',
  creative: 'palette',
  business: 'globe',
  dev: 'code',
  data: 'file',
};

const humanize = (value?: string): string => {
  const clean = (value ?? '').trim();
  if (!clean) return 'Especialista';
  return clean.replace(/[_-]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
};

const categoryLabel = (agent: AgentSummary): string =>
  (agent.category && CATEGORY_LABELS[agent.category.toLowerCase()]) || humanize(agent.category);

const agentIcon = (agent: AgentSummary): AgentIcon =>
  (agent.category && CATEGORY_ICONS[agent.category.toLowerCase()]) || 'rocket';

const agentName = (agent: AgentSummary): string =>
  agent.proper_name?.trim() || agent.name?.trim() || agent.role;

const agentRole = (agent: AgentSummary): string => {
  const name = agent.name?.trim();
  return name && name !== agentName(agent) ? name : categoryLabel(agent);
};

const agentOrigin = (agent: AgentSummary): AgentOrigin =>
  agent.is_custom ? 'Criado por você' : 'Global';

const agentTags = (agent: AgentSummary): string[] => {
  const tags = [categoryLabel(agent), ...(agent.installed_skills ?? [])];
  return Array.from(new Set(tags.map((tag) => tag.trim()).filter(Boolean))).slice(0, 3);
};

const formatCount = (value: number): string => value.toLocaleString('pt-BR');

/**
 * Diretório de agentes com dados reais de `GET /agents`: catálogo, busca,
 * filtro por aba e estado de cota diária (`GET /usage/quotas`).
 */
interface AgentsPageProps {
  /** Abre a página de edição/criação de agente. */
  onCreateAgent?: () => void;
  /** Abre o editor já no agente do card. */
  onEditAgent?: (role: string) => void;
}

export function AgentsPage({ onCreateAgent, onEditAgent }: AgentsPageProps) {
  const [activeTab, setActiveTab] = useState<DirectoryTab>('Todos');
  const [search, setSearch] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [defaultModel, setDefaultModel] = useState('');
  const [models, setModels] = useState<ModelsInventory | null>(null);

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [quota, setQuota] = useState<UsageQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<Partial<Record<'agents' | 'quota', string>>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setErrors({});
    const [agentsRes, quotaRes, configRes, modelsRes] = await Promise.allSettled([
      fetchAgents(),
      fetchUsageQuota(),
      fetchHybridConfig(),
      fetchModelsInventory(),
    ]);
    const next: Partial<Record<'agents' | 'quota', string>> = {};
    const reason = (error: unknown) =>
      error instanceof Error ? error.message : 'Falha ao carregar.';
    if (agentsRes.status === 'fulfilled') setAgents(agentsRes.value);
    else next.agents = reason(agentsRes.reason);
    if (quotaRes.status === 'fulfilled') setQuota(quotaRes.value);
    else next.quota = reason(quotaRes.reason);
    if (configRes.status === 'fulfilled') {
      if (configRes.value.default_model) setDefaultModel(configRes.value.default_model);
    }
    if (modelsRes.status === 'fulfilled') setModels(modelsRes.value);
    setErrors(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // "Atualizações Automáticas" ligada = recarrega o diretório a cada 30s.
  useEffect(() => {
    if (!autoUpdate) return;
    const timer = window.setInterval(() => {
      void load();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [autoUpdate, load]);

  const modelOptions = useMemo(() => {
    const names = new Set<string>();
    if (defaultModel) names.add(defaultModel);
    if (models?.active_model) names.add(models.active_model);
    if (models?.hybrid_gateway?.model) names.add(models.hybrid_gateway.model);
    for (const item of models?.online_models ?? []) if (item.name) names.add(item.name);
    for (const item of models?.local_models ?? []) if (item.name) names.add(item.name);
    return Array.from(names);
  }, [models, defaultModel]);


  const filteredAgents = useMemo(() => {
    const query = search.trim().toLowerCase();
    return agents.filter((agent) => {
      const haystack = [
        agentName(agent),
        agent.name,
        agent.role,
        agent.handle,
        agent.mission,
        agent.category,
        ...(agent.installed_skills ?? []),
      ];
      const matchesSearch =
        !query ||
        haystack.some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
      const matchesTab =
        activeTab === 'Meus Agentes'
          ? Boolean(agent.is_custom)
          : activeTab === 'Modelos'
            ? !agent.is_custom
            : true;
      return matchesSearch && matchesTab;
    });
  }, [agents, search, activeTab]);

  const requestsToday = quota?.usage?.requests_today;
  const dailyLimit = quota?.quota?.daily_request_limit;
  const hasQuota = typeof requestsToday === 'number' && typeof dailyLimit === 'number';
  const usagePercent =
    hasQuota && dailyLimit > 0 ? Math.min(100, Math.max(0, (requestsToday / dailyLimit) * 100)) : 0;
  const quotaLabel = hasQuota
    ? `${formatCount(requestsToday)} / ${formatCount(dailyLimit)} requisições`
    : loading
      ? 'Carregando limites…'
      : 'Limites indisponíveis';
  const agentsCountLabel = loading
    ? 'Carregando agentes…'
    : errors.agents
      ? 'Catálogo indisponível'
      : `${agents.length} ${agents.length === 1 ? 'agente ativo' : 'agentes ativos'}`;

  const renderAgentIcon = (icon: AgentIcon) => {
    const cls = 'w-4 h-4 text-[#4A4640] stroke-[1.7]';
    switch (icon) {
      case 'rocket':
        return <Rocket className={cls} />;
      case 'shield':
        return <Shield className={cls} />;
      case 'code':
        return <Code2 className={cls} />;
      case 'chat':
        return <MessageSquare className={cls} />;
      case 'globe':
        return <Globe className={cls} />;
      case 'palette':
        return <Palette className={cls} />;
      case 'sparkles':
        return <Sparkles className={cls} />;
      case 'file':
        return <FileText className={cls} />;
      case 'image':
        return <Image className={cls} />;
    }
  };

  const renderOriginIcon = (origin: AgentOrigin) => {
    const cls = 'w-3.5 h-3.5 text-[#7A756C] stroke-[1.7]';
    if (origin === 'Criado por você') return <User className={cls} />;
    return <Globe className={cls} />;
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] flex flex-col overflow-hidden">
      {/* Top Header */}
      <div className="px-7 pt-5 pb-0 shrink-0">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              <span className="text-[#6E6A63] font-normal">Agentes</span>
              <span className="mx-2 text-[#B8B2A6] font-normal">/</span>
              <span>Diretório de Agentes</span>
            </h1>
            <div className="text-[12px] text-[#7A756C] mt-0.5">{agentsCountLabel}</div>
          </div>

          <button
            type="button"
            onClick={onCreateAgent}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
          >
            <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
            <span>Criar Agente</span>
          </button>
        </div>

        {/* Search */}
        <div className="mt-4 relative max-w-[330px]">
          <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar agentes..."
            aria-label="Buscar agentes"
            className="w-full h-9 pl-9 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
        </div>

        {/* Underline Tabs */}
        <div
          role="tablist"
          aria-label="Seções do diretório de agentes"
          className="mt-4 border-b border-[#EAE6DF] flex items-center gap-6 overflow-x-auto thin-scroll"
        >
          {DIRECTORY_TABS.map((tab) => {
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab)}
                className={`pb-2.5 text-[12.5px] whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                  active
                    ? 'border-[#1E1D1B] text-[#1E1D1B] font-semibold'
                    : 'border-transparent text-[#6E6A63] hover:text-[#1E1D1B]'
                }`}
              >
                {tab}
              </button>
            );
          })}
        </div>
      </div>

      {/* Two-Column Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Agent Cards Grid */}
        <div className="flex-1 overflow-y-auto thin-scroll px-7 py-5">
          {errors.agents ? (
            <Alert tone="danger" title="Falha ao carregar agentes" className="mb-4">
              {errors.agents}
            </Alert>
          ) : null}

          {loading && agents.length === 0 ? (
            <div className="flex items-center justify-center py-10">
              <Spinner label="Carregando agentes" />
            </div>
          ) : filteredAgents.length === 0 ? (
            <EmptyState
              icon={<Users className="h-6 w-6" aria-hidden="true" />}
              title={
                agents.length === 0
                  ? 'Nenhum agente no diretório'
                  : 'Nenhum agente corresponde aos filtros'
              }
              description={
                agents.length === 0
                  ? 'O catálogo do backend não retornou agentes.'
                  : 'Ajuste a busca ou selecione outra aba para ver mais resultados.'
              }
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredAgents.map((agent) => {
                const origin = agentOrigin(agent);
                return (
                  <div
                    key={agent.role}
                    className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] hover:border-[#D6CFC3] p-5 flex flex-col justify-between transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)]"
                  >
                    <div>
                      <div className="w-9 h-9 rounded-xl bg-[#EFECE5] flex items-center justify-center">
                        {renderAgentIcon(agentIcon(agent))}
                      </div>

                      <h2 className="mt-3.5 text-[15px] font-semibold text-[#1E1D1B] leading-snug">
                        {agentName(agent)}
                      </h2>
                      <div className="text-[12px] text-[#7A756C] mt-0.5">{agentRole(agent)}</div>

                      <div className="mt-3 flex items-center flex-wrap gap-1.5">
                        {agentTags(agent).map((tag) => (
                          <span
                            key={tag}
                            className="px-2 py-0.5 rounded-md bg-[#F3F0EA] border border-[#E8E4DC] text-[11px] text-[#4A4640]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>

                      <p className="mt-3 text-[12px] leading-[1.48] text-[#4A4640]">
                        {agent.mission || 'Missão não informada.'}
                      </p>
                    </div>

                    <div className="mt-4 pt-2 flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
                      {renderOriginIcon(origin)}
                      <span>{origin}</span>
                      <span>•</span>
                      <span className="text-[#4B7B5C] font-medium">Ativo</span>
                      <button
                        type="button"
                        onClick={() => onEditAgent?.(agent.role)}
                        aria-label={`Editar ${agentName(agent)}`}
                        title="Editar agente"
                        className="ml-auto w-6 h-6 rounded-md flex items-center justify-center text-[#8C877E] hover:bg-[#F3F0EA] hover:text-[#1E1D1B] transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Directory Settings Panel */}
        <aside className="hidden lg:flex w-[272px] shrink-0 border-l border-[#EAE6DF] bg-[#F7F5F0] px-6 py-5 flex-col overflow-y-auto thin-scroll">
          <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">
            Configurações do Diretório
          </h2>

          <div className="mt-5">
            <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-3">
              Configurações Rápidas
            </div>

            <div className="flex flex-col gap-3">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-[12.5px] text-[#4A4640]">
                  Atualizações Automáticas
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoUpdate}
                  onClick={() => setAutoUpdate((v) => !v)}
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer ${
                    autoUpdate ? 'bg-[#1E1D1B]' : 'bg-[#D6D0C4]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      autoUpdate ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </label>

              <label className="flex items-center justify-between gap-3 opacity-60">
                <span className="text-[12.5px] text-[#4A4640]">
                  Compartilhar com a equipe
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={false}
                  aria-label="Compartilhar com a equipe (indisponível no modo single-user)"
                  disabled
                  className="w-9 h-5 rounded-full p-0.5 transition-colors cursor-not-allowed bg-[#D6D0C4]"
                >
                  <span className="block w-4 h-4 rounded-full bg-white transition-transform translate-x-0" />
                </button>
              </label>
              <p className="m-0 -mt-1 text-[10.5px] text-[#8C877E]">
                Indisponível no modo single-user.
              </p>
            </div>
          </div>

          <div className="mt-6">
            <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2">
              Modelo padrão do gateway
            </div>
            <select
              value={defaultModel}
              aria-label="Modelo padrão do diretório"
              disabled
              className="w-full h-9 rounded-xl bg-white border border-[#E5E0D6] px-3 text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6] disabled:opacity-60"
            >
              {modelOptions.length === 0 ? (
                <option value="">Nenhum modelo disponível</option>
              ) : (
                modelOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))
              )}
            </select>
            <p className="m-0 mt-1.5 text-[10.5px] text-[#8C877E]">
              Somente leitura: o modelo principal é definido fora daqui. Para escolher o modelo de
              um agente, use “Roteamento de Modelo” no editor do especialista.
            </p>
          </div>

          <div className="mt-6">
            <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2.5">
              Limites de Uso &amp; API
            </div>
            {errors.quota ? (
              <Alert tone="danger" title="Falha ao carregar limites" className="mb-2.5">
                {errors.quota}
              </Alert>
            ) : null}
            <div
              role="progressbar"
              aria-label="Uso da cota diária de requisições"
              aria-valuenow={Math.round(usagePercent)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="w-full h-1.5 rounded-full bg-[#E5E0D6] overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-[#9C968B] w-[var(--usage-percent)]"
                style={{ '--usage-percent': `${usagePercent.toFixed(1)}%` } as CSSProperties}
              />
            </div>
            <div className="text-[11.5px] text-[#7A756C] mt-2">{quotaLabel}</div>
          </div>
        </aside>
      </div>
    </main>
  );
}
