/**
 * Renderizador de markdown leve para as respostas do chat.
 *
 * Sem dependência externa: cobre o que o assistente realmente emite (parágrafos,
 * listas, títulos, negrito/itálico, inline code, links e blocos de código) e usa
 * o tokenizador do editor (`lib/highlight`) para colorir o código.
 */
import { Fragment, type ReactNode } from 'react';
import { familyForPath, tokenize, type LanguageFamily, type TokenKind } from '../lib/highlight';

const TOKEN_CLASS: Record<TokenKind, string> = {
  comment: 'text-[#8C877E] italic',
  string: 'text-[#3A7D52]',
  keyword: 'text-[#B5663F]',
  number: 'text-[#2F6285]',
  property: 'text-[#6F5B8E]',
  tag: 'text-[#B4473A]',
  heading: 'text-[#1E1D1B] font-semibold',
  meta: 'text-[#8A6A24]',
};

/** `ts`/`py`/`rust`… → família do tokenizador (via extensão). */
function familyForLanguage(language: string): LanguageFamily {
  const clean = language.trim().toLowerCase();
  if (!clean || clean === 'text' || clean === 'txt') return 'text';
  return familyForPath(`arquivo.${clean}`);
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|_[^_]+_|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-i${index}`;
    if (token.startsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-[#F3F0EA] px-1 py-0.5 font-mono text-[12px] text-[#B5663F]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('![')) {
      // Mídia inline: ![alt](src) vira imagem, vídeo ou áudio conforme a extensão.
      const media = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(token);
      const src = media?.[2] ?? '';
      const alt = media?.[1] || 'mídia gerada';
      if (/\.(mp4|webm|mov|mkv|ogv)(\?|#|$)/i.test(src)) {
        nodes.push(
          <video
            key={key}
            controls
            src={src}
            className="my-1 max-h-[320px] w-full rounded-xl border border-[#EAE6DF] bg-black"
          />
        );
      } else if (/\.(mp3|wav|ogg|m4a|oga)(\?|#|$)/i.test(src)) {
        nodes.push(<audio key={key} controls src={src} className="my-1 w-full" />);
      } else {
        nodes.push(
          <img
            key={key}
            src={src}
            alt={alt}
            loading="lazy"
            className="my-1 max-h-[320px] w-full rounded-xl border border-[#EAE6DF] bg-white object-contain"
          />
        );
      }
    } else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const href = link?.[2] ?? '';
      if (/\.(mp4|webm|mov|mkv|ogv)(\?|#|$)/i.test(href)) {
        nodes.push(
          <video
            key={key}
            controls
            src={href}
            className="my-1 max-h-[320px] w-full rounded-xl border border-[#EAE6DF] bg-black"
          />
        );
      } else if (/\.(mp3|wav|ogg|m4a|oga)(\?|#|$)/i.test(href)) {
        nodes.push(<audio key={key} controls src={href} className="my-1 w-full" />);
      } else {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="text-[#B4765A] underline underline-offset-2"
          >
            {link?.[1]}
          </a>
        );
      }
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = match.index + token.length;
    index += 1;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const splitPipeRow = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());

const isTableSeparator = (line: string): boolean =>
  /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);

function renderTable(rows: string[][], key: string): ReactNode {
  const [head, ...body] = rows;
  return (
    <div
      key={key}
      className="my-1 overflow-x-auto rounded-xl border border-[#EAE6DF] thin-scroll"
    >
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="bg-[#F6F3EC] text-[11.5px] text-[#6E6A63]">
          <tr>
            {head.map((cell, index) => (
              <th key={index} scope="col" className="px-3 py-1.5 font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EFECE5]">
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-3 py-1.5 text-[#2C2A27]">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderTextSegment(segment: string, keyPrefix: string): ReactNode[] {
  const lines = segment.split('\n');
  const nodes: ReactNode[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const key = `${keyPrefix}-l${index}`;
    const trimmed = line.trim();

    // Tabela markdown: linha com `|` seguida do separador `| --- |`.
    if (
      trimmed.includes('|') &&
      index + 1 < lines.length &&
      isTableSeparator(lines[index + 1])
    ) {
      const rows: string[][] = [splitPipeRow(trimmed)];
      index += 2;
      while (index < lines.length && lines[index].trim().includes('|')) {
        rows.push(splitPipeRow(lines[index]));
        index += 1;
      }
      index -= 1;
      nodes.push(renderTable(rows, key));
      continue;
    }

    if (!trimmed) {
      nodes.push(<div key={key} className="h-1.5" aria-hidden="true" />);
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      nodes.push(<hr key={key} className="my-1 border-[#EAE6DF]" />);
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) {
      nodes.push(
        <p key={key} className="m-0 mt-1 text-[13.5px] font-semibold text-[#1E1D1B]">
          {renderInline(heading[2], key)}
        </p>
      );
      continue;
    }

    const bullet = /^[-*•]\s+(.*)$/.exec(trimmed);
    if (bullet) {
      nodes.push(
        <div key={key} className="flex gap-2 text-[13.5px] leading-relaxed">
          <span className="select-none text-[#8C877E]">•</span>
          <span>{renderInline(bullet[1], key)}</span>
        </div>
      );
      continue;
    }

    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(trimmed);
    if (numbered) {
      nodes.push(
        <div key={key} className="flex gap-2 text-[13.5px] leading-relaxed">
          <span className="select-none text-[#8C877E]">{numbered[1]}.</span>
          <span>{renderInline(numbered[2], key)}</span>
        </div>
      );
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      nodes.push(
        <p
          key={key}
          className="m-0 border-l-2 border-[#E5E0D6] pl-2.5 text-[13px] italic text-[#6E6A63]"
        >
          {renderInline(quote[1], key)}
        </p>
      );
      continue;
    }

    nodes.push(
      <p key={key} className="m-0 text-[13.5px] leading-relaxed">
        {renderInline(line, key)}
      </p>
    );
  }

  return nodes;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const tokens = tokenize(code, familyForLanguage(language));
  return (
    <div className="overflow-hidden rounded-xl border border-[#EAE6DF] bg-[#FDFBF7]">
      {language ? (
        <div className="border-b border-[#EAE6DF] px-3 py-1 text-[10.5px] uppercase tracking-wide text-[#8C877E]">
          {language}
        </div>
      ) : null}
      <pre className="m-0 overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-[#1E1D1B]">
        <code>
          {tokens.map((token, index) =>
            token.kind ? (
              <span key={index} className={TOKEN_CLASS[token.kind]}>
                {token.text}
              </span>
            ) : (
              <Fragment key={index}>{token.text}</Fragment>
            )
          )}
        </code>
      </pre>
    </div>
  );
}

/** Markdown do assistente: blocos de código + formatação inline/por linha. */
export function MarkdownMessage({ content }: { content: string }) {
  const blocks: ReactNode[] = [];
  const fence = /```([\w+-]*)\r?\n?([\s\S]*?)```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = fence.exec(content))) {
    if (match.index > last) {
      blocks.push(...renderTextSegment(content.slice(last, match.index), `t${index}`));
    }
    blocks.push(
      <CodeBlock key={`c${index}`} language={match[1]} code={match[2].replace(/\n$/, '')} />
    );
    last = match.index + match[0].length;
    index += 1;
  }
  if (last < content.length) {
    blocks.push(...renderTextSegment(content.slice(last), `t${index}`));
  }

  return <div className="flex flex-col gap-1">{blocks}</div>;
}
