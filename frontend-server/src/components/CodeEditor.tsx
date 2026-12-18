import { useMemo, useRef } from 'react';
import { familyForPath, tokenize, type TokenKind } from '../lib/highlight';

const KIND_CLASS: Record<TokenKind, string> = {
  comment: 'italic text-[#9A948A]',
  string: 'text-[#3A7D52]',
  keyword: 'text-[#B5663F]',
  number: 'text-[#2F6285]',
  property: 'text-[#8A5A2F]',
  tag: 'text-[#B4473A]',
  heading: 'font-semibold text-[#1E1D1B]',
  meta: 'text-[#8A6A24]',
};

interface CodeEditorProps {
  path: string;
  value: string;
  onChange: (value: string) => void;
  onCaretChange: (element: HTMLTextAreaElement) => void;
  ariaLabel: string;
}

/**
 * Editor com gutter de linhas e syntax highlighting por overlay: um <pre>
 * colorido atrás de um textarea transparente com métricas idênticas.
 */
export function CodeEditor({
  path,
  value,
  onChange,
  onCaretChange,
  ariaLabel,
}: CodeEditorProps) {
  const gutterRef = useRef<HTMLPreElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);

  const tokens = useMemo(() => tokenize(value, familyForPath(path)), [value, path]);
  const lineNumbers = useMemo(
    () =>
      Array.from({ length: Math.max(1, value.split('\n').length) }, (_, index) => index + 1).join(
        '\n'
      ),
    [value]
  );

  const syncScroll = (element: HTMLTextAreaElement) => {
    if (gutterRef.current) gutterRef.current.scrollTop = element.scrollTop;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = element.scrollTop;
      highlightRef.current.scrollLeft = element.scrollLeft;
    }
  };

  return (
    <div className="flex min-h-[420px] overflow-hidden rounded-xl border border-[#E5E0D6] bg-[#FDFBF7]">
      <pre
        ref={gutterRef}
        aria-hidden="true"
        className="m-0 shrink-0 select-none overflow-hidden border-r border-[#EAE6DF] px-2 py-2 text-right font-mono text-[11.5px] leading-5 text-[#B4AEA2]"
      >
        {lineNumbers}
      </pre>
      <div className="relative min-w-0 flex-1">
        <pre
          ref={highlightRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-0 overflow-hidden px-2 py-2 font-mono text-[11.5px] leading-5 [tab-size:2]"
        >
          {tokens.map((token, index) =>
            token.kind ? (
              <span key={index} className={KIND_CLASS[token.kind]}>
                {token.text}
              </span>
            ) : (
              <span key={index}>{token.text}</span>
            )
          )}
          {'\n'}
        </pre>
        <textarea
          aria-label={ariaLabel}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onSelect={(event) => onCaretChange(event.currentTarget)}
          onClick={(event) => onCaretChange(event.currentTarget)}
          onKeyUp={(event) => onCaretChange(event.currentTarget)}
          onScroll={(event) => syncScroll(event.currentTarget)}
          wrap="off"
          spellCheck={false}
          className="relative block min-h-[420px] w-full resize-none overflow-auto bg-transparent px-2 py-2 font-mono text-[11.5px] leading-5 text-transparent caret-[#1E1D1B] [tab-size:2] focus:outline-none"
        />
      </div>
    </div>
  );
}
