/**
 * Anexos básicos da thread AI-native: texto/documento e imagem.
 * O adapter de modelo converte as parts resultantes no payload
 * `attachments` aceito pelo `/chat/stream` do backend.
 */
import {
  CompositeAttachmentAdapter,
  SimpleImageAttachmentAdapter,
  SimpleTextAttachmentAdapter,
} from '@assistant-ui/react';
import type { AttachmentAdapter } from '@assistant-ui/react';

export function createCalmonAttachmentAdapter(): AttachmentAdapter {
  return new CompositeAttachmentAdapter([
    new SimpleImageAttachmentAdapter(),
    new SimpleTextAttachmentAdapter(),
  ]);
}
