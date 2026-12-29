import React from 'react';
import { safeHref } from './markdownInline';

export interface SourceItem {
  id?: string;
  title?: string;
  url?: string;
  mediaType?: string;
}

export interface SourcesProps {
  items: readonly SourceItem[];
  className?: string;
}

/** Lista agrupada de fontes citadas por uma resposta. */
export const Sources: React.FC<SourcesProps> = ({ items, className }) => {
  if (items.length === 0) return null;

  return (
    <section
      aria-label="Fontes consultadas"
      className={`rounded-md border border-line-subtle px-2 py-1 text-xs ${className ?? ''}`}
    >
      <h4 className="m-0 font-mono text-xs uppercase tracking-wide text-ink-subtle">Fontes</h4>
      <ol className="mt-1 flex list-decimal flex-col gap-1 pl-5 text-ink-muted">
        {items.map((item, index) => {
          const href = item.url ? safeHref(item.url) : null;
          return (
            <li key={item.id ?? index}>
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent underline underline-offset-2 hover:text-ink"
                >
                  {item.title ?? href}
                </a>
              ) : (
                <span>{item.title ?? item.mediaType ?? 'Documento'}</span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
};
