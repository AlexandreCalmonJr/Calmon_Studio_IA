import React, { useState, useEffect, useMemo } from 'react';
import {
  ListTodo,
  CheckCircle2,
  Clock,
  RefreshCw,
  Trash2,
  X,
  Check,
  Copy,
  Sparkles,
  ArrowUp,
  ChevronDown,
  ExternalLink,
  AlignLeft,
  Kanban,
  TableProperties,
  Bot,
} from 'lucide-react';
import { fetchTasks, deleteTask, purgeTasks } from '../../api';
import { notify } from '../../shared/common/Toast';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';
import { PageHeader } from '../../shared/layout/PageHeader';
import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';
import { humanizeLabel } from '../../types';
import { ALL_26_AGENTS } from '../../data/agentsCatalog';
import {
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  IconButton,
  SearchField,
  Segmented,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  TableWrap,
} from '../../components/ui';

type ViewMode = 'hub' | 'list' | 'kanban' | 'table';
type StatusFilter = 'ALL' | 'COMPLETED' | 'PENDING';
type IntentTone = 'accent' | 'success' | 'warning' | 'danger' | 'neutral';

const INTENT_MAP: Record<string, { label: string; tone: IntentTone }> = {
  multi_agent_consensus: { label: 'Mesa Redonda / Consenso', tone: 'accent' },
  architecture_analysis: { label: 'Análise Arquitetural', tone: 'accent' },
  code_generation: { label: 'Geração de Código', tone: 'success' },
  code_review: { label: 'Revisão de Código', tone: 'warning' },
  security_audit: { label: 'Auditoria de Segurança', tone: 'danger' },
  audit: { label: 'Auditoria Técnica', tone: 'danger' },
  test_generation: { label: 'Geração de Testes', tone: 'accent' },
  troubleshooting: { label: 'Diagnóstico Técnico', tone: 'warning' },
  project_management: { label: 'Gestão de Projeto', tone: 'accent' },
  planejamento: { label: 'Planejamento Geral', tone: 'accent' },
};

const VIEW_OPTIONS: Array<{ id: ViewMode; label: string; icon: React.ReactNode; title: string }> = [
  { id: 'hub', label: 'Hub', icon: <Bot size={13} />, title: 'Hub de Delegação' },
  { id: 'list', label: 'Lista', icon: <AlignLeft size={13} />, title: 'Lista Densa' },
  { id: 'kanban', label: 'Quadro', icon: <Kanban size={13} />, title: 'Quadro Kanban' },
  { id: 'table', label: 'Tabela', icon: <TableProperties size={13} />, title: 'Tabela de Auditoria' },
];

const STATUS_OPTIONS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'ALL', label: 'Todas' },
  { id: 'PENDING', label: 'Em andamento' },
  { id: 'COMPLETED', label: 'Concluídas' },
];

const agentDotStyle = (color: string) => ({ '--agent-color': color }) as React.CSSProperties;

const IntentLabel: React.FC<{ info: { label: string; tone: IntentTone } }> = ({ info }) => (
  <span className={`tasks-intent tasks-intent--${info.tone}`}>{info.label}</span>
);

const TaskStatusIcon: React.FC<{ completed: boolean }> = ({ completed }) => (
  <span
    className={`tasks-status ${completed ? 'tasks-status--done' : 'tasks-status--pending'}`}
    role="img"
    aria-label={completed ? 'Concluída' : 'Em andamento'}
  >
    {completed ? <CheckCircle2 size={15} aria-hidden="true" /> : <Clock size={15} aria-hidden="true" />}
  </span>
);

export const TaskManagerView: React.FC = () => {
  const [tasks, setTasks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [intentFilter, setIntentFilter] = useState('ALL');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);
  const [showPurgeModal, setShowPurgeModal] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [canManageTasks, setCanManageTasks] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 15;
  const [viewMode, setViewMode] = useState<ViewMode>('hub');
  const [selectedAgentRole, setSelectedAgentRole] = useState('calmon_master');
  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);
  const [delegationPrompt, setDelegationPrompt] = useState('');
  const [delegating, setDelegating] = useState(false);
  const [canDelegate, setCanDelegate] = useState(false);
  const [selectedTask, setSelectedTask] = useState<any | null>(null);

  const selectedAgent = ALL_26_AGENTS.find((a) => a.id === selectedAgentRole) || ALL_26_AGENTS[0];

  const handleDelegateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = delegationPrompt.trim();
    if (!prompt || delegating) return;
    setDelegating(true);
    try {
      const res = await apiFetch(`${API_BASE}/agents/${encodeURIComponent(selectedAgentRole)}/task`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, mode: 'ask' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.degraded === true || data.status === 'degraded')) {
        const detail =
          data.detail || `O especialista ${selectedAgent.name} não está disponível no momento.`;
        notify(data.hint ? `${detail} ${data.hint}` : detail, 'warning');
        return;
      }
      if (!res.ok) {
        notify(data.detail || `O especialista ${selectedAgent.name} não concluiu a tarefa.`, 'error');
        return;
      }
      const summary = data.final_summary || data.summary || data.objective || 'Tarefa registada.';
      notify(`${selectedAgent.name} respondeu: ${String(summary).slice(0, 160)}`, 'success');
      setDelegationPrompt('');
      await loadTasks();
    } catch (err: any) {
      notify(`Falha ao delegar: ${err?.message || 'erro de rede'}`, 'error');
    } finally {
      setDelegating(false);
    }
  };

  const loadTasks = async () => {
    setLoading(true);
    try {
      const data = await fetchTasks();
      setTasks(data || []);
      setLoadError(null);
      if (selectedTask) {
        const updated = (data || []).find((t: any) => t.id === selectedTask.id);
        if (updated) setSelectedTask(updated);
      }
    } catch (e: any) {
      setLoadError(e.message || 'Falha ao carregar tarefas.');
      notify(`Erro ao carregar tarefas: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${API_BASE}/auth/me`)
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (cancelled) return;
        const permissions = Array.isArray(principal?.permissions) ? principal.permissions : [];
        const isHuman = principal?.kind === 'human';
        setCanManageTasks(
          isHuman && (permissions.includes('*') || permissions.includes('tasks:write'))
        );
        setCanDelegate(
          isHuman && (permissions.includes('*') || permissions.includes('agents:use'))
        );
        setRoleLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setCanManageTasks(false);
          setCanDelegate(false);
          setRoleLoaded(true);
        }
      });
    void loadTasks();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCopy = (text: string, id: string) => {
    if (!navigator.clipboard?.writeText) {
      notify('A cópia automática não está disponível neste navegador.', 'warning');
      return;
    }
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedId(id);
        notify('Copiado para a área de transferência!', 'info');
        window.setTimeout(() => setCopiedId(null), 1800);
      })
      .catch(() => notify('Não foi possível copiar. Verifique as permissões do navegador.', 'error'));
  };

  const handleDeleteTask = async (taskId: string) => {
    if (!canManageTasks) return;
    setDeletingId(taskId);
    try {
      const success = await deleteTask(taskId);
      if (success) {
        notify('Tarefa removida com sucesso.', 'success');
        setTasks((prev) => prev.filter((t) => t.id !== taskId));
        if (selectedTask?.id === taskId) {
          setSelectedTask(null);
        }
      } else {
        notify('Não foi possível remover a tarefa.', 'warning');
      }
    } catch (e: any) {
      notify(`Erro ao remover tarefa: ${e.message}`, 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const handlePurgeOldTasks = async () => {
    if (!canManageTasks) return;
    setPurging(true);
    try {
      const res = await purgeTasks(30);
      notify(`${res.purged_count} tarefa(s) antiga(s) expurgada(s) da sua conta.`, 'success');
      setShowPurgeModal(false);
      await loadTasks();
    } catch (e: any) {
      notify(`Erro ao expurgar tarefas: ${e.message}`, 'error');
    } finally {
      setPurging(false);
    }
  };

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      const q = searchFilter.toLowerCase();
      const matchesSearch =
        !q ||
        (t.prompt && t.prompt.toLowerCase().includes(q)) ||
        (t.id && t.id.toLowerCase().includes(q)) ||
        (t.session_id && t.session_id.toLowerCase().includes(q)) ||
        (t.project_id && t.project_id.toLowerCase().includes(q)) ||
        (t.intent && t.intent.toLowerCase().includes(q));

      if (!matchesSearch) return false;
      if (statusFilter === 'COMPLETED' && !t.is_completed) return false;
      if (statusFilter === 'PENDING' && t.is_completed) return false;
      if (intentFilter !== 'ALL' && (t.intent || '').toLowerCase() !== intentFilter.toLowerCase()) {
        return false;
      }
      return true;
    });
  }, [tasks, searchFilter, statusFilter, intentFilter]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchFilter, statusFilter, intentFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredTasks.length / PAGE_SIZE));
  const paginatedTasks = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredTasks.slice(start, start + PAGE_SIZE);
  }, [filteredTasks, currentPage, PAGE_SIZE]);

  const totalCount = tasks.length;
  const completedCount = tasks.filter((t) => t.is_completed).length;
  const pendingCount = totalCount - completedCount;
  const completionRate = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : null;

  const pendingTasks = useMemo(() => tasks.filter((t) => !t.is_completed), [tasks]);
  const completedTasks = useMemo(() => tasks.filter((t) => t.is_completed), [tasks]);
  const filteredPendingTasks = useMemo(() => filteredTasks.filter((t) => !t.is_completed), [filteredTasks]);
  const filteredCompletedTasks = useMemo(() => filteredTasks.filter((t) => t.is_completed), [filteredTasks]);

  const uniqueIntents = useMemo(() => {
    const set = new Set<string>();
    tasks.forEach((t) => {
      if (t.intent) set.add(t.intent);
    });
    return Array.from(set);
  }, [tasks]);

  const formatDate = (isoString?: string) => {
    if (!isoString) return 'Data indisponível';
    try {
      const d = new Date(isoString);
      return d.toLocaleString('pt-PT', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return isoString;
    }
  };

  const getAgentForTask = (task: any) => {
    if (task.agent_role) {
      const found = ALL_26_AGENTS.find((a) => a.id === task.agent_role);
      if (found) return found;
    }
    if (task.intent && task.intent.includes('architecture')) {
      return ALL_26_AGENTS.find((a) => a.id === 'software_architect') || ALL_26_AGENTS[0];
    }
    if (task.intent && task.intent.includes('security')) {
      return ALL_26_AGENTS.find((a) => a.id === 'security_specialist') || ALL_26_AGENTS[0];
    }
    if (task.intent && task.intent.includes('code')) {
      return ALL_26_AGENTS.find((a) => a.id === 'backend_developer') || ALL_26_AGENTS[0];
    }
    return ALL_26_AGENTS[0];
  };

  const getIntentInfo = (intent?: string): { label: string; tone: IntentTone } => {
    if (intent && INTENT_MAP[intent]) return INTENT_MAP[intent];
    return {
      label: humanizeLabel(intent) || 'Geral',
      tone: 'neutral',
    };
  };

  const renderTaskInspector = () => {
    if (!selectedTask) return null;
    const ag = getAgentForTask(selectedTask);
    const intentInfo = getIntentInfo(selectedTask.intent);

    return (
      <Card className="tasks-inspector" aria-label="Detalhes da tarefa selecionada">
        <CardHeader
          title={
            <span className="tasks-inspector__heading">
              Detalhes da Tarefa
              <span className="tasks-inspector__id">#{String(selectedTask.id || '').slice(0, 8)}</span>
            </span>
          }
          actions={
            <>
              <IconButton
                size="sm"
                icon={
                  copiedId === `tsk-${selectedTask.id}` ? (
                    <Check size={13} className="tasks-copy-ok" aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )
                }
                title="Copiar ID da tarefa"
                aria-label="Copiar ID da tarefa"
                onClick={() => handleCopy(selectedTask.id, `tsk-${selectedTask.id}`)}
              />
              <IconButton
                size="sm"
                icon={<X size={14} aria-hidden="true" />}
                title="Fechar inspetor"
                aria-label="Fechar inspetor"
                onClick={() => setSelectedTask(null)}
              />
            </>
          }
        />
        <CardBody className="tasks-inspector__body">
          <div className="tasks-meta-list">
            <div className="tasks-meta-row">
              <span className="tasks-meta-label">Status</span>
              <span className={`tasks-status ${selectedTask.is_completed ? 'tasks-status--done' : 'tasks-status--pending'}`}>
                {selectedTask.is_completed ? <CheckCircle2 size={13} /> : <Clock size={13} />}
                {selectedTask.is_completed ? 'Concluída' : 'Em andamento'}
              </span>
            </div>

            <div className="tasks-meta-row">
              <span className="tasks-meta-label">Especialista</span>
              <span className="tasks-agent-inline tasks-meta-value">
                <span className="tasks-agent-dot" style={agentDotStyle(ag.color)} />
                {ag.name}
              </span>
            </div>

            <div className="tasks-meta-row">
              <span className="tasks-meta-label">Intenção</span>
              <IntentLabel info={intentInfo} />
            </div>

            {selectedTask.project_id && (
              <div className="tasks-meta-row">
                <span className="tasks-meta-label">Projeto</span>
                <span className="tasks-meta-value tasks-intent--accent">
                  {humanizeLabel(selectedTask.project_id)}
                </span>
              </div>
            )}

            <div className="tasks-meta-row">
              <span className="tasks-meta-label">Registrado em</span>
              <span className="tasks-meta-value tasks-list-item__date">
                {formatDate(selectedTask.created_at)}
              </span>
            </div>
          </div>

          <div className="tasks-field-stack">
            <div className="tasks-prompt-head">
              <span className="tasks-label">Instrução / Prompt</span>
              <Button
                size="sm"
                variant={copiedId === `prm-${selectedTask.id}` ? 'secondary' : 'ghost'}
                onClick={() => handleCopy(selectedTask.prompt, `prm-${selectedTask.id}`)}
              >
                {copiedId === `prm-${selectedTask.id}` ? 'Copiado' : 'Copiar'}
              </Button>
            </div>
            <div className="tasks-prompt-block">{selectedTask.prompt}</div>
          </div>

          {selectedTask.session_id && (
            <div className="tasks-field-stack">
              <span className="tasks-label">Sessão de Conversa</span>
              <div className="tasks-session">
                <code className="tasks-session__code">
                  {String(selectedTask.session_id).slice(0, 16)}…
                </code>
                <IconButton
                  size="sm"
                  icon={
                    copiedId === `ses-${selectedTask.session_id}` ? (
                      <Check size={11} className="tasks-copy-ok" aria-hidden="true" />
                    ) : (
                      <Copy size={11} aria-hidden="true" />
                    )
                  }
                  title="Copiar ID da sessão"
                  aria-label="Copiar ID da sessão"
                  onClick={() => handleCopy(selectedTask.session_id, `ses-${selectedTask.session_id}`)}
                />
              </div>
            </div>
          )}

          <div className="tasks-inspector__actions">
            {selectedTask.session_id && (
              <Button
                variant="primary"
                size="sm"
                leftIcon={<ExternalLink size={13} />}
                onClick={() => {
                  window.location.hash = `#/chat?session_id=${encodeURIComponent(selectedTask.session_id)}`;
                }}
              >
                Abrir Conversa no Chat
              </Button>
            )}

            {canManageTasks && (
              <Button
                variant="danger"
                size="sm"
                leftIcon={<Trash2 size={13} />}
                onClick={() => setConfirmDeleteId(selectedTask.id)}
              >
                Excluir Tarefa
              </Button>
            )}
          </div>
        </CardBody>
      </Card>
    );
  };

  const renderHubColumn = (
    title: string,
    icon: React.ReactNode,
    count: number,
    tone: 'pending' | 'done',
    items: any[],
    emptyLabel: string,
    limit?: number
  ) => {
    const visible = typeof limit === 'number' ? items.slice(0, limit) : items;
    return (
      <Card className="tasks-column">
        <CardHeader
          title={
            <span className="tasks-column__title">
              {icon}
              {title}
            </span>
          }
          actions={<span className={`tasks-count tasks-count--${tone}`}>{count}</span>}
        />
        <CardBody className="tasks-column__body">
          {items.length === 0 ? (
            <EmptyState compact title={emptyLabel} />
          ) : (
            visible.map((task, idx) => {
              const taskKey = task.id || task.task_id || `${tone}-${idx}`;
              const isSelected = selectedTask?.id === task.id;
              const intentInfo = getIntentInfo(task.intent);
              return (
                <button
                  key={taskKey}
                  type="button"
                  onClick={() => setSelectedTask(task)}
                  className={`tasks-card-item ${isSelected ? 'is-active' : ''}`.trim()}
                >
                  <span className="tasks-card-item__main">
                    {tone === 'pending' ? (
                      <RefreshCw size={13} className="spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 size={13} className="tasks-copy-ok" aria-hidden="true" />
                    )}
                    <span className="tasks-card-item__prompt">{task.prompt}</span>
                  </span>
                  <IntentLabel info={intentInfo} />
                </button>
              );
            })
          )}
        </CardBody>
      </Card>
    );
  };

  return (
    <div className="calmon-page-shell tasks-view">
      <PageHeader
        title="Tarefas"
        subtitle="Delegue objetivos em paralelo aos especialistas e acompanhe a execução em tempo real."
        icon={<ListTodo size={16} />}
        meta={[
          <span key="total" className="tasks-meta-item">
            {totalCount} total
          </span>,
          <span key="pending" className="tasks-meta-item">
            <RefreshCw size={11} className={pendingCount > 0 ? 'spin' : ''} aria-hidden="true" />
            <strong>{pendingCount}</strong> em andamento
          </span>,
          <span key="done" className="tasks-meta-item">
            <CheckCircle2 size={11} aria-hidden="true" />
            <strong>{completedCount}</strong> concluídas
          </span>,
          <span key="rate" className="tasks-meta-item">
            <Sparkles size={11} aria-hidden="true" />
            Taxa: <strong>{completionRate === null ? '—' : `${completionRate}%`}</strong>
          </span>,
        ]}
        actions={
          <>
            <Segmented
              options={VIEW_OPTIONS}
              value={viewMode}
              onChange={(next) => {
                setViewMode(next);
                if (next === 'hub') setSelectedTask(null);
              }}
              aria-label="Modo de visualização de tarefas"
            />

            {canManageTasks && totalCount > 0 && (
              <Button
                variant="danger"
                size="sm"
                leftIcon={<Trash2 size={13} />}
                onClick={() => setShowPurgeModal(true)}
                title="Expurgar tarefas com mais de 30 dias de retenção"
              >
                Expurgar
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              leftIcon={<RefreshCw size={13} className={loading ? 'spin' : ''} />}
              onClick={() => void loadTasks()}
              disabled={loading}
            >
              {loading ? 'Atualizando...' : 'Atualizar'}
            </Button>
          </>
        }
      />

      {!roleLoaded && <Alert tone="info">A verificar permissões de gestão de tarefas…</Alert>}
      {roleLoaded && !canManageTasks && (
        <Alert tone="info">
          Modo de consulta: a remoção e a limpeza de tarefas exigem <code>tasks:write</code>.
        </Alert>
      )}
      {loadError && (
        <Alert tone="danger" title="Não foi possível carregar as tarefas">
          {loadError}
        </Alert>
      )}

      {/* HUB: central de delegação e acompanhamento */}
      {viewMode === 'hub' && (
        <div className="tasks-hub">
          <div className="tasks-hero">
            <h2 className="tasks-hero__title">
              Delegue o trabalho. <span className="tasks-hero__accent">Volte para uma resposta.</span>
            </h2>
            <p className="tasks-hero__subtitle">
              Seus agentes trabalham em tarefas em paralelo. Cada resposta espera por você aqui.
            </p>
          </div>

          <div className="tasks-delegation-wrap">
            <form onSubmit={handleDelegateTask} className="tasks-delegation">
              <div className="tasks-agent-wrap">
                <Button
                  variant="secondary"
                  size="sm"
                  className="tasks-agent-trigger"
                  aria-expanded={agentDropdownOpen}
                  onClick={() => setAgentDropdownOpen((open) => !open)}
                  leftIcon={<span className="tasks-agent-dot" style={agentDotStyle(selectedAgent.color)} />}
                  rightIcon={<ChevronDown size={12} aria-hidden="true" />}
                >
                  <span className="tasks-agent-trigger__label">{selectedAgent.name}</span>
                </Button>

                {agentDropdownOpen && (
                  <div className="tasks-agent-menu" role="listbox" aria-label="Escolher especialista">
                    {ALL_26_AGENTS.map((ag) => (
                      <Button
                        key={ag.id}
                        variant="ghost"
                        size="sm"
                        role="option"
                        aria-selected={selectedAgentRole === ag.id}
                        className={`tasks-agent-option ${selectedAgentRole === ag.id ? 'is-active' : ''}`.trim()}
                        onClick={() => {
                          setSelectedAgentRole(ag.id);
                          setAgentDropdownOpen(false);
                        }}
                        leftIcon={<span className="tasks-agent-dot tasks-agent-dot--sm" style={agentDotStyle(ag.color)} />}
                      >
                        <span className="tasks-agent-option__label">{ag.name}</span>
                      </Button>
                    ))}
                  </div>
                )}
              </div>

              <input
                type="text"
                value={delegationPrompt}
                onChange={(e) => setDelegationPrompt(e.target.value)}
                placeholder="O que você quer que seja feito?"
                aria-label="Descrição da tarefa a delegar"
                className="tasks-delegation__input"
              />

              <IconButton
                type="submit"
                variant="primary"
                size="sm"
                icon={<ArrowUp size={14} aria-hidden="true" />}
                disabled={!canDelegate || delegating || !delegationPrompt.trim()}
                title={canDelegate ? 'Enviar delegação' : 'O seu perfil não pode executar especialistas'}
                aria-label="Enviar delegação"
              />
            </form>

            {roleLoaded && !canDelegate && (
              <p className="tasks-hub__hint">
                A delegação de tarefas exige a permissão <code>agents:use</code>. Peça acesso ao administrador.
              </p>
            )}
          </div>

          <div className="tasks-hub__body">
            <div className="tasks-hub__columns">
              {renderHubColumn(
                'Em andamento',
                <RefreshCw size={14} className={pendingTasks.length > 0 ? 'spin' : ''} aria-hidden="true" />,
                pendingTasks.length,
                'pending',
                pendingTasks,
                'Nenhuma tarefa em andamento no momento.'
              )}
              {renderHubColumn(
                'Concluídas',
                <CheckCircle2 size={14} aria-hidden="true" />,
                completedTasks.length,
                'done',
                completedTasks,
                'Nenhuma tarefa concluída ainda.',
                10
              )}
            </div>
            {renderTaskInspector()}
          </div>
        </div>
      )}

      {/* LISTA, QUADRO E TABELA */}
      {viewMode !== 'hub' && (
        <div className="ds-stack">
          <div className="tasks-filters">
            <SearchField
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              onClear={() => setSearchFilter('')}
              placeholder="Filtrar tarefas, IDs, intenções ou projetos..."
              aria-label="Buscar tarefas"
              containerClassName="tasks-filters__search"
            />

            <div className="tasks-filters__row">
              <Segmented
                options={STATUS_OPTIONS}
                value={statusFilter}
                onChange={setStatusFilter}
                aria-label="Filtrar tarefas por status"
                size="sm"
              />

              {uniqueIntents.length > 0 && (
                <Select
                  value={intentFilter}
                  onChange={(e) => setIntentFilter(e.target.value)}
                  aria-label="Filtrar por intenção"
                  containerClassName="tasks-intent-select"
                >
                  <option value="ALL">Todas as Intenções</option>
                  {uniqueIntents.map((intentKey) => (
                    <option key={intentKey} value={intentKey}>
                      {INTENT_MAP[intentKey]?.label || humanizeLabel(intentKey) || intentKey}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          </div>

          <div className="tasks-content">
            <div className="tasks-content__main">
              {loading ? (
                <EmptyState
                  icon={<RefreshCw size={22} className="spin" />}
                  title="Carregando tarefas"
                  description="Buscando registros no banco de dados..."
                />
              ) : loadError && tasks.length === 0 ? (
                <Alert tone="danger" title="A lista não está disponível">
                  Tente atualizar após verificar a comunicação com o servidor.
                </Alert>
              ) : filteredTasks.length === 0 ? (
                viewMode === 'kanban' ? (
                  <EmptyState
                    icon={<Kanban size={28} />}
                    title="Quadro vazio"
                    description="Nenhuma tarefa para montar as colunas de andamento e concluídas."
                  />
                ) : viewMode === 'table' ? (
                  <EmptyState
                    icon={<TableProperties size={28} />}
                    title="Tabela vazia"
                    description="Nenhum registro para auditar."
                  />
                ) : (
                  <EmptyState
                    icon={<ListTodo size={28} />}
                    title="Nenhuma tarefa encontrada"
                    description="As tarefas são registadas quando um fluxo é executado no Chat do Calmon Studio."
                  />
                )
              ) : viewMode === 'kanban' ? (
                <div className="tasks-kanban">
                  <Card>
                    <CardHeader
                      title={
                        <span className="tasks-column__title">
                          <RefreshCw
                            size={13}
                            className={filteredPendingTasks.length > 0 ? 'spin' : ''}
                            aria-hidden="true"
                          />
                          Em andamento
                        </span>
                      }
                      actions={<span className="tasks-count tasks-count--pending">{filteredPendingTasks.length}</span>}
                    />
                    <CardBody className="tasks-kanban__body">
                      {filteredPendingTasks.length === 0 ? (
                        <EmptyState compact title="Nenhuma tarefa em andamento." />
                      ) : (
                        filteredPendingTasks.map((task) => {
                          const agent = getAgentForTask(task);
                          const isSelected = selectedTask?.id === task.id;
                          const intentInfo = getIntentInfo(task.intent);
                          return (
                            <button
                              key={task.id}
                              type="button"
                              className={`tasks-kanban-card ${isSelected ? 'is-active' : ''}`.trim()}
                              onClick={() => setSelectedTask(task)}
                            >
                              <div className="tasks-kanban-card__top">
                                <IntentLabel info={intentInfo} />
                                <span className="tasks-kanban-card__id">
                                  #{String(task.id || '').slice(0, 8)}
                                </span>
                              </div>
                              <p className="tasks-kanban-card__prompt">{task.prompt}</p>
                              <div className="tasks-kanban-card__footer">
                                <span className="tasks-kanban-card__agent">
                                  <span className="tasks-agent-dot tasks-agent-dot--sm" style={agentDotStyle(agent.color)} />
                                  <span>{agent.name}</span>
                                </span>
                                <span className="tasks-kanban-card__date">{formatDate(task.created_at)}</span>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </CardBody>
                  </Card>

                  <Card>
                    <CardHeader
                      title={
                        <span className="tasks-column__title">
                          <CheckCircle2 size={13} aria-hidden="true" />
                          Concluídas
                        </span>
                      }
                      actions={<span className="tasks-count tasks-count--done">{filteredCompletedTasks.length}</span>}
                    />
                    <CardBody className="tasks-kanban__body">
                      {filteredCompletedTasks.length === 0 ? (
                        <EmptyState compact title="Nenhuma tarefa concluída ainda." />
                      ) : (
                        filteredCompletedTasks.map((task) => {
                          const agent = getAgentForTask(task);
                          const isSelected = selectedTask?.id === task.id;
                          const intentInfo = getIntentInfo(task.intent);
                          return (
                            <button
                              key={task.id}
                              type="button"
                              className={`tasks-kanban-card ${isSelected ? 'is-active' : ''}`.trim()}
                              onClick={() => setSelectedTask(task)}
                            >
                              <div className="tasks-kanban-card__top">
                                <IntentLabel info={intentInfo} />
                                <span className="tasks-kanban-card__id">
                                  #{String(task.id || '').slice(0, 8)}
                                </span>
                              </div>
                              <p className="tasks-kanban-card__prompt">{task.prompt}</p>
                              <div className="tasks-kanban-card__footer">
                                <span className="tasks-kanban-card__agent">
                                  <span className="tasks-agent-dot tasks-agent-dot--sm" style={agentDotStyle(agent.color)} />
                                  <span>{agent.name}</span>
                                </span>
                                <span className="tasks-kanban-card__date">{formatDate(task.created_at)}</span>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </CardBody>
                  </Card>
                </div>
              ) : viewMode === 'table' ? (
                <TableWrap label="Tabela de auditoria de tarefas">
                  <Table>
                    <TableHead>
                      <TableRow>
                        <TableHeaderCell>Status</TableHeaderCell>
                        <TableHeaderCell>Descrição da Tarefa</TableHeaderCell>
                        <TableHeaderCell>Intenção</TableHeaderCell>
                        <TableHeaderCell>Projeto</TableHeaderCell>
                        <TableHeaderCell>Sessão</TableHeaderCell>
                        <TableHeaderCell>Data</TableHeaderCell>
                        <TableHeaderCell aria-label="Ações" />
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {paginatedTasks.map((task) => {
                        const isSelected = selectedTask?.id === task.id;
                        const intentInfo = getIntentInfo(task.intent);
                        return (
                          <TableRow
                            key={task.id}
                            interactive
                            selected={isSelected}
                            onClick={() => setSelectedTask(task)}
                          >
                            <TableCell>
                              <TaskStatusIcon completed={task.is_completed} />
                            </TableCell>
                            <TableCell truncate>{task.prompt}</TableCell>
                            <TableCell>
                              <IntentLabel info={intentInfo} />
                            </TableCell>
                            <TableCell>{task.project_id ? humanizeLabel(task.project_id) : '—'}</TableCell>
                            <TableCell numeric>
                              {task.session_id ? `${String(task.session_id).slice(0, 10)}…` : '—'}
                            </TableCell>
                            <TableCell numeric>{formatDate(task.created_at)}</TableCell>
                            <TableCell align="right" onClick={(e) => e.stopPropagation()}>
                              {canManageTasks && (
                                <IconButton
                                  size="sm"
                                  variant="ghost"
                                  icon={<Trash2 size={13} aria-hidden="true" />}
                                  title="Excluir tarefa"
                                  aria-label={`Excluir tarefa ${String(task.id || '').slice(0, 8)}`}
                                  onClick={() => setConfirmDeleteId(task.id)}
                                />
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableWrap>
              ) : (
                <div className="tasks-list">
                  {paginatedTasks.map((task) => {
                    const intentInfo = getIntentInfo(task.intent);
                    const agent = getAgentForTask(task);
                    const isSelected = selectedTask?.id === task.id;

                    return (
                      <div
                        key={task.id}
                        role="button"
                        tabIndex={0}
                        className={`tasks-list-item ${isSelected ? 'is-selected' : ''}`.trim()}
                        onClick={() => setSelectedTask(task)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedTask(task);
                          }
                        }}
                      >
                        <div className="tasks-list-item__main">
                          <TaskStatusIcon completed={task.is_completed} />
                          <div className="tasks-list-item__content">
                            <div className="tasks-list-item__meta">
                              <IntentLabel info={intentInfo} />
                              <span aria-hidden="true" className="tasks-list-item__meta-dot">·</span>
                              <span
                                className={`tasks-list-item__severity ${
                                  task.is_completed ? 'tasks-status--done' : 'tasks-status--pending'
                                }`}
                              >
                                {task.is_completed ? 'Concluída' : 'Em andamento'}
                              </span>
                              {task.project_id && (
                                <>
                                  <span aria-hidden="true" className="tasks-list-item__meta-dot">·</span>
                                  <span className="tasks-intent--accent">{humanizeLabel(task.project_id)}</span>
                                </>
                              )}
                              <span aria-hidden="true" className="tasks-list-item__meta-dot">·</span>
                              <span className="tasks-list-item__id">
                                #{String(task.id || '').slice(0, 10)}
                              </span>
                            </div>
                            <p className="tasks-list-item__prompt">{task.prompt}</p>
                          </div>
                        </div>

                        <div className="tasks-list-item__side">
                          <span className="tasks-list-item__agent">
                            <span className="tasks-agent-dot tasks-agent-dot--sm" style={agentDotStyle(agent.color)} />
                            <span>{agent.name}</span>
                          </span>
                          <span className="tasks-list-item__date">{formatDate(task.created_at)}</span>
                          {canManageTasks && (
                            <IconButton
                              size="sm"
                              variant="ghost"
                              icon={<Trash2 size={13} aria-hidden="true" />}
                              title="Excluir tarefa"
                              aria-label={`Excluir tarefa ${String(task.id || '').slice(0, 8)}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteId(task.id);
                              }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {filteredTasks.length > PAGE_SIZE && (
                <div className="tasks-pagination">
                  <span className="tasks-pagination__label">
                    Mostrando {(currentPage - 1) * PAGE_SIZE + 1}–
                    {Math.min(currentPage * PAGE_SIZE, filteredTasks.length)} de {filteredTasks.length} tarefas
                  </span>
                  <div className="tasks-pagination__controls">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    >
                      Anterior
                    </Button>
                    <span className="tasks-pagination__page">
                      {currentPage} / {totalPages}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={currentPage >= totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Próxima
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {renderTaskInspector()}
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={canManageTasks && !!confirmDeleteId}
        title="Excluir registro de tarefa?"
        description="Esta ação remove o registro da sua conta e não pode ser desfeita. Confirme a exclusão do registro selecionado — os dados de outras contas não são afetados."
        confirmLabel="Excluir tarefa"
        isLoading={!!deletingId}
        onCancel={() => setConfirmDeleteId(null)}
        onConfirm={async () => {
          if (!confirmDeleteId) return;
          const targetId = confirmDeleteId;
          setConfirmDeleteId(null);
          await handleDeleteTask(targetId);
        }}
      />

      <ConfirmDialog
        isOpen={canManageTasks && showPurgeModal}
        title="Expurgar tarefas antigas?"
        description={
          <>
            Esta ação removerá apenas as tarefas da sua conta com mais de <strong>30 dias</strong>.
            Tarefas recentes e dados de outras contas não serão afetados.
          </>
        }
        confirmLabel="Confirmar Expurgo"
        isLoading={purging}
        onCancel={() => setShowPurgeModal(false)}
        onConfirm={handlePurgeOldTasks}
      />
    </div>
  );
};
