import React from 'react';
import { MessagePrimitive } from '@assistant-ui/react';
import type { TextMessagePartComponent } from '@assistant-ui/react';
import { MarkdownText } from '../../../components/ui/ai';
import { ActionBar } from '../../../components/ui/ai/ActionBar';
import styles from './AssistantUiThread.module.css';

const UserTextPart: TextMessagePartComponent = (part) => (
  <MarkdownText content={part.text} isStreaming={part.status?.type === 'running'} />
);

export const UserMessage: React.FC = () => (
  <MessagePrimitive.Root className={`${styles.message} ${styles.userMessage}`}>
    <span className={styles.role}>Você</span>
    <div className={styles.bubble}>
      <MessagePrimitive.Parts components={{ Text: UserTextPart }} />
    </div>
    <ActionBar kind="user" />
  </MessagePrimitive.Root>
);
