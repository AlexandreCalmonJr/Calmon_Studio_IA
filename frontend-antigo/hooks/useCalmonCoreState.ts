import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { subscribecalmonRealtime } from '../services/api/brain';
import {
  CALMON_IDLE_SLEEP_MS,
  CALMON_SUCCESS_HOLD_MS,
  createCalmonStateSnapshot,
  type CalmonStateSnapshot,
} from '../services/assistant/core/calmonStateMachine';

export interface UseCalmonCoreStateOptions {
  isListening?: boolean;
  isThinking?: boolean;
  isWorking?: boolean;
  isSpeaking?: boolean;
  activeAgentName?: string | null;
  activityText?: string | null;
  errorMessage?: string | null;
  successTrigger?: number;
}

/**
 * Conecta a máquina de estados do Calmon Core aos eventos reais da aplicação
 * (WebSocket de agentes/orquestração, voz, streaming de chat e inatividade).
 */
export function useCalmonCoreState(options: UseCalmonCoreStateOptions = {}): {
  snapshot: CalmonStateSnapshot;
  wakeUp: () => void;
  triggerSuccess: (message?: string) => void;
} {
  const [wsWorking, setWsWorking] = useState(false);
  const [wsThinking, setWsThinking] = useState(false);
  const [wsAgentName, setWsAgentName] = useState<string | null>(null);
  const [wsActivityText, setWsActivityText] = useState<string | null>(null);
  const [wsErrorMessage, setWsErrorMessage] = useState<string | null>(null);
  const [hasSuccess, setHasSuccess] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSleeping, setIsSleeping] = useState(false);

  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sleepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSuccessTimer = useCallback(() => {
    if (successTimerRef.current) {
      clearTimeout(successTimerRef.current);
      successTimerRef.current = null;
    }
  }, []);

  const triggerSuccess = useCallback(
    (message?: string) => {
      clearSuccessTimer();
      setIsSleeping(false);
      setSuccessMessage(message || null);
      setHasSuccess(true);
      successTimerRef.current = setTimeout(() => {
        setHasSuccess(false);
        setSuccessMessage(null);
      }, CALMON_SUCCESS_HOLD_MS);
    },
    [clearSuccessTimer]
  );

  const resetInactivityTimer = useCallback(() => {
    if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current);
    setIsSleeping(false);
    sleepTimerRef.current = setTimeout(() => {
      setIsSleeping(true);
    }, CALMON_IDLE_SLEEP_MS);
  }, []);

  const wakeUp = useCallback(() => {
    setWsErrorMessage(null);
    resetInactivityTimer();
  }, [resetInactivityTimer]);

  // Sucesso disparado externamente (ex.: fim de stream)
  useEffect(() => {
    if (options.successTrigger && options.successTrigger > 0) {
      triggerSuccess();
    }
  }, [options.successTrigger, triggerSuccess]);

  // Escuta eventos reais do backend via WebSocket
  useEffect(() => {
    const unsubscribe = subscribecalmonRealtime((event) => {
      const payload = (event.payload && typeof event.payload === 'object'
        ? event.payload
        : {}) as Record<string, unknown>;

      if (event.type === 'roundtable_started') {
        resetInactivityTimer();
        setWsErrorMessage(null);
        setWsThinking(true);
        setWsWorking(false);
        setWsActivityText('Iniciando análise colaborativa…');
        return;
      }

      if (event.type === 'office_agent_event') {
        resetInactivityTimer();
        const status = String(payload.status || '').toLowerCase();
        const agentName =
          typeof payload.agent_name === 'string' && payload.agent_name.trim()
            ? payload.agent_name.trim()
            : typeof payload.agent_role === 'string' && payload.agent_role.trim()
              ? payload.agent_role.trim()
              : null;
        const summary =
          typeof payload.summary === 'string' && payload.summary.trim()
            ? payload.summary.trim()
            : null;

        if (status === 'error' || status === 'failed') {
          setWsWorking(false);
          setWsThinking(false);
          setWsAgentName(agentName);
          setWsErrorMessage(summary || 'Falha durante a execução do agente.');
        } else if (status === 'completed' || status === 'done' || status === 'success') {
          setWsWorking(false);
          setWsThinking(false);
          setWsAgentName(agentName);
          setWsActivityText(null);
          triggerSuccess(summary || undefined);
        } else {
          setWsErrorMessage(null);
          setWsThinking(false);
          setWsWorking(true);
          setWsAgentName(agentName);
          setWsActivityText(summary);
        }
        return;
      }

      if (event.type === 'roundtable_verdict') {
        resetInactivityTimer();
        setWsThinking(false);
        setWsWorking(false);
        setWsActivityText(null);
        triggerSuccess('Deliberação concluída!');
        return;
      }

      if (event.type === 'sentinel_incident') {
        const severity = String(payload.severity || '').toLowerCase();
        if (severity === 'critical' || severity === 'high') {
          const title = typeof payload.title === 'string' ? payload.title : 'Alerta de segurança detectado.';
          setWsErrorMessage(title);
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [resetInactivityTimer, triggerSuccess]);

  // Controle de descanso por inatividade / visibilidade da aba
  useEffect(() => {
    resetInactivityTimer();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setIsSleeping(true);
      } else {
        resetInactivityTimer();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current);
      clearSuccessTimer();
    };
  }, [clearSuccessTimer, resetInactivityTimer]);

  const effectiveError = options.errorMessage || wsErrorMessage;
  const effectiveWorking = Boolean(options.isWorking || wsWorking);
  const effectiveThinking = Boolean(options.isThinking || wsThinking);
  const effectiveAgent = options.activeAgentName || wsAgentName;
  const effectiveActivity = options.activityText || wsActivityText || successMessage;

  const snapshot = useMemo(
    () =>
      createCalmonStateSnapshot({
        isListening: options.isListening,
        isThinking: effectiveThinking,
        isWorking: effectiveWorking,
        isSpeaking: options.isSpeaking,
        hasSuccess,
        hasError: Boolean(effectiveError),
        isSleeping,
        activeAgentName: effectiveAgent,
        activityText: effectiveActivity,
        errorMessage: effectiveError,
      }),
    [
      options.isListening,
      effectiveThinking,
      effectiveWorking,
      options.isSpeaking,
      hasSuccess,
      effectiveError,
      isSleeping,
      effectiveAgent,
      effectiveActivity,
    ]
  );

  return { snapshot, wakeUp, triggerSuccess };
}

