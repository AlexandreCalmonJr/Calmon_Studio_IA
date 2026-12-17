import { useState } from 'react';
import {
  Bookmark,
  BookOpen,
  CreditCard,
  GitFork,
  Lightbulb,
  MessageSquare,
  Plug,
  Printer,
  Rocket,
  Search,
  Share2,
  Shield,
  Users,
} from 'lucide-react';

interface HelpTopic {
  id: string;
  title: string;
  count: string;
  icon: 'rocket' | 'users' | 'fork' | 'book' | 'plug' | 'shield' | 'card';
}

const HELP_TOPICS: HelpTopic[] = [
  { id: 't1', title: 'Primeiros Passos', count: '4 artigos', icon: 'rocket' },
  { id: 't2', title: 'Trabalhando com Agentes', count: '6 artigos', icon: 'users' },
  { id: 't3', title: 'Fluxos e Automações', count: '5 artigos', icon: 'fork' },
  { id: 't4', title: 'Bases de Conhecimento', count: '4 artigos', icon: 'book' },
  { id: 't5', title: 'Integrações & API', count: '3 artigos', icon: 'plug' },
  { id: 't6', title: 'Segurança & Privacidade', count: '3 artigos', icon: 'shield' },
  { id: 't7', title: 'Faturamento e Planos', count: '2 artigos', icon: 'card' },
];

const TOC_LINKS = [
  'Introdução',
  'Visão Geral do Espaço',
  'Criando o seu Primeiro Agente',
  'Conectando Conhecimento',
  'Próximos Passos',
];

const RELATED_ARTICLES = [
  'Como treinar agentes personalizados',
  'Criando fluxos de trabalho básicos',
  'Guia de boas práticas de prompts',
];

export function HelpPage() {
  const [search, setSearch] = useState('');
  const [selectedTopicId, setSelectedTopicId] = useState('t1');
  const [bookmarked, setBookmarked] = useState(false);

  const selectedTopic =
    HELP_TOPICS.find((t) => t.id === selectedTopicId) ?? HELP_TOPICS[0];

  const filteredTopics = HELP_TOPICS.filter((t) => {
    const q = search.trim().toLowerCase();
    return !q || t.title.toLowerCase().includes(q);
  });

  const renderTopicIcon = (icon: HelpTopic['icon']) => {
    const cls = 'w-4 h-4 text-[#57534E] stroke-[1.65] shrink-0 mt-0.5';
    switch (icon) {
      case 'rocket':
        return <Rocket className={cls} />;
      case 'users':
        return <Users className={cls} />;
      case 'fork':
        return <GitFork className={cls} />;
      case 'book':
        return <BookOpen className={cls} />;
      case 'plug':
        return <Plug className={cls} />;
      case 'shield':
        return <Shield className={cls} />;
      case 'card':
        return <CreditCard className={cls} />;
    }
  };

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Help Topics Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col justify-between select-none">
        <div className="flex flex-col min-h-0 flex-1">
          {/* Search */}
          <div className="px-3 pt-3 pb-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar guias e artigos..."
                className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>
          </div>

          <div className="px-4 pb-2 text-[11.5px] font-medium text-[#7A756C]">
            Tópicos de Ajuda
          </div>

          {/* Topics List */}
          <div className="flex-1 overflow-y-auto thin-scroll px-2.5 pb-4 flex flex-col gap-1">
            {filteredTopics.map((topic) => {
              const active = topic.id === selectedTopicId;
              return (
                <button
                  key={topic.id}
                  type="button"
                  onClick={() => setSelectedTopicId(topic.id)}
                  className={`w-full text-left px-3 py-2.5 rounded-xl flex items-start gap-2.5 transition-colors cursor-pointer ${
                    active ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/60'
                  }`}
                >
                  {renderTopicIcon(topic.icon)}
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug">
                      {topic.title}
                    </div>
                    <div className="text-[11px] text-[#8C877E] mt-0.5">
                      {topic.count}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Support Footer */}
        <div className="px-4 py-3 border-t border-[#EAE6DF]">
          <button
            type="button"
            className="flex items-center gap-2 text-[12px] text-[#57534E] hover:text-[#1E1D1B] transition-colors cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Falar com suporte</span>
          </button>
        </div>
      </aside>

      {/* Main Article Area */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
        {/* Top Bar */}
        <header className="px-7 py-3 border-b border-[#EAE6DF] flex items-center justify-between gap-4 shrink-0 flex-wrap">
          <div className="text-[12.5px] text-[#7A756C] flex items-center gap-1.5 flex-wrap">
            <span>Ajuda &amp; Guias</span>
            <span>/</span>
            <span>{selectedTopic.title}</span>
            <span>/</span>
            <span className="font-semibold text-[#1E1D1B]">
              Guia de Introdução ao Calmon Studio
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative w-44">
              <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Buscar"
                className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>

            <button
              type="button"
              onClick={() => setBookmarked((b) => !b)}
              title="Salvar artigo"
              className={`w-8 h-8 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center transition-colors cursor-pointer ${
                bookmarked
                  ? 'text-[#D98A6C] border-[#D98A6C]/50'
                  : 'text-[#57534E] hover:text-[#1E1D1B]'
              }`}
            >
              <Bookmark className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              title="Imprimir"
              className="w-8 h-8 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Compartilhar"
              className="w-8 h-8 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] transition-colors cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* Article + Right TOC */}
        <div className="px-8 py-7 max-w-[1140px] w-full mx-auto flex gap-10 items-start">
          {/* Article Body */}
          <article className="flex-1 min-w-0 max-w-[680px]">
            <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Guia de Introdução ao Calmon Studio
            </h1>
            <p className="mt-2.5 text-[13.5px] text-[#6E6A63] leading-relaxed">
              Aprenda a configurar seu espaço de trabalho, criar seu primeiro agente e automatizar tarefas básicas.
            </p>
            <div className="mt-3 text-[11.5px] text-[#8C877E]">
              Última atualização: há 2 semanas • Leitura: 5 min • Por Equipe Calmon
            </div>

            <hr className="my-6 border-[#EAE6DF]" />

            {/* Section 1 */}
            <section className="mb-7">
              <h2 className="text-[17px] font-semibold text-[#1E1D1B]">
                1. Visão Geral do Espaço de Trabalho
              </h2>
              <p className="mt-2.5 text-[13.5px] text-[#2C2A27] leading-[1.65]">
                O Calmon Studio é um ambiente unificado para orquestração de IA e agentes inteligentes. No menu lateral, você encontrará todas as ferramentas necessárias para gerenciar projetos, criar fluxos e monitorar suas tarefas diárias.
              </p>

              <div className="mt-4 rounded-xl bg-[#FDFBF7] border border-[#E5E0D6] px-4 py-3 flex items-center gap-2.5 text-[12.5px] text-[#2C2A27]">
                <Lightbulb className="w-4 h-4 text-[#57534E] shrink-0" />
                <span>
                  <strong className="font-semibold">Dica:</strong> Você pode recolher o menu lateral a qualquer momento para ter mais espaço de foco.
                </span>
              </div>
            </section>

            {/* Section 2 */}
            <section className="mb-7">
              <h2 className="text-[17px] font-semibold text-[#1E1D1B]">
                2. Criando o seu Primeiro Agente
              </h2>
              <p className="mt-2.5 text-[13.5px] text-[#2C2A27] leading-[1.65]">
                Os agentes são especialistas focados em tarefas específicas. Para configurar um novo agente:
              </p>
              <ol className="mt-3 pl-5 list-decimal flex flex-col gap-2 text-[13.5px] text-[#2C2A27] leading-relaxed">
                <li>Acesse a seção &apos;Agentes&apos; no menu lateral.</li>
                <li>Clique em &apos;+ Novo Agente&apos; no canto superior direito.</li>
                <li>Defina o nome, função, instruções de comportamento e modelo de IA.</li>
                <li>Salve e teste o agente diretamente no chat do estúdio.</li>
              </ol>
            </section>

            {/* Section 3 */}
            <section className="pb-6">
              <h2 className="text-[17px] font-semibold text-[#1E1D1B]">
                3. Conectando Bases de Conhecimento
              </h2>
              <p className="mt-2.5 text-[13.5px] text-[#2C2A27] leading-[1.65]">
                Você pode enriquecer as respostas dos seus agentes anexando documentos, manuais e fontes de dados em formato PDF, Markdown ou texto na seção &apos;Conhecimento&apos;.
              </p>
            </section>
          </article>

          {/* Right TOC */}
          <aside className="hidden lg:block w-[220px] shrink-0 sticky top-6">
            <div>
              <div className="text-[12px] font-semibold text-[#1E1D1B] mb-2.5">
                Nesta página
              </div>
              <nav className="flex flex-col gap-2">
                {TOC_LINKS.map((item) => (
                  <a
                    key={item}
                    href="#top"
                    onClick={(e) => e.preventDefault()}
                    className="text-[12px] text-[#6E6A63] hover:text-[#1E1D1B] transition-colors"
                  >
                    {item}
                  </a>
                ))}
              </nav>
            </div>

            <div className="mt-7">
              <div className="text-[12px] font-semibold text-[#1E1D1B] mb-2.5">
                Artigos relacionados
              </div>
              <nav className="flex flex-col gap-2">
                {RELATED_ARTICLES.map((item) => (
                  <a
                    key={item}
                    href="#related"
                    onClick={(e) => e.preventDefault()}
                    className="text-[12px] text-[#6E6A63] hover:text-[#1E1D1B] transition-colors"
                  >
                    {item}
                  </a>
                ))}
              </nav>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
