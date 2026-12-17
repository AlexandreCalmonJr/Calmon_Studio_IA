import React from 'react';
import { ThreadList } from '../../../components/ui/ai';
import '../../../styles/tailwind.css';
import { AssistantUiThreadSession } from './AssistantUiThreadSession';
import { useCalmonThreads } from './useCalmonThreads';
import styles from './AssistantUiThread.module.css';

export interface AssistantUiThreadProps {
  /** Sessão inicial; a lista lateral permite trocar/retomar outras. */
  sessionId: string;
  model?: string;
  assistantName?: string;
  projectId?: string;
  studioProjectId?: string | null;
  onClose?: () => void;
}

/**
 * Thread AI-native do Calmon Studio: painel com histórico das sessões do
 * backend à esquerda e a conversa (runtime assistant-ui) à direita. O chat
 * clássico permanece intacto; esta superfície só existe atrás da flag beta.
 */
export const AssistantUiThread: React.FC<AssistantUiThreadProps> = ({
  sessionId,
  model,
  assistantName,
  projectId,
  studioProjectId,
  onClose,
}) => {
  const {
    threads,
    activeThreadId,
    loading,
    error,
    isRunning,
    selectThread,
    newThread,
    refresh,
    handleRunningChange,
  } = useCalmonThreads(sessionId);

  const activeTitle = threads.find((thread) => thread.id === activeThreadId)?.title;

  return (
    <section className={styles.panel} aria-label="Thread AI-native do Calmon Studio">
      <header className={styles.panelHeader}>
        <div className={styles.panelTitle}>
          <h2>{activeTitle ?? 'Nova thread'}</h2>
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

      <div className={styles.body}>
        <ThreadList
          className={styles.threadList}
          threads={threads}
          activeThreadId={activeThreadId}
          loading={loading}
          error={error}
          disabled={isRunning}
          onSelectThread={selectThread}
          onNewThread={newThread}
          onRefresh={() => void refresh()}
        />
        <div className={styles.threadPane}>
          <AssistantUiThreadSession
            key={activeThreadId}
            sessionId={activeThreadId}
            model={model}
            assistantName={assistantName}
            projectId={projectId}
            studioProjectId={studioProjectId}
            onRunningChange={handleRunningChange}
          />
        </div>
      </div>
    </section>
  );
};
