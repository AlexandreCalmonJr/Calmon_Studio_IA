import React from 'react';
import { splitCodeFenceSegments } from '../../../features/chat/markdownParser';
import { MarkdownBlocks } from './MarkdownBlocks';
import { MarkdownCodeBlock } from './MarkdownCodeBlock';

export interface MarkdownTextProps {
  content: string;
  /** Marca o último bloco de código aberto como ainda em geração. */
  isStreaming?: boolean;
  className?: string;
}

/**
 * Markdown da resposta do assistente reaproveitando o parser do chat
 * clássico: cercas de código (fechadas ou em streaming), tabelas, listas,
 * citações, cabeçalhos e ênfase inline.
 */
export const MarkdownText: React.FC<MarkdownTextProps> = ({
  content,
  isStreaming = false,
  className,
}) => {
  if (!content.trim()) return null;
  const segments = splitCodeFenceSegments(content);

  return (
    <div className={`flex flex-col gap-1 ${className ?? ''}`}>
      {segments.map((segment, index) =>
        segment.type === 'code' ? (
          <MarkdownCodeBlock
            key={`code-${index}`}
            code={segment.content}
            language={segment.language}
            isStreaming={segment.isStreaming ?? isStreaming}
          />
        ) : (
          <MarkdownBlocks key={`text-${index}`} text={segment.content} />
        )
      )}
    </div>
  );
};
