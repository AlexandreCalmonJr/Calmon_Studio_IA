import React, { useEffect, useRef, useState } from 'react';

export interface MarkdownCodeBlockProps {
  code: string;
  language?: string;
  isStreaming?: boolean;
}

/**
 * Bloco de código do Markdown com rótulo de linguagem, estado de streaming e
 * cópia para a área de transferência. O `<pre>` é focável para rolagem por
 * teclado, e o botão anuncia o resultado via nome acessível.
 */
export const MarkdownCodeBlock: React.FC<MarkdownCodeBlockProps> = ({
  code,
  language = 'plaintext',
  isStreaming = false,
}) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const handleCopy = (): void => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {
        // Clipboard bloqueado pelo host: mantém o botão no estado inicial.
      });
  };

  return (
    <figure className="my-2 overflow-hidden rounded-md border border-line bg-app-secondary">
      <figcaption className="flex items-center justify-between gap-2 border-b border-line px-2 py-1">
        <span className="font-mono text-xs text-ink-muted">
          {language}
          {isStreaming ? (
            <span className="ml-2 text-accent" role="status">
              gerando…
            </span>
          ) : null}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? 'Código copiado' : 'Copiar código'}
          className="rounded-sm px-2 py-0.5 text-xs text-ink-muted hover:bg-app hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
        >
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </figcaption>
      {/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- bloco rolável precisa de foco por teclado */}
      <pre
        tabIndex={0}
        aria-label={`Bloco de código ${language}`}
        className="m-0 overflow-x-auto p-3 font-mono text-xs leading-relaxed text-ink"
      >
        <code>{code}</code>
      </pre>
      {/* eslint-enable jsx-a11y/no-noninteractive-tabindex */}
    </figure>
  );
};
