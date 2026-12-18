import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Calendar, Check, ChevronDown, ListTodo, Plus, Trash2 } from 'lucide-react';
import { fetchAgents, type AgentSummary } from '../lib/agents';
import {
  deleteTask, delegateTask, fetchTasks, filterTasks, formatTaskDate, humanizeIntent,
  taskInitials, taskTags, uniqueIntents, type TaskRecord, type TaskStatusFilter,
} from '../lib/tasks';
import {
  Alert, Button, EmptyState, Field, Modal, SearchField, SelectInput, Spinner, Textarea,
} from './ui';

const STATUS_TABS: ReadonlyArray<{ id: TaskStatusFilter; label: string }> = [
  { id: 'all', label: 'Todas' },
  { id: 'pending', label: 'Em andamento' },
  { id: 'completed', label: 'Concluídas' },
];

const STATUS_TONE = {
  pending: 'bg-[#FAF0D7] text-[#8C6822] border-[#EFE0B9]',
  done: 'bg-[#EFECE5] text-[#7A756C] border-[#E2DDD3]',
} as const;

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

/**
 * Tarefas reais do backend (`/tasks`): lista com busca e filtros, exclusão com
 * confirmação e delegação de novos objetivos a um especialista.
 */
export function TasksPage() {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<TaskStatusFilter>('all');
  const [intentFilter, setIntentFilter] = useState('ALL');
  const [deleteTarget, setDeleteTarget] = useState<TaskRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [delegateOpen, setDelegateOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setTasks(await fetchTasks());
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar as tarefas.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredTasks = useMemo(
    () => filterTasks(tasks, { search, status: statusFilter, intent: intentFilter }),
    [tasks, search, statusFilter, intentFilter]
  );
  const intents = useMemo(() => uniqueIntents(tasks), [tasks]);
  const completedCount = useMemo(() => tasks.filter((task) => task.is_completed).length, [tasks]);
  const pendingCount = tasks.length - completedCount;

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const result = await deleteTask(deleteTarget.id);
      if (!result.deleted) throw new Error('O servidor não confirmou a exclusão da tarefa.');
      setTasks((prev) => prev.filter((task) => task.id !== deleteTarget.id));
      setDeleteTarget(null);
      setError(null);
    } catch (reason) {
      setDeleteTarget(null);
      setError(errorMessage(reason, 'Falha ao excluir a tarefa.'));
    } finally {
      setDeleting(false);
    }
  };

  const emptyTitle = error
    ? 'Não foi possível carregar as tarefas'
    : tasks.length === 0
      ? 'Nenhuma tarefa registrada'
      : 'Nenhuma tarefa encontrada';
  const emptyDescription = error
    ? 'Verifique a conexão com o backend e tente novamente.'
    : tasks.length === 0
      ? 'As tarefas aparecem aqui quando um fluxo roda no Chat ou um especialista recebe uma delegação.'
      : 'Ajuste a busca, o status ou a intenção para ver outros registros.';

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll">
      {/* Header */}
      <div className="px-7 pt-5 pb-4 border-b border-[#EAE6DF]">
        <div className="max-w-[1260px] mx-auto">
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
            Tarefas
          </h1>
          <div className="text-[12px] text-[#7A756C] mt-1 flex items-center gap-1.5 flex-wrap">
            <span>Trabalho</span>
            <span>/</span>
            <span className="font-medium text-[#1E1D1B]">Tarefas</span>
            <span className="mx-1 text-[#CFC9BD]">|</span>
            <span>
              {loading ? 'Carregando…' : `${pendingCount} ativas • ${completedCount} concluídas`}
            </span>
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="px-7 py-5 max-w-[1260px] mx-auto flex flex-col gap-4">
        {/* Toolbar */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <SearchField
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar tarefas..."
            aria-label="Buscar tarefas"
          />

          <div className="flex items-center gap-2 flex-wrap">
            {/* Segmented Filter */}
            <div className="flex items-center bg-[#F1EEE8] border border-[#E5E0D6] rounded-xl p-0.5">
              {STATUS_TABS.map((tab) => {
                const active = statusFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-3 py-1 rounded-lg text-[12px] transition-all cursor-pointer ${
                      active
                        ? 'bg-white text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                        : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Intent Filter */}
            <div className="relative">
              <select
                aria-label="Filtrar tarefas por intenção"
                value={intentFilter}
                onChange={(event) => setIntentFilter(event.target.value)}
                className="h-9 pl-3.5 pr-8 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] appearance-none hover:border-[#CFC9BD] transition-colors cursor-pointer"
              >
                <option value="ALL">Intenção</option>
                {intents.map((intent) => (
                  <option key={intent} value={intent}>
                    {humanizeIntent(intent)}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[#7A756C] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            {/* + Nova Tarefa */}
            <button
              type="button"
              onClick={() => setDelegateOpen(true)}
              className="h-9 px-3.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
              <span>Nova Tarefa</span>
            </button>
          </div>
        </div>

        {error ? (
          <Alert tone="danger" title="Não foi possível concluir a operação">
            {error}
          </Alert>
        ) : null}

        {/* Tasks List Card */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] overflow-hidden shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
          {loading ? (
            <div role="status" className="px-5 py-10 flex items-center justify-center gap-2 text-[12px] text-[#7A756C]">
              <Spinner label="Carregando tarefas" />
              Carregando tarefas…
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<ListTodo size={26} aria-hidden="true" />}
                title={emptyTitle}
                description={emptyDescription}
                action={
                  error ? (
                    <Button size="sm" onClick={() => void load()}>
                      Tentar novamente
                    </Button>
                  ) : undefined
                }
                className="border-0 bg-transparent"
              />
            </div>
          ) : (
            <div className="divide-y divide-[#EFECE5]">
              {filteredTasks.map((task) => {
                const done = task.is_completed;
                return (
                  <div
                    key={task.id}
                    className="px-5 py-4 flex items-center justify-between gap-4 hover:bg-[#FAF8F4]/70 transition-colors"
                  >
                    {/* Left: Status + Prompt + Tags */}
                    <div className="flex items-start gap-3.5 min-w-0">
                      <span
                        role="img"
                        aria-label={done ? 'Tarefa concluída' : 'Tarefa em andamento'}
                        className={`mt-1 w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 ${
                          done
                            ? 'bg-[#C4BEB2] border-[#C4BEB2] text-white'
                            : 'bg-white border-[#D4CEC3]'
                        }`}
                      >
                        {done && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </span>

                      <div className="min-w-0">
                        <div
                          className={`text-[13.5px] font-medium leading-snug line-clamp-2 ${
                            done ? 'text-[#8C877E]' : 'text-[#1E1D1B]'
                          }`}
                        >
                          {task.prompt || 'Tarefa sem descrição'}
                        </div>
                        <div className="mt-1.5 flex items-center flex-wrap gap-1.5">
                          {taskTags(task).map((tag, index) => (
                            <span
                              key={`${tag}-${index}`}
                              className="px-2 py-0.5 rounded-md bg-[#F3F0EA] border border-[#E8E4DC] text-[11px] text-[#57534E]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Right: Date + Initials + Status + Delete */}
                    <div className="flex items-center gap-5 sm:gap-7 shrink-0">
                      <div
                        className={`hidden sm:flex items-center gap-1.5 w-32 text-[12px] ${
                          done ? 'text-[#8C877E]' : 'text-[#4A4640]'
                        }`}
                      >
                        <Calendar className="w-3.5 h-3.5 text-[#8C877E] stroke-[1.6] shrink-0" />
                        <span className="truncate">{formatTaskDate(task.created_at)}</span>
                      </div>

                      <div className="w-7 h-7 rounded-full bg-[#EFECE5] text-[#57534E] text-[10.5px] font-medium flex items-center justify-center shrink-0">
                        {taskInitials(task)}
                      </div>

                      <span
                        className={`w-28 text-center px-2.5 py-1 rounded-full border text-[11.5px] font-medium ${
                          done ? STATUS_TONE.done : STATUS_TONE.pending
                        }`}
                      >
                        {done ? 'Concluída' : 'Em andamento'}
                      </span>

                      <button
                        type="button"
                        onClick={() => setDeleteTarget(task)}
                        aria-label={`Excluir tarefa ${task.id.slice(0, 8)}`}
                        title="Excluir tarefa"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-[#8C877E] hover:bg-[#F3F0EA] hover:text-[#B4473A] transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Footer */}
          <div className="px-5 py-3 bg-[#FAF8F4] border-t border-[#EFECE5] text-[12px] text-[#7A756C]">
            Exibindo {filteredTasks.length} de {tasks.length} tarefas
            {tasks.length > 0 ? ` • ${completedCount} concluídas` : ''}
          </div>
        </section>
      </div>

      {deleteTarget ? (
        <Modal
          title="Excluir tarefa?"
          description={
            deleteTarget.prompt.length > 140
              ? `${deleteTarget.prompt.slice(0, 140)}…`
              : deleteTarget.prompt
          }
          onClose={() => {
            if (!deleting) setDeleteTarget(null);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancelar
              </Button>
              <Button size="sm" variant="primary" onClick={() => void handleDelete()} disabled={deleting}>
                {deleting ? 'Excluindo…' : 'Excluir'}
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
            O registro será removido da sua conta e esta ação não pode ser desfeita.
          </p>
        </Modal>
      ) : null}

      {delegateOpen ? (
        <DelegateTaskDialog onClose={() => setDelegateOpen(false)} onCreated={() => void load()} />
      ) : null}
    </main>
  );
}

function DelegateTaskDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentRole, setAgentRole] = useState('');
  const [prompt, setPrompt] = useState('');
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchAgents()
      .then((list) => {
        if (!active) return;
        setAgents(list);
        setAgentRole(list[0]?.role ?? '');
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason, 'Falha ao carregar os especialistas.'));
      })
      .finally(() => {
        if (active) setLoadingAgents(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!agentRole || !trimmed || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await delegateTask(agentRole, trimmed);
      if (result.degraded || result.status === 'degraded') {
        throw new Error(result.detail || result.hint || 'O especialista não está disponível.');
      }
      onCreated();
      onClose();
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao delegar a tarefa.'));
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      title="Nova tarefa"
      description="Delegue um objetivo a um especialista; a execução aparece na lista ao terminar."
      onClose={() => {
        if (!sending) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={sending}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form="delegate-task-form"
            disabled={sending || loadingAgents || !agentRole || !prompt.trim()}
          >
            {sending ? 'Delegando…' : 'Delegar tarefa'}
          </Button>
        </div>
      }
    >
      <form id="delegate-task-form" onSubmit={submit} className="flex flex-col gap-3">
        {error ? (
          <Alert tone="danger" title="Não foi possível delegar">
            {error}
          </Alert>
        ) : null}
        <Field label="Especialista" htmlFor="delegate-agent">
          <SelectInput
            id="delegate-agent"
            value={agentRole}
            onChange={(event) => setAgentRole(event.target.value)}
            disabled={loadingAgents || sending}
          >
            {agents.length === 0 ? (
              <option value="">
                {loadingAgents ? 'Carregando especialistas…' : 'Nenhum especialista disponível'}
              </option>
            ) : null}
            {agents.map((agent) => (
              <option key={agent.role} value={agent.role}>
                {agent.proper_name || agent.name || agent.role}
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field label="O que deve ser feito?" htmlFor="delegate-prompt">
          <Textarea
            id="delegate-prompt"
            rows={4}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Descreva o objetivo da tarefa…"
            disabled={sending}
            className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2"
          />
        </Field>
      </form>
    </Modal>
  );
}
