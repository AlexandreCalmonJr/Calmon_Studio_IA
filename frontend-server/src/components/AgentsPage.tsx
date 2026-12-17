import { useState } from 'react';
import {
  Code2,
  FileText,
  Globe,
  Image,
  MessageSquare,
  Palette,
  Plus,
  Rocket,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  User,
  Users,
} from 'lucide-react';

type DirectoryTab =
  | 'Todos'
  | 'Meus Agentes'
  | 'Modelos'
  | 'Configurações Gerais'
  | 'Permissões';

interface DirectoryAgent {
  id: string;
  name: string;
  role: string;
  tags: string[];
  description: string;
  origin: 'Criado por você' | 'Equipe' | 'Global';
  icon: 'rocket' | 'shield' | 'code' | 'chat' | 'globe' | 'palette' | 'sparkles' | 'file' | 'image';
}

const DIRECTORY_AGENTS: DirectoryAgent[] = [
  {
    id: 'orion',
    name: 'Orion',
    role: 'Infraestrutura & Cérebro Local',
    tags: ['Desenvolvimento', 'DevOps'],
    description:
      'Especialista em infraestrutura, automação de deploys e monitoramento de sistemas locais.',
    origin: 'Criado por você',
    icon: 'rocket',
  },
  {
    id: 'sentinela',
    name: 'Sentinela',
    role: 'Analista AppSec & Guardrails',
    tags: ['Segurança', 'Compliance'],
    description:
      'Auditoria contínua de código, barreiras de proteção e análise de vulnerabilidades.',
    origin: 'Equipe',
    icon: 'shield',
  },
  {
    id: 'dante',
    name: 'Dante',
    role: 'Engenheiro Full-Stack',
    tags: ['Código', 'Backend'],
    description:
      'Desenvolvimento de aplicações, refatoração e geração de documentação técnica.',
    origin: 'Criado por você',
    icon: 'code',
  },
  {
    id: 'clara',
    name: 'Clara',
    role: 'Professora de Idiomas',
    tags: ['Educação', 'Comunicação'],
    description:
      'Prática conversacional, correção gramatical e fluência em múltiplos idiomas.',
    origin: 'Global',
    icon: 'chat',
  },
  {
    id: 'atlas',
    name: 'Atlas',
    role: 'Pesquisador Web & Relatórios',
    tags: ['Análise', 'Web Research'],
    description:
      'Pesquisa aprofundada na web, consolidação de fontes e geração de relatórios detalhados.',
    origin: 'Equipe',
    icon: 'globe',
  },
  {
    id: 'maya',
    name: 'Maya',
    role: 'Diretora Criativa & Documentação',
    tags: ['Design', 'Conteúdo'],
    description:
      'Revisão visual, estruturação de propostas e branding institucional.',
    origin: 'Criado por você',
    icon: 'palette',
  },
  {
    id: 'vetor',
    name: 'Vetor',
    role: 'Arquiteto de Sistemas',
    tags: ['Arquitetura', 'Local-First'],
    description:
      'Modelagem de sistemas distribuídos, contratos de API e decisões de escalabilidade.',
    origin: 'Criado por você',
    icon: 'sparkles',
  },
  {
    id: 'kira',
    name: 'Kira',
    role: 'Sentinela de Segurança',
    tags: ['AppSec', 'Auditoria'],
    description:
      'Revisão de políticas de acesso, análise de dependências e resposta a incidentes.',
    origin: 'Equipe',
    icon: 'file',
  },
  {
    id: 'vega',
    name: 'Vega',
    role: 'Designer Visual & Imagens',
    tags: ['Visual', 'Direção de Arte'],
    description:
      'Criação de ativos visuais, paletas editoriais e interfaces minimalistas.',
    origin: 'Global',
    icon: 'image',
  },
];

export function AgentsPage() {
  const [activeTab, setActiveTab] = useState<DirectoryTab>('Todos');
  const [search, setSearch] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [shareWithTeam, setShareWithTeam] = useState(true);
  const [defaultModel, setDefaultModel] = useState('GPT-4o / Calmon LLM');
  const [savedNotice, setSavedNotice] = useState(false);

  const filteredAgents = DIRECTORY_AGENTS.filter((ag) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      ag.name.toLowerCase().includes(q) ||
      ag.role.toLowerCase().includes(q) ||
      ag.tags.some((t) => t.toLowerCase().includes(q));

    const matchesTab =
      activeTab === 'Meus Agentes' ? ag.origin === 'Criado por você' : true;

    return matchesSearch && matchesTab;
  });

  const renderAgentIcon = (icon: DirectoryAgent['icon']) => {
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

  const renderOriginIcon = (origin: DirectoryAgent['origin']) => {
    const cls = 'w-3.5 h-3.5 text-[#7A756C] stroke-[1.7]';
    if (origin === 'Criado por você') return <User className={cls} />;
    if (origin === 'Equipe') return <Users className={cls} />;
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
            <div className="text-[12px] text-[#7A756C] mt-0.5">
              24 agentes ativos
            </div>
          </div>

          <button
            type="button"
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
            className="w-full h-9 pl-9 pr-9 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
          <button
            type="button"
            title="Filtros avançados"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#7A756C] hover:text-[#1E1D1B] cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Underline Tabs */}
        <div className="mt-4 border-b border-[#EAE6DF] flex items-center gap-6 overflow-x-auto thin-scroll">
          {(
            [
              'Todos',
              'Meus Agentes',
              'Modelos',
              'Configurações Gerais',
              'Permissões',
            ] as DirectoryTab[]
          ).map((tab) => {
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
      </div>

      {/* Two-Column Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Agent Cards Grid */}
        <div className="flex-1 overflow-y-auto thin-scroll px-7 py-5">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredAgents.map((agent) => (
              <div
                key={agent.id}
                className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] hover:border-[#D6CFC3] p-5 flex flex-col justify-between transition-colors shadow-[0_1px_2px_rgba(30,29,27,0.02)]"
              >
                <div>
                  <div className="w-9 h-9 rounded-xl bg-[#EFECE5] flex items-center justify-center">
                    {renderAgentIcon(agent.icon)}
                  </div>

                  <h2 className="mt-3.5 text-[15px] font-semibold text-[#1E1D1B] leading-snug">
                    {agent.name}
                  </h2>
                  <div className="text-[12px] text-[#7A756C] mt-0.5">
                    {agent.role}
                  </div>

                  <div className="mt-3 flex items-center flex-wrap gap-1.5">
                    {agent.tags.map((tag) => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 rounded-md bg-[#F3F0EA] border border-[#E8E4DC] text-[11px] text-[#4A4640]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  <p className="mt-3 text-[12px] leading-[1.48] text-[#4A4640]">
                    {agent.description}
                  </p>
                </div>

                <div className="mt-4 pt-2 flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
                  {renderOriginIcon(agent.origin)}
                  <span>{agent.origin}</span>
                  <span>•</span>
                  <span className="text-[#4B7B5C] font-medium">Ativo</span>
                </div>
              </div>
            ))}
          </div>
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

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-[12.5px] text-[#4A4640]">
                  Compartilhar com a equipe
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={shareWithTeam}
                  onClick={() => setShareWithTeam((v) => !v)}
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer ${
                    shareWithTeam ? 'bg-[#1E1D1B]' : 'bg-[#D6D0C4]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      shareWithTeam ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </label>
            </div>
          </div>

          <div className="mt-6">
            <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2">
              Modelo padrão
            </div>
            <select
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              className="w-full h-9 rounded-xl bg-white border border-[#E5E0D6] px-3 text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
            >
              <option>GPT-4o / Calmon LLM</option>
              <option>Gemini 4 Hydrogen</option>
              <option>Claude Sonnet 4</option>
              <option>Local Llama 3.3</option>
            </select>
          </div>

          <div className="mt-6">
            <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2.5">
              Limites de Uso &amp; API
            </div>
            <div className="w-full h-1.5 rounded-full bg-[#E5E0D6] overflow-hidden">
              <div className="h-full rounded-full bg-[#9C968B] w-[34.2%]" />
            </div>
            <div className="text-[11.5px] text-[#7A756C] mt-2">
              34.2k / 100k requisições
            </div>
          </div>

          <div className="mt-5">
            <button
              type="button"
              onClick={() => {
                setSavedNotice(true);
                setTimeout(() => setSavedNotice(false), 1800);
              }}
              className="px-4 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              {savedNotice ? 'Salvo!' : 'Salvar alterações'}
            </button>
          </div>
        </aside>
      </div>
    </main>
  );
}
