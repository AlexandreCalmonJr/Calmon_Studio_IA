import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RefreshCw } from 'lucide-react';
import {
  execSandboxCommand,
  fetchSandboxSessions,
  type SandboxDiagnostics,
  type SandboxSession,
} from '../lib/files';
import { Alert, Badge, Button, Spinner, TextInput } from './ui';

type Entry =
  | { kind: 'session'; session: SandboxSession }
  | { kind: 'local'; id: string; command: string; output: string; tone: 'muted' | 'error' };

const STATUS_TONE = {
  completed: 'success',
  failed: 'danger',
  timeout: 'warning',
  blocked: 'warning',
} as const;

const shortCwd = (path?: string): string => {
  if (!path) return '.';
  const parts = path.replace(/\//g, '\\').split('\\').filter(Boolean);
  if (parts.length <= 2) return parts.join('\\') || '.';
  return `…\\${parts.slice(-2).join('\\')}`;
};

const BUILT_INS = 'help, clear, history, pwd';

/** Terminal do sandbox com prompt, histórico, autocompletar e execução real. */
export function SandboxTerminal({ focusSignal = 0 }: { focusSignal?: number }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [diagnostics, setDiagnostics] = useState<SandboxDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [command, setCommand] = useState('');
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchSandboxSessions();
      setEntries(
        [...(data.sessions ?? [])]
          .reverse()
          .map((session) => ({ kind: 'session' as const, session }))
      );
      setDiagnostics(data.diagnostics ?? null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o sandbox.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (focusSignal > 0) inputRef.current?.focus();
  }, [focusSignal]);

  useEffect(() => {
    const element = outputRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [entries, running]);

  const prompt = `${shortCwd(diagnostics?.workspace_root)}>`;
  const sessionCount = entries.filter((entry) => entry.kind === 'session').length;

  const pushLocal = (raw: string, output: string, tone: 'muted' | 'error' = 'muted') => {
    setEntries((prev) => [
      ...prev,
      { kind: 'local', id: `local_${Date.now()}_${prev.length}`, command: raw, output, tone },
    ]);
  };

  const submit = async () => {
    const raw = command.trim();
    if (!raw || running) return;
    setHistory((prev) => [raw, ...prev].slice(0, 50));
    setHistoryIndex(-1);
    setCommand('');

    if (raw === 'clear' || raw === 'cls') {
      setEntries([]);
      return;
    }
    if (raw === 'help') {
      pushLocal(raw, `Built-ins: ${BUILT_INS}. Outros comandos vão para o sandbox (allowlist do backend).`);
      return;
    }
    if (raw === 'history') {
      pushLocal(
        raw,
        history.length === 0
          ? 'sem histórico'
          : history.map((item, index) => `${String(index + 1).padStart(2, ' ')}  ${item}`).join('\n')
      );
      return;
    }
    if (raw === 'pwd') {
      pushLocal(raw, diagnostics?.workspace_root ?? 'indisponível');
      return;
    }
    if (raw.split(/\s+/)[0] === 'cd') {
      pushLocal(raw, 'O sandbox executa cada comando isolado; cd não persiste entre comandos.');
      return;
    }

    const parts = raw.split(/\s+/).filter(Boolean);
    setRunning(true);
    setError(null);
    try {
      const [executable, ...args] = parts;
      const result = await execSandboxCommand(executable, args);
      if (result.session) {
        const session = result.session;
        setEntries((prev) => [...prev, { kind: 'session', session }]);
      }
      if (!result.allowed) setError(result.reason || 'Comando bloqueado pela allowlist do sandbox.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao executar no sandbox.');
    } finally {
      setRunning(false);
    }
  };

  const navigateHistory = (direction: 'up' | 'down') => {
    if (history.length === 0) return;
    const next =
      direction === 'up'
        ? Math.min(history.length - 1, historyIndex + 1)
        : Math.max(-1, historyIndex - 1);
    setHistoryIndex(next);
    setCommand(next === -1 ? '' : history[next]);
  };

  const complete = () => {
    const tokens = command.split(' ');
    const last = tokens[tokens.length - 1] ?? '';
    const candidates = (diagnostics?.allowlisted_binaries ?? []).filter((binary) =>
      binary.startsWith(last)
    );
    if (candidates.length === 1) {
      tokens[tokens.length - 1] = candidates[0];
      setCommand(tokens.join(' '));
    } else if (candidates.length > 1) {
      pushLocal(command, candidates.join('  '));
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-[#9A948A]">
          {diagnostics?.driver_label ?? 'execução confinada'} · {sessionCount} comando(s)
        </span>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Atualizar histórico do sandbox"
          disabled={loading}
          onClick={() => void load()}
          icon={<RefreshCw size={12} aria-hidden="true" />}
        />
      </div>

      <div className="flex flex-col overflow-hidden rounded-lg border border-[#EAE6DF] bg-[#FDFBF7]">
        <div
          ref={outputRef}
          className="max-h-[260px] min-h-[120px] overflow-y-auto thin-scroll p-2 font-mono text-[11px]"
          role="log"
          aria-label="Saída do terminal do sandbox"
          aria-live="polite"
        >
          {loading ? (
            <span className="inline-flex items-center gap-1.5 text-[#8C877E]">
              <Spinner label="Carregando sandbox" className="h-3 w-3" /> Carregando…
            </span>
          ) : entries.length === 0 ? (
            <span className="text-[#8C877E]">
              Terminal pronto. Digite um comando permitido abaixo (help mostra os built-ins).
            </span>
          ) : (
            entries.map((entry) =>
              entry.kind === 'local' ? (
                <div key={entry.id} className="border-b border-[#EFECE5] py-1.5 last:border-0">
                  <div className="break-all text-[#1E1D1B]">
                    <span className="text-[#3A7D52]">{prompt} </span>
                    {entry.command}
                  </div>
                  <pre
                    className={`m-0 whitespace-pre-wrap ${
                      entry.tone === 'error' ? 'text-[#B4473A]' : 'text-[#4A4640]'
                    }`}
                  >
                    {entry.output}
                  </pre>
                </div>
              ) : (
                <div
                  key={entry.session.id}
                  className="border-b border-[#EFECE5] py-1.5 last:border-0"
                >
                  <div className="break-all text-[#1E1D1B]">
                    <span className="text-[#3A7D52]">{prompt} </span>
                    {entry.session.command}
                  </div>
                  {entry.session.stdout_excerpt ? (
                    <pre className="m-0 whitespace-pre-wrap text-[#4A4640]">
                      {entry.session.stdout_excerpt.slice(0, 400)}
                    </pre>
                  ) : null}
                  {entry.session.stderr_excerpt ? (
                    <pre className="m-0 whitespace-pre-wrap text-[#B4473A]">
                      {entry.session.stderr_excerpt.slice(0, 400)}
                    </pre>
                  ) : null}
                  <div className="flex items-center gap-2 text-[10px] text-[#9A948A]">
                    <Badge tone={STATUS_TONE[entry.session.status] ?? 'neutral'}>
                      {entry.session.status}
                    </Badge>
                    <span>
                      {entry.session.duration_ms ?? 0} ms
                      {entry.session.exit_code !== null && entry.session.exit_code !== undefined
                        ? ` · exit ${entry.session.exit_code}`
                        : ''}
                    </span>
                  </div>
                </div>
              )
            )
          )}
          {running ? (
            <div className="flex items-center gap-1.5 py-1 text-[#8C877E]">
              <Spinner label="Executando" className="h-3 w-3" /> executando…
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5 border-t border-[#EAE6DF] bg-white px-2 py-1.5">
          <span className="shrink-0 font-mono text-[11px] text-[#3A7D52]">{prompt}</span>
          <TextInput
            ref={inputRef}
            value={command}
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
              if (event.key === 'Tab') {
                event.preventDefault();
                complete();
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                navigateHistory('up');
              }
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                navigateHistory('down');
              }
            }}
            placeholder="digite um comando…"
            aria-label="Comando para o sandbox"
            className="h-7 border-0 bg-transparent px-0 font-mono text-[11.5px] focus:border-0"
          />
          <Button
            variant="primary"
            size="sm"
            disabled={running || !command.trim()}
            onClick={() => void submit()}
            icon={
              running ? (
                <Spinner label="Executando" className="h-3 w-3" />
              ) : (
                <Play size={11} aria-hidden="true" />
              )
            }
          >
            Rodar
          </Button>
        </div>
      </div>

      {error ? (
        <Alert tone="warning" title="Sandbox">
          {error}
        </Alert>
      ) : null}

      <p className="m-0 text-[10.5px] text-[#9A948A]">
        Executa no sandbox confinado do cérebro, sujeito à allowlist do backend (requer
        administrador).{' '}
        {diagnostics?.allowlisted_binaries?.length
          ? `Permitidos: ${diagnostics.allowlisted_binaries.slice(0, 8).join(', ')}${
              diagnostics.allowlisted_binaries.length > 8 ? '…' : ''
            }`
          : ''}
      </p>
    </div>
  );
}
