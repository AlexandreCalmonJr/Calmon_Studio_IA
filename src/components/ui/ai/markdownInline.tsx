import React from 'react';

const ALLOWED_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * Só devolve href para esquemas seguros: a saída do modelo pode conter
 * `javascript:`/`data:` e um clique executaria código.
 */
export function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value, 'https://calmon.invalid');
    if (!ALLOWED_LINK_PROTOCOLS.has(url.protocol)) return null;
    return value;
  } catch {
    return null;
  }
}

const TOKEN_SOURCE =
  /(`[^`]+`|\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;

const inlineCodeClass =
  'rounded-sm border border-line bg-app-secondary px-1 py-0.5 font-mono text-xs text-ink';
const linkClass = 'text-accent underline underline-offset-2 hover:text-ink';

/** Parser inline mínimo: código, ênfase, negrito e links seguros. */
export function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokenRegex = new RegExp(TOKEN_SOURCE.source, 'g');
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
    const token = match[0];

    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={`code-${match.index}`} className={inlineCodeClass}>
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('***') && token.endsWith('***')) {
      parts.push(
        <strong key={`bold-italic-${match.index}`} className="font-semibold text-ink">
          <em>{token.slice(3, -3)}</em>
        </strong>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`bold-${match.index}`} className="font-semibold text-ink">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={`italic-${match.index}`}>{token.slice(1, -1)}</em>);
    } else {
      const linkMatch = token.match(/\[([^\]]+)\]\(([^)]+)\)/);
      const href = linkMatch ? safeHref(linkMatch[2]) : null;
      if (linkMatch && href) {
        parts.push(
          <a
            key={`link-${match.index}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            {linkMatch[1]}
          </a>
        );
      } else if (linkMatch) {
        parts.push(
          <span key={`link-blocked-${match.index}`} title="Link bloqueado por segurança">
            {linkMatch[1]} ({linkMatch[2]})
          </span>
        );
      } else {
        parts.push(token);
      }
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}
