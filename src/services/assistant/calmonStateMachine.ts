export type CalmonCoreVisualState =
  | 'IDLE'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'WORKING'
  | 'SUCCESS'
  | 'ERROR'
  | 'SLEEPING';

export interface CalmonStateSignals {
  isListening?: boolean;
  isThinking?: boolean;
  isWorking?: boolean;
  isSpeaking?: boolean;
  hasSuccess?: boolean;
  hasError?: boolean;
  isSleeping?: boolean;
  activeAgentName?: string | null;
  activityText?: string | null;
  errorMessage?: string | null;
}

export interface CalmonStateSnapshot {
  state: CalmonCoreVisualState;
  statusLabel: string;
  activityText: string;
  activeAgentName: string | null;
  errorMessage: string | null;
  updatedAt: number;
}

export const CALMON_SUCCESS_HOLD_MS = 2400;
export const CALMON_IDLE_SLEEP_MS = 5 * 60_000;

/**
 * Resolve um único estado visual determinístico a partir dos sinais reais da aplicação.
 * Garante que nunca haja dois estados visuais conflitantes simultâneos.
 */
export function resolveCalmonCoreState(signals: CalmonStateSignals): CalmonCoreVisualState {
  if (signals.hasError) return 'ERROR';
  if (signals.isListening) return 'LISTENING';
  if (signals.isWorking) return 'WORKING';
  if (signals.isThinking) return 'THINKING';
  if (signals.isSpeaking) return 'SPEAKING';
  if (signals.hasSuccess) return 'SUCCESS';
  if (signals.isSleeping) return 'SLEEPING';
  return 'IDLE';
}

export function getCalmonStateMeta(
  state: CalmonCoreVisualState,
  options?: {
    activeAgentName?: string | null;
    activityText?: string | null;
    errorMessage?: string | null;
  }
): { statusLabel: string; activityText: string } {
  const agent = options?.activeAgentName?.trim();
  const customActivity = options?.activityText?.trim();
  const errorMsg = options?.errorMessage?.trim();

  switch (state) {
    case 'LISTENING':
      return {
        statusLabel: 'Ouvindo',
        activityText: customActivity || 'Estou ouvindo você…',
      };
    case 'THINKING':
      return {
        statusLabel: 'Pensando',
        activityText: customActivity || 'Organizando ideias e contexto…',
      };
    case 'WORKING':
      return {
        statusLabel: 'Executando',
        activityText:
          customActivity ||
          (agent ? `${agent} está trabalhando na tarefa…` : 'Executando tarefa em andamento…'),
      };
    case 'SPEAKING':
      return {
        statusLabel: 'Respondendo',
        activityText: customActivity || 'Respondendo em voz…',
      };
    case 'SUCCESS':
      return {
        statusLabel: 'Concluído',
        activityText: customActivity || 'Tudo pronto! Tarefa concluída.',
      };
    case 'ERROR':
      return {
        statusLabel: 'Atenção',
        activityText: errorMsg || customActivity || 'Encontrei um problema e preciso da sua atenção.',
      };
    case 'SLEEPING':
      return {
        statusLabel: 'Descanso',
        activityText: 'Em repouso. Interaja quando quiser continuar.',
      };
    case 'IDLE':
    default:
      return {
        statusLabel: 'Disponível',
        activityText: 'Olá! Estou aqui. O que vamos fazer hoje?',
      };
  }
}

export function createCalmonStateSnapshot(
  signals: CalmonStateSignals,
  now = Date.now()
): CalmonStateSnapshot {
  const state = resolveCalmonCoreState(signals);
  const meta = getCalmonStateMeta(state, {
    activeAgentName: signals.activeAgentName,
    activityText: signals.activityText,
    errorMessage: signals.errorMessage,
  });

  return {
    state,
    statusLabel: meta.statusLabel,
    activityText: meta.activityText,
    activeAgentName: signals.activeAgentName?.trim() || null,
    errorMessage: state === 'ERROR' ? meta.activityText : null,
    updatedAt: now,
  };
}

