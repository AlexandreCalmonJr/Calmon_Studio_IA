import { useState } from 'react';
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
  Search,
  Shield,
} from 'lucide-react';

type StoreTab =
  | 'Todos'
  | 'Produtividade'
  | 'Conectores & API'
  | 'Análise & Dados'
  | 'Modelos de IA'
  | 'Segurança'
  | 'Instalados';

interface StoreExtension {
  id: string;
  name: string;
  badge: string;
  tabCategory: Exclude<StoreTab, 'Todos' | 'Instalados'>;
  description: string;
  installed: boolean;
  price: 'Grátis' | 'Pro';
  icon: 'cloud' | 'chat' | 'code' | 'db' | 'calendar' | 'doc' | 'shield' | 'chart';
}

const INITIAL_EXTENSIONS: StoreExtension[] = [
  {
    id: 'ext-gdrive',
    name: 'Google Drive & Docs',
    badge: 'Produtividade',
    tabCategory: 'Produtividade',
    description:
      'Sincronize pastas, arquivos de texto e planilhas diretamente com as bases de conhecimento.',
    installed: true,
    price: 'Grátis',
    icon: 'cloud',
  },
  {
    id: 'ext-slack',
    name: 'Slack Connector',
    badge: 'Comunicação',
    tabCategory: 'Conectores & API',
    description:
      'Envie alertas, relatórios de agentes e resumos diretamente para canais da equipe.',
    installed: false,
    price: 'Grátis',
    icon: 'chat',
  },
  {
    id: 'ext-github',
    name: 'GitHub Sync',
    badge: 'Desenvolvimento',
    tabCategory: 'Conectores & API',
    description:
      'Analise repositórios, faça revisões de código e integre com pull requests.',
    installed: false,
    price: 'Grátis',
    icon: 'code',
  },
  {
    id: 'ext-postgres',
    name: 'PostgreSQL & BigQuery',
    badge: 'Dados',
    tabCategory: 'Análise & Dados',
    description:
      'Conecte bancos de dados para consultas, relatórios e análises com IA.',
    installed: false,
    price: 'Pro',
    icon: 'db',
  },
  {
    id: 'ext-gcal',
    name: 'Google Calendar & Meet',
    badge: 'Produtividade',
    tabCategory: 'Produtividade',
    description:
      'Agende reuniões, gerencie compromissos e sincronize tarefas do estúdio.',
    installed: true,
    price: 'Grátis',
    icon: 'calendar',
  },
  {
    id: 'ext-notion',
    name: 'Notion Workspace',
    badge: 'Conectores',
    tabCategory: 'Conectores & API',
    description:
      'Importe páginas e bancos de dados para treinar e embasar agentes.',
    installed: false,
    price: 'Grátis',
    icon: 'doc',
  },
  {
    id: 'ext-secguard',
    name: 'Advanced Security Guard',
    badge: 'Segurança',
    tabCategory: 'Segurança',
    description:
      'Filtros extras contra vazamento de dados confidenciais e auditoria de prompts.',
    installed: false,
    price: 'Pro',
    icon: 'shield',
  },
  {
    id: 'ext-analytics',
    name: 'Analytics & Export',
    badge: 'Análise',
    tabCategory: 'Análise & Dados',
    description:
      'Relatórios de consumo, uso de tokens e desempenho de agentes em PDF e CSV.',
    installed: true,
    price: 'Grátis',
    icon: 'chart',
  },
];

const STORE_TABS: StoreTab[] = [
  'Todos',
  'Produtividade',
  'Conectores & API',
  'Análise & Dados',
  'Modelos de IA',
  'Segurança',
  'Instalados',
];

export function UnifiedStorePage() {
  const [extensions, setExtensions] = useState<StoreExtension[]>(INITIAL_EXTENSIONS);
  const [activeTab, setActiveTab] = useState<StoreTab>('Todos');
  const [search, setSearch] = useState('');
  const [priceFilter, setPriceFilter] = useState<'Todos' | 'Grátis' | 'Pro'>('Todos');
  const [showPriceMenu, setShowPriceMenu] = useState(false);

  const toggleInstall = (id: string) => {
    setExtensions((prev) =>
      prev.map((ext) =>
        ext.id === id ? { ...ext, installed: !ext.installed } : ext
      )
    );
  };

  const filtered = extensions.filter((ext) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      ext.name.toLowerCase().includes(q) ||
      ext.badge.toLowerCase().includes(q) ||
      ext.description.toLowerCase().includes(q);

    const matchesTab =
      activeTab === 'Todos'
        ? true
        : activeTab === 'Instalados'
          ? ext.installed
          : ext.tabCategory === activeTab;

    const matchesPrice = priceFilter === 'Todos' ? true : ext.price === priceFilter;

    return matchesSearch && matchesTab && matchesPrice;
  });

  const renderIcon = (icon: StoreExtension['icon']) => {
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
                className="w-full h-9 pl-8 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowPriceMenu((v) => !v)}
                className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer"
              >
                <Filter className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>{priceFilter === 'Todos' ? 'Filtrar por' : priceFilter}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[#7A756C]" />
              </button>
              {showPriceMenu && (
                <div className="absolute right-0 mt-1.5 w-32 rounded-xl bg-white border border-[#E5E0D6] shadow-lg py-1 z-20">
                  {(['Todos', 'Grátis', 'Pro'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        setPriceFilter(p);
                        setShowPriceMenu(false);
                      }}
                      className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-[#F7F5F0] cursor-pointer ${
                        priceFilter === p ? 'font-semibold text-[#1E1D1B]' : 'text-[#57534E]'
                      }`}
                    >
                      {p}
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
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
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

        {/* Extensions Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pb-6">
          {filtered.map((ext) => (
            <div
              key={ext.id}
              className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] hover:border-[#D6CFC3] p-5 flex flex-col justify-between transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)]"
            >
              <div>
                <div className="w-9 h-9 rounded-xl bg-[#EFECE5] flex items-center justify-center">
                  {renderIcon(ext.icon)}
                </div>

                <div className="mt-3.5 flex items-center gap-2 flex-wrap">
                  <h2 className="text-[14.5px] font-semibold text-[#1E1D1B] leading-snug">
                    {ext.name}
                  </h2>
                  <span className="px-2 py-0.5 rounded-full bg-[#F3F0EA] border border-[#E8E4DC] text-[10.5px] text-[#57534E]">
                    {ext.badge}
                  </span>
                </div>

                <p className="mt-2 text-[12px] leading-[1.48] text-[#4A4640]">
                  {ext.description}
                </p>
              </div>

              <div className="mt-5 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => toggleInstall(ext.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                    ext.installed
                      ? 'bg-[#EFECE5] text-[#57534E] hover:bg-[#E5E0D6]'
                      : 'bg-white border border-[#E5E0D6] text-[#1E1D1B] hover:border-[#CFC9BD]'
                  }`}
                >
                  {ext.installed && <Check className="w-3.5 h-3.5" />}
                  <span>{ext.installed ? 'Instalado' : 'Instalar'}</span>
                </button>

                <span className="text-[12px] text-[#7A756C]">{ext.price}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
