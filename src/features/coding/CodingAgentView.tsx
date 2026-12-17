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
import { Alert, Badge, Button, IconButton, Segmented, type BadgeTone } from '../../components/ui';
import { EmptyState, FormField, Grid, Page, PageHeader, Section } from '../../components/ui/layout';
import { TAB_PATHS } from '../../router';
import styles from './CodingAgentView.module.css';

type Mode = 'plan' | 'ask' | 'auto';

type CodingSurface = 'ide' | 'terminal';

/** Caminho canônico da sub-rota do terminal (deep link dentro da aba coding). */
const CODING_TERMINAL_PATH = `${TAB_PATHS.coding}/terminal`;

/** `/coding/terminal` abre direto a superfície do terminal. */
function readInitialSurface(): CodingSurface {
  if (typeof window === 'undefined') return 'ide';
  const path = window.location.pathname.replace(/\/+$/, '');
  return path === CODING_TERMINAL_PATH ? 'terminal' : 'ide';
}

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

const riskTone = (risk?: string): BadgeTone => {
  if (risk === 'read') return 'success';
  if (risk === 'write') return 'warning';
  if (risk === 'exec') return 'danger';
  return 'neutral';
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
  const [activeSurface, setActiveSurface] = useState<CodingSurface>(readInitialSurface);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // A superfície ativa é refletida na sub-rota: /coding ↔ /coding/terminal.
  // replaceState não cria entrada no histórico, então o voltar/avançar do
  // App (que resolve ambas para a aba coding) continua consistente.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const target = activeSurface === 'terminal' ? CODING_TERMINAL_PATH : TAB_PATHS.coding;
    if (window.location.pathname !== target) {
      window.history.replaceState(window.history.state, '', target);
    }
  }, [activeSurface]);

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
      .join('\n\n---\n\n');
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
        <div key={entry.id} className={styles.userRow}>
          <div className={styles.userBubble}>
            <div className={styles.meta}>{entry.timestamp} • Você</div>
            <div className={styles.preWrap}>{entry.text}</div>
          </div>
        </div>
      );
    }
    if (entry.kind === 'assistant') {
      return (
        <div key={entry.id} className={styles.assistantRow}>
          <div className={styles.assistantBubble}>
            <div className={`${styles.meta} ${styles.assistantMeta}`}>
              {entry.timestamp} • Calmon IA Coding Agent
            </div>
            <div className={styles.preWrap}>{entry.text}</div>
          </div>
        </div>
      );
    }
    if (entry.kind === 'tool') {
      const status = entry.denied ? 'denied' : entry.success === false ? 'error' : entry.success ? 'success' : 'running';
      return (
        <div key={entry.id} className={styles.toolCard} data-status={status}>
          <div className={styles.toolHeader}>
            <Terminal size={14} aria-hidden="true" className={styles.toolIcon} />
            <strong className={styles.toolName} title={entry.name}>{getToolLabel(entry.name)}</strong>
            {entry.risk && (
              <Badge tone={riskTone(entry.risk)} className={styles.riskBadge}>
                {getRiskLabel(entry.risk)}
              </Badge>
            )}
            {entry.denied && <span className={styles.deniedLabel}>negado</span>}
            {entry.success === undefined && (
              <Loader2 size={14} className={`animate-spin ${styles.statusIcon}`} aria-hidden="true" />
            )}
            {entry.success === true && !entry.denied && (
              <Check size={14} className={styles.statusIcon} aria-hidden="true" />
            )}
            {entry.success === false && <X size={14} className={styles.statusIcon} aria-hidden="true" />}
          </div>
          {entry.args && Object.keys(entry.args).length > 0 && (
            <pre className={styles.pre}>{JSON.stringify(entry.args, null, 2)}</pre>
          )}
          {entry.text && <pre className={styles.pre}>{entry.text}</pre>}
        </div>
      );
    }
    if (entry.kind === 'error') {
      return (
        <div key={entry.id} className={styles.errorCard}>
          <ShieldAlert size={15} aria-hidden="true" />
          <div className={styles.preWrap}>{entry.text}</div>
        </div>
      );
    }
    return (
      <div key={entry.id} className={styles.infoCard}>
        <Sparkles size={14} aria-hidden="true" className={styles.accentIcon} />
        <div className={styles.preWrap}>{entry.text}</div>
      </div>
    );
  };

  return (
    <Page width="fluid" className={styles.page}>
      <PageHeader
        icon={<Terminal size={18} aria-hidden="true" />}
        title="Code Studio"
        subtitle="Editor integrado com Diff visual lado a lado, checkpoints reversíveis em 1 clique e terminal de agente confinado ao projeto."
        actions={
          <div className={styles.headerActions}>
            <Segmented<'ide' | 'terminal'>
              aria-label="Modo da IDE"
              size="sm"
              value={activeSurface}
              onChange={setActiveSurface}
              options={[
                { id: 'ide', label: 'IDE · Diff & Checkpoints' },
                { id: 'terminal', label: 'Terminal do Agente' },
              ]}
            />
            {activeSurface === 'terminal' && (
              <>
                <Button
                  type="button"
                  onClick={handleDownloadLog}
                  variant="secondary"
                  size="sm"
                  disabled={entries.length === 0}
                >
                  <Download size={14} aria-hidden="true" /> Exportar log
                </Button>
                <Button type="button" onClick={handleNewSession} variant="secondary" size="sm" disabled={running}>
                  Nova sessão
                </Button>
                <Button type="button" onClick={() => void handleReloadHistory()} variant="secondary" size="sm" disabled={running}>
                  Recarregar histórico
                </Button>
                {canClearHistory && (
                  <Button type="button" onClick={handleClearHistory} variant="secondary" size="sm" disabled={running}>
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
          <Section
            panel
            title="Sessão do agente"
            subtitle={currentMode?.description}
            actions={
              <div className={styles.sessionMeta}>
                <Badge tone="info">{currentMode?.label || mode}</Badge>
                {provider && (
                  <span className={styles.providerText}>
                    Provedor: <strong className={styles.accentText}>{provider.name}</strong> • Modelo:{' '}
                    <strong className={styles.accentText}>{provider.model}</strong>
                    {provider.error ? ` • ${provider.error}` : ''}
                  </span>
                )}
              </div>
            }
          >
            <div className={styles.configGrid}>
              <FormField id="coding-agent-project" label="Projeto">
                <select
                  id="coding-agent-project"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className={styles.control}
                  disabled={running}
                >
                  <option value="">Selecione um projeto...</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || p.id} ({getProjectTypeLabel(p.project_type)})
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField id="coding-agent-mode" label="Modo">
                <select
                  id="coding-agent-mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as Mode)}
                  className={styles.control}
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
              </FormField>

              <FormField id="coding-agent-model" label="Modelo (opcional)">
                <input
                  id="coding-agent-model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={provider?.model || 'padrão do provedor'}
                  className={styles.control}
                  disabled={running}
                />
              </FormField>
            </div>
          </Section>

          {/* Ferramentas */}
          <div className={styles.toolsCard}>
            <div className={styles.toolsHeader}>
              <Button
                type="button"
                onClick={() => setShowTools((v) => !v)}
                variant="ghost"
                size="sm"
                className={styles.toolsToggle}
                aria-expanded={showTools}
                aria-controls="coding-tools-grid"
              >
                <span className={styles.toolsToggleLabel}>
                  <Terminal size={15} aria-hidden="true" className={styles.accentIcon} />
                  Ferramentas disponíveis ({tools.length})
                </span>
                {showTools ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
              </Button>
              {canReloadMcp && (
                <Button
                  type="button"
                  onClick={handleReloadMcp}
                  disabled={mcpBusy}
                  title="Recarregar servidores MCP e redescobrir ferramentas"
                  variant="secondary"
                  size="sm"
                >
                  <RefreshCw
                    size={14}
                    aria-hidden="true"
                    className={`${styles.accentIcon} ${mcpBusy ? 'spin' : ''}`}
                  />
                  {mcpBusy ? 'Recarregando...' : 'Recarregar MCP'}
                </Button>
              )}
            </div>
            {showTools && (
              <Grid id="coding-tools-grid" minItemWidth="panel" gap="sm">
                {tools.map((tool) => (
                  <div key={tool.name} className={styles.toolItem}>
                    <div className={styles.toolHeader}>
                      <code className={styles.toolCode} title={tool.name}>{getToolLabel(tool.name)}</code>
                      <Badge tone={riskTone(tool.risk)} className={styles.riskBadge}>
                        {getRiskLabel(tool.risk)}
                      </Badge>
                      {tool.requires_approval && (
                        <ShieldAlert size={12} aria-hidden="true" className={styles.warningIcon} />
                      )}
                    </div>
                    <p className={styles.toolDescription}>{tool.description}</p>
                  </div>
                ))}
              </Grid>
            )}
          </div>

          {error && (
            <Alert tone="danger" title="Falha no Coding Agent">
              {error}
            </Alert>
          )}

          {historyError && (
            <Alert tone="danger" title="Não foi possível recuperar o histórico">
              {historyError}
            </Alert>
          )}

          <Section
            aria-label="Execução do agente"
            className={styles.executionSection}
            bodyClassName={styles.executionBody}
          >
            {/* Linha do tempo */}
            <div
              className={styles.timeline}
              role="log"
              aria-live="polite"
              aria-relevant="additions"
              aria-busy={running}
            >
              {entries.length === 0 && !running && (
                <EmptyState
                  compact
                  icon={<FolderGit2 size={28} aria-hidden="true" />}
                  title="Selecione um projeto e descreva a tarefa."
                  description={
                    <>
                      Exemplos: “Explique a arquitetura deste projeto” • “Corrija o bug no endpoint de login” •
                      “Rode os testes e corrija as falhas”
                    </>
                  }
                />
              )}
              {entries.map(renderEntry)}
              {running && !pendingApproval && (
                <div className={styles.infoCard} role="status">
                  <Bot size={14} aria-hidden="true" className={styles.accentIcon} />
                  <div>Agente em execução...</div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            {/* Aprovação pendente */}
            {pendingApproval && (
              <div className={styles.approvalCard} role="group" aria-label="Aprovação pendente">
                <div className={styles.approvalHeader}>
                  <div>
                    <div className={styles.badgeRow}>
                      <Badge tone="warning">Aprovação necessária</Badge>
                      {pendingApproval.risk && (
                        <Badge tone={riskTone(pendingApproval.risk)} className={styles.riskBadge}>
                          {getRiskLabel(pendingApproval.risk)}
                        </Badge>
                      )}
                    </div>
                    <h4 className={styles.approvalTitle}>{pendingApproval.impact_summary}</h4>
                    <div className={styles.approvalMeta}>
                      Operação:{' '}
                      <strong className={styles.accentText}>{getOperationLabel(pendingApproval.operation)}</strong> •
                      ID: #{pendingApproval.id.slice(0, 10)}
                      {pendingApproval.reversible === false ? ' • irreversível' : ' • reversível'}
                    </div>
                  </div>
                  {canDecideApproval ? (
                    <div className={styles.approvalActions}>
                      <Button
                        type="button"
                        onClick={() => handleDecision('reject')}
                        disabled={approvalBusy}
                        variant="danger"
                        size="sm"
                      >
                        <X size={15} aria-hidden="true" /> Recusar
                      </Button>
                      <Button
                        type="button"
                        onClick={() => handleDecision('approve')}
                        disabled={approvalBusy}
                        variant="success"
                        size="sm"
                      >
                        <Check size={15} aria-hidden="true" /> Aprovar
                      </Button>
                    </div>
                  ) : (
                    <span className={styles.approvalHint}>
                      A decisão exige uma sessão com permissão de aprovação.
                    </span>
                  )}
                </div>
                {pendingApproval.affected_resources.length > 0 && (
                  <div className={styles.resourceList}>
                    {pendingApproval.affected_resources.map((res, i) => (
                      <code key={i} className={styles.resourceChip}>{res}</code>
                    ))}
                  </div>
                )}
                {pendingApproval.proposed_diff && (
                  <div className={styles.diffWrap}>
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
            {canUseCoding ? (
              <div className={styles.inputRow}>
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
                  className={styles.textarea}
                  aria-label="Tarefa de código"
                  disabled={running}
                />
                {running ? (
                  <IconButton
                    type="button"
                    onClick={handleStop}
                    variant="danger"
                    size="lg"
                    title="Interromper execução"
                    aria-label="Interromper execução"
                    icon={<Square size={17} aria-hidden="true" />}
                  />
                ) : (
                  <IconButton
                    type="button"
                    onClick={handleSubmit}
                    variant="primary"
                    size="lg"
                    title="Executar agente"
                    aria-label="Executar agente"
                    icon={<Play size={18} aria-hidden="true" />}
                  />
                )}
              </div>
            ) : (
              <div className={styles.permissionNotice}>
                {roleLoaded
                  ? 'O seu perfil tem acesso de consulta ao Coding Agent, mas não pode iniciar execuções.'
                  : 'Verificando permissões do Coding Agent…'}
              </div>
            )}
          </Section>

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
    </Page>
  );
};
