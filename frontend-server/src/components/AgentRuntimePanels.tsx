import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { Alert, Button, Card, Field, SelectInput, Spinner, Textarea } from './ui';
import {
  createAgentMemory,
  deleteAgentMemory,
  deleteAgentRoute,
  fetchAgentMemories,
  fetchAgentRoutes,
  fetchAgentVersions,
  rollbackAgent,
  runAgentPlayground,
  saveAgentRoute,
  type AgentMemoryRecord,
  type AgentPlaygroundResult,
  type AgentRouteEntry,
  type AgentVersion,
  type ModelOption,
} from '../lib/agentEditor';

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

function formatDate(value?: string): string {
  if (!value) return 'sem data';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const date = new Date(parsed);
  return `${String(date.getDate()).padStart(2, '0')} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

const memoryText = (memory: AgentMemoryRecord): string =>
  String(memory.content ?? memory.title ?? memory.summary ?? memory.id ?? '');

/** Histórico de versões do agente com rollback (`/agents/:role/versions|rollback`). */
export function AgentVersionsPanel({
  role,
  onRolledBack,
}: {
  role: string;
  onRolledBack?: (agent: unknown) => void;
}) {
  const [versions, setVersions] = useState<AgentVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [rollingBack, setRollingBack] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!role) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError('');
    try {
      const loaded = await fetchAgentVersions(role);
      if (seq !== requestSeq.current) return;
      setVersions(loaded);
    } catch (reason) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(reason, 'Falha ao carregar o histórico de versões.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    void load();
  }, [load]);

  const rollback = async (version: number) => {
    if (rollingBack !== null) return;
    if (
      !window.confirm(
        `Restaurar a versão v${version}? A versão atual continua no histórico como uma nova entrada.`
      )
    ) {
      return;
    }
    setRollingBack(version);
    setError('');
    setNotice('');
    try {
      const restored = await rollbackAgent(role, version);
      setNotice(`Rollback para v${version} concluído (agora v${restored.version ?? '?'}).`);
      await load();
      onRolledBack?.(restored);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao restaurar a versão.'));
    } finally {
      setRollingBack(null);
    }
  };

  return (
    <Card title="Versões do Agente" description="Histórico de alterações com rollback">
      {loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-6 text-[12px] text-[#7A756C]">
          <Spinner label="Carregando versões" /> Carregando versões…
        </div>
      ) : error ? (
        <Alert tone="danger" title="Falha no histórico de versões">
          {error}
          <button type="button" onClick={() => void load()} className="mt-1.5 block text-[10.5px] underline">
            Tentar novamente
          </button>
        </Alert>
      ) : versions.length === 0 ? (
        <p className="m-0 text-[11.5px] text-[#8C877E]">Nenhuma versão registrada ainda.</p>
      ) : (
        <ul className="m-0 flex max-h-[240px] list-none flex-col gap-1 overflow-y-auto p-0 thin-scroll">
          {versions.map((item) => (
            <li
              key={`${item.version}-${item.created_at ?? ''}`}
              className="flex items-center justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2"
            >
              <div className="min-w-0">
                <p className="m-0 truncate text-[11.5px] font-medium text-[#1E1D1B]">
                  v{item.version} {item.summary ? `· ${item.summary}` : ''}
                </p>
                <p className="m-0 text-[10px] text-[#8C877E]">{formatDate(item.created_at)}</p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                icon={<RotateCcw className="h-3 w-3" />}
                disabled={rollingBack !== null}
                onClick={() => void rollback(item.version)}
              >
                {rollingBack === item.version ? 'Restaurando…' : 'Restaurar'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {notice ? <p className="m-0 mt-2 text-[10.5px] text-[#3A7D52]">{notice}</p> : null}
    </Card>
  );
}

/** Memórias persistidas do agente (`/agents/:role/memories`). */
export function AgentMemoriesPanel({ role }: { role: string }) {
  const [memories, setMemories] = useState<AgentMemoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!role) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError('');
    try {
      const list = await fetchAgentMemories(role);
      if (seq !== requestSeq.current) return;
      setMemories(list);
    } catch (reason) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(reason, 'Falha ao carregar as memórias do agente.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    const content = draft.trim();
    if (!content || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const created = await createAgentMemory(role, { content, source: 'manual_ui' });
      setMemories((prev) => [created, ...prev]);
      setDraft('');
      setNotice('Memória adicionada.');
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao adicionar a memória.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (memory: AgentMemoryRecord) => {
    if (deletingId) return;
    if (!window.confirm('Excluir esta memória do agente?')) return;
    setDeletingId(memory.id);
    setError('');
    setNotice('');
    try {
      await deleteAgentMemory(role, memory.id);
      setMemories((prev) => prev.filter((item) => item.id !== memory.id));
      setNotice('Memória removida.');
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao remover a memória.'));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Card title="Memórias do Agente" description="Contexto acumulado entre execuções">
      <Textarea
        aria-label="Nova memória do agente"
        rows={2}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="O que o agente deve lembrar nas próximas execuções…"
        className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 text-[11.5px]"
      />
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="text-[10px] text-[#8C877E]">{draft.length} caracteres</span>
        <Button size="sm" variant="primary" onClick={() => void add()} disabled={!draft.trim() || saving}>
          {saving ? 'Adicionando…' : 'Adicionar memória'}
        </Button>
      </div>

      {loading ? (
        <div role="status" className="mt-2 flex items-center justify-center gap-2 py-4 text-[12px] text-[#7A756C]">
          <Spinner label="Carregando memórias" /> Carregando memórias…
        </div>
      ) : error ? (
        <Alert tone="danger" title="Falha nas memórias do agente" className="mt-2">
          {error}
        </Alert>
      ) : memories.length === 0 ? (
        <p className="m-0 mt-2 text-[11.5px] text-[#8C877E]">Nenhuma memória registrada.</p>
      ) : (
        <ul className="m-0 mt-2 flex max-h-[220px] list-none flex-col gap-1 overflow-y-auto p-0 thin-scroll">
          {memories.map((memory) => (
            <li
              key={memory.id}
              className="flex items-start justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2"
            >
              <div className="min-w-0">
                <p className="m-0 break-words text-[11px] leading-snug text-[#2C2A27]">
                  {memoryText(memory)}
                </p>
                <p className="m-0 mt-0.5 text-[9.5px] text-[#8C877E]">
                  {formatDate(memory.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void remove(memory)}
                disabled={deletingId !== null}
                aria-label={`Excluir memória ${memory.id}`}
                className="shrink-0 rounded-md p-0.5 text-[#8C877E] hover:bg-[#F3F0EA] hover:text-[#B4473A] disabled:opacity-50"
              >
                {deletingId === memory.id ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {notice ? <p className="m-0 mt-2 text-[10.5px] text-[#3A7D52]">{notice}</p> : null}
    </Card>
  );
}

/** Teste rápido do prompt de sistema (`POST /agents/:role/playground`). */
export function AgentPlaygroundPanel({ role }: { role: string }) {
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<AgentPlaygroundResult | null>(null);
  const [error, setError] = useState('');

  const run = async () => {
    const text = prompt.trim();
    if (!text || running) return;
    setRunning(true);
    setError('');
    setResult(null);
    try {
      setResult(await runAgentPlayground(role, text));
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao executar o playground.'));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card title="Playground do Agente" description="Teste o prompt de sistema antes de publicar">
      <Textarea
        aria-label="Prompt do playground"
        rows={3}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        placeholder="Ex.: Explique em uma frase o que você faz."
        className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 text-[11.5px]"
      />
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="text-[10px] text-[#8C877E]">
          {result
            ? `${result.model_used ?? 'modelo'} • ${result.latency_ms ?? 0}ms`
            : 'Usa o provedor ativo do roteador híbrido'}
        </span>
        <Button
          size="sm"
          variant="primary"
          icon={<Play className="h-3 w-3" />}
          onClick={() => void run()}
          disabled={!prompt.trim() || running}
        >
          {running ? 'Executando…' : 'Executar'}
        </Button>
      </div>
      {error ? (
        <Alert tone="danger" title="Falha no playground" className="mt-2">
          {error}
        </Alert>
      ) : null}
      {result ? (
        <div className="mt-2 rounded-xl border border-[#E5E0D6] bg-[#FDFBF7] px-3 py-2">
          <p className="m-0 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[#2C2A27]">
            {result.response}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

/**
 * Rota de modelo exclusiva do agente (`/agent-routes/:role`).
 *
 * Escreve apenas na rota do agente: o modelo padrão global do gateway
 * (`/models/hybrid-config`) não é tocado por este painel.
 */
export function AgentModelRoutePanel({
  role,
  modelOptions,
}: {
  role: string;
  modelOptions: ModelOption[];
}) {
  const [routes, setRoutes] = useState<AgentRouteEntry[]>([]);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!role) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError('');
    try {
      const data = await fetchAgentRoutes();
      if (seq !== requestSeq.current) return;
      const list = Array.isArray(data.routes) ? data.routes : [];
      setRoutes(list);
      setSelected(list.find((route) => route.agent_role === role)?.model ?? '');
    } catch (reason) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(reason, 'Falha ao carregar as rotas de modelo.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    void load();
  }, [load]);

  const currentRoute = routes.find((route) => route.agent_role === role) ?? null;
  const dirty = (currentRoute?.model ?? '') !== selected;

  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (selected) {
        await saveAgentRoute(role, selected);
        setNotice(`Rota deste agente definida para ${selected}.`);
      } else {
        await deleteAgentRoute(role);
        setNotice('Rota removida: o agente volta a herdar o padrão do gateway.');
      }
      await load();
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao salvar a rota de modelo.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Roteamento de Modelo" description="Modelo usado só por este agente">
      {loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-6 text-[12px] text-[#7A756C]">
          <Spinner label="Carregando rotas" /> Carregando rotas…
        </div>
      ) : error ? (
        <Alert tone="danger" title="Falha nas rotas de modelo">
          {error}
          <button type="button" onClick={() => void load()} className="mt-1.5 block text-[10.5px] underline">
            Tentar novamente
          </button>
        </Alert>
      ) : (
        <>
          <Field
            label="Modelo da rota"
            htmlFor="agent-route-model"
            hint="Sobrepõe o modelo preferido apenas para este agente. O padrão global do gateway não é alterado."
          >
            <SelectInput
              id="agent-route-model"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              disabled={saving}
            >
              <option value="">Herdar padrão do gateway</option>
              {modelOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectInput>
          </Field>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[10.5px] text-[#8C877E]">
              {currentRoute
                ? `Rota atual: ${currentRoute.model}${currentRoute.updated_at ? ` • ${formatDate(currentRoute.updated_at)}` : ''}`
                : 'Sem rota própria (herda o gateway)'}
            </span>
            <Button size="sm" variant="primary" onClick={() => void save()} disabled={!dirty || saving}>
              {saving ? 'Salvando…' : 'Salvar rota'}
            </Button>
          </div>
          {notice ? <p className="m-0 mt-1.5 text-[10.5px] text-[#3A7D52]">{notice}</p> : null}
        </>
      )}
    </Card>
  );
}
