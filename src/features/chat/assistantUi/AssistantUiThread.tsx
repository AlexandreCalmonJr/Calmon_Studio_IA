import React, { useMemo } from 'react';
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePartPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useLocalRuntime,
} from '@assistant-ui/react';
import type { MessagePartStatus } from '@assistant-ui/react';
import { createCalmonChatModelAdapter } from '../../../services/assistantUi';
import '../../../styles/tailwind.css';
import styles from './AssistantUiThread.module.css';

export interface AssistantUiThreadProps {
  /** Sessão enviada ao backend; o histórico fica isolado por thread. */
  sessionId: string;
  model?: string;
  assistantName?: string;
  projectId?: string;
  studioProjectId?: string | null;
  onClose?: () => void;
}

const EmptyPart: React.FC<{ status: MessagePartStatus }> = ({ status }) =>
  status.type === 'running' ? (
    <span className={styles.typing} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  ) : null;

const TextPart: React.FC = () => (
  <MessagePartPrimitive.Text smooth={false} component="span" className={styles.text} />
);

const ReasoningPart: React.FC<{ text: string }> = ({ text }) => (
  <details className={styles.reasoning}>
    <summary>Raciocínio do assistente</summary>
    <p>{text}</p>
  </details>
);

const AssistantErrorMessage: React.FC = () => {
  const error = useAuiState((state) => {
    const status = state.message.status;
    if (!status || status.type !== 'incomplete') return '';
    const raw = status.error;
    if (typeof raw === 'string' && raw.trim()) return raw;
    if (raw && typeof raw === 'object' && 'message' in raw) {
      const message = (raw as { message?: unknown }).message;
      if (typeof message === 'string' && message.trim()) return message;
    }
    return 'A resposta foi interrompida por um erro.';
  });
  return (
    <p className={styles.error} role="alert">
      {error || 'Não foi possível concluir a resposta.'}
    </p>
  );
};

const UserMessage: React.FC = () => (
  <MessagePrimitive.Root className={`${styles.message} ${styles.userMessage}`}>
    <span className={styles.role}>Você</span>
    <div className={styles.bubble}>
      <MessagePrimitive.Parts components={{ Text: TextPart }} />
    </div>
  </MessagePrimitive.Root>
);

const AssistantMessage: React.FC = () => (
  <MessagePrimitive.Root className={`${styles.message} ${styles.assistantMessage}`}>
    <span className={styles.role}>Assistente</span>
    <div className={styles.bubble}>
      <MessagePrimitive.Parts
        components={{
          Empty: EmptyPart,
          Text: TextPart,
          Reasoning: ReasoningPart,
        }}
      />
      <MessagePrimitive.Error>
        <AssistantErrorMessage />
      </MessagePrimitive.Error>
    </div>
  </MessagePrimitive.Root>
);

const ThreadStatusAnnouncer: React.FC = () => {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  return (
    <p className={styles.srOnly} role="status" aria-live="polite">
      {isRunning ? 'Assistente respondendo…' : ''}
    </p>
  );
};

/**
 * POC de thread com as primitivas do @assistant-ui/react sobre o backend
 * SSE existente. Markup e estilos são do design system Calmon (CSS Modules).
 */
export const AssistantUiThread: React.FC<AssistantUiThreadProps> = ({
  sessionId,
  model,
  assistantName,
  projectId,
  studioProjectId,
  onClose,
}) => {
  const adapter = useMemo(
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
  const runtime = useLocalRuntime(adapter);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <section className={styles.panel} aria-label="Nova thread beta com assistant-ui">
        <header className={styles.panelHeader}>
          <div className={styles.panelTitle}>
            <h2>Nova thread</h2>
            <span className={styles.betaBadge}>beta · assistant-ui</span>
          </div>
          {onClose ? (
            <button
              type="button"
              className={styles.closeButton}
              onClick={onClose}
              aria-label="Fechar nova thread beta"
            >
              Fechar
            </button>
          ) : null}
        </header>

        <ThreadPrimitive.Root className={styles.thread}>
          <ThreadPrimitive.Viewport
            className={styles.viewport}
            aria-label="Mensagens da nova thread"
            autoScroll
          >
            <ThreadPrimitive.Empty>
              <div className={styles.empty}>
                <h3>Comece uma conversa</h3>
                <p>
                  Esta thread usa o runtime do assistant-ui sobre o mesmo backend de chat do
                  Calmon Studio. O histórico fica isolado do chat clássico.
                </p>
              </div>
            </ThreadPrimitive.Empty>
            <ThreadPrimitive.Messages
              components={{ UserMessage, AssistantMessage }}
            />
          </ThreadPrimitive.Viewport>

          <ThreadStatusAnnouncer />

          <ComposerPrimitive.Root
            className={styles.composer}
            aria-label="Compositor da nova thread"
          >
            <ComposerPrimitive.Input
              className={styles.input}
              aria-label="Mensagem para o assistente"
              placeholder="Escreva sua mensagem…"
              rows={1}
              submitMode="enter"
            />
            <div className={styles.composerActions}>
              <ComposerPrimitive.Send className={styles.sendButton}>
                Enviar
              </ComposerPrimitive.Send>
              <ComposerPrimitive.Cancel className={styles.cancelButton}>
                Parar
              </ComposerPrimitive.Cancel>
            </div>
          </ComposerPrimitive.Root>
        </ThreadPrimitive.Root>
      </section>
    </AssistantRuntimeProvider>
  );
};
