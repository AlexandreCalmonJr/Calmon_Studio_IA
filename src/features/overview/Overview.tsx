import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import {
  Activity,
  ShieldCheck,
  Layers,
  BellRing,
  FolderKanban,
  MessageSquare,
  Sparkles,
  Bot,
  X,
  ArrowRight,
  BookOpen,
  ListTodo,
  Wand2,
  Building2,
  Workflow,
  Store,
  Cpu,
  Brain,
} from 'lucide-react';
import { SystemHealth, ApprovalRequestItem, getStatusLabel, type AgentInfo } from '../../types';
import {
  fetchAgents,
  fetchTasks,
  fetchVoiceBriefing,
  fetchWorkspaceProjects,
  VoiceBriefingResponse,
} from '../../services/api';
import { fetchBrainMemories } from '../../services/api/brain';
import { useCalmonCoreState } from '../../hooks/useCalmonCoreState';
import { CalmonCoreHero } from '../assistant/hud/CalmonCoreHero';
import { Alert, Badge, Button } from '../../components/ui';
import { DataTable, EmptyState, Page, PageHeader, Section } from '../../components/ui/layout';
import styles from './Overview.module.css';

const ModelUsageCharts = lazy(() =>
  import('./ModelUsageCharts').then((m) => ({ default: m.ModelUsageCharts }))
);

/**
 * Skeleton leve (sem recharts) exibido até a seção entrar no viewport.
 * Mantém o mesmo cabeçalho do painel real para não haver mudança visual.
 */
const ModelUsageChartsSkeleton: React.FC = () => (
  <Section
    panel
    aria-busy="true"
    title="Uso de Modelos & Consumo de Tokens"
    subtitle="Telemetria real de inferências e tokens registados para a sua conta."
  >
    <div className={styles.skeletonGrid} aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className={styles.skeletonStat} />
      ))}
    </div>
    <div className={styles.skeletonChart} aria-hidden="true" />
  </Section>
);

/**
 * Só importa ModelUsageCharts (e portanto o chunk de recharts) quando a seção
 * se aproxima do viewport. Em ambientes sem IntersectionObserver, monta direto.
 */
const DeferredModelUsageCharts: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [shouldLoad, setShouldLoad] = useState(false);

  useEffect(() => {
    if (shouldLoad) return;
    const node = containerRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: '240px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [shouldLoad]);

  return (
    <div ref={containerRef}>
      {shouldLoad ? (
        <Suspense fallback={<ModelUsageChartsSkeleton />}>
          <ModelUsageCharts />
        </Suspense>
      ) : (
        <ModelUsageChartsSkeleton />
      )}
    </div>
  );
};
import { getAccountStorageKey } from '../../services/security/accountScope';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { getTimeBasedGreeting } from '../../services/assistant/core/assistantIdentity';

interface OverviewProps {
  health: SystemHealth | null;
  approvals: ApprovalRequestItem[];
  healthLoading: boolean;
  approvalsLoading: boolean;
  healthError: string | null;
  approvalsError: string | null;
  onStartChat?: (prompt?: string) => void;
  onNavigate?: (tab: string) => void;
}

type Tone = 'neutral' | 'success' | 'warning' | 'danger';

const ENGINEERING_STARTER_PROMPTS = [
  {
    label: 'Diagnosticar projetos',
    prompt: 'Analise a estrutura atual dos projetos no workspace e sugira as melhorias mais urgentes.',
  },
  {
    label: 'Auditar segurança',
    prompt: '/audit Faça uma revisão rápida de segurança e possíveis riscos nos fluxos ativos.',
  },
  {
    label: 'Debate entre especialistas',
    prompt: '/debate Quais são as prioridades técnicas para evoluir esta aplicação com segurança?',
  },
];

const SIMPLE_STARTER_PROMPTS = [
  {
    label: 'Organizar meu dia',
    prompt: 'Me ajude a organizar minhas prioridades e tarefas importantes para hoje de forma leve e clara.',
  },
  {
    label: 'Resumir um tema de estudo',
    prompt: 'Crie um resumo didático com os pontos principais e perguntas de revisão sobre o tema que vou enviar.',
  },
  {
    label: 'Revisar um documento',
    prompt: 'Revise o texto ou PDF que vou enviar e destaque se há algo importante ou inconsistente.',
  },
];

const statusLabel = (status?: string) => {
  if (!status) return 'Não informado';
  const normalized = status.toLowerCase();
  if (['operational', 'healthy', 'ready', 'active'].includes(normalized)) return 'Operacional';
  if (['offline', 'degraded', 'error', 'failed'].includes(normalized)) return 'Indisponível';
  return getStatusLabel(status);
};

const statusTone = (status?: string): Tone => {
  const normalized = (status || '').toLowerCase();
  if (['operational', 'healthy', 'ready', 'active'].includes(normalized)) return 'success';
  if (['offline', 'degraded', 'error', 'failed'].includes(normalized)) return 'danger';
  return 'neutral';
};

const MetricCard: React.FC<{
  label: string;
  value: React.ReactNode;
  detail: string;
  icon: React.ReactNode;
  tone?: Tone;
}> = ({ label, value, detail, icon, tone = 'neutral' }) => (
  <div className={styles.metric} data-tone={tone}>
    <div className={styles.metricTop}>
      <span className={styles.metricLabel}>{label}</span>
      <span className={styles.metricIcon} aria-hidden="true">
        {icon}
      </span>
    </div>
    <div className={styles.metricValue}>{value}</div>
    <p className={styles.metricDetail}>{detail}</p>
  </div>
);

const PanelList: React.FC<{
  items: Array<{ key: string; label: React.ReactNode; badge: React.ReactNode }>;
}> = ({ items }) => (
  <ul className={styles.panelList}>
    {items.map((item) => (
      <li key={item.key} className={styles.panelItem}>
        <span className={styles.panelItemLabel}>{item.label}</span>
        {item.badge}
      </li>
    ))}
  </ul>
);

export const Overview: React.FC<OverviewProps> = ({
  health,
  approvals,
  healthLoading,
  approvalsLoading,
  healthError,
  approvalsError,
  onStartChat,
  onNavigate,
}) => {
  const { assistantName, experienceMode, profile } = useAssistantIdentity();
  const isSimpleMode = experienceMode === 'simple';
  const greeting = getTimeBasedGreeting(assistantName, profile.displayName);
  const starterPrompts = isSimpleMode ? SIMPLE_STARTER_PROMPTS : ENGINEERING_STARTER_PROMPTS;
  const [quickPrompt, setQuickPrompt] = useState('');
  const [briefing, setBriefing] = useState<VoiceBriefingResponse | null>(null);
  const [recentAgents, setRecentAgents] = useState<AgentInfo[]>([]);
  const [recentTasks, setRecentTasks] = useState<Array<{ id?: string; title?: string; prompt?: string; status?: string }>>([]);
  const [recentProjects, setRecentProjects] = useState<Array<{ id: string; name: string; status?: string }>>([]);
  const [recentMemories, setRecentMemories] = useState<Array<{ id: string; title: string; layer: string }>>([]);
  const [panelsLoaded, setPanelsLoaded] = useState(false);

  const { snapshot: calmonSnapshot } = useCalmonCoreState({
    errorMessage: healthError || approvalsError || null,
  });

  useEffect(() => {
    let active = true;
    fetchVoiceBriefing()
      .then((data) => {
        if (active) setBriefing(data);
      })
      .catch(() => {
        // offline fallback: briefing opcional
      });

    Promise.allSettled([
      fetchAgents(),
      fetchTasks(),
      fetchWorkspaceProjects(),
      fetchBrainMemories(),
    ]).then(([agentsRes, tasksRes, projectsRes, memRes]) => {
      if (!active) return;
      if (agentsRes.status === 'fulfilled' && Array.isArray(agentsRes.value)) {
        setRecentAgents(agentsRes.value.slice(0, 4));
      }
      if (tasksRes.status === 'fulfilled' && Array.isArray(tasksRes.value)) {
        setRecentTasks(tasksRes.value.slice(0, 4));
      }
      if (projectsRes.status === 'fulfilled' && Array.isArray(projectsRes.value)) {
        setRecentProjects(projectsRes.value.slice(0, 4));
      }
      if (memRes.status === 'fulfilled' && Array.isArray(memRes.value?.memories)) {
        setRecentMemories(
          memRes.value.memories.slice(0, 4).map((hit) => ({
            id: hit.memory.id,
            title: hit.memory.title,
            layer: hit.memory.layer,
          }))
        );
      }
      setPanelsLoaded(true);
    });

    return () => {
      active = false;
    };
  }, []);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_overview_onboarding_dismissed')) === 'true';
    } catch {
      return false;
    }
  });

  const pendingCount = approvals.filter((item) => item.status === 'pending').length;
  const queue = health?.components?.inference_queue;
  const runtimeStatus = health?.components?.model_runtime;
  const globalStatus = health?.status;

  const connectionTone: Tone = healthError ? 'danger' : health ? 'success' : 'neutral';
  const connectionLabel = healthLoading
    ? 'Atualizando estado…'
    : healthError
      ? 'Falha na comunicação'
      : health
        ? 'Conectado ao servidor'
        : 'Aguardando dados';

  const handleDismissOnboarding = () => {
    setOnboardingDismissed(true);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_overview_onboarding_dismissed'), 'true');
    } catch {}
  };

  const handleQuickLaunch = (promptText?: string) => {
    const trimmed = (promptText ?? quickPrompt).trim();
    if (onStartChat) {
      onStartChat(trimmed || undefined);
      setQuickPrompt('');
    } else if (onNavigate) {
      onNavigate('chat');
    }
  };

  const monitoredServices = [
    ['Núcleo de segurança', health?.components?.security_core] as const,
    ['Motor de aprovações', health?.components?.approval_engine] as const,
    ['Motor de modelos', health?.components?.model_runtime] as const,
  ].map(([label, status], index) => ({ id: `service-${index}`, label, status }));

  const quickLaunchItems = [
    { id: 'creative_studio', label: 'Estúdio Criativo', desc: 'Planilhas, imagens e vídeos', icon: Wand2 },
    { id: 'office', label: 'Escritório Isométrico', desc: 'Equipe e mesa redonda', icon: Building2 },
    { id: 'tasks', label: 'Tarefas', desc: 'Delegar e acompanhar', icon: ListTodo },
    { id: 'workflows', label: 'Monitor de Fluxos', desc: 'Rotinas e execuções', icon: Workflow },
    { id: 'models', label: 'Modelos & Hardware', desc: 'GPU, Ollama e Arena', icon: Cpu },
    { id: 'store', label: 'Loja Unificada', desc: 'Pacotes, núcleos e skills', icon: Store },
  ];

  const onboardingSteps = isSimpleMode
    ? [
        {
          key: 'chat',
          icon: MessageSquare,
          title: `1. Converse com ${assistantName}`,
          desc: 'Peça resumos, ideias, revisões de PDFs ou ajuda nos seus estudos de forma natural.',
          onClick: () => handleQuickLaunch(),
        },
        {
          key: 'tasks',
          icon: ListTodo,
          title: '2. Organize suas tarefas',
          desc: 'Acompanhe o que está em andamento e o que já foi concluído na sua rotina.',
          onClick: () => onNavigate?.('tasks'),
        },
        {
          key: 'knowledge',
          icon: BookOpen,
          title: '3. Salve nos seus Cadernos',
          desc: `Guarde anotações, pesquisas e lembretes para ${assistantName} recordar quando você precisar.`,
          onClick: () => onNavigate?.('knowledge'),
        },
      ]
    : [
        {
          key: 'chat',
          icon: MessageSquare,
          title: '1. Converse ou delegue',
          desc: 'Peça código, análises ou planos no chat. Use @ para chamar um especialista.',
          onClick: () => handleQuickLaunch(),
        },
        {
          key: 'workspace',
          icon: FolderKanban,
          title: '2. Conecte um projeto',
          desc: 'Vincule um repositório em Projetos para que os agentes leiam e editem o contexto real.',
          onClick: () => onNavigate?.('workspace'),
        },
        {
          key: 'agents',
          icon: Bot,
          title: '3. Conheça os especialistas',
          desc: 'Explore os agentes de QA, Segurança e Engenharia ou abra seus favoritos pelo Dock inferior.',
          onClick: () => onNavigate?.('agents'),
        },
      ];

  return (
    <Page>
      <PageHeader
        title={greeting.headline}
        subtitle={greeting.subtitle}
        actions={
          <span className={styles.connection} data-tone={connectionTone} role="status">
            <span className={styles.connectionDot} aria-hidden="true" />
            {connectionLabel}
          </span>
        }
      />

      {/* Área Central do Calmon Core (Slime RPG + Conversa) */}
      <CalmonCoreHero
        assistantName={assistantName}
        headline={greeting.headline}
        snapshot={calmonSnapshot}
        avatarConfig={profile.calmonAvatar}
        quickPrompt={quickPrompt}
        onQuickPromptChange={setQuickPrompt}
        onSubmitPrompt={handleQuickLaunch}
        starterPrompts={starterPrompts}
        onOpenChat={onStartChat ? () => onStartChat() : undefined}
        onOpenVoice={onNavigate ? () => onNavigate('assistant') : undefined}
      />

      {briefing?.briefing_line && (
        <p className={styles.briefing}>
          <Activity size={14} aria-hidden="true" />
          <span>{briefing.briefing_line}</span>
        </p>
      )}

      {/* Painéis Operacionais Reais (Agentes, Tarefas, Projetos e Memória) */}
      {!isSimpleMode && (
        <div className={styles.panelGrid} role="group" aria-label="Resumo operacional do Calmon Core">
          <Section
            panel
            title="Agentes ativos"
            icon={<Bot size={15} />}
            actions={
              onNavigate && (
                <Button variant="ghost" size="sm" onClick={() => onNavigate('agents')}>
                  Ver todos
                </Button>
              )
            }
          >
            {!panelsLoaded ? (
              <p className={styles.panelHint} role="status">
                Carregando agentes…
              </p>
            ) : recentAgents.length === 0 ? (
              <EmptyState compact title="Nenhum agente disponível." />
            ) : (
              <PanelList
                items={recentAgents.map((ag) => ({
                  key: ag.role,
                  label: ag.proper_name || ag.name,
                  badge: <Badge tone="neutral">{ag.preferred_model || 'auto'}</Badge>,
                }))}
              />
            )}
          </Section>

          <Section
            panel
            title="Tarefas recentes"
            icon={<ListTodo size={15} />}
            actions={
              onNavigate && (
                <Button variant="ghost" size="sm" onClick={() => onNavigate('tasks')}>
                  Abrir
                </Button>
              )
            }
          >
            {!panelsLoaded ? (
              <p className={styles.panelHint} role="status">
                Carregando tarefas…
              </p>
            ) : recentTasks.length === 0 ? (
              <EmptyState compact title="Nenhuma tarefa registrada." />
            ) : (
              <PanelList
                items={recentTasks.map((t, idx) => ({
                  key: t.id || String(idx),
                  label: t.title || t.prompt || 'Tarefa',
                  badge: (
                    <Badge tone={t.status === 'completed' ? 'success' : 'neutral'}>
                      {getStatusLabel(t.status || 'pending')}
                    </Badge>
                  ),
                }))}
              />
            )}
          </Section>

          <Section
            panel
            title="Projetos"
            icon={<FolderKanban size={15} />}
            actions={
              onNavigate && (
                <Button variant="ghost" size="sm" onClick={() => onNavigate('workspace')}>
                  Abrir
                </Button>
              )
            }
          >
            {!panelsLoaded ? (
              <p className={styles.panelHint} role="status">
                Carregando projetos…
              </p>
            ) : recentProjects.length === 0 ? (
              <EmptyState compact title="Nenhum projeto no workspace." />
            ) : (
              <PanelList
                items={recentProjects.map((p) => ({
                  key: p.id,
                  label: p.name,
                  badge: <Badge tone="neutral">{p.status || 'ativo'}</Badge>,
                }))}
              />
            )}
          </Section>

          <Section
            panel
            title="Memória & Contexto"
            icon={<Brain size={15} />}
            actions={
              onNavigate && (
                <Button variant="ghost" size="sm" onClick={() => onNavigate('knowledge')}>
                  Explorar
                </Button>
              )
            }
          >
            {!panelsLoaded ? (
              <p className={styles.panelHint} role="status">
                Carregando memórias…
              </p>
            ) : recentMemories.length === 0 ? (
              <EmptyState compact title="Nenhuma memória salva ainda." />
            ) : (
              <PanelList
                items={recentMemories.map((m) => ({
                  key: m.id,
                  label: m.title,
                  badge: <Badge tone="neutral">{m.layer}</Badge>,
                }))}
              />
            )}
          </Section>
        </div>
      )}

      {/* Atalhos Rápidos das Principais Áreas */}
      {onNavigate && (
        <Section title="Atalhos rápidos" subtitle="Áreas principais do workspace">
          <nav className={styles.quickGrid} aria-label="Atalhos rápidos do workspace">
            {quickLaunchItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={styles.quickCard}
                >
                  <span className={styles.quickIcon} aria-hidden="true">
                    <Icon size={16} />
                  </span>
                  <span className={styles.quickText}>
                    <span className={styles.quickLabel}>{item.label}</span>
                    <span className={styles.quickDesc}>{item.desc}</span>
                  </span>
                  <ArrowRight size={14} className={styles.quickArrow} aria-hidden="true" />
                </button>
              );
            })}
          </nav>
        </Section>
      )}

      {/* Guia de Primeiros Passos (apenas no Modo Simples, dispensável) */}
      {isSimpleMode && !onboardingDismissed && (
        <Section
          title="Primeiros passos"
          subtitle="3 caminhos para aproveitar o workspace"
          actions={
            <Button
              variant="ghost"
              size="xs"
              onClick={handleDismissOnboarding}
              aria-label="Ocultar guia de primeiros passos"
            >
              <X size={13} aria-hidden="true" />
              <span>Ocultar</span>
            </Button>
          }
        >
          <div className={styles.quickGrid}>
            {onboardingSteps.map((step) => {
              const Icon = step.icon;
              return (
                <button key={step.key} type="button" className={styles.quickCard} onClick={step.onClick}>
                  <span className={styles.quickIcon} aria-hidden="true">
                    <Icon size={15} />
                  </span>
                  <span className={styles.quickText}>
                    <span className={styles.quickLabel}>{step.title}</span>
                    <span className={styles.quickDesc}>{step.desc}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </Section>
      )}

      {healthError && (
        <Alert tone="danger" title="Não foi possível consultar a saúde do sistema.">
          {healthError} — Os indicadores abaixo não são substituídos por valores fictícios.
        </Alert>
      )}

      {isSimpleMode ? (
        <div className={styles.metricGrid}>
          <MetricCard
            label="Assistente ativo"
            icon={<Sparkles size={16} />}
            value={assistantName}
            detail="Personalize o nome ou alterne para o Modo Completo quando quiser."
          />
          <MetricCard
            label="Disponibilidade"
            icon={<Activity size={16} />}
            tone={health ? statusTone(globalStatus) : 'neutral'}
            value={health ? 'Online' : healthLoading ? 'Conectando…' : 'Verificando'}
            detail="Pronto para conversar, resumir arquivos e organizar tarefas."
          />
          <MetricCard
            label="Espaço privado"
            icon={<ShieldCheck size={16} />}
            value="Protegido"
            detail="Suas conversas, cadernos e preferências ficam isolados na sua conta."
          />
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className={styles.metricGrid}>
            <MetricCard
              label="Estado do sistema"
              icon={<Activity size={16} />}
              tone={health ? statusTone(globalStatus) : 'neutral'}
              value={
                healthLoading && !health
                  ? 'Carregando…'
                  : health
                    ? globalStatus === 'healthy'
                      ? 'Operacional'
                      : globalStatus === 'degraded'
                        ? 'Degradado'
                        : 'Indisponível'
                    : 'Sem dados'
              }
              detail={
                health
                  ? 'Serviços principais respondendo normalmente.'
                  : 'Aguardando resposta do servidor.'
              }
            />
            <MetricCard
              label="Motor de IA"
              icon={<Layers size={16} />}
              tone={runtimeStatus ? statusTone(runtimeStatus) : 'neutral'}
              value={healthLoading && !health ? 'Carregando…' : statusLabel(runtimeStatus)}
              detail={
                runtimeStatus
                  ? 'Disponibilidade do runtime de modelos.'
                  : 'Runtime ainda não informado pelo servidor.'
              }
            />
            <MetricCard
              label="Execuções em andamento"
              icon={<ShieldCheck size={16} />}
              value={queue ? `${queue.active} ativa(s)` : healthLoading ? 'Carregando…' : 'Sem dados'}
              detail={
                queue ? `${queue.waiting} solicitação(ões) na fila.` : 'Métrica indisponível nesta consulta.'
              }
            />
            <MetricCard
              label="Aprovações pendentes"
              icon={<BellRing size={16} />}
              tone={pendingCount > 0 ? 'warning' : 'neutral'}
              value={approvalsLoading ? 'Carregando…' : approvalsError ? 'Indisponível' : pendingCount}
              detail={
                approvalsError
                  ? 'Não foi possível consultar a fila de aprovações.'
                  : 'Ações aguardando revisão humana.'
              }
            />
          </div>

          {/* Monitored Components + Operational Attention */}
          <div className={styles.splitGrid}>
            <Section
              panel
              title="Serviços monitorados"
              subtitle="Status em tempo real reportado pelo backend da plataforma."
            >
              {healthLoading && !health ? (
                <p role="status" className={styles.panelHint}>
                  Consultando componentes…
                </p>
              ) : health ? (
                <DataTable
                  label="Serviços monitorados"
                  rows={monitoredServices}
                  getRowKey={(row) => row.id}
                  columns={[
                    { key: 'label', header: 'Componente', render: (row) => row.label },
                    {
                      key: 'status',
                      header: 'Estado',
                      align: 'end',
                      render: (row) => (
                        <span className={styles.status} data-tone={statusTone(row.status)}>
                          <span className={styles.statusDot} aria-hidden="true" />
                          {statusLabel(row.status)}
                        </span>
                      ),
                    },
                  ]}
                />
              ) : (
                <p role="status" className={styles.panelHint}>
                  Componentes indisponíveis até que o backend responda.
                </p>
              )}
            </Section>

            <Section
              panel
              title="Atenção operacional"
              subtitle="Resumo das decisões pendentes na Central de Aprovações."
              actions={
                pendingCount > 0 &&
                onNavigate && (
                  <Button variant="secondary" size="xs" onClick={() => onNavigate('approvals')}>
                    Revisar
                    <ArrowRight size={12} aria-hidden="true" />
                  </Button>
                )
              }
            >
              <div className={styles.attention}>
                {approvalsError ? (
                  <p role="alert" className={styles.dangerText}>
                    {approvalsError}
                  </p>
                ) : approvalsLoading ? (
                  <p role="status">Consultando aprovações…</p>
                ) : pendingCount > 0 ? (
                  <p>
                    <strong className={styles.attentionStrong}>{pendingCount}</strong> operação(ões)
                    aguardando análise na Central de Aprovações.
                  </p>
                ) : (
                  <p>Tudo em dia — nenhuma aprovação pendente no momento.</p>
                )}
              </div>
            </Section>
          </div>

          <DeferredModelUsageCharts />
        </>
      )}
    </Page>
  );
};
