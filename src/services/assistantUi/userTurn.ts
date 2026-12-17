import type { TextMessagePart, ThreadMessage } from '@assistant-ui/react';

/** Payload de anexo aceito pelo `/chat/stream` do backend. */
export interface CalmonAttachmentPayload {
  name: string;
  mimeType: string;
  kind: 'image' | 'pdf' | 'text';
  dataBase64?: string;
  textContent?: string;
  sizeBytes?: number;
}

const DATA_URL_PATTERN = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/;

function readUserText(message: ThreadMessage): string {
  if (message.role !== 'user') return '';
  return message.content
    .filter((part): part is TextMessagePart => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

function readUserAttachments(message: ThreadMessage): CalmonAttachmentPayload[] {
  if (message.role !== 'user') return [];
  const payloads: CalmonAttachmentPayload[] = [];
  for (const attachment of message.attachments) {
    const contentType = attachment.contentType ?? '';
    const sizeBytes = attachment.file?.size;
    for (const part of attachment.content) {
      if (part.type === 'image') {
        const match = DATA_URL_PATTERN.exec(part.image);
        if (!match?.[2] || !match[3]) continue;
        payloads.push({
          name: attachment.name,
          mimeType: match[1] || contentType || 'image/png',
          kind: 'image',
          dataBase64: match[3],
          ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}),
        });
      } else if (part.type === 'text') {
        payloads.push({
          name: attachment.name,
          mimeType: contentType || 'text/plain',
          kind: 'text',
          textContent: part.text,
          ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}),
        });
      } else if (part.type === 'file' && contentType === 'application/pdf') {
        payloads.push({
          name: attachment.name,
          mimeType: contentType,
          kind: 'pdf',
          dataBase64: part.data,
          ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}),
        });
      }
    }
  }
  return payloads;
}

/**
 * O runtime do assistant-ui entrega a thread inteira; o backend do Calmon
 * mantém o histórico pela sessão e espera apenas o último turno do usuário.
 */
export function extractLatestUserPrompt(messages: readonly ThreadMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    const text = readUserText(message);
    if (text) return text;
  }
  throw new Error('Nenhuma mensagem do usuário encontrada para enviar ao assistente.');
}

/**
 * Traduz os anexos completos da última mensagem do usuário no contrato do
 * backend. Só formatos básicos: imagem (data URL), texto e PDF.
 */
export function extractLatestUserAttachments(
  messages: readonly ThreadMessage[]
): CalmonAttachmentPayload[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    return readUserAttachments(message);
  }
  return [];
}

export interface CalmonLatestUserTurn {
  prompt: string;
  attachments: CalmonAttachmentPayload[];
}

/**
 * Último turno do usuário em uma única leitura: prompt (com fallback quando
 * só há anexos) e anexos. Turnos sem texto nem anexos não reaproveitam um
 * prompt antigo por engano.
 */
export function extractLatestUserTurn(
  messages: readonly ThreadMessage[]
): CalmonLatestUserTurn {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    const attachments = readUserAttachments(message);
    const text = readUserText(message);
    if (text || attachments.length > 0) {
      return { prompt: text || 'Analise os anexos enviados.', attachments };
    }
    break;
  }
  throw new Error('Nenhuma mensagem do usuário encontrada para enviar ao assistente.');
}
