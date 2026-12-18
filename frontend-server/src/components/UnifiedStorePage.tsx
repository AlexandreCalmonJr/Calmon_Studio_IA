import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  Check,
  ChevronDown,
  Code2,
  Database,
  FileText,
  Filter,
  Package,
  Shield,
  type LucideIcon,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Page,
  SearchField,
  SelectInput,
  Spinner,
} from './ui';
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

const CATEGORY_ICONS: Record<StorePackCategory, LucideIcon> = {
  engineering: BarChart3,
  development: Code2,
  security: Shield,
  productivity: Calendar,
  infrastructure: Database,
};

const DEFAULT_PACK_ICON: LucideIcon = FileText;

const KNOWN_CATEGORIES: readonly StorePackCategory[] = [
  'engineering',
  'development',
  'security',
  'productivity',
  'infrastructure',
];

/** Abas reais do catálogo, na ordem visual da Loja: Todos, categorias e Instalados. */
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

const isStoreCategory = (value: string): value is StorePackCategory =>
  (KNOWN_CATEGORIES as readonly string[]).includes(value);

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

const packIcon = (pack: StorePack): LucideIcon => {
  const category = packCategory(pack);
  return category ? CATEGORY_ICONS[category] : DEFAULT_PACK_ICON;
};

/** Versão real do pacote; sem versão disponível, o rodapé do cartão mostra "Incluído". */
const packVersion = (pack: StorePack): string => {
  const version = pack.installed && pack.installed_version ? pack.installed_version : pack.version;
  return version ? `v${version}` : 'Incluído';
};

const packDescription = (pack: StorePack): string =>
  pack.description || pack.tagline || 'Pacote modular sem descrição.';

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

interface StorePackCardProps {
  pack: StorePack;
  busy: boolean;
  onToggleInstall: (pack: StorePack) => void;
}

/** Cartão da extensão: ícone da categoria, título com chip, descrição e ações. */
function StorePackCard({ pack, busy, onToggleInstall }: StorePackCardProps) {
  const Icon = packIcon(pack);
  return (
    <div className="flex flex-col justify-between rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5 shadow-[0_1px_2px_rgba(30,29,27,0.02)] transition-colors hover:border-[#D6CFC3]">
      <div>
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#EAE6DF] bg-[#F6F3EC]">
          <Icon className="h-[18px] w-[18px] stroke-[1.7] text-[#4A4640]" aria-hidden="true" />
        </div>

        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <h2 className="text-[13.5px] font-semibold leading-snug text-[#1E1D1B]">{pack.name}</h2>
          <Badge tone="neutral">{packBadge(pack)}</Badge>
        </div>

        <p className="mt-2 line-clamp-2 text-[12px] leading-[1.48] text-[#4A4640]">
          {packDescription(pack)}
        </p>
      </div>

      <div className="mt-5 flex items-center justify-between gap-2">
        <Button
          variant={pack.installed ? 'chip' : 'secondary'}
          size="sm"
          active={pack.installed}
          onClick={() => onToggleInstall(pack)}
          disabled={busy}
          aria-busy={busy}
          aria-label={
            pack.installed ? `Remover o pacote ${pack.name}` : `Instalar o pacote ${pack.name}`
          }
          title={pack.installed ? `Remover ${pack.name}` : `Instalar ${pack.name}`}
          icon={
            pack.installed && !busy ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : undefined
          }
        >
          {installLabel(pack, busy)}
        </Button>

        <span className="shrink-0 text-[12px] tabular-nums text-[#7A756C]">{packVersion(pack)}</span>
      </div>
    </div>
  );
}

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

  const clearFilters = () => {
    setSearch('');
    setActiveTab('Todos');
    setStatusFilter('Todos');
  };

  return (
    <Page>
      {/* Breadcrumb */}
      <div className="shrink-0 border-b border-[#EAE6DF] px-7 py-3.5 text-[13px]">
        <span className="text-[#7A756C]">Estúdio</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Loja</span>
      </div>

      <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-5 px-7 py-5">
        {/* Cabeçalho com busca e filtro à direita */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="m-0 text-[21px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
              Loja
            </h1>
            <p className="m-0 mt-1 text-[12.5px] text-[#7A756C]">
              Explore extensões, integrações e ferramentas para potencializar seus fluxos e agentes.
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
          {STORE_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveTab(tab.id)}
                className={`cursor-pointer whitespace-nowrap border-b-2 pb-2.5 text-[12.5px] transition-colors ${
                  active
                    ? 'border-[#1E1D1B] font-semibold text-[#1E1D1B]'
                    : 'border-transparent text-[#6E6A63] hover:text-[#1E1D1B]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Feedback das ações e falha de atualização com catálogo já carregado */}
        {feedback ? <Alert tone={feedback.tone}>{feedback.message}</Alert> : null}
        {error && payload ? (
          <Alert tone="danger" title="Falha ao atualizar a Loja">
            {error}
          </Alert>
        ) : null}

        {/* Conteúdo: carregando, erro, vazio ou grade de extensões */}
        {loading && !payload ? (
          <EmptyState
            icon={<Spinner label="Carregando catálogo da Loja" />}
            title="Carregando catálogo"
            description="Buscando pacotes e estado de instalação no servidor..."
          />
        ) : error && !payload ? (
          <Alert tone="danger" title="Não foi possível carregar a Loja">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{error}</span>
              <Button variant="secondary" size="sm" onClick={() => void load()}>
                Tentar novamente
              </Button>
            </div>
          </Alert>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Package className="h-6 w-6" aria-hidden="true" />}
            title={packs.length === 0 ? 'Nenhum pacote disponível' : 'Nenhuma extensão encontrada'}
            description={
              packs.length === 0
                ? 'O catálogo do servidor não retornou pacotes no momento.'
                : 'Limpe a busca ou troque os filtros para ver todos os pacotes da Loja.'
            }
            action={
              packs.length === 0 ? (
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
          <div className="grid grid-cols-1 gap-4 pb-6 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((pack) => (
              <StorePackCard
                key={pack.id}
                pack={pack}
                busy={busyPackId === pack.id}
                onToggleInstall={handleToggleInstall}
              />
            ))}
          </div>
        )}
      </div>
    </Page>
  );
}
