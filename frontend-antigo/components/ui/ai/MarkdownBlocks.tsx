import React from 'react';
import { parseMarkdownBlocks } from '../../../features/chat/markdownParser';
import type { MarkdownBlock } from '../../../features/chat/markdownParser';
import { renderInlineMarkdown } from './markdownInline';

export interface MarkdownBlocksProps {
  text: string;
}

function renderBlock(block: MarkdownBlock, index: number): React.ReactNode {
  const key = `${block.type}-${index}`;

  switch (block.type) {
    case 'hr':
      return <hr key={key} className="my-3 border-line-subtle" />;
    case 'heading': {
      const className = 'mt-3 mb-1 font-semibold text-ink';
      const content = renderInlineMarkdown(block.text);
      if (block.level === 1) return <h3 key={key} className={`${className} text-base`}>{content}</h3>;
      if (block.level === 2) return <h4 key={key} className={`${className} text-sm`}>{content}</h4>;
      return <h5 key={key} className={`${className} text-sm text-ink-muted`}>{content}</h5>;
    }
    case 'ul':
      return (
        <ul key={key} className="my-1 flex list-disc flex-col gap-1 pl-5 text-sm text-ink">
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol key={key} className="my-1 flex list-decimal flex-col gap-1 pl-5 text-sm text-ink">
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInlineMarkdown(item)}</li>
          ))}
        </ol>
      );
    case 'blockquote':
      return (
        <blockquote
          key={key}
          className="my-2 border-l-2 border-accent pl-3 text-sm text-ink-muted"
        >
          {block.lines.map((line, lineIndex) =>
            line ? <div key={lineIndex}>{renderInlineMarkdown(line)}</div> : <br key={lineIndex} />
          )}
        </blockquote>
      );
    case 'table':
      return (
        <div key={key} className="my-2 overflow-x-auto rounded-md border border-line">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr>
                {block.headers.map((header, headerIndex) => (
                  <th
                    key={headerIndex}
                    scope="col"
                    className="border-b border-line bg-app-secondary px-2 py-1 font-semibold text-ink"
                  >
                    {renderInlineMarkdown(header)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className="border-t border-line-subtle px-2 py-1 align-top text-ink-muted"
                    >
                      {renderInlineMarkdown(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'alert':
      return (
        <div
          key={key}
          className="my-2 rounded-md border border-danger px-3 py-2 text-xs text-danger-text"
        >
          <strong>Status do sistema:</strong> {block.detail}
        </div>
      );
    default:
      return (
        <p key={key} className="my-1 text-sm leading-relaxed text-ink">
          {renderInlineMarkdown(block.text)}
        </p>
      );
  }
}

/** Renderiza os blocos do parser Markdown do chat (sem cercas de código). */
export const MarkdownBlocks: React.FC<MarkdownBlocksProps> = ({ text }) => {
  const blocks = parseMarkdownBlocks(text);
  if (blocks.length === 0) return null;
  return <>{blocks.map(renderBlock)}</>;
};
