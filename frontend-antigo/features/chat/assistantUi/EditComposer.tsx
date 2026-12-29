import React, { useId } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import styles from './AssistantUiThread.module.css';

/**
 * Composer de edição de uma mensagem já enviada. O runtime troca a mensagem
 * por este componente enquanto o modo de edição estiver ativo.
 */
export const EditComposer: React.FC = () => {
  const aui = useAui();
  const text = useAuiState((state) => state.composer.text);
  const canSend = useAuiState((state) => state.composer.canSend);
  const inputId = useId();

  return (
    <form
      className={`${styles.message} ${styles.editComposer}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) aui.composer.send();
      }}
    >
      <label className={styles.srOnly} htmlFor={inputId}>
        Editar mensagem
      </label>
      <textarea
        id={inputId}
        className={styles.input}
        value={text}
        onChange={(event) => aui.composer.setText(event.target.value)}
        rows={3}
      />
      <div className={styles.composerActions}>
        <button type="submit" className={styles.sendButton} disabled={!canSend}>
          Salvar
        </button>
        <button type="button" className={styles.cancelButton} onClick={() => aui.composer.cancel()}>
          Cancelar
        </button>
      </div>
    </form>
  );
};
