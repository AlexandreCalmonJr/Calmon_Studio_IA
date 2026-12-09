import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  Plus,
  Trash2,
  ChevronDown,
  ChevronRight,
  Check,
  MessageSquare,
  Pin,
  Folder,
  FolderPlus,
  FolderKanban,
  Pencil,
  Settings2,
  X,
} from 'lucide-react';
import {
  fetchChatSessions,
  deleteChatSession,
  patchChatSession,
  fetchChatFolders,
  createChatFolder,
  renameChatFolder,
  deleteChatFolder,
  fetchStudioProjects,
  fetchAgents,
  searchChatHistory,
} from '../../api';
import { AgentInfo, ChatFolderItem, ChatSessionItem, StudioProjectItem } from '../../types';
import {
  getLocalSessionsCatalog,
  removeSessionLocally,
  LocalSessionMeta,
  STORAGE_CATALOG_KEY,
} from './ChatHistoryDrawer';
import { getAccountStorageKey } from '../../services/security/accountScope';
import { resolveQuickChatAgents } from '../../services/agents/agentSync';
import { canDeleteConversationCard, filterOutDeletedSession } from '../../services/chat/sessionHelpers';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';
import { notify } from '../../shared/common/Toast';
import { emitAppEvent, subscribeAppEvent } from '../../shared/state/appBus';
import { Button, IconButton } from '../../components/ui';

export type RailAgentsMode = 'auto' | 'always' | 'never';

interface OpenBotConversationRailProps {
  activeSessionId: string;
  onSelectSession: (sessionId: string, titleHint?: string) => void;
  onNewChat: () => void;
  isCollapsed?: boolean;
  activeStudioProjectId?: string | null;
  onSelectStudioProject?: (project: StudioProjectItem | null) => void;
  onOpenStudioProjectModal?: (project: StudioProjectItem | null) => void;
  refreshTick?: number;
}

interface DisplaySession {
  id: string;
  title: string;
  subtitle: string;
  dateStr: string;
  avatarColor: string;
  pinned: boolean;
  folderId: string | null;
  studioProjectId: string | null;
}

interface ChatContentSearchHit {
  session_id: string;
  title: string;
  role: string;
  snippet: string;
  created_at: string;
}

export const OpenBotConversationRail: React.FC<OpenBotConversationRailProps> = ({
  activeSessionId,
  onSelectSession,
  onNewChat,
  isCollapsed = false,
  activeStudioProjectId = null,
  onSelectStudioProject,
  onOpenStudioProjectModal,
  refreshTick = 0,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [localCatalog, setLocalCatalog] = useState<LocalSessionMeta[]>([]);
  const [remoteSessions, setRemoteSessions] = useState<ChatSessionItem[]>([]);
  const [folders, setFolders] = useState<ChatFolderItem[]>([]);
  const [studioProjects, setStudioProjects] = useState<StudioProjectItem[]>([]);
  const [activeAgents, setActiveAgents] = useState<AgentInfo[]>([]);
  const [sessionToDelete, setSessionToDelete] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [contentResults, setContentResults] = useState<ChatContentSearchHit[]>([]);
  const [searchingContent, setSearchingContent] = useState(false);
  const searchRequestIdRef = useRef(0);

  // Inline create folder & rename session state
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameFolderInputRef = useRef<HTMLInputElement>(null);

  // Move o foco para o campo de renomear pasta quando ele aparece
  useEffect(() => {
    if (renamingFolderId) renameFolderInputRef.current?.focus();
  }, [renamingFolderId]);

  const loadMyAgents = useCallback(async () => {
    try {
      const list = await fetchAgents();
      if (Array.isArray(list)) setActiveAgents(list);
    } catch {
      // mantém estado atual
    }
  }, []);

  useEffect(() => {
    void loadMyAgents();
    return subscribeAppEvent('calmon:agents-updated', () => {
      void loadMyAgents();
    });
  }, [loadMyAgents]);

  const [agentsMode, setAgentsMode] = useState<RailAgentsMode>(() => {
    try {
      const saved = localStorage.getItem(getAccountStorageKey('calmon_rail_agents_mode'));
      if (saved === 'auto' || saved === 'always' || saved === 'never') return saved;
      return 'auto';
    } catch {
      return 'auto';
    }
  });
  const [showModeMenu, setShowModeMenu] = useState(false);
  const [specialistsCollapsed, setSpecialistsCollapsed] = useState(false);

  const handleSetMode = (mode: RailAgentsMode) => {
    setAgentsMode(mode);
    setShowModeMenu(false);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_rail_agents_mode'), mode);
      window.dispatchEvent(new Event('calmon_rail_agents_mode_changed'));
    } catch {}
    const labels = {
      auto: 'Modo Automático: especialistas visíveis apenas enquanto vazio.',
      always: 'Modo Separado: especialistas sempre visíveis em seção dedicada.',
      never: 'Modo Limpo: especialistas ocultados, apenas conversas reais.',
    };
    notify(labels[mode], 'info');
  };

  const refreshCatalog = () => {
    try {
      localStorage.getItem(getAccountStorageKey(STORAGE_CATALOG_KEY));
      const items = getLocalSessionsCatalog();
      setLocalCatalog(items);
    } catch (e: any) {
      console.warn('Falha ao carregar catálogo de sessões local:', e);
    }
  };

  const loadAllRemote = useCallback(async () => {
    try {
      const [sessionsRes, foldersRes, projectsRes] = await Promise.allSettled([
        fetchChatSessions(),
        fetchChatFolders(),
        fetchStudioProjects(),
      ]);
      if (sessionsRes.status === 'fulfilled' && Array.isArray(sessionsRes.value)) {
        setRemoteSessions(sessionsRes.value);
        setHistoryError(null);
      } else if (sessionsRes.status === 'rejected') {
        setHistoryError((sessionsRes.reason as any)?.message || 'Falha ao carregar histórico');
      }
      if (foldersRes.status === 'fulfilled') {
        setFolders(foldersRes.value);
      }
      if (projectsRes.status === 'fulfilled') {
        setStudioProjects(projectsRes.value);
      }
    } catch {
      // ignora
    }
  }, []);

  useEffect(() => {
    refreshCatalog();
    void loadAllRemote();
  }, [activeSessionId, refreshTick, loadAllRemote]);

  useEffect(() => {
    const handleModeUpdate = () => {
      try {
        const saved = localStorage.getItem(getAccountStorageKey('calmon_rail_agents_mode'));
        if (saved === 'auto' || saved === 'always' || saved === 'never') {
          setAgentsMode(saved);
        }
      } catch {}
    };
    window.addEventListener('calmon_rail_agents_mode_changed', handleModeUpdate);
    return () => window.removeEventListener('calmon_rail_agents_mode_changed', handleModeUpdate);
  }, []);

  const handleDeleteConfirmed = async () => {
    if (!sessionToDelete) return;
    const sid = sessionToDelete;
    setSessionToDelete(null);

    try {
      emitAppEvent('calmon:session-deleted', { sessionId: sid });
      if (activeSessionId === sid) {
        onNewChat();
      }
      try {
        await deleteChatSession(sid);
      } catch (backendErr) {
        console.warn('Aviso ao excluir sessão no backend:', backendErr);
      }
      removeSessionLocally(sid);
      setRemoteSessions((prev) => filterOutDeletedSession(prev, sid));
      setLocalCatalog((prev) => filterOutDeletedSession(prev, sid));
      refreshCatalog();
      notify('Conversa excluída com sucesso.', 'success');
    } catch (e: any) {
      setHistoryError(e?.message || 'Falha ao excluir a conversa');
      notify(e?.message || 'Falha ao excluir a conversa', 'error');
    }
  };

  const handleTogglePin = async (session: DisplaySession, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextPinned = !session.pinned;
    setRemoteSessions((prev) => {
      const exists = prev.some((s) => s.session_id === session.id);
      if (exists) {
        return prev.map((s) => (s.session_id === session.id ? { ...s, pinned: nextPinned } : s));
      }
      return [
        {
          session_id: session.id,
          title: session.title,
          task_count: 1,
          last_activity: new Date().toISOString(),
          pinned: nextPinned,
          folder_id: session.folderId,
          studio_project_id: session.studioProjectId,
        },
        ...prev,
      ];
    });
    try {
      await patchChatSession(session.id, { pinned: nextPinned, title: session.title });
      notify(nextPinned ? 'Conversa fixada no topo.' : 'Conversa desafixada.', 'info');
    } catch (err: any) {
      notify(err?.message || 'Erro ao fixar conversa.', 'error');
      void loadAllRemote();
    }
  };

  const handleMoveToFolder = async (sessionId: string, folderId: string | null) => {
    setRemoteSessions((prev) =>
      prev.map((s) => (s.session_id === sessionId ? { ...s, folder_id: folderId } : s))
    );
    try {
      await patchChatSession(sessionId, { folder_id: folderId });
      notify(folderId ? 'Conversa movida para a pasta.' : 'Conversa removida da pasta.', 'info');
    } catch (err: any) {
      notify(err?.message || 'Erro ao mover conversa.', 'error');
      void loadAllRemote();
    }
  };

  const handleCommitRename = async (sessionId: string) => {
    const cleaned = renameDraft.trim();
    setRenamingSessionId(null);
    if (!cleaned) return;
    setRemoteSessions((prev) =>
      prev.map((s) => (s.session_id === sessionId ? { ...s, title: cleaned } : s))
    );
    setLocalCatalog((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, title: cleaned } : s))
    );
    try {
      await patchChatSession(sessionId, { title: cleaned });
      notify('Conversa renomeada.', 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao renomear conversa.', 'error');
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFolderName.trim();
    if (!cleaned) return;
    try {
      const created = await createChatFolder(cleaned);
      setFolders((prev) => [...prev, created]);
      setNewFolderName('');
      setCreatingFolder(false);
      notify(`Pasta "${created.name}" criada.`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao criar pasta.', 'error');
    }
  };

  const handleRenameFolder = async (folderId: string, currentName: string) => {
    const cleaned = renameFolderDraft.trim();
    if (!cleaned || cleaned === currentName) {
      setRenamingFolderId(null);
      return;
    }
    try {
      const updated = await renameChatFolder(folderId, cleaned);
      setFolders((prev) => prev.map((f) => (f.id === folderId ? updated : f)));
      setRenamingFolderId(null);
      notify(`Pasta renomeada para "${updated.name}".`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao renomear pasta.', 'error');
    }
  };

  const handleDeleteFolder = async (folderId: string, folderName: string) => {
    try {
      await deleteChatFolder(folderId);
      setFolders((prev) => prev.filter((f) => f.id !== folderId));
      setRemoteSessions((prev) =>
        prev.map((s) => (s.folder_id === folderId ? { ...s, folder_id: null } : s))
      );
      notify(`Pasta "${folderName}" removida.`, 'info');
    } catch (err: any) {
      notify(err?.message || 'Erro ao excluir pasta.', 'error');
    }
  };

  // Unifica sessões do SQLite (fonte de verdade) + cache local
  const userSessions: DisplaySession[] = useMemo(() => {
    const colors = ['#60a5fa', '#c084fc', '#38bdf8', '#fb923c', '#34d399', '#818cf8'];
    const map = new Map<string, DisplaySession>();

    remoteSessions.forEach((rem, idx) => {
      map.set(rem.session_id, {
        id: rem.session_id,
        title: rem.title || 'Sessão ' + rem.session_id.substring(0, 8),
        subtitle: rem.first_prompt || `${rem.message_count || rem.task_count || 0} msgs`,
        dateStr: rem.last_activity
          ? new Date(rem.last_activity).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
          : 'Recente',
        avatarColor: colors[idx % colors.length],
        pinned: Boolean(rem.pinned),
        folderId: rem.folder_id ?? null,
        studioProjectId: rem.studio_project_id ?? null,
      });
    });

    localCatalog.forEach((item, idx) => {
      if (!map.has(item.id)) {
        map.set(item.id, {
          id: item.id,
          title: item.title || 'Conversa sem título',
          subtitle: `${item.messageCount || 0} mensagens`,
          dateStr: item.updatedAt
            ? new Date(item.updatedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
            : 'Hoje',
          avatarColor: colors[idx % colors.length],
          pinned: false,
          folderId: null,
          studioProjectId: null,
        });
      }
    });

    let list = Array.from(map.values());

    if (activeStudioProjectId) {
      list = list.filter((s) => s.studioProjectId === activeStudioProjectId || s.id === activeSessionId);
    }

    if (!searchTerm.trim()) return list;
    const q = searchTerm.toLowerCase();
    return list.filter((s) => s.title.toLowerCase().includes(q) || s.subtitle.toLowerCase().includes(q));
  }, [localCatalog, remoteSessions, searchTerm, activeStudioProjectId, activeSessionId]);

  // Busca no conteúdo das mensagens (backend) com debounce e descarte de respostas obsoletas.
  // Complementa o filtro instantâneo por título/subtítulo acima.
  useEffect(() => {
    const term = searchTerm.trim();
    if (!term) {
      searchRequestIdRef.current += 1;
      setContentResults([]);
      setSearchingContent(false);
      return;
    }

    const requestId = ++searchRequestIdRef.current;
    let cancelled = false;
    setSearchingContent(true);

    const timer = setTimeout(() => {
      searchChatHistory(term)
        .then((hits) => {
          if (cancelled || requestId !== searchRequestIdRef.current) return;
          const normalized: ChatContentSearchHit[] = (Array.isArray(hits) ? hits : [])
            .filter((hit) => hit && typeof hit.session_id === 'string' && hit.session_id)
            .map((hit) => ({
              session_id: String(hit.session_id),
              title: String(hit.title || 'Conversa'),
              role: String(hit.role || ''),
              snippet: String(hit.snippet || ''),
              created_at: String(hit.created_at || ''),
            }));
          setContentResults(normalized);
        })
        .catch(() => {
          // Falha silenciosa: a lista local continua funcionando.
          if (!cancelled && requestId === searchRequestIdRef.current) setContentResults([]);
        })
        .finally(() => {
          if (!cancelled && requestId === searchRequestIdRef.current) setSearchingContent(false);
        });
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchTerm]);

  const contentSearchHits = useMemo(() => {
    const seen = new Map<string, ChatContentSearchHit>();
    contentResults.forEach((hit) => {
      if (!hit.snippet.trim()) return;
      if (!seen.has(hit.session_id)) seen.set(hit.session_id, hit);
    });
    return Array.from(seen.values());
  }, [contentResults]);

  const pinnedSessions = useMemo(() => userSessions.filter((s) => s.pinned), [userSessions]);
  const unpinnedSessions = useMemo(() => userSessions.filter((s) => !s.pinned), [userSessions]);
  const looseSessions = useMemo(() => {
    const validFolderIds = new Set(folders.map((f) => f.id));
    return unpinnedSessions.filter((s) => !s.folderId || !validFolderIds.has(s.folderId));
  }, [unpinnedSessions, folders]);

  const filteredSpecialists: DisplaySession[] = useMemo(() => {
    return resolveQuickChatAgents(activeAgents, searchTerm).map((ag) => ({
      id: ag.id,
      title: ag.properName,
      subtitle: ag.subtitle,
      dateStr: ag.isCustom ? 'Criado' : ag.handle,
      avatarColor: ag.color,
      pinned: false,
      folderId: null,
      studioProjectId: null,
    }));
  }, [activeAgents, searchTerm]);

  const renderCard = (session: DisplaySession, isQuickShortcut = false) => {
    const isActive = activeSessionId === session.id;
    const isRenaming = renamingSessionId === session.id;
    const canDelete = canDeleteConversationCard({ id: session.id, isQuickShortcut });

    return (
      <div
        key={session.id}
        className={`openbot-session-card ${isActive ? 'is-active' : ''}`}
        style={{ padding: '7px 8px', gap: '7px' }}
      >
        <button
          type="button"
          onClick={() => onSelectSession(session.id, session.title)}
          style={{
            flex: 1,
            minWidth: 0,
            background: 'transparent',
            border: 'none',
            padding: 0,
            textAlign: 'left',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
          }}
        >
          {isRenaming ? (
            <input
              type="text"
              value={renameDraft}
              aria-label={`Renomear conversa ${session.title}`}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void handleCommitRename(session.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCommitRename(session.id);
                if (e.key === 'Escape') setRenamingSessionId(null);
              }}
              className="calmon-input"
              style={{ fontSize: '0.78rem', padding: '2px 6px', width: '100%' }}
            />
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', width: '100%' }}>
              <span
                style={{
                  fontSize: '0.8rem',
                  fontWeight: isActive ? 600 : 500,
                  color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {session.title}
              </span>
              <span className="tabular-nums" style={{ fontSize: '0.67rem', color: 'var(--text-muted)', flexShrink: 0 }}>
                {session.dateStr}
              </span>
            </div>
          )}
          <div
            style={{
              fontSize: '0.7rem',
              color: 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {session.subtitle}
          </div>
        </button>

        {!isQuickShortcut && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
            <IconButton
              type="button"
              onClick={(e: React.MouseEvent) => void handleTogglePin(session, e)}
              size="xs"
              className={session.pinned ? 'is-active' : undefined}
              title={session.pinned ? 'Desafixar conversa' : 'Fixar conversa'}
              aria-label={session.pinned ? `Desafixar ${session.title}` : `Fixar ${session.title}`}
              icon={<Pin size={11} color={session.pinned ? 'var(--accent-light)' : undefined} />}
            />

            <Button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setRenameDraft(session.title);
                setRenamingSessionId(session.id);
              }}
              variant="ghost"
              size="xs"
              className="ds-btn--icon"
              title="Renomear conversa"
              aria-label={`Renomear conversa ${session.title}`}
            >
              <Pencil size={11} />
            </Button>

            {folders.length > 0 && (
              <select
                aria-label={`Mover ${session.title} para pasta`}
                value={session.folderId || ''}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => void handleMoveToFolder(session.id, e.target.value || null)}
                title="Mover para pasta"
                style={{
                  width: '20px',
                  height: '20px',
                  opacity: 0.7,
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  fontSize: '0.68rem',
                }}
              >
                <option value="">Sem pasta</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            )}

            {canDelete && (
              <Button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSessionToDelete(session.id);
                }}
                variant="danger-ghost"
                size="xs"
                className="ds-btn--icon openbot-card-delete-btn"
                title="Excluir conversa"
                aria-label={`Excluir conversa ${session.title}`}
              >
                <Trash2 size={11} />
              </Button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <aside
        className={`openbot-conv-rail ${isCollapsed ? 'is-collapsed' : ''}`}
        aria-label="Conversas, pastas e projetos"
      >
        {/* Topo: Busca e Novo Chat */}
        <div style={{ padding: '12px 10px 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              backgroundColor: 'var(--bg-input)',
              borderRadius: 'var(--radius-md)',
              padding: '6px 9px',
              border: '1px solid var(--border-color)',
            }}
          >
            <Search size={13} color="var(--text-muted)" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar conversas"
              aria-label="Buscar conversas"
              style={{
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: 'var(--text-primary)',
                fontSize: '0.8rem',
                width: '100%',
              }}
            />
          </div>

          <Button
            type="button"
            onClick={onNewChat}
            variant="secondary"
            size="sm"
            className="ds-btn--icon"
            title="Iniciar novo chat"
            aria-label="Iniciar novo chat"
          >
            <Plus size={15} />
          </Button>
        </div>

        {/* Scrollable Content */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '4px 8px calc(12px + var(--calmon-dock-clearance, 0px)) 8px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          {/* Seção: Projetos do Estúdio */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ padding: '2px 4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                Projetos do Estúdio
              </span>
              {onOpenStudioProjectModal && (
                <Button
                  type="button"
                  onClick={() => onOpenStudioProjectModal(null)}
                  variant="ghost"
                  size="xs"
                  aria-label="Novo projeto do estúdio"
                  title="Criar Projeto com instruções permanentes e RAG"
                >
                  <Plus size={11} />
                  <span>Novo</span>
                </Button>
              )}
            </div>

            {studioProjects.length === 0 ? (
              <div style={{ padding: '4px 6px', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                Agrupe chats com instruções e documentos fixos.
              </div>
            ) : (
              studioProjects.map((proj) => {
                const isActiveProj = activeStudioProjectId === proj.id;
                return (
                  <div
                    key={proj.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '4px 6px',
                      borderRadius: 'var(--radius-md)',
                      backgroundColor: isActiveProj ? 'var(--accent-soft)' : 'transparent',
                      border: isActiveProj ? '1px solid var(--border-accent)' : '1px solid transparent',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectStudioProject?.(isActiveProj ? null : proj)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '7px',
                        background: 'transparent',
                        border: 'none',
                        padding: '2px 0',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <FolderKanban size={13} color={proj.color || 'var(--accent-light)'} style={{ flexShrink: 0 }} />
                      <span
                        style={{
                          fontSize: '0.78rem',
                          fontWeight: isActiveProj ? 600 : 500,
                          color: isActiveProj ? 'var(--text-primary)' : 'var(--text-secondary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          flex: 1,
                        }}
                      >
                        {proj.name}
                      </span>
                      <span className="tabular-nums" style={{ fontSize: '0.67rem', color: 'var(--text-muted)' }}>
                        {proj.document_count || 0} doc
                      </span>
                    </button>
                    {onOpenStudioProjectModal && (
                      <Button
                        type="button"
                        onClick={() => onOpenStudioProjectModal(proj)}
                        variant="ghost"
                        size="xs"
                        className="ds-btn--icon"
                        aria-label={`Configurar projeto ${proj.name}`}
                        title="Configurar instruções e documentos"
                      >
                        <Settings2 size={11} />
                      </Button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Seção: Pastas */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderTop: '1px solid var(--border-subtle)', paddingTop: '8px' }}>
            <div style={{ padding: '2px 4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                Pastas
              </span>
              <Button
                type="button"
                onClick={() => setCreatingFolder((prev) => !prev)}
                variant="ghost"
                size="xs"
                aria-label="Criar nova pasta de conversas"
                title="Criar pasta"
              >
                <FolderPlus size={11} />
                <span>Nova</span>
              </Button>
            </div>

            {creatingFolder && (
              <form onSubmit={handleCreateFolder} style={{ display: 'flex', gap: '4px', padding: '2px 4px' }}>
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Nome da pasta…"
                  aria-label="Nome da nova pasta"
                  className="calmon-input"
                  style={{ flex: 1, fontSize: '0.76rem', padding: '4px 7px' }}
                />
                <Button type="submit"
                  variant="primary"
                  size="xs" aria-label="Salvar nova pasta">
                  <Check size={12} />
                </Button>
              </form>
            )}

            {folders.map((folder) => {
              const folderSessions = unpinnedSessions.filter((s) => s.folderId === folder.id);
              const isFolderCollapsed = Boolean(collapsedFolders[folder.id]);
              return (
                <div key={folder.id} style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '3px 4px' }}>
                    {renamingFolderId === folder.id ? (
                      <form
                        style={{ flex: 1, display: 'flex', alignItems: 'center', gap: '4px' }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameFolder(folder.id, folder.name);
                        }}
                      >
                        <input
                          type="text"
                          ref={renameFolderInputRef}
                          value={renameFolderDraft}
                          aria-label={`Novo nome da pasta ${folder.name}`}
                          onChange={(e) => setRenameFolderDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setRenamingFolderId(null);
                          }}
                          className="calmon-input"
                          style={{ fontSize: '0.76rem', padding: '2px 6px', flex: 1 }}
                        />
                        <Button
                          type="submit"
                          variant="ghost"
                          size="xs"
                          className="ds-btn--icon"
                          aria-label="Salvar nome da pasta"
                          title="Salvar"
                        >
                          <Check size={11} />
                        </Button>
                        <Button
                          type="button"
                          onClick={() => setRenamingFolderId(null)}
                          variant="ghost"
                          size="xs"
                          className="ds-btn--icon"
                          aria-label="Cancelar renomeação"
                          title="Cancelar"
                        >
                          <X size={11} />
                        </Button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedFolders((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))
                        }
                        aria-expanded={!isFolderCollapsed}
                        style={{
                          flex: 1,
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          background: 'transparent',
                          border: 'none',
                          padding: 0,
                          cursor: 'pointer',
                          color: 'var(--text-secondary)',
                          fontSize: '0.76rem',
                          fontWeight: 600,
                        }}
                      >
                        {isFolderCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                        <Folder size={12} color={folder.color || 'var(--accent-light)'} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {folder.name}
                        </span>
                        <span className="tabular-nums" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                          ({folderSessions.length})
                        </span>
                      </button>
                    )}
                    {renamingFolderId !== folder.id && (
                      <Button
                        type="button"
                        onClick={() => {
                          setRenamingFolderId(folder.id);
                          setRenameFolderDraft(folder.name);
                        }}
                        variant="ghost"
                        size="xs"
                        className="ds-btn--icon"
                        aria-label={`Renomear pasta ${folder.name}`}
                        title="Renomear pasta"
                      >
                        <Pencil size={11} />
                      </Button>
                    )}
                    <Button
                      type="button"
                      onClick={() => void handleDeleteFolder(folder.id, folder.name)}
                      variant="danger-ghost"
                      size="xs"
                      className="ds-btn--icon"
                      aria-label={`Excluir pasta ${folder.name}`}
                      title="Excluir pasta"
                    >
                      <Trash2 size={11} />
                    </Button>
                  </div>
                  {!isFolderCollapsed && (
                    <div style={{ paddingLeft: '10px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      {folderSessions.length === 0 ? (
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', padding: '2px 6px' }}>
                          Pasta vazia
                        </div>
                      ) : (
                        folderSessions.map((s) => renderCard(s, false))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Seção: Fixadas */}
          {pinnedSessions.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', borderTop: '1px solid var(--border-subtle)', paddingTop: '8px' }}>
              <div style={{ padding: '2px 4px', fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                Fixadas ({pinnedSessions.length})
              </div>
              {pinnedSessions.map((s) => renderCard(s, false))}
            </div>
          )}

          {/* Seção: Resultados no conteúdo (busca no backend) */}
          {searchTerm.trim() && (contentSearchHits.length > 0 || searchingContent) && (
            <div
              data-testid="chat-content-search-results"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '3px',
                borderTop: '1px solid var(--border-subtle)',
                paddingTop: '8px',
              }}
            >
              <div style={{ padding: '2px 4px', fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                Resultados no conteúdo
              </div>
              {searchingContent && contentSearchHits.length === 0 ? (
                <div style={{ padding: '4px 6px', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                  Pesquisando no conteúdo...
                </div>
              ) : (
                contentSearchHits.map((hit) => {
                  const roleLabel =
                    hit.role === 'user' ? 'Você' : hit.role === 'assistant' ? 'Calmon IA' : 'Ferramenta';
                  return (
                    <Button
                      key={hit.session_id}
                      type="button"
                      data-testid="chat-content-search-hit"
                      onClick={() => onSelectSession(hit.session_id, hit.title)}
                      variant="ghost"
                      block
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: '2px',
                        textAlign: 'left',
                        padding: '6px 8px',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '0.78rem',
                          fontWeight: 600,
                          maxWidth: '100%',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {hit.title}
                      </span>
                      <span
                        style={{
                          fontSize: '0.69rem',
                          color: 'var(--text-muted)',
                          maxWidth: '100%',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {roleLabel} · {hit.snippet}
                      </span>
                    </Button>
                  );
                })
              )}
            </div>
          )}

          {/* Seção: Recentes + Seletor de Especialistas */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', borderTop: '1px solid var(--border-subtle)', paddingTop: '8px' }}>
            <div style={{ padding: '2px 4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'relative' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                Recentes
              </span>

              <div style={{ position: 'relative' }}>
                <Button
                  type="button"
                  onClick={() => setShowModeMenu((prev) => !prev)}
                  variant="ghost"
                  size="xs"
                  title="Configurar sugestões de agentes"
                >
                  <span>{agentsMode === 'auto' ? 'Auto' : agentsMode === 'always' ? 'Agentes' : 'Limpo'}</span>
                  <ChevronDown size={11} />
                </Button>

                {showModeMenu && (
                  <div
                    style={{
                      position: 'absolute',
                      top: '26px',
                      right: 0,
                      width: '210px',
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-color)',
                      borderRadius: 'var(--radius-md)',
                      boxShadow: 'var(--shadow-lg)',
                      padding: '6px',
                      zIndex: 300,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '2px',
                    }}
                  >
                    {([
                      { id: 'auto' as RailAgentsMode, title: 'Automático', desc: 'Some após criar conversa' },
                      { id: 'always' as RailAgentsMode, title: 'Seção Separada', desc: 'Sempre visível abaixo' },
                      { id: 'never' as RailAgentsMode, title: 'Modo Limpo', desc: 'Apenas conversas reais' },
                    ]).map((opt) => (
                      <Button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSetMode(opt.id)}
                        variant="ghost"
                        size="sm"
                        block
                        className={`ds-btn--between ${agentsMode === opt.id ? 'is-active' : ''}`}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                          <span style={{ fontWeight: 600 }}>{opt.title}</span>
                          <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{opt.desc}</span>
                        </div>
                        {agentsMode === opt.id && <Check size={13} color="var(--accent-light)" />}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {historyError && (
              <div style={{ padding: '4px 6px', fontSize: '0.7rem', color: 'var(--danger-color)' }}>
                {historyError}
              </div>
            )}

            {looseSessions.length > 0 ? (
              looseSessions.map((session) => renderCard(session, false))
            ) : userSessions.length === 0 ? (
              agentsMode === 'never' ? (
                <div style={{ padding: '24px 10px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                  <MessageSquare size={20} color="var(--text-muted)" />
                  <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
                    Nenhuma conversa recente
                  </span>
                  <Button type="button" onClick={onNewChat}
                    variant="primary"
                    size="xs">
                    + Novo Chat
                  </Button>
                </div>
              ) : (
                <>
                  <div style={{ padding: '2px 4px', fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                    Meus Agentes ({filteredSpecialists.length})
                  </div>
                  {filteredSpecialists.map((agent) => renderCard(agent, true))}
                </>
              )
            ) : null}

            {userSessions.length > 0 && agentsMode === 'always' && (
              <div style={{ marginTop: '8px', borderTop: '1px solid var(--border-subtle)', paddingTop: '6px' }}>
                <button
                  type="button"
                  onClick={() => setSpecialistsCollapsed((prev) => !prev)}
                  aria-expanded={!specialistsCollapsed}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 4px',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    color: 'var(--text-muted)',
                    fontSize: '0.7rem',
                    fontWeight: 600,
                  }}
                >
                  <span>Meus Agentes ({filteredSpecialists.length})</span>
                  {specialistsCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                </button>
                {!specialistsCollapsed && filteredSpecialists.map((agent) => renderCard(agent, true))}
              </div>
            )}
          </div>
        </div>
      </aside>

      <ConfirmDialog
        isOpen={Boolean(sessionToDelete)}
        title="Excluir Conversa"
        description="Tem certeza que deseja excluir esta conversa do histórico? Esta ação é irreversível."
        confirmLabel="Excluir"
        tone="danger"
        onConfirm={handleDeleteConfirmed}
        onCancel={() => setSessionToDelete(null)}
      />
    </>
  );
};
