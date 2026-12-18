import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  Check,
  ChevronDown,
  Cloud,
  Code2,
  Database,
  FileText,
  Filter,
  MessageSquare,
  Package,
  Search,
  Shield,
} from 'lucide-react';
import { Alert, EmptyState, Spinner } from './ui';
import {
  fetchStorePacks,
  installStorePack,
  uninstallStorePack,
  type StorePack,
  type StorePackCategory,
  type StorePacksPayload,
} from '../lib/store';

type StoreTab = 'Todos' | StorePackCategory | 'Instalados';
type StatusFilter = 'Todos' | 'Instalados' | 'Disponíveis';
type StoreIcon = 'cloud' | 'chat' | 'code' | 'db' | 'calendar' | 'doc' | 'shield' | 'chart';

interface StoreFeedback {
  tone: 'success' | 'danger';
  message: string;
}

const EMPTY_PACKS: StorePack[] = [];

const CATEGORY_LABELS: Record<StorePackCategory, string> = {
  engineering: 'Engenharia',
  development: 'Full-Stack',
  security: 'Segurança',
  productivity: 'Produtividade',
  infrastructure: 'Infra & Voz',
};

const CATEGORY_ICONS: Record<StorePackCategory, StoreIcon> = {
  engineering: 'chart',
  development: 'code',
  security: 'shield',
  productivity: 'calendar',
  infrastructure: 'db',
};

const KNOWN_CATEGORIES: readonly StorePackCategory[] = [
  'engineering',
  'development',
  'security',
  'productivity',
  'infrastructure',
];

const isStoreCategory = (value: string): value is StorePackCategory =>
  (KNOWN_CATEGORIES as readonly string[]).includes(value);

/** Abas reais do catálogo, na mesma ordem visual das antigas categorias da página. */
const STORE_TABS: Array<{ id: StoreTab; label: string }> = [
  { id: 'Todos', label: 'Todos' },
  { id: 'productivity', label: CATEGORY_LABELS.productivity },
  { id: 'development', label: CATEGORY_LABELS.development },
  { id: 'infrastructure', label: CATEGORY_LABELS.infrastructure },
  { id: 'engineering', label: CATEGORY_LABELS.engineering },
  { id: 'security', label: CATEGORY_LABELS.security },
  { id: 'Instalados', label: 'Instalados' },
];

const STATUS_FILTERS: StatusFilter[] = ['Todos', 'Instalados', 'Disponíveis'];

const OUTLINE_BUTTON_CLASS =
  'h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer';

const installLabel = (pack: StorePack, isBusy: boolean): string => {
  if (isBusy) return pack.installed ? 'Removendo...' : 'Instalando...';
  return pack.installed ? 'Instalado' : 'Instalar';
};

const packCategory = (pack: StorePack): StorePackCategory | null =>
  pack.category && isStoreCategory(pack.category) ? pack.category : null;

const packBadge = (pack: StorePack): string => {
  if (pack.category_label) return pack.category_label;
  const category = packCategory(pack);
  return category ? CATEGORY_LABELS[category] : 'Pacote';
};

const packIcon = (pack: StorePack): StoreIcon => {
  const category = packCategory(pack);
  return category ? CATEGORY_ICONS[category] : 'doc';
};

const packVersion = (pack: StorePack): string => {
  if (pack.installed && pack.installed_version) return `v${pack.installed_version}`;
  return pack.version ? `v${pack.version}` : '—';
};

const matchesPackQuery = (pack: StorePack, query: string): boolean => {
  if (!query) return true;
  const haystack = [
    pack.name,
    pack.tagline,
    pack.description,
    pack.category_label,
    ...(pack.skills ?? []),
    ...(pack.agents ?? []).map((agent) =>
      [agent.proper_name, agent.name, agent.handle].filter(Boolean).join(' ')
    ),
    ...(pack.study_tracks ?? []).map((track) => track.title ?? ''),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
};

/**
 * Loja Unificada com o catálogo real de pacotes modulares (`/packs`):
 * instalação/remoção por pacote, busca, filtros e estados de carregamento/erro/vazio.
 */
export function UnifiedStorePage() {
  const [payload, setPayload] = useState<StorePacksPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<StoreFeedback | null>(null);
  const [busyPackId, setBusyPackId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<StoreTab>('Todos');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('Todos');
  const [showStatusMenu, setShowStatusMenu] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPayload(await fetchStorePacks());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o catálogo da Loja.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const packs = payload?.packs ?? EMPTY_PACKS;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return packs.filter((pack) => {
      const matchesSearch = matchesPackQuery(pack, q);
      const matchesTab =
        activeTab === 'Todos'
          ? true
          : activeTab === 'Instalados'
            ? pack.installed
            : pack.category === activeTab;
      const matchesStatus =
        statusFilter === 'Todos'
          ? true
          : statusFilter === 'Instalados'
            ? pack.installed
            : !pack.installed;
      return matchesSearch && matchesTab && matchesStatus;
    });
  }, [packs, search, activeTab, statusFilter]);

  const handleToggleInstall = async (pack: StorePack) => {
    if (busyPackId) return;

    const agentNames = (pack.agents ?? [])
      .map((agent) => agent.proper_name || agent.name || agent.role)
      .filter(Boolean);
    const confirmed = pack.installed
      ? window.confirm(
          `Desinstalar "${pack.name}"? Os módulos, agentes e habilidades fornecidos por este pacote serão removidos.`
        )
      : window.confirm(
          agentNames.length > 0
            ? `Instalar "${pack.name}"? Isso provisionará ${agentNames.length} agente(s): ${agentNames.join(', ')}.`
            : `Instalar "${pack.name}"?`
        );
    if (!confirmed) return;

    setBusyPackId(pack.id);
    setFeedback(null);
    setError(null);
    try {
      const next = pack.installed
        ? await uninstallStorePack(pack.id)
        : await installStorePack(pack.id);
      setPayload(next);
      setFeedback({
        tone: 'success',
        message: pack.installed
          ? `Pacote "${pack.name}" removido da Loja.`
          : `Pacote "${pack.name}" instalado: módulos liberados e agentes provisionados.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        message:
          err instanceof Error
            ? err.message
            : `Não foi possível ${pack.installed ? 'remover' : 'instalar'} o pacote.`,
      });
    } finally {
      setBusyPackId(null);
    }
  };

  const renderIcon = (icon: StoreIcon) => {
    const cls = 'w-4 h-4 text-[#4A4640] stroke-[1.7]';
    switch (icon) {
      case 'cloud':
        return <Cloud className={cls} />;
      case 'chat':
        return <MessageSquare className={cls} />;
      case 'code':
        return <Code2 className={cls} />;
      case 'db':
        return <Database className={cls} />;
      case 'calendar':
        return <Calendar className={cls} />;
      case 'doc':
        return <FileText className={cls} />;
      case 'shield':
        return <Shield className={cls} />;
      case 'chart':
        return <BarChart3 className={cls} />;
    }
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Breadcrumb */}
      <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
        <span className="text-[#7A756C]">Estúdio</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Loja Unificada</span>
      </div>

      <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Header Row */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Loja Unificada
            </h1>
            <p className="text-[12.5px] text-[#7A756C] mt-1">
              Explore extensões, integrações e ferramentas para potencializar seus fluxos e agentes.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="relative w-[220px]">
              <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar extensões..."
                aria-label="Buscar extensões"
                className="w-full h-9 pl-8 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowStatusMenu((v) => !v)}
                aria-expanded={showStatusMenu}
                aria-haspopup="menu"
                className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer"
              >
                <Filter className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>{statusFilter === 'Todos' ? 'Filtrar por' : statusFilter}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[#7A756C]" />
              </button>
              {showStatusMenu && (
                <div
                  role="menu"
                  aria-label="Filtrar extensões por situação"
                  className="absolute right-0 mt-1.5 w-32 rounded-xl bg-white border border-[#E5E0D6] shadow-lg py-1 z-20"
                >
                  {STATUS_FILTERS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setStatusFilter(option);
                        setShowStatusMenu(false);
                      }}
                      className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-[#F7F5F0] cursor-pointer ${
                        statusFilter === option
                          ? 'font-semibold text-[#1E1D1B]'
                          : 'text-[#57534E]'
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Underline Category Tabs */}
        <div className="border-b border-[#EAE6DF] flex items-center gap-6 overflow-x-auto thin-scroll">
          {STORE_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveTab(tab.id)}
                className={`pb-2.5 text-[12.5px] whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                  active
                    ? 'border-[#1E1D1B] text-[#1E1D1B] font-semibold'
                    : 'border-transparent text-[#6E6A63] hover:text-[#1E1D1B]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Feedback de ações e falha de atualização com catálogo já carregado */}
        {feedback && <Alert tone={feedback.tone}>{feedback.message}</Alert>}
        {error && payload && (
          <Alert tone="danger" title="Falha ao atualizar a Loja">
            {error}
          </Alert>
        )}

        {/* Extensions Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pb-6">
          {loading && !payload ? (
            <div className="md:col-span-2 xl:col-span-3">
              <EmptyState
                icon={<Spinner label="Carregando catálogo da Loja" />}
                title="Carregando catálogo"
                description="Buscando pacotes e estado de instalação no servidor..."
              />
            </div>
          ) : error && !payload ? (
            <div className="md:col-span-2 xl:col-span-3">
              <EmptyState
                icon={<Package className="w-6 h-6" aria-hidden="true" />}
                title="Não foi possível carregar a Loja"
                description={error}
                action={
                  <button
                    type="button"
                    onClick={() => void load()}
                    className={OUTLINE_BUTTON_CLASS}
                  >
                    Tentar novamente
                  </button>
                }
              />
            </div>
          ) : filtered.length === 0 ? (
            <div className="md:col-span-2 xl:col-span-3">
              <EmptyState
                icon={<Package className="w-6 h-6" aria-hidden="true" />}
                title={packs.length === 0 ? 'Nenhum pacote disponível' : 'Nenhuma extensão encontrada'}
                description={
                  packs.length === 0
                    ? 'O catálogo do servidor não retornou pacotes no momento.'
                    : 'Limpe a busca ou troque os filtros para ver todos os pacotes da Loja.'
                }
                action={
                  packs.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => void load()}
                      className={OUTLINE_BUTTON_CLASS}
                    >
                      Recarregar
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setActiveTab('Todos');
                        setStatusFilter('Todos');
                      }}
                      className={OUTLINE_BUTTON_CLASS}
                    >
                      Limpar filtros
                    </button>
                  )
                }
              />
            </div>
          ) : (
            filtered.map((pack) => {
              const isBusy = busyPackId === pack.id;
              return (
                <div
                  key={pack.id}
                  className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] hover:border-[#D6CFC3] p-5 flex flex-col justify-between transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)]"
                >
                  <div>
                    <div className="w-9 h-9 rounded-xl bg-[#EFECE5] flex items-center justify-center">
                      {renderIcon(packIcon(pack))}
                    </div>

                    <div className="mt-3.5 flex items-center gap-2 flex-wrap">
                      <h2 className="text-[14.5px] font-semibold text-[#1E1D1B] leading-snug">
                        {pack.name}
                      </h2>
                      <span className="px-2 py-0.5 rounded-full bg-[#F3F0EA] border border-[#E8E4DC] text-[10.5px] text-[#57534E]">
                        {packBadge(pack)}
                      </span>
                    </div>

                    <p className="mt-2 text-[12px] leading-[1.48] text-[#4A4640]">
                      {pack.description || pack.tagline || 'Pacote modular sem descrição.'}
                    </p>
                  </div>

                  <div className="mt-5 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => void handleToggleInstall(pack)}
                      disabled={isBusy}
                      aria-busy={isBusy}
                      aria-label={
                        pack.installed
                          ? `Remover o pacote ${pack.name}`
                          : `Instalar o pacote ${pack.name}`
                      }
                      title={pack.installed ? `Remover ${pack.name}` : `Instalar ${pack.name}`}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                        pack.installed
                          ? 'bg-[#EFECE5] text-[#57534E] hover:bg-[#E5E0D6]'
                          : 'bg-white border border-[#E5E0D6] text-[#1E1D1B] hover:border-[#CFC9BD]'
                      }`}
                    >
                      {pack.installed && !isBusy && <Check className="w-3.5 h-3.5" />}
                      <span>{installLabel(pack, isBusy)}</span>
                    </button>

                    <span className="text-[12px] text-[#7A756C]">{packVersion(pack)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </main>
  );
}
