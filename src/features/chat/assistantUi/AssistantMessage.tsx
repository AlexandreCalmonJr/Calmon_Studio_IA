import React from 'react';
import { MessagePrimitive, useAuiState } from '@assistant-ui/react';
import type {
  EmptyMessagePartComponent,
  ReasoningMessagePartComponent,
  SourceMessagePartComponent,
  TextMessagePartComponent,
  ToolCallMessagePartComponent,
  ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { MarkdownText, Reasoning, Sources, ToolCard } from '../../../components/ui/ai';
import { ActionBar } from '../../../components/ui/ai/ActionBar';
import type { SourceItem, ToolCardStatus } from '../../../components/ui/ai';
import styles from './AssistantUiThread.module.css';

const TypingDots: React.FC = () => (
  <span className={styles.typing} aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);

const EmptyPart: EmptyMessagePartComponent = ({ status }) =>
  status.type === 'running' ? <TypingDots /> : null;

const AssistantTextPart: TextMessagePartComponent = (part) => {
  if (!part.text.trim()) {
    return part.status?.type === 'running' ? <TypingDots /> : null;
  }
  return <MarkdownText content={part.text} isStreaming={part.status?.type === 'running'} />;
};

const AssistantReasoningPart: ReasoningMessagePartComponent = (part) => (
  <Reasoning text={part.text} isRunning={part.status?.type === 'running'} />
);

function toolStatus(part: ToolCallMessagePartProps): ToolCardStatus {
  if (part.isError) return 'error';
  const status = part.status?.type;
  if (status === 'running') return 'running';
  if (status === 'incomplete' || status === 'requires-action') return 'incomplete';
  return 'complete';
}

const AssistantToolPart: ToolCallMessagePartComponent = (part) => (
  <ToolCard
    toolName={part.toolName}
    argsText={part.argsText}
    result={part.result}
    status={toolStatus(part)}
  />
);

// As fontes são agrupadas abaixo do conteúdo, não renderizadas no fluxo.
const AssistantSourcePart: SourceMessagePartComponent = () => null;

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

function toSourceItem(part: {
  id: string;
  title?: string;
  sourceType?: string;
  url?: string;
  mediaType?: string;
}): SourceItem {
  return part.sourceType === 'url'
    ? { id: part.id, ...(part.title ? { title: part.title } : {}), ...(part.url ? { url: part.url } : {}) }
    : { id: part.id, ...(part.title ? { title: part.title } : {}), ...(part.mediaType ? { mediaType: part.mediaType } : {}) };
}

export const AssistantMessage: React.FC = () => {
  const content = useAuiState((state) => state.message.content);
  const sources = content.filter((part) => part.type === 'source').map(toSourceItem);

  return (
    <MessagePrimitive.Root className={`${styles.message} ${styles.assistantMessage}`}>
      <span className={styles.role}>Assistente</span>
      <div className={styles.bubble}>
        <MessagePrimitive.Parts
          components={{
            Empty: EmptyPart,
            Text: AssistantTextPart,
            Reasoning: AssistantReasoningPart,
            Source: AssistantSourcePart,
            tools: { Fallback: AssistantToolPart },
          }}
        />
        <Sources items={sources} />
        <MessagePrimitive.Error>
          <AssistantErrorMessage />
        </MessagePrimitive.Error>
      </div>
      <ActionBar />
    </MessagePrimitive.Root>
  );
};
