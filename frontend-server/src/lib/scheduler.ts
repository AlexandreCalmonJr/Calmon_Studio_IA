/**
 * Contrato do Agendador 24/7 do backend (`/brain/scheduler`): estado do
 * daemon, rotinas persistidas, execução manual/ciclo e alternância do loop.
 */
import { apiJson } from './api';

export interface SchedulerDaemonStatus {
  running: boolean;
  interval_ms: number;
  started_at: string | null;
  last_tick_at: string | null;
  tick_count: number;
  due_executed_count: number;
  in_flight_jobs: number;
  last_error: string | null;
}

export type ScheduledTargetType = 'agent_prompt' | 'workflow' | 'mcp_tool';

/** Rotina persistida (`ScheduledJobModel`); `enabled` vem 0/1 do SQLite. */
export interface ScheduledJob {
  id: string;
  user_id: string;
  name: string;
  cron_expr: string;
  target_type: ScheduledTargetType;
  target_ref: string;
  payload_json: string;
  enabled: boolean | number;
  last_run_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SchedulerJobsResponse {
  jobs: ScheduledJob[];
  daemon?: SchedulerDaemonStatus;
}

export interface ScheduledJobReceipt {
  job: ScheduledJob;
  runId: string;
  outputSummary: string;
  status: 'completed' | 'failed';
}

export interface SchedulerTickResponse {
  status: SchedulerDaemonStatus;
  executed: ScheduledJobReceipt[];
}

export interface ScheduledJobInput {
  id?: string;
  name: string;
  cron_expr: string;
  target_type?: ScheduledTargetType;
  target_ref: string;
  payload?: Record<string, unknown>;
  enabled?: boolean;
}

export const fetchSchedulerJobs = (): Promise<SchedulerJobsResponse> =>
  apiJson<SchedulerJobsResponse>('/brain/scheduler/jobs');

export const fetchSchedulerStatus = (): Promise<{ daemon: SchedulerDaemonStatus }> =>
  apiJson<{ daemon: SchedulerDaemonStatus }>('/brain/scheduler/status');

export const saveScheduledJob = (input: ScheduledJobInput): Promise<{ job: ScheduledJob }> =>
  apiJson<{ job: ScheduledJob }>('/brain/scheduler/jobs', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const runScheduledJob = (id: string): Promise<ScheduledJobReceipt> =>
  apiJson<ScheduledJobReceipt>(`/brain/scheduler/jobs/${encodeURIComponent(id)}/run`, {
    method: 'POST',
  });

export const deleteScheduledJob = (id: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(`/brain/scheduler/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const tickScheduler = (): Promise<SchedulerTickResponse> =>
  apiJson<SchedulerTickResponse>('/brain/scheduler/tick', { method: 'POST' });

export const toggleSchedulerDaemon = (
  enabled: boolean
): Promise<{ daemon: SchedulerDaemonStatus }> =>
  apiJson<{ daemon: SchedulerDaemonStatus }>('/brain/scheduler/toggle', {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  });

export const isJobEnabled = (job: ScheduledJob): boolean => Boolean(job.enabled);

/** `payload_json` persistido, tolerante a registros antigos/inválidos. */
export function jobPayload(job: ScheduledJob | null): Record<string, unknown> {
  if (!job?.payload_json) return {};
  try {
    const parsed: unknown = JSON.parse(job.payload_json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function describeWeekdayField(field: string): string {
  if (field === '*') return 'todos os dias';
  return field
    .split(',')
    .map((part) => {
      if (part.includes('-')) {
        const [from, to] = part.split('-');
        return `${WEEKDAYS[Number(from) % 7] ?? from}-${WEEKDAYS[Number(to) % 7] ?? to}`;
      }
      const day = Number(part);
      return Number.isInteger(day) ? WEEKDAYS[day % 7] ?? part : part;
    })
    .join(', ');
}

/** Descrição legível de um cron de 5 campos (para a coluna de gatilho). */
export function describeCron(expr: string): string {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return expr ? `Cron ${expr}` : 'Sem cron definido';
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const hhmm =
    /^\d+$/.test(minute) && /^\d+$/.test(hour)
      ? `às ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
      : '';

  const stepMinute = minute.match(/^\*\/(\d+)$/);
  if (stepMinute && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `A cada ${stepMinute[1]} minutos`;
  }
  if (minute === '0' && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return 'A cada hora';
  }
  if (hhmm && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') return `Todo dia ${hhmm}`;
  if (hhmm && dayOfMonth === '*' && month === '*') {
    return `Toda ${describeWeekdayField(dayOfWeek)} ${hhmm}`.replace('Toda todos os dias', 'Todo dia');
  }
  if (hhmm && month === '*' && dayOfWeek === '*') return `Todo dia ${dayOfMonth} ${hhmm}`;
  return `Cron ${expr}`;
}

/** Frequência resumida exibida na tabela (`Cron diário`, `Periódico (30m)`…). */
export function describeFrequency(expr: string): string {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return 'Cron personalizado';
  const [minute, hour, dayOfMonth, , dayOfWeek] = parts;
  if (/^\*\/\d+$/.test(minute) && hour === '*') return `Periódico (${minute.slice(2)}m)`;
  if (dayOfMonth !== '*' || dayOfWeek !== '*') return 'Cron agendado';
  if (hour === '*') return 'Cron horário';
  if (dayOfWeek === '*') return 'Cron diário';
  return 'Cron semanal';
}

export const TARGET_TYPE_LABEL: Record<ScheduledTargetType, string> = {
  agent_prompt: 'Agente / Prompt',
  workflow: 'Fluxo',
  mcp_tool: 'Ferramenta MCP',
};

/** Data curta em pt-BR (`18 Dez, 14:32`) ou `fallback` quando ausente/inválida. */
export function formatScheduleDate(value?: string | null, fallback = '—'): string {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const date = new Date(parsed);
  const day = String(date.getDate()).padStart(2, '0');
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return `${day} ${months[date.getMonth()]}, ${time}`;
}
