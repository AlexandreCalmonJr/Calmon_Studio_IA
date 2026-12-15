import type { BadgeTone } from '../../components/ui';
import type { SystemHealth } from '../../types';

/** Linha normalizada de um componente de saúde para as tabelas de Monitoring/Services. */
export interface HealthRow {
  id: string;
  component: string;
  state: string;
  tone: BadgeTone;
}

const OK_STATES = ['healthy', 'operational', 'ready', 'active', 'online'];
const WARN_STATES = ['degraded', 'contained'];
const BAD_STATES = ['offline', 'error', 'failed', 'unavailable'];

export function healthTone(status?: string | null): BadgeTone {
  const value = (status || '').toLowerCase();
  if (OK_STATES.includes(value)) return 'success';
  if (WARN_STATES.includes(value)) return 'warning';
  if (BAD_STATES.includes(value)) return 'danger';
  return 'neutral';
}

export function healthStatusLabel(status?: string | null): string {
  const value = (status || '').toLowerCase();
  if (OK_STATES.includes(value)) return 'Operacional';
  if (value === 'degraded') return 'Degradado';
  if (value === 'contained') return 'Contido';
  if (BAD_STATES.includes(value)) return 'Indisponível';
  return status || 'Não informado';
}

/** Resumo do estado global exibido no cabeçalho das páginas. */
export function overallHealth(
  health: SystemHealth | null,
  loading: boolean,
): { label: string; tone: BadgeTone } {
  if (!health) return { label: loading ? 'Consultando…' : 'Sem dados', tone: 'neutral' };
  const tone = healthTone(health.status);
  return { label: healthStatusLabel(health.status), tone };
}

/** Converte o payload real de `/system/health` em linhas de tabela. */
export function buildHealthRows(health: SystemHealth | null): HealthRow[] {
  if (!health) return [];
  const { components } = health;
  return [
    {
      id: 'security_core',
      component: 'Núcleo de segurança',
      state: healthStatusLabel(components.security_core),
      tone: healthTone(components.security_core),
    },
    {
      id: 'approval_engine',
      component: 'Motor de aprovações',
      state: healthStatusLabel(components.approval_engine),
      tone: healthTone(components.approval_engine),
    },
    {
      id: 'model_runtime',
      component: 'Runtime de modelos',
      state: healthStatusLabel(components.model_runtime),
      tone: healthTone(components.model_runtime),
    },
    {
      id: 'inference_queue',
      component: 'Fila de inferência',
      state: `${components.inference_queue.active} ativa(s) · ${components.inference_queue.waiting} aguardando`,
      tone: components.inference_queue.waiting > 0 ? 'warning' : 'success',
    },
    {
      id: 'kill_switch',
      component: 'Kill switch global',
      state: components.kill_switch.global_killed ? 'Acionado' : 'Inativo',
      tone: components.kill_switch.global_killed ? 'danger' : 'success',
    },
  ];
}
