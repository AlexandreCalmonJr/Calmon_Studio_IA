import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createCalmonThreadsClient,
  type CalmonThreadSummary,
  type CalmonThreadsClient,
} from '../../../services/assistantUi';

export interface UseCalmonThreadsResult {
  threads: CalmonThreadSummary[];
  activeThreadId: string;
  loading: boolean;
  error: string | null;
  isRunning: boolean;
  selectThread: (threadId: string) => void;
  newThread: () => void;
  refresh: () => Promise<void>;
  handleRunningChange: (running: boolean) => void;
}

/** Id de sessão local; o backend cria a sessão no primeiro `/chat/stream`. */
export function createCalmonThreadId(): string {
  return `sess_thread_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Estado do histórico da thread AI-native: catálogo do backend, seleção da
 * conversa ativa e recarga ao terminar uma resposta.
 */
export function useCalmonThreads(
  initialThreadId: string,
  client?: CalmonThreadsClient
): UseCalmonThreadsResult {
  const clientRef = useRef<CalmonThreadsClient | null>(null);
  if (!clientRef.current) clientRef.current = client ?? createCalmonThreadsClient();

  const [threads, setThreads] = useState<CalmonThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState(initialThreadId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const requestIdRef = useRef(0);
  const wasRunningRef = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setLoading(true);
    try {
      const next = await clientRef.current!.listThreads();
      if (requestIdRef.current !== requestId) return;
      setThreads(next);
      setError(null);
    } catch (cause) {
      if (requestIdRef.current !== requestId) return;
      setError(cause instanceof Error ? cause.message : 'Falha ao carregar conversas salvas.');
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectThread = useCallback((threadId: string) => {
    setActiveThreadId((current) => (current === threadId ? current : threadId));
  }, []);

  const newThread = useCallback(() => {
    setActiveThreadId(createCalmonThreadId());
  }, []);

  const handleRunningChange = useCallback(
    (running: boolean) => {
      setIsRunning(running);
      if (wasRunningRef.current && !running) void refresh();
      wasRunningRef.current = running;
    },
    [refresh]
  );

  return {
    threads,
    activeThreadId,
    loading,
    error,
    isRunning,
    selectThread,
    newThread,
    refresh,
    handleRunningChange,
  };
}
