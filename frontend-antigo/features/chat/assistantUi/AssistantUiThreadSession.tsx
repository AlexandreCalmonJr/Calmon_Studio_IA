import React, { useEffect, useMemo, useState } from 'react';
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useAuiState,
  useLocalRuntime,
} from '@assistant-ui/react';
import {
  createCalmonAttachmentAdapter,
  createCalmonChatModelAdapter,
  createCalmonThreadHistoryAdapter,
  createCalmonThreadsClient,
} from '../../../services/assistantUi';
import { AssistantMessage } from './AssistantMessage';
import { UserMessage } from './UserMessage';
import { EditComposer } from './EditComposer';
import { ThreadComposer } from './ThreadComposer';
import { ThreadEmptyState } from './ThreadEmptyState';
import styles from './AssistantUiThread.module.css';

export interface AssistantUiThreadSessionProps {
  /** Sessão do backend que guarda o histórico desta conversa. */
  sessionId: string;
  model?: string;
  assistantName?: string;
  projectId?: string;
  studioProjectId?: string | null;
  /** Avisa o painel para recarregar o histórico ao terminar uma resposta. */
  onRunningChange?: (running: boolean) => void;
}

const ThreadStatusAnnouncer: React.FC<{
  onRunningChange?: (running: boolean) => void;
}> = ({ onRunningChange }) => {
  const isRunning = useAuiState((state) => state.thread.isRunning);

  useEffect(() => {
    onRunningChange?.(isRunning);
  }, [isRunning, onRunningChange]);

  return (
    <p className={styles.srOnly} role="status" aria-live="polite">
      {isRunning ? 'Assistente respondendo…' : ''}
    </p>
  );
};

/**
 * Runtime local do assistant-ui sobre o SSE do Calmon, com histórico
 * carregado das sessões do backend e anexos básicos.
 */
export const AssistantUiThreadSession: React.FC<AssistantUiThreadSessionProps> = ({
  sessionId,
  model,
  assistantName,
  projectId,
  studioProjectId,
  onRunningChange,
}) => {
  const threadsClient = useMemo(() => createCalmonThreadsClient(), []);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const history = useMemo(
    () =>
      createCalmonThreadHistoryAdapter({
        sessionId,
        client: threadsClient,
        onError: setHistoryError,
      }),
    [sessionId, threadsClient]
  );
  const attachments = useMemo(() => createCalmonAttachmentAdapter(), []);
  const modelAdapter = useMemo(
    () =>
      createCalmonChatModelAdapter({
        sessionId,
        model,
        assistantName,
        projectId,
        studioProjectId,
      }),
    [sessionId, model, assistantName, projectId, studioProjectId]
  );

  const runtimeOptions = useMemo(
    () => ({ adapters: { history, attachments } }),
    [history, attachments]
  );
  const runtime = useLocalRuntime(modelAdapter, runtimeOptions);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className={styles.thread}>
        <ThreadPrimitive.Viewport
          className={styles.viewport}
          aria-label="Mensagens da thread"
          autoScroll
        >
          <ThreadPrimitive.Empty>
            <ThreadEmptyState />
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages
            components={{
              UserMessage,
              AssistantMessage,
              EditComposer,
            }}
          />
        </ThreadPrimitive.Viewport>

        <ThreadStatusAnnouncer onRunningChange={onRunningChange} />
        {historyError ? (
          <p className={styles.historyError} role="alert">
            Histórico não carregado: {historyError}
          </p>
        ) : null}
        <ThreadComposer />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
};
