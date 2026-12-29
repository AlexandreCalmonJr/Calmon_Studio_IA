import React from 'react';
import { useAuiState } from '@assistant-ui/react';
import styles from './AssistantUiThread.module.css';

/** Estado vazio da thread: carregando histórico ou convite para começar. */
export const ThreadEmptyState: React.FC = () => {
  const isLoading = useAuiState((state) => state.thread.isLoading);

  if (isLoading) {
    return (
      <div className={styles.empty}>
        <p role="status">Carregando histórico da conversa…</p>
      </div>
    );
  }

  return (
    <div className={styles.empty}>
      <h3>Comece uma conversa</h3>
      <p>
        Esta thread usa o runtime do assistant-ui sobre o mesmo backend de chat do Calmon
        Studio. Selecione uma conversa salva à esquerda para retomar o histórico.
      </p>
    </div>
  );
};
