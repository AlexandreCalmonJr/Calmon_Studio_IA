import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CalendarClock,
  Check,
  Clock,
  History,
  ListChecks,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Timer,
  TrendingUp,
  Trash2,
} from 'lucide-react';
import { Alert, Button, Field, Modal, SelectInput, Switch, TextInput } from './ui';
import { fetchAgentRuns, type AgentRunRecord } from '../lib/executions';
import { fetchWorkflowsHub } from '../lib/workflows';
import {
  deleteScheduledJob,
  describeCron,
  describeFrequency,
  fetchSchedulerJobs,
  fetchSchedulerStatus,
  formatScheduleDate,
  isJobEnabled,
  jobPayload,
  runScheduledJob,
  saveScheduledJob,
  TARGET_TYPE_LABEL,
  tickScheduler,
  toggleSchedulerDaemon,
  type ScheduledJob,
  type ScheduledTargetType,
  type SchedulerDaemonStatus,
} from '../lib/scheduler';

type TabId = 'todos' | 'cron' | 'eventos' | 'inativos';

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'cron', label: 'Cron / Periódicos' },
  { id: 'eventos', label: 'Baseados em Eventos' },
  { id: 'inativos', label: 'Inativos' },
];

const TARGET_HINT: Record<ScheduledTargetType, string> = {
  agent_prompt: 'Prompt/objetivo entregue ao agente na execução.',
  workflow: 'ID ou título do fluxo salvo em Fluxos.',
  mcp_tool: 'Ferramenta MCP: servidor:ferramenta ou nome da ferramenta.',
};

const actionButton =
  'flex h-6 w-6 items-center justify-center rounded-md border border-[#E5E0D6] bg-white text-[#6E6A63] hover:border-[#CFC9BD] hover:text-[#1E1D1B] disabled:cursor-not-allowed disabled:opacity-50';

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

const localTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  } catch {
    return 'local';
  }
};

/** Agendador e Automações Locais ligado ao daemon 24/7 do backend. */
export function SchedulerPage() {
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [daemon, setDaemon] = useState<SchedulerDaemonStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('todos');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScheduledJob | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ScheduledJob | null>(null);
  const [historyJob, setHistoryJob] = useState<ScheduledJob | null>(null);
  const [workflowTitles, setWorkflowTitles] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const data = await fetchSchedulerJobs();
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      if (data.daemon) setDaemon(data.daemon);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar as rotinas agendadas.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Nome legível dos fluxos referenciados por rotinas (`target_ref`).
  useEffect(() => {
    let active = true;
    fetchWorkflowsHub()
      .then((hub) => {
        if (!active) return;
        setWorkflowTitles(
          Object.fromEntries((hub.workflows ?? []).map((flow) => [flow.id, flow.title]))
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return jobs.filter((job) => {
      if (tab === 'eventos') return false; // o backend registra apenas rotinas cron
      if (tab === 'inativos' && isJobEnabled(job)) return false;
      return (
        !term ||
        `${job.name} ${job.cron_expr} ${job.target_ref} ${job.target_type}`
          .toLowerCase()
          .includes(term)
      );
    });
  }, [jobs, tab, query]);

  const activeCount = jobs.filter(isJobEnabled).length;
  const inactiveCount = jobs.length - activeCount;
  const next24h = jobs.filter((job) => {
    if (!isJobEnabled(job) || !job.next_run_at) return false;
    const at = Date.parse(job.next_run_at);
    return Number.isFinite(at) && at > Date.now() && at <= Date.now() + 24 * 60 * 60_000;
  });
  const nextJob = jobs
    .filter((job) => isJobEnabled(job) && job.next_run_at)
    .sort((a, b) => Date.parse(a.next_run_at ?? '') - Date.parse(b.next_run_at ?? ''))[0];
  const next24hJob = next24h
    .slice()
    .sort((a, b) => Date.parse(a.next_run_at ?? '') - Date.parse(b.next_run_at ?? ''))[0];
  const finished = jobs.filter(
    (job) => job.last_status === 'completed' || job.last_status === 'failed'
  );
  const successes = finished.filter((job) => job.last_status === 'completed').length;
  const failures = finished.length - successes;
  const successRate =
    finished.length > 0 ? `${((successes / finished.length) * 100).toFixed(1)}%` : '—';

  const handleToggleDaemon = async (next: boolean) => {
    setBusy('toggle');
    try {
      const result = await toggleSchedulerDaemon(next);
      setDaemon(result.daemon);
      setNotice(next ? 'Daemon do agendador ativado.' : 'Daemon do agendador pausado.');
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao alternar o daemon do agendador.'));
    } finally {
      setBusy(null);
    }
  };

  const handleTick = async () => {
    setBusy('tick');
    try {
      const result = await tickScheduler();
      setDaemon(result.status);
      await load();
      setNotice(
        result.executed.length > 0
          ? `${result.executed.length} rotina(s) executada(s) neste ciclo.`
          : 'Nenhuma rotina vencida neste ciclo.'
      );
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao executar o ciclo do agendador.'));
    } finally {
      setBusy(null);
    }
  };

  const handleStatus = async () => {
    setBusy('status');
    try {
      const result = await fetchSchedulerStatus();
      setDaemon(result.daemon);
      setNotice(
        result.daemon.running
          ? `Daemon ativo • ciclo ${Math.round(result.daemon.interval_ms / 1000)}s • ${result.daemon.tick_count} ciclos executados.`
          : 'Daemon pausado: as rotinas não disparam automaticamente.'
      );
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao consultar o estado do agendador.'));
    } finally {
      setBusy(null);
    }
  };

  const handleRun = async (job: ScheduledJob) => {
    setBusy(`run:${job.id}`);
    try {
      const receipt = await runScheduledJob(job.id);
      setJobs((prev) => prev.map((item) => (item.id === job.id ? receipt.job : item)));
      setNotice(`"${job.name}": ${receipt.outputSummary}`);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, `Falha ao executar "${job.name}".`));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleJob = async (job: ScheduledJob, next: boolean) => {
    setBusy(`toggle:${job.id}`);
    try {
      const { job: saved } = await saveScheduledJob({
        id: job.id,
        name: job.name,
        cron_expr: job.cron_expr,
        target_type: job.target_type,
        target_ref: job.target_ref,
        payload: jobPayload(job),
        enabled: next,
      });
      setJobs((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, `Falha ao ${next ? 'ativar' : 'pausar'} "${job.name}".`));
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    const job = deleteTarget;
    if (!job) return;
    setBusy(`delete:${job.id}`);
    try {
      await deleteScheduledJob(job.id);
      setJobs((prev) => prev.filter((item) => item.id !== job.id));
      setDeleteTarget(null);
      setNotice(`Rotina "${job.name}" removida.`);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason, `Falha ao remover "${job.name}".`));
    } finally {
      setBusy(null);
    }
  };

  const handleSaved = (saved: ScheduledJob) => {
    setJobs((prev) =>
      prev.some((job) => job.id === saved.id)
        ? prev.map((job) => (job.id === saved.id ? saved : job))
        : [saved, ...prev]
    );
    setCreating(false);
    setEditing(null);
    setNotice(`Rotina "${saved.name}" salva.`);
    setError(null);
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F5F0]">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-6 pb-2 pt-4">
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
                Gerencie cronogramas, agendamentos cron e automações baseadas em eventos executadas
                localmente.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
              >
                <Plus className="h-3.5 w-3.5" /> Novo Agendamento
              </button>
              <button
                type="button"
                onClick={() => void handleTick()}
                disabled={busy !== null}
                title="Executa agora as rotinas vencidas (ciclo do daemon)"
                className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'tick' ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}{' '}
                Rodar Ciclo
              </button>
              <button
                type="button"
                onClick={() => void handleStatus()}
                disabled={busy !== null}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'status' ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Settings className="h-3.5 w-3.5" />
                )}{' '}
                Configurações do Agendador
              </button>
            </div>
          </div>
        </div>

        <div className="grid shrink-0 grid-cols-1 gap-3 px-6 pb-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            {
              label: 'Tarefas Agendadas',
              value: `${activeCount} ${activeCount === 1 ? 'ativa' : 'ativas'}`,
              detail: `${jobs.length} no total • ${inactiveCount} inativas`,
              icon: CalendarClock,
            },
            {
              label: 'Execuções nas Próximas 24h',
              value: `${next24h.length} agendadas`,
              detail: next24hJob
                ? `Próxima: ${next24hJob.name} (${formatScheduleDate(next24hJob.next_run_at)})`
                : 'Nenhuma nas próximas 24h',
              icon: Clock,
            },
            {
              label: 'Taxa de Sucesso (Última Execução)',
              value: successRate,
              detail: `${successes} sucesso • ${failures} falha`,
              icon: TrendingUp,
            },
            {
              label: 'Motor de Agendamento Local',
              value: daemon ? (daemon.running ? 'Ativo • Em execução' : 'Pausado') : 'Indisponível',
              detail: daemon
                ? `Ciclo ${Math.round(daemon.interval_ms / 1000)}s • ${daemon.tick_count} ciclos • ${daemon.due_executed_count} execuções`
                : 'Sem conexão com o daemon',
              icon: Timer,
            },
          ].map(({ label, value, detail, icon: Icon }) => (
            <div key={label} className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
              <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
                <Icon className="h-3 w-3" aria-hidden="true" /> {label}
              </p>
              <p className="m-0 mt-1 text-[16px] font-semibold leading-tight text-[#1E1D1B]">{value}</p>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{detail}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 px-6 pb-2">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]" aria-hidden="true" />
            <input
              type="text"
              aria-label="Buscar agendamentos"
              placeholder="Buscar agendamentos por nome, trigger ou cron..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-3 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtrar agendamentos">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] transition-colors ${
                  tab === item.id
                    ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                    : 'text-[#6E6A63] hover:bg-[#EFECE5]/60'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Switch
              checked={daemon?.running ?? false}
              onChange={(next) => void handleToggleDaemon(next)}
              disabled={busy === 'toggle'}
              label="Auto-execução ativa"
            />
            <span className="text-[11px] text-[#6E6A63]">Auto-execução ativa</span>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-6 pb-3 thin-scroll">
          {error ? (
            <Alert tone="danger" className="mb-2">
              {error}
            </Alert>
          ) : null}
          {notice ? (
            <Alert tone="info" className="mb-2">
              {notice}
            </Alert>
          ) : null}

          <div className="overflow-x-auto thin-scroll rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7]">
            <table className="w-full min-w-[980px] table-fixed border-collapse text-left">
              <colgroup>
                <col style={{ width: '22%' }} />
                <col style={{ width: '13%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '14%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '12%' }} />
              </colgroup>
              <thead className="bg-[#F6F3EC] text-[10.5px] font-medium text-[#6E6A63]">
                <tr className="border-b border-[#EAE6DF]">
                  {['Nome da Automação', 'Gatilho / Cron', 'Próxima Execução', 'Última Execução', 'Frequência / Evento', 'Ações Rápidas', 'Status'].map((label) => (
                    <th key={label} scope="col" className="px-3 py-2">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="text-[11.5px]">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-[#8C877E]">
                      Carregando agendamentos…
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-[#8C877E]">
                      {tab === 'eventos'
                        ? 'O backend registra apenas rotinas cron; nenhum agendamento baseado em eventos.'
                        : jobs.length === 0
                          ? 'Nenhuma rotina agendada ainda. Crie a primeira em "Novo Agendamento".'
                          : 'Nenhum agendamento encontrado com os filtros atuais.'}
                    </td>
                  </tr>
                ) : (
                  rows.map((item) => {
                    const enabled = isJobEnabled(item);
                    const rowBusy = busy?.endsWith(item.id) ?? false;
                    const targetLabel =
                      item.target_type === 'workflow'
                        ? `Fluxo: ${workflowTitles[item.target_ref] ?? item.target_ref}`
                        : `${TARGET_TYPE_LABEL[item.target_type] ?? item.target_type}: ${item.target_ref}`;
                    const showTarget =
                      targetLabel.toLowerCase() !== item.name.trim().toLowerCase();
                    return (
                      <tr key={item.id} className="border-b border-[#F0ECE3] last:border-b-0 hover:bg-[#FAF8F4]">
                        <td className="px-3 py-2">
                          <p className="m-0 truncate font-medium text-[#1E1D1B]" title={item.name}>
                            {item.name}
                          </p>
                          {showTarget ? (
                            <p
                              className="m-0 truncate text-[10px] text-[#8C877E]"
                              title={targetLabel}
                            >
                              {targetLabel}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <p className="m-0 truncate font-mono text-[11px] text-[#1E1D1B]">{item.cron_expr}</p>
                          <p className="m-0 truncate text-[10px] text-[#8C877E]">{describeCron(item.cron_expr)}</p>
                        </td>
                        <td className="px-3 py-2">
                          <p className="m-0 text-[#4A4640]">
                            {enabled ? formatScheduleDate(item.next_run_at, 'Ao disparar') : 'Pausado'}
                          </p>
                        </td>
                        <td className="px-3 py-2">
                          <p className="m-0 text-[#4A4640]">
                            {formatScheduleDate(item.last_run_at, 'Nunca executada')}
                          </p>
                          {item.last_status ? (
                            <p
                              className={`m-0 flex items-center gap-0.5 text-[10px] ${
                                item.last_status === 'failed' ? 'text-[#B4473A]' : 'text-[#3A7D52]'
                              }`}
                            >
                              {item.last_status === 'failed' ? null : (
                                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                              )}{' '}
                              {item.last_status === 'failed' ? 'Falha' : 'Sucesso'}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-[#6E6A63]">{describeFrequency(item.cron_expr)}</td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              title="Executar agora"
                              aria-label={`Executar ${item.name} agora`}
                              className={actionButton}
                              disabled={rowBusy}
                              onClick={() => void handleRun(item)}
                            >
                              {busy === `run:${item.id}` ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              title="Editar agendamento"
                              aria-label={`Editar ${item.name}`}
                              className={actionButton}
                              disabled={rowBusy}
                              onClick={() => setEditing(item)}
                            >
                              <ListChecks className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="Histórico de execuções"
                              aria-label={`Histórico de ${item.name}`}
                              className={actionButton}
                              onClick={() => setHistoryJob(item)}
                            >
                              <History className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="Excluir agendamento"
                              aria-label={`Excluir ${item.name}`}
                              className={`${actionButton} hover:text-[#B4473A]`}
                              disabled={rowBusy}
                              onClick={() => setDeleteTarget(item)}
                            >
                              {busy === `delete:${item.id}` ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <Trash2 className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <Switch
                              checked={enabled}
                              onChange={(next) => void handleToggleJob(item, next)}
                              disabled={busy === `toggle:${item.id}`}
                              label={`Ativar ${item.name}`}
                            />
                            <span className="text-[10.5px] text-[#6E6A63]">
                              {enabled ? 'Ativo' : 'Inativo'}
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#8C877E]">
            <span>
              Exibindo {rows.length} de {jobs.length} automações • Fuso horário local:{' '}
              {localTimezone()}
            </span>
            <span>
              {nextJob
                ? `Próxima tarefa geral: ${nextJob.name} (${formatScheduleDate(nextJob.next_run_at)})`
                : 'Nenhuma rotina ativa no momento'}
            </span>
          </div>
        </div>
      </div>

      {creating || editing ? (
        <JobDialog
          job={editing}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSaved={handleSaved}
        />
      ) : null}

      {deleteTarget ? (
        <Modal
          title="Excluir rotina?"
          description={deleteTarget.name}
          onClose={() => {
            if (busy !== `delete:${deleteTarget.id}`) setDeleteTarget(null);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                onClick={() => setDeleteTarget(null)}
                disabled={busy === `delete:${deleteTarget.id}`}
              >
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleDelete()}
                disabled={busy === `delete:${deleteTarget.id}`}
              >
                {busy === `delete:${deleteTarget.id}` ? 'Excluindo…' : 'Excluir'}
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
            A rotina sai do Agendador. Se ela estiver ligada a um fluxo, o agendamento do fluxo
            também é desligado. O histórico de execuções permanece no servidor.
          </p>
        </Modal>
      ) : null}

      {historyJob ? (
        <JobHistoryDialog job={historyJob} onClose={() => setHistoryJob(null)} />
      ) : null}
    </main>
  );
}

function JobDialog({
  job,
  onClose,
  onSaved,
}: {
  job: ScheduledJob | null;
  onClose: () => void;
  onSaved: (job: ScheduledJob) => void;
}) {
  const [name, setName] = useState(job?.name ?? '');
  const [cronExpr, setCronExpr] = useState(job?.cron_expr ?? '0 9 * * *');
  const [targetType, setTargetType] = useState<ScheduledTargetType>(job?.target_type ?? 'agent_prompt');
  const [targetRef, setTargetRef] = useState(job?.target_ref ?? '');
  const [payloadText, setPayloadText] = useState(() => {
    const payload = jobPayload(job);
    return Object.keys(payload).length > 0 ? JSON.stringify(payload, null, 2) : '';
  });
  const [enabled, setEnabled] = useState(job ? isJobEnabled(job) : true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !cronExpr.trim() || !targetRef.trim()) {
      setError('Preencha o nome, a expressão cron e o destino da rotina.');
      return;
    }
    let payload: Record<string, unknown> = {};
    if (payloadText.trim()) {
      try {
        const parsed: unknown = JSON.parse(payloadText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('O payload deve ser um objeto JSON.');
        }
        payload = parsed as Record<string, unknown>;
      } catch {
        setError('Payload inválido: informe um objeto JSON (ex.: { "query": "..." }).');
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const { job: saved } = await saveScheduledJob({
        id: job?.id,
        name: name.trim(),
        cron_expr: cronExpr.trim(),
        target_type: targetType,
        target_ref: targetRef.trim(),
        payload,
        enabled,
      });
      onSaved(saved);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível salvar o agendamento.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={job ? 'Editar agendamento' : 'Novo agendamento'}
      description="Rotinas cron executadas pelo daemon 24/7 do backend."
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form="scheduler-job-form"
            disabled={saving}
          >
            {saving ? 'Salvando…' : 'Salvar agendamento'}
          </Button>
        </div>
      }
    >
      <form id="scheduler-job-form" onSubmit={submit} className="flex flex-col gap-3">
        {error ? (
          <Alert tone="danger" title="Não foi possível salvar">
            {error}
          </Alert>
        ) : null}
        <Field label="Nome da automação" htmlFor="scheduler-job-name">
          <TextInput
            id="scheduler-job-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Ex.: Backup diário do cérebro"
            disabled={saving}
          />
        </Field>
        <Field
          label="Expressão cron (5 campos)"
          htmlFor="scheduler-job-cron"
          hint="min hora dia mês dia-semana • ex.: 0 9 * * 1-5"
        >
          <TextInput
            id="scheduler-job-cron"
            value={cronExpr}
            onChange={(event) => setCronExpr(event.target.value)}
            placeholder="0 9 * * *"
            disabled={saving}
            className="font-mono"
          />
        </Field>
        <Field label="Destino" htmlFor="scheduler-job-target-type">
          <SelectInput
            id="scheduler-job-target-type"
            value={targetType}
            onChange={(event) => setTargetType(event.target.value as ScheduledTargetType)}
            disabled={saving}
          >
            {(Object.keys(TARGET_TYPE_LABEL) as ScheduledTargetType[]).map((type) => (
              <option key={type} value={type}>
                {TARGET_TYPE_LABEL[type]}
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field
          label="Referência do destino"
          htmlFor="scheduler-job-target-ref"
          hint={TARGET_HINT[targetType]}
        >
          <TextInput
            id="scheduler-job-target-ref"
            value={targetRef}
            onChange={(event) => setTargetRef(event.target.value)}
            placeholder={
              targetType === 'workflow'
                ? 'ID ou título do fluxo'
                : targetType === 'mcp_tool'
                  ? 'servidor:ferramenta'
                  : 'Resuma o objetivo da rotina'
            }
            disabled={saving}
          />
        </Field>
        <Field
          label="Payload (JSON)"
          htmlFor="scheduler-job-payload"
          hint={
            targetType === 'mcp_tool'
              ? 'Argumentos enviados à ferramenta MCP.'
              : 'Opcional; usado apenas por ferramentas MCP.'
          }
        >
          <textarea
            id="scheduler-job-payload"
            value={payloadText}
            onChange={(event) => setPayloadText(event.target.value)}
            rows={3}
            placeholder='{ "query": "..." }'
            disabled={saving}
            className="w-full resize-y rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 font-mono text-[11.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none disabled:opacity-60"
          />
        </Field>
        <div className="flex items-center gap-2">
          <Switch
            checked={enabled}
            onChange={setEnabled}
            disabled={saving}
            label="Rotina ativa"
          />
          <span className="text-[11.5px] text-[#6E6A63]">
            {enabled ? 'Rotina ativa' : 'Rotina pausada'}
          </span>
        </div>
      </form>
    </Modal>
  );
}

/** Execuções duráveis (`/chat/runs`) da rotina, filtradas pela sessão do agendador. */
function JobHistoryDialog({ job, onClose }: { job: ScheduledJob; onClose: () => void }) {
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchAgentRuns(200)
      .then((data) => {
        if (!active) return;
        setRuns((data.runs ?? []).filter((run) => run.session_id === `sched_${job.id}`));
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason, 'Falha ao carregar o histórico.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [job.id]);

  const statusTone = (status: AgentRunRecord['status']) =>
    status === 'failed'
      ? 'text-[#B4473A]'
      : status === 'completed'
        ? 'text-[#3A7D52]'
        : 'text-[#8C6822]';

  return (
    <Modal title="Histórico da rotina" description={job.name} onClose={onClose} size="md">
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : loading ? (
        <p className="m-0 text-[12px] text-[#8C877E]">Carregando execuções…</p>
      ) : runs.length === 0 ? (
        <p className="m-0 text-[12px] text-[#8C877E]">
          Nenhuma execução registrada para esta rotina.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {runs.map((run) => (
            <div key={run.id} className="rounded-xl border border-[#EAE6DF] bg-white px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[11px] font-medium ${statusTone(run.status)}`}>
                  {run.status}
                </span>
                <span className="text-[10.5px] text-[#8C877E]">
                  {formatScheduleDate(run.started_at)}
                </span>
              </div>
              <p className="m-0 mt-1 text-[11px] leading-snug text-[#2C2A27] line-clamp-3">
                {run.final_summary || run.error_message || run.prompt}
              </p>
              <p className="m-0 mt-0.5 text-[10px] text-[#8C877E]">
                {run.model_used} • {run.execution_mode}
              </p>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
