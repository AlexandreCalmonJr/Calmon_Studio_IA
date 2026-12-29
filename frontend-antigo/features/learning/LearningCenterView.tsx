import React, { useEffect, useMemo, useRef, useState } from 'react';
import { subscribeAppEvent } from '../../shared/state/appBus';
import {
  Sparkles,
  BookOpen,
  Compass,
  HelpCircle,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  Bot,
  CloudUpload,
  CloudDownload,
  Mic,
  Wrench,
  Store,
  Workflow,
  Smartphone,
} from 'lucide-react';
import { getAccountStorageKey } from '../../services/security/accountScope';
import { API_BASE } from '../../services/api/client';
import { fetchAgents } from '../../api';
import type { AgentInfo } from '../../types';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { MascotAvatar } from '../../shared/common/MascotAvatar';
import { Badge, Button, SearchField } from '../../components/ui';
import {
  EmptyState,
  Grid,
  Page,
  PageHeader,
  Section,
} from '../../components/ui/layout';
import styles from './LearningCenterView.module.css';

type GuideItem = {
  id: string;
  title: string;
  description: string;
  duration: string;
  category: string;
  steps: string[];
  targetTab: string;
};

const QUICK_GUIDES: GuideItem[] = [
  {
    id: 'kde_connect_remote',
    title: 'Parear Android estilo KDE Connect & Controle Remoto',
    description: 'Use Trackpad WS, scroll de 2 dedos, mídia, clipboard e ações Admin com biometria.',
    duration: '3 min',
    category: 'Mobile & Remoto',
    steps: [
      'No PC, inicie o servidor com calmon_ALLOW_LAN=1 ou abra o app Desktop.',
      'Instale o APK do Calmon Studio no Android e abra a aba Controle (/remote).',
      'Toque em "Buscar no Wi-Fi" para localizar o PC via UDP ou informe a URL Tailscale.',
      'Use o Trackpad com 1 dedo para cursor e 2 dedos para scroll, ou aprove ações Nível 2 por biometria.',
    ],
    targetTab: 'remote',
  },
  {
    id: 'mobile_sync_offline_ai',
    title: 'Sincronização Desktop ⇄ Mobile & IA Local Offline',
    description: 'Espelhe agentes, conversas e mídias e baixe um modelo .gguf para uso offline.',
    duration: '3 min',
    category: 'IA & Sync',
    steps: [
      'Na aba Controle (/remote), toque em "Sincronizar PC" para puxar agentes e histórico via /sync/delta.',
      'Sem modelo local no celular, o app usa automaticamente a IA configurada no seu PC.',
      'Para usar 100% offline fora de casa, escolha um modelo GGUF (ex.: Qwen 2.5 1.5B) e toque em "Baixar Modelo Offline".',
    ],
    targetTab: 'remote',
  },
  {
    id: 'voice_handsfree',
    title: 'Voz Mãos-Livres ("Ei Calmon IA" ou nome personalizado)',
    description: 'Chame seu assistente falando o nome escolhido ou clique uma vez para falar na hora.',
    duration: '2 min',
    category: 'Voz & Rotina',
    targetTab: 'companion',
    steps: [
      'No topo da tela, clique no botão "Ei [Nome]" para abrir o painel já ouvindo sua voz imediatamente.',
      'Quer chamar sem clicar em nada? Ative o ícone de ondas ao lado do botão ou ligue a opção "Escuta contínua por nome" no seu Perfil.',
      'Você pode mudar o nome do assistente a qualquer momento (ex.: Luna, Maria, João) pelo botão de Perfil no canto superior direito.',
    ],
  },
  {
    id: 'agents_store',
    title: 'Instalar e Desinstalar Agentes em 1 Clique',
    description: 'Monte sua equipe sem preencher formulários técnicos e remova quem não usar.',
    duration: '3 min',
    category: 'Agentes',
    targetTab: 'skills',
    steps: [
      'Abra "Loja & Apps" ou "Habilidades" para ver todos os 40 agentes prontos divididos por categoria (Dia a Dia, Estudos, Finanças, Criativo, Dados, Tecnologia e Segurança).',
      'Clique em "Instalar" em qualquer agente para ver suas habilidades e exemplos antes de confirmar.',
      'Para remover um agente que não usa mais, clique no botão "Desinstalar" na Loja, no Centro de Agentes ou diretamente pela equipe no Dock inferior.',
    ],
  },
  {
    id: 'skills_linking',
    title: 'Vincular Habilidades aos seus Agentes',
    description: 'Conecte habilidades reutilizáveis a qualquer agente instalado em tempo real.',
    duration: '3 min',
    category: 'Habilidades',
    targetTab: 'skills',
    steps: [
      'Em "Habilidades dos Agentes", clique em "Vincular a Agentes" em qualquer habilidade e marque os agentes que devem usá-la.',
      'Você também pode ir em "Agentes" e clicar no botão "Habilidades" de qualquer cartão para anexar ou remover habilidades daquele especialista.',
      'Todas as alterações sincronizam nos dois sentidos automaticamente.',
    ],
  },
  {
    id: 'chat_debates',
    title: 'Conversas, Menções (@) e Exclusão de Histórico',
    description: 'Converse com o Maestro, chame especialistas e organize suas conversas.',
    duration: '3 min',
    category: 'Conversas',
    targetTab: 'chat',
    steps: [
      'No Chat, digite sua pergunta normalmente ou use "@" para direcionar um especialista específico.',
      'Use "/debate" quando quiser ouvir opiniões de mais de um especialista antes de tomar uma decisão.',
      'Para limpar qualquer conversa do histórico (incluindo debates ou conversas com agentes), clique no ícone de lixeira ao lado da conversa e confirme.',
    ],
  },
  {
    id: 'workflows_auto',
    title: 'Fluxos Automáticos e Rotinas Agendadas',
    description: 'Automatize resumos matinais, revisões de estudos e checagens semanais.',
    duration: '4 min',
    category: 'Automação',
    targetTab: 'workflows',
    steps: [
      'Abra "Fluxos" e clique em "Templates" para escolher uma rotina pronta (como Resumo Matinal ou Verificador de Links & Golpes).',
      'Ou descreva em português na barra superior o que você quer automatizar e clique em "Gerar Fluxo".',
      'Clique em qualquer bloco do fluxo para abrir o editor lateral, trocar o agente instalado ou editar a instrução.',
    ],
  },
  {
    id: 'simple_mode',
    title: 'Modo Dia a Dia vs. Modo Avançado',
    description: 'Adapte a interface ao seu jeito de usar sem perder nenhum dado.',
    duration: '2 min',
    category: 'Personalização',
    targetTab: 'profile',
    steps: [
      'Abra seu Perfil no canto superior direito ou clique em "Usar Modo Simples" no rodapé do menu lateral.',
      'O Modo Dia a Dia deixa a tela limpa com Início, Conversas, Meus Agentes, Fluxos, Tarefas e Cadernos.',
      'Quando precisar de ferramentas de programação, governança ou logs, volte para o Modo Avançado com 1 clique.',
    ],
  },
  {
    id: 'knowledge_vault',
    title: 'Cadernos e Base de Conhecimento',
    description: 'Guarde notas, PDFs e documentos para que seus agentes consultem quando você pedir.',
    duration: '3 min',
    category: 'Conhecimento',
    targetTab: 'knowledge',
    steps: [
      'Abra "Base de Conhecimento" (ou "Cadernos" no Modo Simples).',
      'Adicione suas anotações, arquivos ou resumos de projetos.',
      'Use a busca semântica ou mencione o assunto no Chat para recuperar as informações na hora.',
    ],
  },
  {
    id: 'mobile_connect',
    title: 'Conectar Celular Android & Privacidade',
    description: 'Use seu assistente pelo celular com QR Code e mantenha seus dados protegidos.',
    duration: '3 min',
    category: 'Celular & Segurança',
    targetTab: 'settings',
    steps: [
      'Abra "Configurações → Conectar celular" ou a aba "Dispositivos" no seu Perfil.',
      'Gere um QR Code exclusivo da sua conta para parear o smartphone na mesma rede ou via acesso seguro.',
      'Revogue o acesso de qualquer dispositivo a qualquer momento pela central de acessos.',
    ],
  },
];

interface FAQItem {
  id: string;
  category: string;
  question: string;
  answer: string;
}

const FAQS: FAQItem[] = [
  {
    id: 'voice_handsfree_faq',
    category: 'Voz',
    question: 'Como chamar o assistente por voz sem clicar no botão?',
    answer:
      'Ative a escuta contínua no ícone de ondas ao lado de "Ei Calmon IA" no topo da tela (ou em Perfil → Voz & Respostas). Depois basta falar "Ei [Nome do seu assistente]" que o painel abre sozinho. Se preferir clicar no botão "Ei [Nome]", o microfone já começa a ouvir imediatamente.',
  },
  {
    id: 'install_uninstall_faq',
    category: 'Agentes',
    question: 'Posso instalar agentes prontos e desinstalar os que não uso?',
    answer:
      'Sim! Na Loja de Agentes você encontra 40 especialistas prontos para ativar com 1 clique, já vendo todas as habilidades incluídas antes de instalar. Para remover qualquer agente que não usa, basta clicar em "Desinstalar" na Loja, em Agentes ou no painel lateral direito.',
  },
  {
    id: 'skills_attach_faq',
    category: 'Habilidades',
    question: 'Como anexar uma habilidade a um agente específico?',
    answer:
      'Você pode fazer isso de dois jeitos: na página "Habilidades dos Agentes" clicando em "Vincular a Agentes", ou na página "Agentes" clicando no botão "Habilidades" dentro do card do agente desejado.',
  },
  {
    id: 'delete_chat_faq',
    category: 'Conversas',
    question: 'Como apagar conversas antigas ou debates (/debate)?',
    answer:
      'Na lista de conversas do Chat, clique no ícone de lixeira ao lado de qualquer conversa salva (incluindo debates e conversas iniciadas por agentes) e confirme a exclusão.',
  },
  {
    id: 'privacy_faq',
    category: 'Privacidade',
    question: 'Meus dados ficam protegidos?',
    answer:
      'Sim. Suas conversas, agentes e documentos ficam isolados na sua conta, e você pode rodar modelos localmente via Ollama ou usar provedores configurados com segurança no servidor — sem expor chaves no navegador.',
  },
  {
    id: 'mobile_faq',
    category: 'Celular',
    question: 'Como conectar meu celular Android ao Hub?',
    answer:
      'Vá em Perfil → Dispositivos (ou Configurações → Conectar celular), gere um QR Code de pareamento e escaneie pelo aplicativo no celular.',
  },
];

interface Props {
  activeTab?: string;
  initialSubTab?: string;
  onNavigate: (tab: string) => void;
  onStartTour?: () => void;
  onOpenProfile?: () => void;
}

type SubTab = 'news' | 'agents_guide' | 'faq' | 'guides';

interface NavItemProps {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  count?: string;
  onClick: () => void;
}

const NavItem: React.FC<NavItemProps> = ({ active, icon, label, count, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    className={styles.navItem}
  >
    <span className={styles.navItemLabel}>
      {icon}
      <span>{label}</span>
    </span>
    {count && <span className={styles.navCount}>{count}</span>}
  </button>
);

export const LearningCenterView: React.FC<Props> = ({
  activeTab,
  initialSubTab = 'news',
  onNavigate,
  onStartTour,
  onOpenProfile,
}) => {
  const { assistantName } = useAssistantIdentity();
  const [currentSubTab, setCurrentSubTab] = useState<SubTab>(() => {
    if (initialSubTab === 'agents_guide' || initialSubTab === 'react_architecture') return 'agents_guide';
    if (initialSubTab === 'faq' || initialSubTab === 'shortcuts' || initialSubTab === 'ollama_local') return 'faq';
    if (initialSubTab === 'lessons' || initialSubTab === 'guides') return 'guides';
    return 'news';
  });

  const [query, setQuery] = useState('');
  const [selectedGuideId, setSelectedGuideId] = useState<string | null>(null);
  const [completed, setCompleted] = useState<string[]>([]);
  const [expandedFaqId, setExpandedFaqId] = useState<string | null>('voice_handsfree_faq');
  const [installedAgents, setInstalledAgents] = useState<AgentInfo[]>([]);
  const [syncState, setSyncState] = useState<'loading' | 'synced' | 'offline'>('loading');
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let active = true;
    const loadAgents = () => {
      fetchAgents()
        .then((list) => {
          if (active && Array.isArray(list)) setInstalledAgents(list);
        })
        .catch(() => {});
    };
    loadAgents();
    const unsubAgents = subscribeAppEvent("calmon:agents-updated", loadAgents);
    return () => {
      active = false;
      unsubAgents();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const localLoad = () => {
      try {
        const raw = localStorage.getItem(getAccountStorageKey('calmon_learning_progress_v2'));
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((id) => QUICK_GUIDES.some((g) => g.id === id)) : [];
      } catch {
        return [];
      }
    };

    setCompleted(localLoad());

    fetch(API_BASE + '/learning/progress', { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Sincronização indisponível');
        return response.json();
      })
      .then(async (data) => {
        if (cancelled) return;
        const remote = Array.isArray(data.completed_modules)
          ? data.completed_modules.filter((id: string) => QUICK_GUIDES.some((g) => g.id === id))
          : [];
        const local = localLoad();
        const merged = Array.from(new Set([...remote, ...local]));
        setCompleted(merged);
        try {
          localStorage.setItem(getAccountStorageKey('calmon_learning_progress_v2'), JSON.stringify(merged));
        } catch {}
        setSyncState('synced');
      })
      .catch(() => {
        if (!cancelled) setSyncState('offline');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const toggleGuide = (id: string) => {
    const next = completed.includes(id) ? completed.filter((x) => x !== id) : [...completed, id];
    setCompleted(next);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_learning_progress_v2'), JSON.stringify(next));
    } catch {}
    setSyncState('loading');
    saveQueue.current = saveQueue.current
      .then(async () => {
        const response = await fetch(API_BASE + '/learning/progress', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ completed_modules: next }),
        });
        if (!response.ok) throw new Error('Falha ao sincronizar.');
      })
      .then(() => setSyncState('synced'))
      .catch(() => setSyncState('offline'));
  };

  const filteredGuides = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return QUICK_GUIDES;
    return QUICK_GUIDES.filter((g) =>
      [g.title, g.description, g.category, ...g.steps].join(' ').toLowerCase().includes(q)
    );
  }, [query]);

  const filteredAgents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return installedAgents;
    return installedAgents.filter((a) =>
      [a.name, a.role, a.mission, ...(a.installed_skills || [])].join(' ').toLowerCase().includes(q)
    );
  }, [installedAgents, query]);

  const filteredFaqs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return FAQS;
    return FAQS.filter((f) =>
      [f.question, f.answer, f.category].join(' ').toLowerCase().includes(q)
    );
  }, [query]);

  const activeGuide = QUICK_GUIDES.find((g) => g.id === selectedGuideId) || null;

  const startChatWithAgent = (agent: AgentInfo) => {
    try {
      localStorage.setItem(
        'calmon_active_chat_prompt',
        `Olá @${agent.name || agent.role}, pode me ajudar agora?`
      );
    } catch {}
    onNavigate('chat');
  };

  const selectSubTab = (tab: SubTab) => {
    setCurrentSubTab(tab);
    setSelectedGuideId(null);
  };

  const highlightCards = [
    {
      key: 'voice',
      icon: <Mic size={16} aria-hidden="true" />,
      tone: 'accent',
      title: `Voz “Ei ${assistantName}”`,
      description: `Clique em “Ei ${assistantName}” para falar na hora ou ative a escuta mãos-livres para chamar seu assistente sem clicar em nada.`,
    },
    {
      key: 'store',
      icon: <Store size={16} aria-hidden="true" />,
      tone: 'accent',
      title: 'Loja Unificada de Agentes',
      description:
        '40 agentes prontos para instalar em 1 clique com prévia de habilidades e botão Desinstalar sempre visível no painel lateral.',
    },
    {
      key: 'skills',
      icon: <Wrench size={16} aria-hidden="true" />,
      tone: 'success',
      title: 'Habilidades Conectadas',
      description:
        'Vincule habilidades a qualquer agente instalado tanto pela página de Habilidades quanto diretamente pelo card de cada agente.',
    },
    {
      key: 'workflows',
      icon: <Workflow size={16} aria-hidden="true" />,
      tone: 'warning',
      title: 'Fluxos Editáveis & Modelos',
      description:
        'Escolha modelos prontos como Resumo Matinal ou Verificador de Golpes e clique em qualquer etapa para escolher o agente responsável.',
    },
  ];

  return (
    <Page width="fluid" className={styles.view}>
      <div className={styles.layout}>
        {/* Sub-painel Esquerdo: Navegação de Ajuda & Guias */}
        <aside className={styles.nav} aria-label="Menu de ajuda e guias">
          <div className={styles.navHeader}>
            <h2 className={styles.navTitle}>Ajuda &amp; Guias</h2>
            <SearchField
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onClear={() => setQuery('')}
              placeholder="Buscar guia ou dúvida..."
              aria-label="Pesquisar ajuda e guias"
              containerClassName={styles.navSearch}
            />
          </div>

          <nav className={styles.navList} aria-label="Seções de ajuda">
            <div className={styles.navGroup}>
              <p className={styles.navGroupTitle}>Explorar</p>
              <NavItem
                active={currentSubTab === 'news'}
                icon={<Sparkles size={15} aria-hidden="true" />}
                label="Novidades"
                onClick={() => selectSubTab('news')}
              />
              <NavItem
                active={currentSubTab === 'guides'}
                icon={<BookOpen size={15} aria-hidden="true" />}
                label="Guias Rápidos"
                count={`${completed.length}/${QUICK_GUIDES.length}`}
                onClick={() => selectSubTab('guides')}
              />
            </div>

            <div className={styles.navGroup}>
              <p className={styles.navGroupTitle}>Referência</p>
              <NavItem
                active={currentSubTab === 'agents_guide'}
                icon={<Bot size={15} aria-hidden="true" />}
                label="Meus Agentes"
                count={String(installedAgents.length)}
                onClick={() => selectSubTab('agents_guide')}
              />
              <NavItem
                active={currentSubTab === 'faq'}
                icon={<HelpCircle size={15} aria-hidden="true" />}
                label="Dúvidas Comuns"
                onClick={() => selectSubTab('faq')}
              />
            </div>
          </nav>

          <div className={styles.navFooter}>
            <Button type="button" onClick={onStartTour} variant="secondary" size="sm" block>
              <Compass size={13} aria-hidden="true" />
              <span>Iniciar Tour Guiado</span>
            </Button>
          </div>
        </aside>

        {/* Área Principal */}
        <div className={styles.content}>
          {/* Sub-aba: Novidades */}
          {currentSubTab === 'news' && (
            <>
              <PageHeader
                icon={<Sparkles size={18} />}
                title={`Central de Ajuda do ${assistantName}`}
                subtitle="Tudo em português simples para você aproveitar voz mãos-livres, agentes prontos em 1 clique, habilidades conectadas e fluxos automáticos no seu dia a dia."
              />

              <Section title="Destaques da Plataforma">
                <Grid minItemWidth="card" gap="md">
                  {highlightCards.map((card) => (
                    <article key={card.key} className={styles.highlightCard} data-tone={card.tone}>
                      <div className={styles.highlightHead}>
                        {card.icon}
                        <strong>{card.title}</strong>
                      </div>
                      <p className={styles.highlightDesc}>{card.description}</p>
                    </article>
                  ))}
                </Grid>
              </Section>

              <Section title="Acesso Rápido">
                <div className={styles.quickActions}>
                  <Button type="button" onClick={() => setCurrentSubTab('guides')} variant="primary" size="sm">
                    <BookOpen size={14} aria-hidden="true" />
                    <span>Ver Guias Rápidos</span>
                  </Button>
                  <Button type="button" onClick={() => onNavigate('skills')} variant="secondary" size="sm">
                    <Store size={14} aria-hidden="true" />
                    <span>Abrir Loja &amp; Habilidades</span>
                  </Button>
                  <Button type="button" onClick={() => onOpenProfile?.()} variant="secondary" size="sm">
                    <Smartphone size={14} aria-hidden="true" />
                    <span>Personalizar Perfil e Voz</span>
                  </Button>
                </div>
              </Section>
            </>
          )}

          {/* Sub-aba: Meus Agentes Instalados */}
          {currentSubTab === 'agents_guide' && (
            <>
              <PageHeader
                icon={<Bot size={18} />}
                title={`Seus Agentes Instalados (${installedAgents.length})`}
                subtitle="Estes são os agentes ativos no seu hub agora. Clique em Conversar ou instale novos na Loja."
                actions={
                  <Button type="button" onClick={() => onNavigate('skills')} variant="primary" size="sm">
                    <Store size={14} aria-hidden="true" />
                    <span>Explorar Loja de Agentes</span>
                  </Button>
                }
              />

              {filteredAgents.length === 0 ? (
                <EmptyState
                  title={`Nenhum agente encontrado para “${query}”.`}
                  description="Ajuste a busca ou explore a Loja de Agentes."
                />
              ) : (
                <Grid minItemWidth="card" gap="md">
                  {filteredAgents.map((agent) => (
                    <article key={agent.role} className={styles.agentCard}>
                      <div className={styles.agentTop}>
                        <div className={styles.agentIdentity}>
                          <MascotAvatar
                            mascot={agent.mascot}
                            role={agent.role}
                            name={agent.name || agent.role}
                            size={30}
                          />
                          <div className={styles.agentNames}>
                            <strong>{agent.name || agent.role}</strong>
                            <span>{(agent.installed_skills || []).length} habilidade(s)</span>
                          </div>
                        </div>
                        <Button
                          type="button"
                          onClick={() => startChatWithAgent(agent)}
                          variant="secondary"
                          size="xs"
                        >
                          Conversar
                        </Button>
                      </div>
                      <p className={styles.agentMission}>
                        {agent.mission || 'Agente especialista pronto para ajudar nas suas conversas.'}
                      </p>
                    </article>
                  ))}
                </Grid>
              )}
            </>
          )}

          {/* Sub-aba: Dúvidas Comuns (FAQ) */}
          {currentSubTab === 'faq' && (
            <>
              <PageHeader
                icon={<HelpCircle size={18} />}
                title="Perguntas Frequentes"
                subtitle="Respostas diretas sobre voz, agentes, habilidades, conversas e privacidade."
              />

              <div className={styles.shortcuts}>
                <strong>Atalhos úteis:</strong>
                <span>Ctrl + K (Busca rápida)</span>
                <span aria-hidden="true">·</span>
                <span>Ctrl + B (Menu lateral)</span>
                <span aria-hidden="true">·</span>
                <span>Enter (Enviar mensagem)</span>
                <span aria-hidden="true">·</span>
                <span>Shift + Enter (Nova linha)</span>
              </div>

              {filteredFaqs.length === 0 ? (
                <EmptyState
                  title="Nenhuma dúvida encontrada."
                  description="Tente outro termo na busca."
                />
              ) : (
                <div className={styles.faqList}>
                  {filteredFaqs.map((faq) => {
                    const isExpanded = expandedFaqId === faq.id;
                    const triggerId = `faq-trigger-${faq.id}`;
                    const panelId = `faq-panel-${faq.id}`;
                    return (
                      <div key={faq.id} className={styles.faqItem}>
                        <button
                          type="button"
                          onClick={() => setExpandedFaqId(isExpanded ? null : faq.id)}
                          className={styles.faqTrigger}
                          id={triggerId}
                          aria-expanded={isExpanded}
                          aria-controls={panelId}
                        >
                          <span>{faq.question}</span>
                          {isExpanded ? (
                            <ChevronDown size={15} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={15} aria-hidden="true" />
                          )}
                        </button>
                        <div
                          id={panelId}
                          role="region"
                          aria-labelledby={triggerId}
                          className={styles.faqAnswer}
                          hidden={!isExpanded}
                        >
                          {faq.answer}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Sub-aba: Guias Rápidos */}
          {currentSubTab === 'guides' && (
            <>
              <PageHeader
                icon={<BookOpen size={18} />}
                title="Guias Rápidos Passo a Passo"
                subtitle={`Aprenda em poucos minutos como usar cada recurso do ${assistantName}.`}
                meta={[
                  <Badge
                    key="guides-progress"
                    tone={syncState === 'synced' ? 'success' : 'neutral'}
                    icon={
                      syncState === 'synced' ? (
                        <CloudUpload size={13} aria-hidden="true" />
                      ) : (
                        <CloudDownload size={13} aria-hidden="true" />
                      )
                    }
                  >
                    <span className={styles.tabular}>
                      {completed.length} de {QUICK_GUIDES.length} concluídos
                    </span>
                  </Badge>,
                ]}
              />

              {activeGuide ? (
                <Section
                  panel
                  title={activeGuide.title}
                  subtitle={activeGuide.description}
                  actions={
                    <Button type="button" onClick={() => setSelectedGuideId(null)} variant="ghost" size="xs">
                      ← Todos os guias
                    </Button>
                  }
                >
                  <p className={styles.guideKicker}>
                    {activeGuide.category} · {activeGuide.duration}
                  </p>
                  <div className={styles.guideStepsPanel}>
                    <ol className={styles.guideSteps}>
                      {activeGuide.steps.map((step, index) => (
                        <li key={index}>{step}</li>
                      ))}
                    </ol>
                  </div>
                  <div className={styles.actionsRow}>
                    <Button
                      type="button"
                      onClick={() => toggleGuide(activeGuide.id)}
                      variant={completed.includes(activeGuide.id) ? 'success' : 'primary'}
                      size="sm"
                    >
                      {completed.includes(activeGuide.id) ? 'Concluído ✓' : 'Marcar como Concluído'}
                    </Button>
                    <Button
                      type="button"
                      onClick={() => {
                        if (activeGuide.targetTab === 'profile') onOpenProfile?.();
                        else onNavigate(activeGuide.targetTab);
                      }}
                      variant="secondary"
                      size="sm"
                    >
                      Testar agora
                    </Button>
                    <Button
                      type="button"
                      onClick={() => {
                        try {
                          localStorage.setItem(
                            'calmon_active_chat_prompt',
                            `Oi ${assistantName}, estou lendo o guia "${activeGuide.title}" e quero tirar uma dúvida rápida.`
                          );
                        } catch {}
                        onNavigate('chat');
                      }}
                      variant="secondary"
                      size="sm"
                    >
                      Perguntar ao {assistantName}
                    </Button>
                  </div>
                </Section>
              ) : filteredGuides.length === 0 ? (
                <EmptyState
                  title="Nenhum guia encontrado."
                  description="Ajuste a busca para ver os guias disponíveis."
                />
              ) : (
                <Grid minItemWidth="card" gap="md">
                  {filteredGuides.map((guide) => {
                    const isDone = completed.includes(guide.id);
                    const isRecommended = Boolean(activeTab && guide.targetTab === activeTab);
                    return (
                      <article
                        key={guide.id}
                        className={styles.guideCard}
                        data-recommended={isRecommended || undefined}
                      >
                        <div className={styles.guideCardTop}>
                          <span className={styles.guideKicker}>
                            {guide.category} · {guide.duration}
                          </span>
                          {isDone && (
                            <CheckCircle2
                              size={14}
                              className={styles.successText}
                              role="img"
                              aria-label="Guia concluído"
                            />
                          )}
                        </div>
                        <strong className={styles.guideTitle}>{guide.title}</strong>
                        <p className={styles.guideDesc}>{guide.description}</p>
                        <div className={styles.guideFooter}>
                          <Button
                            type="button"
                            onClick={() => setSelectedGuideId(guide.id)}
                            variant="ghost"
                            size="xs"
                          >
                            Ler guia →
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </Grid>
              )}
            </>
          )}
        </div>
      </div>
    </Page>
  );
};
