import React from 'react';
import { AttachmentPrimitive, ComposerPrimitive, useAuiState } from '@assistant-ui/react';
import styles from './AssistantUiThread.module.css';

/**
 * Composer da thread AI-native com anexos básicos (texto/imagem), envio,
 * cancelamento e indicador visível de streaming.
 */
export const ThreadComposer: React.FC = () => {
  const isRunning = useAuiState((state) => state.thread.isRunning);

  return (
    <ComposerPrimitive.Root className={styles.composer} aria-label="Compositor da nova thread">
      <div className={styles.attachmentsRow}>
        <ComposerPrimitive.Attachments>
          {({ attachment }) => (
            <AttachmentPrimitive.Root className={styles.attachment}>
              <span className={styles.attachmentName}>
                <AttachmentPrimitive.Name />
              </span>
              <AttachmentPrimitive.Remove
                className={styles.attachmentRemove}
                aria-label={`Remover anexo ${attachment.name}`}
              >
                ×
              </AttachmentPrimitive.Remove>
            </AttachmentPrimitive.Root>
          )}
        </ComposerPrimitive.Attachments>
      </div>

      <ComposerPrimitive.Input
        className={styles.input}
        aria-label="Mensagem para o assistente"
        placeholder="Escreva sua mensagem…"
        rows={1}
        submitMode="enter"
      />

      {isRunning ? (
        <span className={styles.streamingStatus} aria-hidden="true">
          Respondendo…
        </span>
      ) : null}

      <div className={styles.composerActions}>
        <ComposerPrimitive.AddAttachment
          className={styles.addAttachmentButton}
          aria-label="Anexar arquivo"
          title="Anexar arquivo"
        >
          Anexar
        </ComposerPrimitive.AddAttachment>
        <ComposerPrimitive.Send className={styles.sendButton}>Enviar</ComposerPrimitive.Send>
        <ComposerPrimitive.Cancel className={styles.cancelButton}>Parar</ComposerPrimitive.Cancel>
      </div>
    </ComposerPrimitive.Root>
  );
};
