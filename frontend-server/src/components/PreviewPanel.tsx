import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Terminal } from 'lucide-react';
import { projectPreviewUrl } from '../lib/files';
import { instrumentPreviewHtml, PREVIEW_CONSOLE_MARKER } from '../lib/previewConsole';
import { PreviewConsole, type ConsoleMessage } from './PreviewConsole';
import { SandboxTerminal } from './SandboxTerminal';
import { Alert, Button, TextInput } from './ui';

export type RightTab = 'preview' | 'console';

const TABS: Array<{ id: RightTab; label: string }> = [
  { id: 'preview', label: 'Visualização' },
  { id: 'console', label: 'Console' },
];

/**
 * Painel direito do Estúdio: preview real do projeto (iframe instrumentado),
 * console no estilo do navegador e o terminal do sandbox empilhado embaixo.
 */
export function PreviewPanel({
  projectId,
  tab,
  onTabChange,
  terminalFocusSignal = 0,
}: {
  projectId: string;
  tab: RightTab;
  onTabChange: (tab: RightTab) => void;
  terminalFocusSignal?: number;
}) {
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConsoleMessage[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [customUrl, setCustomUrl] = useState<string | null>(null);
  const [customKey, setCustomKey] = useState(0);
  const [urlDraft, setUrlDraft] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const counter = useRef(0);

  const url = projectPreviewUrl(projectId);
  const absoluteUrl =
    typeof window === 'undefined' ? url : new URL(url, window.location.origin).toString();

  useEffect(() => {
    setUrlDraft(absoluteUrl);
    setCustomUrl(null);
    setUrlError(null);
  }, [absoluteUrl]);

  const openUrl = () => {
    const value = urlDraft.trim();
    if (!/^https?:\/\//i.test(value)) {
      setUrlError('Use uma URL http(s) completa.');
      return;
    }
    setUrlError(null);
    setMessages([]);
    setCustomUrl(value === absoluteUrl ? null : value);
    setCustomKey((key) => key + 1);
  };

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    fetch(url, { credentials: 'include' })
      .then((response) => {
        if (!response.ok) throw new Error(`O servidor respondeu ${response.status}.`);
        return response.text();
      })
      .then((source) => {
        if (!cancelled) setPreviewHtml(instrumentPreviewHtml(source, absoluteUrl));
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Falha ao carregar o preview.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [url, absoluteUrl, reloadKey]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data[PREVIEW_CONSOLE_MARKER] !== true) return;
      counter.current += 1;
      setMessages((prev) => [
        ...prev.slice(-199),
        {
          id: counter.current,
          level: String(data.level ?? 'log'),
          text: String(data.text ?? ''),
          at: new Date().toLocaleTimeString('pt-BR'),
        },
      ]);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    setMessages([]);
    setReloadKey(0);
    setPreviewHtml(null);
  }, [projectId]);

  return (
    <div className="flex min-h-0 min-w-0 flex-col bg-white">
      <div
        role="tablist"
        aria-label="Painel de execução"
        className="flex items-center gap-1 border-b border-[#EAE6DF] px-1.5 py-1.5"
      >
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => onTabChange(item.id)}
            className={`shrink-0 cursor-pointer rounded-lg px-2.5 py-1 text-[11.5px] transition-colors ${
              tab === item.id
                ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                : 'text-[#6E6A63] hover:bg-[#F3F0EA]'
            }`}
          >
            {item.label}
            {item.id === 'console' && messages.length > 0 ? ` (${messages.length})` : ''}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-2 p-3">
        {tab === 'preview' ? (
          <>
            <div className="flex items-center gap-1.5">
              <TextInput
                value={urlDraft}
                onChange={(event) => setUrlDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') openUrl();
                }}
                aria-label="URL da pré-visualização"
                className="h-8 text-[11.5px]"
              />
              <Button variant="secondary" size="sm" onClick={openUrl}>
                Abrir
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Recarregar pré-visualização"
                onClick={() => {
                  setMessages([]);
                  if (customUrl) setCustomKey((key) => key + 1);
                  else setReloadKey((value) => value + 1);
                }}
                icon={<RefreshCw size={13} aria-hidden="true" />}
              />
            </div>
            {urlError ? (
              <p role="alert" className="m-0 text-[11px] text-[#B4473A]">
                {urlError}
              </p>
            ) : null}
            {loadError ? (
              <Alert tone="danger" title="Preview indisponível">
                {loadError}
              </Alert>
            ) : null}
          </>
        ) : customUrl ? (
          <Alert tone="info" title="Console indisponível nesta URL">
            A captura de console existe só no preview instrumentado do projeto (mesma origem).
            Volte à URL do projeto para ver as mensagens.
          </Alert>
        ) : (
          <PreviewConsole messages={messages} onClear={() => setMessages([])} />
        )}

        {customUrl ? (
          <iframe
            key={`custom-${customKey}`}
            src={customUrl}
            title="Pré-visualização por URL"
            className={`w-full rounded-lg border border-[#EAE6DF] bg-white ${
              tab === 'preview' ? 'h-[320px]' : 'hidden'
            }`}
          />
        ) : previewHtml ? (
          <iframe
            key={`${projectId}-${reloadKey}`}
            srcDoc={previewHtml}
            title="Pré-visualização do projeto"
            className={`w-full rounded-lg border border-[#EAE6DF] bg-white ${
              tab === 'preview' ? 'h-[320px]' : 'hidden'
            }`}
          />
        ) : null}
      </div>

      <div className="border-t border-[#EAE6DF] p-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#9A948A]">
          <Terminal size={11} aria-hidden="true" />
          Terminal · sandbox
        </div>
        <SandboxTerminal focusSignal={terminalFocusSignal} />
      </div>
    </div>
  );
}
