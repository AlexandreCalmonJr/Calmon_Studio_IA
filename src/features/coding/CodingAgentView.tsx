import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
    Download,
  FolderGit2,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  CodingEvent,
  CodingModeInfo,
  CodingToolInfo,
  clearCodingMessages,
  decideCodingApproval,
  fetchCodingMessages,
  fetchCodingTools,
  reloadMcpServers,
  runCodingAgentStream,
} from '../../services/api';
import { fetchWorkspaceProjects } from '../../services/api';
import { notify } from '../../shared/common/Toast';
import { DiffViewer } from '../../shared/common/DiffViewer';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';
import { getAccountStorageKey } from '../../services/security/accountScope';
import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';
import { getOperationLabel, getProjectTypeLabel, getRiskLabel, getToolLabel } from '../../types';
import { IdeWorkspacePanel } from './IdeWorkspacePanel';
import { PageHeader } from '../../shared/layout/PageHeader';
import { Button } from '../../components/ui';

type Mode = 'plan' | 'ask' | 'auto';

interface Entry {
  id: string;
  kind: 'user' | 'assistant' | 'tool' | 'error' | 'info';
  text: string;
  callId?: string;
  name?: string;
  risk?: string;
  success?: boolean;
  denied?: boolean;
  args?: Record<string, unknown>;
  timestamp: string;
}

interface PendingApproval {
  id: string;
  operation: string;
  impact_summary: string;
  affected_resources: string[];
  proposed_diff?: string;
  reversible?: boolean;
  risk?: string;
}

const now = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const newSessionId = () => `coding_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const newEntryId = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const readAccountSetting = (key: string): string | null => {
  try {
    return localStorage.getItem(getAccountStorageKey(key));
  } catch {
    return null;
  }
};

const writeAccountSetting = (key: string, value: string | null) => {
  try {
    const storageKey = getAccountStorageKey(key);
    if (value === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, value);
  } catch {
    // As preferências locais não impedem a utilização da sessão atual.
  }
};

const getInitialMode = (): Mode => {
  const saved = readAccountSetting('calmon_coding_mode');
  return saved === 'plan' || saved === 'ask' || saved === 'auto' ? saved : 'ask';
};

const RISK_COLORS: Record<string, string> = {
  read: '#34d399',
  write: 'var(--warning-color)',
  exec: '#f87171',
};

export const CodingAgentView: React.FC = () => {
  const [projects, setProjects] = useState<any[]>([]);
  const [projectId, setProjectId] = useState<string>(() => readAccountSetting('calmon_coding_project') || '');
  const [mode, setMode] = useState<Mode>(getInitialMode);
  const [model, setModel] = useState<string>(() => readAccountSetting('calmon_coding_model') || '');
  const [sessionId, setSessionId] = useState<string>(() => {
    const saved = readAccountSetting('calmon_coding_session');
    if (saved) return saved;
    const created = newSessionId();
    writeAccountSetting('calmon_coding_session', created);
    return created;
  });
  const [tools, setTools] = useState<CodingToolInfo[]>([]);
  const [modes, setModes] = useState<CodingModeInfo[]>([]);
  const [provider, setProvider] = useState<{ name: string; model: string; error?: string } | null>(null);
  const [showTools, setShowTools] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [prompt, setPrompt] = useState('');

  useEffect(() => {
    try {
      setPrompt(window.localStorage.getItem(`calmon_coding_draft_${sessionId}`) || '');
    } catch {
      setPrompt('');
    }
  }, [sessionId]);

  useEffect(() => {
    try {
      const key = `calmon_coding_draft_${sessionId}`;
      if (prompt.trim()) window.localStorage.setItem(key, prompt);
      else window.localStorage.removeItem(key);
    } catch {
      // localStorage indisponível/quota
    }
  }, [prompt, sessionId]);
  const [running, setRunning] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [canUseCoding, setCanUseCoding] = useState(false);
  const [canClearHistory, setCanClearHistory] = useState(false);
  const [canDecideApproval, setCanDecideApproval] = useState(false);
  const [canReloadMcp, setCanReloadMcp] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [activeSurface, setActiveSurface] = useState<'ide' | 'terminal'>('ide');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${API_BASE}/auth/me`)
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (cancelled) return;
        const human = principal?.kind === 'human';
        const admin = human && principal?.role === 'admin';
        const developer = human && principal?.role === 'developer';
        setCanUseCoding(admin || developer);
        setCanClearHistory(admin || developer);
        setCanDecideApproval((admin || developer) || (principal?.kind === 'device' && Boolean(principal?.scopes?.includes('approvals:decide'))));
        setCanReloadMcp(admin);
        setRoleLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setCanUseCoding(false);
          setCanClearHistory(false);
          setCanDecideApproval(false);
          setCanReloadMcp(false);
          setRoleLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    writeAccountSetting('calmon_coding_session', sessionId);
  }, [sessionId]);
  useEffect(() => {
    writeAccountSetting('calmon_coding_mode', mode);
  }, [mode]);
  useEffect(() => {
    writeAccountSetting('calmon_coding_project', projectId || null);
  }, [projectId]);
  useEffect(() => {
    writeAccountSetting('calmon_coding_model', model || null);
  }, [model]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [entries, pendingApproval, running]);

  useEffect(() => {
    (async () => {
      try {
        const [projectsResult, toolsResult] = await Promise.allSettled([
          fetchWorkspaceProjects(),
          fetchCodingTools(),
        ]);
        if (projectsResult.status === 'fulfilled') {
          const projectsData = projectsResult.value;
          setProjects(projectsData);
          // Preserva uma seleção feita enquanto a lista ainda estava a carregar.
          setProjectId((current) => {
            if (projectsData.length === 0) return '';
            if (current && projectsData.some((project) => project.id === current)) return current;
            return projectsData[0].id;
          });
        } else {
          setError(projectsResult.reason instanceof Error ? projectsResult.reason.message : 'Falha ao carregar projetos.');
        }
        if (toolsResult.status === 'fulfilled') {
          setTools(Array.isArray(toolsResult.value?.tools) ? toolsResult.value.tools : []);
          setModes(Array.isArray(toolsResult.value?.modes) ? toolsResult.value.modes : []);
          setProvider(toolsResult.value?.provider || null);
        } else {
          setError(toolsResult.reason instanceof Error ? toolsResult.reason.message : 'Falha ao carregar ferramentas do Coding Agent.');
        }
      } catch (err: any) {
        setError(err.message || 'Falha ao inicializar o Coding Agent.');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const history = await fetchCodingMessages(sessionId);
        const mapped: Entry[] = history
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({
            id: `hist_${m.id}`,
            kind: m.role === 'user' ? 'user' : 'assistant',
            text: m.content || '',
            timestamp: m.created_at?.slice(11, 16) || '',
          }));
        if (!cancelled) {
          setEntries(mapped);
          setHistoryError(null);
        }
      } catch (historyFailure) {
        if (!cancelled) setHistoryError(historyFailure instanceof Error ? historyFailure.message : 'Falha ao carregar histórico do Coding Agent.');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const currentMode = useMemo(
    () => (Array.isArray(modes) ? modes.find((m) => m.id === mode) : undefined),
    [modes, mode]
  );

  const append = (entry: Omit<Entry, 'id' | 'timestamp'> & { timestamp?: string }) => {
    setEntries((prev) => [
      ...prev,
      { id: newEntryId(), timestamp: entry.timestamp || now(), ...entry },
    ]);
  };

  const handleEvent = (event: CodingEvent) => {
    switch (event.type) {
      case 'start':
        if (typeof event.session_id === 'string') setSessionId(event.session_id);
        if (typeof event.model === 'string' && event.model) setProvider((p) => ({ ...(p || { name: 'llm', model: '' }), model: event.model as string }));
        append({
          kind: 'info',
          text: `Execução iniciada • modo ${(event.mode as string) || mode} • modelo ${(event.model as string) || 'padrão'}`,
        });
        break;
      case 'assistant':
        if (typeof event.content === 'string' && event.content.trim()) {
          append({ kind: 'assistant', text: event.content });
        }
        break;
      case 'tool_call':
        append({
          kind: 'tool',
          text: `Chamando ${event.name as string}...`,
          callId: event.call_id as string,
          name: event.name as string,
          risk: event.risk as string,
          args: (event.arguments as Record<string, unknown>) || {},
          success: undefined,
        });
        break;
      case 'tool_result': {
        const callId = event.call_id as string;
        const output = (event.output as string) || (event.error as string) || '';
        setEntries((prev) =>
          prev.map((entry) =>
            entry.kind === 'tool' && entry.callId === callId
              ? {
                  ...entry,
                  success: Boolean(event.success),
                  denied: Boolean(event.denied),
                  text: output || (event.success ? 'Concluído.' : 'Falhou.'),
                }
              : entry
          )
        );
        break;
      }
      case 'approval_required':
                setPendingApproval({
          id: event.approval_id as string,
          operation: event.operation as string,
          impact_summary: event.impact_summary as string,
          affected_resources: (event.affected_resources as string[]) || [],
          proposed_diff: event.proposed_diff as string | undefined,
          reversible: event.reversible as boolean | undefined,
          risk: event.risk as string | undefined,
        });
        break;
      case 'final': {
        const summary = (event.summary as string) || '';
        const changed = (event.changed_files as string[]) || [];
        append({
          kind: 'info',
          text:
            `Concluído em ${Number(event.iterations || 0)} iteração(ões), ` +
            `${Number(event.tool_calls || 0)} ferramenta(s) executada(s)` +
            (changed.length ? ` • arquivos: ${changed.join(', ')}` : '') +
            (summary ? `\n${summary}` : ''),
        });
        setRunning(false);
        break;
      }
      case 'error':
        append({ kind: 'error', text: (event.error as string) || 'Erro desconhecido.' });
        setError((event.error as string) || 'Erro desconhecido.');
        setRunning(false);
        break;
      default:
        break;
    }
  };

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    if (!canUseCoding || !trimmed || running) return;
    if (!projectId) {
      notify('Selecione um projeto do workspace antes de executar o agente.', 'warning');
      return;
    }
    setError(null);
    append({ kind: 'user', text: trimmed });
    setPrompt('');
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await runCodingAgentStream(
        {
          prompt: trimmed,
          project_id: projectId,
          session_id: sessionId,
          mode,
          model: model.trim() || undefined,
          include_history: true,
        },
        handleEvent,
        controller.signal
      );
    } catch (err: any) {
      if (err.name === 'AbortError') {
        append({ kind: 'info', text: 'Execução interrompida pelo usuário.' });
      } else {
        append({ kind: 'error', text: err.message || 'Falha ao executar o agente.' });
        setError(err.message || 'Falha ao executar o agente.');
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
      setPendingApproval(null);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleDownloadLog = () => {
    const content = entries
      .map((entry) => `## ${entry.timestamp} · ${entry.kind}\n\n${entry.text}`)
      .join("\n\n---\n\n");
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `calmon-coding-${sessionId.slice(0, 12)}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleDecision = async (action: 'approve' | 'reject') => {
    if (!canDecideApproval || !pendingApproval || approvalBusy) return;
    setApprovalBusy(true);
    try {
      await decideCodingApproval(pendingApproval.id, action, 'Decidido no Coding Agent');
      append({
        kind: 'info',
        text:
          action === 'approve'
            ? `Operação ${getOperationLabel(pendingApproval.operation)} aprovada pela conta autenticada.`
            : `Operação ${getOperationLabel(pendingApproval.operation)} rejeitada pela conta autenticada.`,
      });
      setPendingApproval(null);
    } catch (err: any) {
      notify(err.message || 'Falha ao decidir a aprovação.', 'error');
    } finally {
      setApprovalBusy(false);
    }
  };

    const handleNewSession = () => {
    const sid = newSessionId();
    setSessionId(sid);
    setEntries([]);
    setPendingApproval(null);
    setError(null);
    notify('Nova sessão do Coding Agent criada.', 'success');
  };

  const handleReloadHistory = async () => {
    try {
      const history = await fetchCodingMessages(sessionId);
      const mapped: Entry[] = history
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          id: `hist_${m.id}`,
          kind: m.role === 'user' ? 'user' : 'assistant',
          text: m.content || '',
          timestamp: m.created_at?.slice(11, 16) || '',
        }));
      setEntries(mapped);
      setHistoryError(null);
      notify('Histórico recarregado.', 'success');
    } catch (err: any) {
      notify(err.message || 'Falha ao recarregar histórico.', 'error');
    }
  };

  const handleClearHistory = () => {
    if (!canClearHistory) return;
    setConfirmClearOpen(true);
  };

  const confirmClearHistory = async () => {
    if (!canClearHistory) return;
    setClearingHistory(true);
    try {
      await clearCodingMessages(sessionId);
      setEntries([]);
      setConfirmClearOpen(false);
      notify('Histórico da sessão apagado.', 'success');
    } catch (err: any) {
      notify(err.message || 'Falha ao limpar histórico.', 'error');
    } finally {
      setClearingHistory(false);
    }
  };

  const handleReloadMcp = async () => {
    if (!canReloadMcp) return;
    setMcpBusy(true);
    try {
      const summary = await reloadMcpServers();
      const toolsData = await fetchCodingTools().catch(() => null);
      if (toolsData) {
        setTools(Array.isArray(toolsData.tools) ? toolsData.tools : []);
        setModes(Array.isArray(toolsData.modes) ? toolsData.modes : []);
        setProvider(toolsData.provider || null);
      }
      const errors = Object.values(summary.errors || {});
      if (errors.length > 0) {
        notify(
          `MCP: ${summary.tools} ferramenta(s) via ${summary.servers} servidor(es). Falhas: ${errors.join('; ')}`,
          'warning'
        );
      } else {
        notify(
          `MCP recarregado: ${summary.tools} ferramenta(s) via ${summary.servers} servidor(es).`,
          'success'
        );
      }
    } catch (err: any) {
      notify(err.message || 'Falha ao recarregar servidores MCP.', 'error');
    } finally {
      setMcpBusy(false);
    }
  };

  const renderEntry = (entry: Entry) => {
    if (entry.kind === 'user') {
      return (
        <div key={entry.id} style={styles.userRow}>
          <div style={styles.userBubble}>
            <div style={styles.meta}>{entry.timestamp} • Você</div>
            <div style={styles.preWrap}>{entry.text}</div>
          </div>
        </div>
      );
    }
    if (entry.kind === 'assistant') {
      return (
        <div key={entry.id} style={styles.assistantRow}>
          <div style={styles.assistantBubble}>
            <div style={{ ...styles.meta, color: 'var(--accent-color)' }}>
              {entry.timestamp} • Calmon IA Coding Agent
            </div>
            <div style={styles.preWrap}>{entry.text}</div>
          </div>
        </div>
      );
    }
    if (entry.kind === 'tool') {
      const color = entry.denied ? '#f87171' : entry.success === false ? '#f87171' : entry.success ? '#34d399' : '#93c5fd';
      return (
        <div key={entry.id} style={styles.toolCard}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <Terminal size={14} color={color} />
            <strong style={{ fontSize: '0.82rem', color }} title={entry.name}>{getToolLabel(entry.name)}</strong>
            {entry.risk && (
              <span style={{ ...styles.riskBadge, color: RISK_COLORS[entry.risk] || '#94a3b8', borderColor: `${RISK_COLORS[entry.risk] || '#94a3b8'}55` }}>
                {getRiskLabel(entry.risk)}
              </span>
            )}
                        {entry.denied && <span style={{ fontSize: '0.72rem', color: '#f87171' }}>negado</span>}
            {entry.success === undefined && <Loader2 size={14} className="animate-spin" color="#93c5fd" />}
            {entry.success === true && !entry.denied && <Check size={14} color="#34d399" />}
            {entry.success === false && <X size={14} color="#f87171" />}
          </div>
          {entry.args && Object.keys(entry.args).length > 0 && (
            <pre style={styles.pre}>{JSON.stringify(entry.args, null, 2)}</pre>
          )}
          {entry.text && <pre style={styles.pre}>{entry.text}</pre>}
        </div>
      );
    }
    if (entry.kind === 'error') {
      return (
        <div key={entry.id} style={styles.errorCard}>
          <ShieldAlert size={15} color="#f87171" />
          <div style={styles.preWrap}>{entry.text}</div>
        </div>
      );
    }
    return (
      <div key={entry.id} style={styles.infoCard}>
        <Sparkles size={14} color="var(--accent-color)" />
        <div style={{ whiteSpace: 'pre-wrap' }}>{entry.text}</div>
      </div>
    );
  };

  return (
    <div className="calmon-page-shell--fluid" style={{ gap: 'var(--section-gap)' }}>
      <PageHeader
        icon={<Terminal size={18} />}
        title="IDE & Código"
        subtitle="Editor integrado com Diff visual lado a lado, checkpoints reversíveis em 1 clique e terminal de agente confinado ao projeto."
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div className="calmon-settings-tabs" role="tablist" aria-label="Modo da IDE">
              <button
                type="button"
                role="tab"
                aria-selected={activeSurface === 'ide'}
                onClick={() => setActiveSurface('ide')}
                className={`calmon-settings-tab-btn ${activeSurface === 'ide' ? 'is-active' : ''}`}
              >
                IDE · Diff &amp; Checkpoints
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSurface === 'terminal'}
                onClick={() => setActiveSurface('terminal')}
                className={`calmon-settings-tab-btn ${activeSurface === 'terminal' ? 'is-active' : ''}`}
              >
                Terminal do Agente
              </button>
            </div>
            {activeSurface === 'terminal' && (
              <>
                <Button type="button" onClick={handleDownloadLog}
                  variant="secondary"
                  size="sm" disabled={entries.length === 0}>
                  <Download size={14} /> Exportar log
                </Button>
                                <Button type="button" onClick={handleNewSession}
                  variant="secondary"
                  size="sm" disabled={running}>
                  Nova sessão
                </Button>
                <Button type="button" onClick={() => void handleReloadHistory()}
                  variant="secondary"
                  size="sm" disabled={running}>
                  Recarregar histórico
                </Button>
                {canClearHistory && (
                  <Button type="button" onClick={handleClearHistory}
                    variant="secondary"
                    size="sm" disabled={running}>
                    Limpar histórico
                  </Button>
                )}
            </>
          )}
        </div>
        }
      />

      {activeSurface === 'ide' ? (
        <IdeWorkspacePanel />
      ) : (
        <>
      {/* Configuração */}
      <div style={styles.configCard}>
        <div style={styles.fieldGroup}>
          <label htmlFor="coding-agent-project" style={styles.label}>Projeto</label>
          <select
            id="coding-agent-project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            style={styles.input}
            disabled={running}
          >
            <option value="">Selecione um projeto...</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name || p.id} ({getProjectTypeLabel(p.project_type)})
              </option>
            ))}
          </select>
        </div>

        <div style={styles.fieldGroup}>
          <label htmlFor="coding-agent-mode" style={styles.label}>Modo</label>
          <select
            id="coding-agent-mode"
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
            style={styles.input}
            disabled={running}
          >
            {modes.length === 0 && (
              <>
                <option value="plan">Planejar</option>
                <option value="ask">Assistido</option>
                <option value="auto">Automático</option>
              </>
            )}
            {modes.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        <div style={styles.fieldGroup}>
          <label htmlFor="coding-agent-model" style={styles.label}>Modelo (opcional)</label>
          <input
            id="coding-agent-model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={provider?.model || 'padrão do provedor'}
            style={styles.input}
            disabled={running}
          />
        </div>

      </div>

      {/* Descrição do modo / provedor */}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
        <span className="badge badge-info" style={{ fontSize: '0.7rem' }}>
          {currentMode?.label || mode}
        </span>
        <span>{currentMode?.description}</span>
        {provider && (
          <span style={{ marginLeft: 'auto' }}>
            Provedor: <strong style={{ color: 'var(--accent-color)' }}>{provider.name}</strong> • Modelo:{' '}
            <strong style={{ color: 'var(--accent-color)' }}>{provider.model}</strong>
            {provider.error ? ` • ${provider.error}` : ''}
          </span>
        )}
      </div>

      {/* Ferramentas */}
      <div style={styles.toolsCard}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <Button
            type="button"
            onClick={() => setShowTools((v) => !v)}
            variant="ghost"
            size="sm"
            className="ds-btn--between"
            style={{ flex: 1 }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Terminal size={15} color="var(--accent-color)" />
              Ferramentas disponíveis ({tools.length})
            </span>
            {showTools ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </Button>
          {canReloadMcp && <Button
            type="button"
            onClick={handleReloadMcp}
            disabled={mcpBusy}
            title="Recarregar servidores MCP e redescobrir ferramentas"
            variant="secondary"
            size="sm"
          >
            <RefreshCw size={14} color="var(--accent-color)" className={mcpBusy ? 'spin' : undefined} />
            {mcpBusy ? 'Recarregando...' : 'Recarregar MCP'}
          </Button>}
        </div>
        {showTools && (
          <div style={{ marginTop: '10px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px' }}>
            {tools.map((tool) => (
              <div key={tool.name} style={styles.toolItem}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <code style={{ fontSize: '0.78rem', color: 'var(--text-primary)' }} title={tool.name}>{getToolLabel(tool.name)}</code>
                  <span style={{ ...styles.riskBadge, color: RISK_COLORS[tool.risk] || '#94a3b8', borderColor: `${RISK_COLORS[tool.risk] || '#94a3b8'}55` }}>
                    {getRiskLabel(tool.risk)}
                  </span>
                  {tool.requires_approval && <ShieldAlert size={12} color="var(--warning-color)" />}
                </div>
                <p style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: '4px', lineHeight: 1.4 }}>
                  {tool.description}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div style={styles.errorCard}>
          <ShieldAlert size={15} color="#f87171" />
          <div>{error}</div>
        </div>
      )}

      {historyError && (
        <div role="alert" style={styles.errorCard}>
          <ShieldAlert size={15} color="#f87171" />
          <div>Não foi possível recuperar o histórico: {historyError}</div>
        </div>
      )}

      {/* Linha do tempo */}
      <div style={styles.timeline}>
        {entries.length === 0 && !running && (
          <div style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: '36px 16px' }}>
            <FolderGit2 size={34} color="var(--text-muted)" style={{ margin: '0 auto 10px' }} />
            <p style={{ fontSize: '0.9rem' }}>
              Selecione um projeto e descreva a tarefa. Exemplos:
            </p>
            <p style={{ fontSize: '0.8rem', marginTop: '6px', color: 'var(--text-muted)' }}>
              “Explique a arquitetura deste projeto” • “Corrija o bug no endpoint de login” •
              “Rode os testes e corrija as falhas”
            </p>
          </div>
        )}
        {entries.map(renderEntry)}
        {running && !pendingApproval && (
          <div style={styles.infoCard}>
            <Bot size={14} color="var(--accent-color)" />
            <div>Agente em execução...</div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Aprovação pendente */}
      {pendingApproval && (
        <div style={styles.approvalCard}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
            <div>
                            <span className="badge badge-warning" style={{ fontSize: '0.7rem' }}>Aprovação necessária</span>
              {pendingApproval.risk && (
                <span className="badge" style={{ fontSize: '0.7rem', color: RISK_COLORS[pendingApproval.risk] || '#94a3b8', borderColor: `${RISK_COLORS[pendingApproval.risk] || '#94a3b8'}55` }}>
                  {getRiskLabel(pendingApproval.risk)}
                </span>
              )}
              <h4 style={{ fontSize: '0.98rem', fontWeight: 700, marginTop: '8px' }}>{pendingApproval.impact_summary}</h4>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                Operação: <strong style={{ color: 'var(--accent-color)' }}>{getOperationLabel(pendingApproval.operation)}</strong> • ID: #{pendingApproval.id.slice(0, 10)}
                {pendingApproval.reversible === false ? ' • irreversível' : ' • reversível'}
              </div>
            </div>
            {canDecideApproval ? <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <Button
                type="button"
                onClick={() => handleDecision('reject')}
                disabled={approvalBusy}
                variant="danger"
                size="sm"
              >
                <X size={15} /> Recusar
              </Button>
              <Button
                type="button"
                onClick={() => handleDecision('approve')}
                disabled={approvalBusy}
                variant="success"
                size="sm"
              >
                <Check size={15} /> Aprovar
              </Button>
            </div> : <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>A decisão exige uma sessão com permissão de aprovação.</span>}
          </div>
          {pendingApproval.affected_resources.length > 0 && (
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '10px' }}>
              {pendingApproval.affected_resources.map((res, i) => (
                <code key={i} style={styles.resourceChip}>{res}</code>
              ))}
            </div>
          )}
          {pendingApproval.proposed_diff && (
            <div style={{ marginTop: '12px' }}>
              <DiffViewer
                diff={pendingApproval.proposed_diff}
                filename={pendingApproval.affected_resources?.[0]}
                maxHeight="280px"
              />
            </div>
          )}
        </div>
      )}

      {/* Entrada */}
      {canUseCoding ? <div style={styles.inputRow}>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder="Descreva a tarefa de código... (Enter para enviar, Shift+Enter para nova linha)"
          rows={3}
          style={styles.textarea}
          disabled={running}
        />
        {running ? (
          <Button type="button" onClick={handleStop}
            variant="danger"
            size="lg"
            className="ds-btn--icon" title="Interromper execução" aria-label="Interromper execução">
            <Square size={17} />
          </Button>
        ) : (
          <Button type="button" onClick={handleSubmit}
            variant="primary"
            size="lg"
            className="ds-btn--icon" title="Executar agente" aria-label="Executar agente">
            <Play size={18} />
          </Button>
        )}
      </div> : <div className="glass-panel" style={{ padding: '16px', color: 'var(--text-secondary)' }}>{roleLoaded ? 'O seu perfil tem acesso de consulta ao Coding Agent, mas não pode iniciar execuções.' : 'Verificando permissões do Coding Agent…'}</div>}

      <ConfirmDialog
        isOpen={confirmClearOpen}
        title="Apagar histórico da sessão"
        description="Apagar o histórico desta sessão da sua conta?"
        confirmLabel="Apagar histórico"
        tone="danger"
        isLoading={clearingHistory}
        onConfirm={confirmClearHistory}
        onCancel={() => setConfirmClearOpen(false)}
      />
        </>
      )}
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  configCard: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
    gap: '12px',
    padding: '14px 16px',
    backgroundColor: 'var(--bg-secondary)',
    border: '1px solid var(--border-color)',
    borderRadius: '12px',
  },
  fieldGroup: { display: 'flex', flexDirection: 'column', gap: '5px' },
  label: { fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' },
  input: {
    padding: '8px 10px',
    backgroundColor: 'var(--bg-primary)',
    border: '1px solid var(--border-color)',
    borderRadius: '7px',
    color: 'var(--text-primary)',
    fontSize: '0.82rem',
    outline: 'none',
    width: '100%',
    boxSizing: 'border-box',
  },
  toolsCard: {
    padding: '12px 14px',
    backgroundColor: 'var(--bg-secondary)',
    border: '1px solid var(--border-color)',
    borderRadius: '12px',
  },
  toolItem: {
    padding: '10px 12px',
    backgroundColor: 'var(--bg-primary)',
    border: '1px solid var(--border-color)',
    borderRadius: '8px',
  },
  riskBadge: {
    fontSize: '0.64rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    padding: '1px 6px',
    borderRadius: '999px',
    border: '1px solid',
    letterSpacing: '0.03em',
  },
  timeline: {
    flex: 1,
    minHeight: '120px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    padding: '4px 2px',
  },
  userRow: { display: 'flex', justifyContent: 'flex-end' },
  userBubble: {
    maxWidth: '80%',
    padding: '11px 15px',
    backgroundColor: 'var(--bg-surface)',
    border: '1px solid var(--border-color)',
    borderRadius: 'var(--radius-lg)',
    fontSize: '0.86rem',
    color: 'var(--text-primary)',
  },
  assistantRow: { display: 'flex', justifyContent: 'flex-start' },
  assistantBubble: {
    maxWidth: '88%',
    padding: '11px 15px',
    backgroundColor: 'var(--bg-secondary)',
    border: '1px solid var(--border-subtle)',
    borderRadius: 'var(--radius-lg)',
    fontSize: '0.86rem',
  },
  meta: { fontSize: '0.68rem', color: 'var(--text-secondary)', marginBottom: '5px' },
  preWrap: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.55 },
  toolCard: {
    padding: '10px 12px',
    backgroundColor: 'var(--bg-secondary)',
    border: '1px solid var(--border-color)',
    borderRadius: '10px',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  pre: {
    margin: 0,
    padding: '9px 10px',
    backgroundColor: 'var(--bg-primary)',
    border: '1px solid var(--border-color)',
    borderRadius: '7px',
    fontSize: '0.74rem',
    lineHeight: 1.45,
    color: 'var(--text-primary)',
    overflowX: 'auto',
    maxHeight: '180px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  },
  infoCard: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '8px',
    padding: '8px 12px',
    backgroundColor: 'rgba(217, 119, 87, 0.08)',
    border: '1px solid rgba(217, 119, 87, 0.25)',
    borderRadius: '8px',
    fontSize: '0.78rem',
    color: 'var(--text-secondary)',
  },
  errorCard: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '8px',
    padding: '10px 12px',
    backgroundColor: 'rgba(239, 68, 68, 0.09)',
    border: '1px solid rgba(239, 68, 68, 0.3)',
    borderRadius: '8px',
    fontSize: '0.8rem',
    color: '#fca5a5',
  },
  approvalCard: {
    padding: '14px 16px',
    backgroundColor: 'rgba(245, 158, 11, 0.07)',
    border: '1px solid rgba(245, 158, 11, 0.35)',
    borderRadius: '12px',
  },
  resourceChip: {
    padding: '2px 8px',
    backgroundColor: 'var(--bg-primary)',
    border: '1px solid var(--border-color)',
    borderRadius: '5px',
    fontSize: '0.72rem',
    color: 'var(--text-secondary)',
  },
  inputRow: { display: 'flex', gap: '10px', alignItems: 'flex-end' },
  textarea: {
    flex: 1,
    padding: '12px 14px',
    backgroundColor: 'var(--bg-secondary)',
    border: '1px solid var(--border-color)',
    borderRadius: '10px',
    color: 'var(--text-primary)',
    fontSize: '0.86rem',
    resize: 'vertical',
    minHeight: '68px',
    outline: 'none',
    fontFamily: 'inherit',
  },
};
