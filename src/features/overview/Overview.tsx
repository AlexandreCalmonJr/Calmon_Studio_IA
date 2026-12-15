import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { PageHeader } from '../../shared/layout/PageHeader';
import {
  Activity,
  ShieldCheck,
  Layers,
  BellRing,
  AlertCircle,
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
import { Card, CardHeader, CardBody, Button, Badge } from '../../components/ui';
const ModelUsageCharts = lazy(() =>
  import('./ModelUsageCharts').then((m) => ({ default: m.ModelUsageCharts }))
);

/**
 * Skeleton leve (sem recharts) exibido até a seção entrar no viewport.
 * Mantém o mesmo cabeçalho do painel real para não haver mudança visual.
 */
const ModelUsageChartsSkeleton: React.FC = () => (
  <section
    className="glass-panel"
    aria-busy="true"
    aria-labelledby="overview-telemetry-skeleton-title"
    style={{
      padding: '22px',
      borderRadius: '14px',
      display: 'flex',
      flexDirection: 'column',
      gap: '18px',
    }}
  >
    <div>
      <h2
        id="overview-telemetry-skeleton-title"
        className="claude-serif-title"
        style={{ fontSize: '1.12rem', fontWeight: 500, margin: 0 }}
      >
        Uso de Modelos &amp; Consumo de Tokens
      </h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', margin: '5px 0 0' }}>
        Telemetria real de inferências e tokens registados para a sua conta.
      </p>
    </div>
    <div
      aria-hidden="true"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
        gap: '10px',
      }}
    >
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="glass-card"
          style={{
            height: '64px',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-color)',
            background: 'var(--bg-tertiary)',
            opacity: 0.55,
          }}
        />
      ))}
    </div>
    <div
      aria-hidden="true"
      className="glass-card"
      style={{
        height: '240px',
        borderRadius: '12px',
        border: '1px dashed var(--border-color)',
        background: 'var(--bg-tertiary)',
        opacity: 0.4,
      }}
    />
  </section>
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

const statusColor = (status?: string) => {
  const normalized = (status || '').toLowerCase();
  if (['operational', 'healthy', 'ready', 'active'].includes(normalized)) return 'var(--success-color)';
  if (['offline', 'degraded', 'error', 'failed'].includes(normalized)) return 'var(--danger-color)';
  return 'var(--text-secondary)';
};

const MetricCard: React.FC<{
  label: string;
  value: React.ReactNode;
  detail: string;
  icon: React.ReactNode;
  accentColor?: string;
}> = ({ label, value, detail, icon, accentColor }) => (
  <section
    className="glass-card"
    style={{
      padding: '18px 20px',
      minWidth: 0,
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
    }}
  >
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
      <span style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', fontWeight: 500 }}>
        {label}
      </span>
      <span style={{ color: accentColor || 'var(--text-muted)', display: 'flex' }}>{icon}</span>
    </div>
    <div
      className="tabular-nums"
      style={{
        color: accentColor || 'var(--text-primary)',
        fontSize: '1.45rem',
        fontWeight: 700,
        letterSpacing: '-0.02em',
        lineHeight: 1.2,
      }}
    >
      {value}
    </div>
    <p style={{ color: 'var(--text-muted)', fontSize: '0.78rem', lineHeight: 1.45, margin: 0 }}>
      {detail}
    </p>
  </section>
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

  return (
    <div className="calmon-page-shell">
      <PageHeader
        variant="flat"
        title={greeting.headline}
        subtitle={greeting.subtitle}
        actions={
          <div
            aria-live="polite"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '0.8rem',
              color: healthError ? 'var(--danger-color)' : 'var(--text-secondary)',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: '7px',
                height: '7px',
                borderRadius: '50%',
                backgroundColor: healthError
                  ? 'var(--danger-color)'
                  : health
                    ? 'var(--success-color)'
                    : 'var(--text-muted)',
              }}
            />
            <span>
              {healthLoading
                ? 'Atualizando estado…'
                : healthError
                  ? 'Falha na comunicação'
                  : health
                    ? 'Conectado ao servidor'
                    : 'Aguardando dados'}
            </span>
          </div>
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
        <div
          style={{
            fontSize: '0.8rem',
            color: 'var(--text-secondary)',
            padding: '10px 14px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <Activity size={14} color="var(--accent-color)" style={{ flexShrink: 0 }} />
          <span>{briefing.briefing_line}</span>
        </div>
      )}

      {/* Painéis Operacionais Reais (Agentes, Tarefas, Projetos e Memória) */}
      {!isSimpleMode && (
        <section className="calmon-overview-panels" aria-label="Resumo operacional do Calmon Core">
          <Card>
            <CardHeader
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Bot size={15} aria-hidden="true" /> Agentes ativos
                </span>
              }
              actions={
                onNavigate && (
                  <Button variant="ghost" size="sm" onClick={() => onNavigate('agents')}>
                    Ver todos
                  </Button>
                )
              }
            />
            <CardBody>
              {!panelsLoaded ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Carregando agentes…</p>
              ) : recentAgents.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>Nenhum agente disponível.</p>
              ) : (
                <ul className="calmon-overview-list">
                  {recentAgents.map((ag) => (
                    <li key={ag.role} className="calmon-overview-list__item">
                      <span>{ag.proper_name || ag.name}</span>
                      <Badge tone="neutral">{ag.preferred_model || 'auto'}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ListTodo size={15} aria-hidden="true" /> Tarefas recentes
                </span>
              }
              actions={
                onNavigate && (
                  <Button variant="ghost" size="sm" onClick={() => onNavigate('tasks')}>
                    Abrir
                  </Button>
                )
              }
            />
            <CardBody>
              {!panelsLoaded ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Carregando tarefas…</p>
              ) : recentTasks.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>Nenhuma tarefa registrada.</p>
              ) : (
                <ul className="calmon-overview-list">
                  {recentTasks.map((t, idx) => (
                    <li key={t.id || idx} className="calmon-overview-list__item">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {t.title || t.prompt || 'Tarefa'}
                      </span>
                      <Badge tone={t.status === 'completed' ? 'success' : 'neutral'}>
                        {getStatusLabel(t.status || 'pending')}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <FolderKanban size={15} aria-hidden="true" /> Projetos
                </span>
              }
              actions={
                onNavigate && (
                  <Button variant="ghost" size="sm" onClick={() => onNavigate('workspace')}>
                    Abrir
                  </Button>
                )
              }
            />
            <CardBody>
              {!panelsLoaded ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Carregando projetos…</p>
              ) : recentProjects.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>Nenhum projeto no workspace.</p>
              ) : (
                <ul className="calmon-overview-list">
                  {recentProjects.map((p) => (
                    <li key={p.id} className="calmon-overview-list__item">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.name}
                      </span>
                      <Badge tone="accent">{p.status || 'ativo'}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Brain size={15} aria-hidden="true" /> Memória & Contexto
                </span>
              }
              actions={
                onNavigate && (
                  <Button variant="ghost" size="sm" onClick={() => onNavigate('knowledge')}>
                    Explorar
                  </Button>
                )
              }
            />
            <CardBody>
              {!panelsLoaded ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Carregando memórias…</p>
              ) : recentMemories.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>Nenhuma memória salva ainda.</p>
              ) : (
                <ul className="calmon-overview-list">
                  {recentMemories.map((m) => (
                    <li key={m.id} className="calmon-overview-list__item">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {m.title}
                      </span>
                      <Badge tone="info">{m.layer}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        </section>
      )}

      {/* Atalhos Rápidos das Principais Áreas */}
      {onNavigate && (
        <section aria-label="Atalhos rápidos do workspace">
          <div className="calmon-quick-launch-grid">
            {[
              { id: 'creative_studio', label: 'Estúdio Criativo', desc: 'Planilhas, imagens e vídeos', icon: Wand2 },
              { id: 'office', label: 'Escritório Isométrico', desc: 'Equipe e mesa redonda', icon: Building2 },
              { id: 'tasks', label: 'Tarefas', desc: 'Delegar e acompanhar', icon: ListTodo },
              { id: 'workflows', label: 'Monitor de Fluxos', desc: 'Rotinas e execuções', icon: Workflow },
              { id: 'models', label: 'Modelos & Hardware', desc: 'GPU, Ollama e Arena', icon: Cpu },
              { id: 'store', label: 'Loja Unificada', desc: 'Pacotes, núcleos e skills', icon: Store },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className="calmon-choice-card glass-card"
                  style={{ padding: '14px 16px' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', width: '100%' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                      <Icon size={16} color="var(--accent-light)" />
                      <span>{item.label}</span>
                    </span>
                    <ArrowRight size={14} color="var(--text-muted)" />
                  </div>
                  <p style={{ margin: '5px 0 0', fontSize: '0.76rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    {item.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Guia de Primeiros Passos (apenas no Modo Simples, dispensável) */}
      {isSimpleMode && !onboardingDismissed && (
        <section
          aria-label="Primeiros passos no Calmon Studio"
          className="glass-panel"
          style={{
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                Primeiros passos
              </span>
              <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                · 3 caminhos para aproveitar o workspace
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={handleDismissOnboarding}
              aria-label="Ocultar guia de primeiros passos"
            >
              <X size={13} />
              <span>Ocultar</span>
            </Button>
          </div>

          <div className="calmon-onboarding-strip">
            {isSimpleMode ? (
              <>
                <button
                  type="button"
                  className="calmon-choice-card"
                  onClick={() => handleQuickLaunch()}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.84rem' }}>
                    <MessageSquare size={15} color="var(--accent-light)" />
                    <span>1. Converse com {assistantName}</span>
                  </div>
                  <p style={{ margin: '5px 0 0', fontSize: '0.77rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Peça resumos, ideias, revisões de PDFs ou ajuda nos seus estudos de forma natural.
                  </p>
                </button>

                <button
                  type="button"
                  className="calmon-choice-card"
                  onClick={() => onNavigate?.('tasks')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.84rem' }}>
                    <ListTodo size={15} color="var(--accent-light)" />
                    <span>2. Organize suas tarefas</span>
                  </div>
                  <p style={{ margin: '5px 0 0', fontSize: '0.77rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Acompanhe o que está em andamento e o que já foi concluído na sua rotina.
                  </p>
                </button>

                <button
                  type="button"
                  className="calmon-choice-card"
                  onClick={() => onNavigate?.('knowledge')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.84rem' }}>
                    <BookOpen size={15} color="var(--accent-light)" />
                    <span>3. Salve nos seus Cadernos</span>
                  </div>
                  <p style={{ margin: '5px 0 0', fontSize: '0.77rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Guarde anotações, pesquisas e lembretes para {assistantName} recordar quando você precisar.
                  </p>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="calmon-choice-card"
                  onClick={() => handleQuickLaunch()}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.84rem' }}>
                    <MessageSquare size={15} color="var(--accent-light)" />
                    <span>1. Converse ou delegue</span>
                  </div>
                  <p style={{ margin: '5px 0 0', fontSize: '0.77rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Peça código, análises ou planos no chat. Use <strong>@</strong> para chamar um especialista.
                  </p>
                </button>

                <button
                  type="button"
                  className="calmon-choice-card"
                  onClick={() => onNavigate?.('workspace')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.84rem' }}>
                    <FolderKanban size={15} color="var(--accent-light)" />
                    <span>2. Conecte um projeto</span>
                  </div>
                  <p style={{ margin: '5px 0 0', fontSize: '0.77rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Vincule um repositório em Projetos para que os agentes leiam e editem o contexto real.
                  </p>
                </button>

                <button
                  type="button"
                  className="calmon-choice-card"
                  onClick={() => onNavigate?.('agents')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.84rem' }}>
                    <Bot size={15} color="var(--accent-light)" />
                    <span>3. Conheça os especialistas</span>
                  </div>
                  <p style={{ margin: '5px 0 0', fontSize: '0.77rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Explore os agentes de QA, Segurança e Engenharia ou abra seus favoritos pelo Dock inferior.
                  </p>
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {healthError && (
        <div role="alert" className="calmon-error-banner">
          <AlertCircle size={18} color="var(--danger-color)" style={{ flexShrink: 0 }} />
          <div>
            <strong style={{ color: 'var(--text-primary)', fontSize: '0.86rem' }}>
              Não foi possível consultar a saúde do sistema.
            </strong>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', margin: '3px 0 0' }}>
              {healthError} — Os indicadores abaixo não são substituídos por valores fictícios.
            </p>
          </div>
        </div>
      )}

      {isSimpleMode ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
            gap: '14px',
          }}
        >
          <MetricCard
            label="Assistente ativo"
            icon={<Sparkles size={16} />}
            accentColor="var(--accent-light)"
            value={assistantName}
            detail="Personalize o nome ou alterne para o Modo Completo quando quiser."
          />
          <MetricCard
            label="Disponibilidade"
            icon={<Activity size={16} />}
            accentColor={health ? statusColor(globalStatus) : undefined}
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
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
              gap: '14px',
            }}
          >
            <MetricCard
              label="Estado do sistema"
              icon={<Activity size={16} />}
              accentColor={health ? statusColor(globalStatus) : undefined}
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
              accentColor={runtimeStatus ? statusColor(runtimeStatus) : undefined}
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
              value={
                queue ? `${queue.active} ativa(s)` : healthLoading ? 'Carregando…' : 'Sem dados'
              }
              detail={
                queue
                  ? `${queue.waiting} solicitação(ões) na fila.`
                  : 'Métrica indisponível nesta consulta.'
              }
            />
            <MetricCard
              label="Aprovações pendentes"
              icon={<BellRing size={16} />}
              accentColor={pendingCount > 0 ? 'var(--warning-color)' : undefined}
              value={approvalsLoading ? 'Carregando…' : approvalsError ? 'Indisponível' : pendingCount}
              detail={
                approvalsError
                  ? 'Não foi possível consultar a fila de aprovações.'
                  : 'Ações aguardando revisão humana.'
              }
            />
          </div>

          {/* Monitored Components + Operational Attention */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
              gap: '16px',
            }}
          >
            <section
              className="glass-panel"
              style={{
                padding: '20px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <div>
                <h2 style={{ fontSize: '1rem', fontWeight: 600, margin: 0 }}>
                  Serviços monitorados
                </h2>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', margin: '4px 0 0' }}>
                  Status em tempo real reportado pelo backend da plataforma.
                </p>
              </div>
              {healthLoading && !health ? (
                <p role="status" style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', margin: 0 }}>
                  Consultando componentes…
                </p>
              ) : health ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))',
                    gap: '10px',
                  }}
                >
                  {[
                    ['Núcleo de segurança', health.components?.security_core],
                    ['Motor de aprovações', health.components?.approval_engine],
                    ['Motor de modelos', health.components?.model_runtime],
                  ].map(([label, status]) => (
                    <div
                      key={label}
                      style={{
                        padding: '12px 14px',
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-tertiary)',
                      }}
                    >
                      <div style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>{label}</div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '7px',
                          marginTop: '6px',
                          color: statusColor(status),
                          fontSize: '0.86rem',
                          fontWeight: 600,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: '7px',
                            height: '7px',
                            borderRadius: '50%',
                            background: statusColor(status),
                          }}
                        />
                        {statusLabel(status)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p role="status" style={{ color: 'var(--text-muted)', fontSize: '0.84rem', margin: 0 }}>
                  Componentes indisponíveis até que o backend responda.
                </p>
              )}
            </section>

            <section
              className="glass-panel"
              style={{
                padding: '20px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
                <div>
                  <h2 style={{ fontSize: '1rem', fontWeight: 600, margin: 0 }}>Atenção operacional</h2>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', margin: '4px 0 0' }}>
                    Resumo das decisões pendentes na Central de Aprovações.
                  </p>
                </div>
                {pendingCount > 0 && onNavigate && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => onNavigate('approvals')}
                  >
                    Revisar
                    <ArrowRight size={12} />
                  </Button>
                )}
              </div>

              <div
                style={{
                  padding: '14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border-color)',
                }}
              >
                {approvalsError ? (
                  <p role="alert" style={{ color: 'var(--danger-text)', fontSize: '0.84rem', margin: 0 }}>
                    {approvalsError}
                  </p>
                ) : approvalsLoading ? (
                  <p role="status" style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', margin: 0 }}>
                    Consultando aprovações…
                  </p>
                ) : pendingCount > 0 ? (
                  <p style={{ color: 'var(--text-primary)', fontSize: '0.86rem', margin: 0 }}>
                    <strong className="tabular-nums" style={{ color: 'var(--warning-color)' }}>
                      {pendingCount}
                    </strong>{' '}
                    operação(ões) aguardando análise na Central de Aprovações.
                  </p>
                ) : (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', margin: 0 }}>
                    Tudo em dia — nenhuma aprovação pendente no momento.
                  </p>
                )}
              </div>
            </section>
          </div>

          <DeferredModelUsageCharts />
        </>
      )}
    </div>
  );
};
