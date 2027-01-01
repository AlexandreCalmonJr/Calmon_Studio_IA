import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  Download,
  Folder,
  FolderPlus,
  MessageSquare,
  PanelRightClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AgentItem } from '../data/agents';
import { fetchAgents } from '../lib/agents';
import {
  createChatFolder,
  deleteChatFolder,
  deleteChatSession,
  exportChatSession,
  fetchChatFolders,
  fetchChatSessions,
  formatSessionDate,
  pinChatSession,
  renameChatSession,
  searchChatSessions,
  setChatSessionFolder,
  type ChatFolder,
  type ChatSearchHit,
  type ChatSessionItem,
} from '../lib/conversations';
import { fetchWorkspaceProjects, type WorkspaceProjectSummary } from '../lib/git';
import { Tabs } from './ui';

type DrawerTab = 'conversas' | 'agentes' | 'projetos';

interface StudioDrawerProps {
  visible: boolean;
  onNewChat: () => void;
  onSelectAgent: (agent: AgentItem) => void;
  /** Abre uma conversa direta (sessão dedicada) com o especialista. */
  onOpenAgentChat: (agent: AgentItem) => void;
  /** Abre uma conversa existente em uma nova aba do chat. */
  onOpenConversation: (sessionId: string, title: string) => void;
  /** Recolhe a coluna de contexto (estado vive no App). */
  onCollapse?: () => void;
}

interface AgentLike {
  role: string;
  name?: string;
  proper_name?: string;
  handle?: string;
  mission?: string;
  category?: string;
  is_custom?: boolean;
}

const itemButton =
  'w-full text-left px-2.5 py-1.5 rounded-xl transition-colors cursor-pointer hover:bg-[#EFECE5]/60';

/** Coluna de contexto do AI Studio: conversas, agentes e projetos reais. */
export function StudioDrawer({
  visible,
  onNewChat,
  onSelectAgent,
  onOpenAgentChat,
  onOpenConversation,
  onCollapse,
}: StudioDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('conversas');
  const [search, setSearch] = useState('');
  const [sessions, setSessions] = useState<ChatSessionItem[]>([]);
  const [agents, setAgents] = useState<AgentLike[]>([]);
  const [projects, setProjects] = useState<WorkspaceProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [serverHits, setServerHits] = useState<ChatSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [folders, setFolders] = useState<ChatFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [folderPickerId, setFolderPickerId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.allSettled([
      fetchChatSessions(),
      fetchAgents(),
      fetchWorkspaceProjects(),
      fetchChatFolders(),
    ]).then(([sessionsRes, agentsRes, projectsRes, foldersRes]) => {
      if (cancelled) return;
      if (sessionsRes.status === 'fulfilled') setSessions(sessionsRes.value);
      if (agentsRes.status === 'fulfilled') setAgents(agentsRes.value as AgentLike[]);
      if (projectsRes.status === 'fulfilled') setProjects(projectsRes.value);
      if (foldersRes.status === 'fulfilled') setFolders(foldersRes.value);
      const failure = [sessionsRes, agentsRes, projectsRes].find((r) => r.status === 'rejected');
      if (failure && failure.status === 'rejected') {
        setError(
          failure.reason instanceof Error ? failure.reason.message : 'Falha ao carregar a coluna.'
        );
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const term = search.trim().toLowerCase();
  const matches = (text: string) => !term || text.toLowerCase().includes(term);

  // Busca no servidor (também dentro das mensagens), com debounce.
  useEffect(() => {
    if (!term || tab !== 'conversas') {
      setServerHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      searchChatSessions(search.trim())
        .then((hits) => {
          if (!cancelled) setServerHits(hits);
        })
        .catch(() => {
          if (!cancelled) setServerHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, tab, term]);

  const visibleSessions = useMemo(
    () =>
      sessions
        .filter((session) => matches(`${session.title ?? ''} ${session.first_prompt ?? ''}`))
        .filter((session) => !activeFolderId || session.folder_id === activeFolderId)
        // Fixadas primeiro, como no rail do app antigo.
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    [activeFolderId, sessions, term]
  );
  const visibleAgents = useMemo(
    () =>
      agents.filter((agent) =>
        matches(
          `${agent.proper_name ?? ''} ${agent.name ?? ''} ${agent.role} ${agent.mission ?? ''}`
        )
      ),
    [agents, term]
  );
  const visibleProjects = useMemo(
    () => projects.filter((project) => matches(`${project.name ?? ''} ${project.id}`)),
    [projects, term]
  );

  if (!visible) return null;

  const beginRename = (session: ChatSessionItem) => {
    setConfirmDeleteId(null);
    setRenamingId(session.session_id);
    setRenameValue(session.title || session.first_prompt || '');
  };

  const saveRename = async (sessionId: string) => {
    const title = renameValue.trim();
    setRenamingId(null);
    if (!title) return;
    try {
      await renameChatSession(sessionId, title);
      setSessions((prev) =>
        prev.map((session) => (session.session_id === sessionId ? { ...session, title } : session))
      );
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao renomear a conversa.');
    }
  };

  const removeSession = async (sessionId: string) => {
    setConfirmDeleteId(null);
    try {
      await deleteChatSession(sessionId);
      setSessions((prev) => prev.filter((session) => session.session_id !== sessionId));
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao excluir a conversa.');
    }
  };

  const downloadSession = async (session: ChatSessionItem) => {
    try {
      const blob = await exportChatSession(session.session_id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${(session.title || 'conversa').replace(/[^\w-]+/g, '_')}.md`;
      anchor.click();
      URL.revokeObjectURL(url);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao exportar a conversa.');
    }
  };

  const actionIcon =
    'flex h-5 w-5 items-center justify-center rounded-md text-[#8C877E] transition-colors hover:bg-[#EFECE5] hover:text-[#1E1D1B] cursor-pointer';

  const togglePin = async (session: ChatSessionItem) => {
    const next = !session.pinned;
    try {
      await pinChatSession(session.session_id, next);
      setSessions((prev) =>
        prev.map((item) =>
          item.session_id === session.session_id ? { ...item, pinned: next } : item
        )
      );
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao fixar a conversa.');
    }
  };

  const folderChip =
    'rounded-full border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10.5px] text-[#4A4640] hover:border-[#CFC9BD] cursor-pointer';

  const saveFolder = async () => {
    const name = newFolderName.trim();
    setCreatingFolder(false);
    setNewFolderName('');
    if (!name) return;
    try {
      const folder = await createChatFolder(name);
      setFolders((prev) => [...prev, folder]);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao criar a pasta.');
    }
  };

  const removeFolder = async (folder: ChatFolder) => {
    try {
      await deleteChatFolder(folder.id);
      setFolders((prev) => prev.filter((item) => item.id !== folder.id));
      if (activeFolderId === folder.id) setActiveFolderId('');
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao excluir a pasta.');
    }
  };

  const moveToFolder = async (session: ChatSessionItem, folderId: string | null) => {
    setFolderPickerId(null);
    try {
      await setChatSessionFolder(session.session_id, folderId);
      setSessions((prev) =>
        prev.map((item) =>
          item.session_id === session.session_id ? { ...item, folder_id: folderId } : item
        )
      );
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao mover a conversa.');
    }
  };

  const agentItem = (agent: AgentLike): AgentItem => {
    const mention = agent.handle?.startsWith('@')
      ? agent.handle
      : `@${(agent.proper_name || agent.name || agent.role).toLowerCase().replace(/\s+/g, '_')}`;
    return {
      id: agent.role,
      name: agent.proper_name || agent.name || agent.role,
      role: agent.mission || agent.category || 'Especialista',
      badge: mention,
      isCreated: Boolean(agent.is_custom),
    };
  };

  const chooseAgent = (agent: AgentLike) => {
    onSelectAgent(agentItem(agent));
  };

  return (
    <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-l border-[#EAE6DF] flex flex-col select-none">
      <div className="px-3 pt-3 pb-2.5 flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Buscar na coluna de contexto"
            placeholder={
              tab === 'conversas'
                ? 'Buscar conversas'
                : tab === 'agentes'
                  ? 'Buscar agentes'
                  : 'Buscar projetos'
            }
            className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
        </div>
        <button
          type="button"
          onClick={onNewChat}
          title="Novo Chat"
          className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4 stroke-[1.75]" />
        </button>
        {onCollapse ? (
          <button
            type="button"
            onClick={onCollapse}
            title="Recolher coluna de contexto"
            aria-label="Recolher coluna de contexto"
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
          >
            <PanelRightClose className="w-4 h-4 stroke-[1.75]" />
          </button>
        ) : null}
      </div>

      <div className="px-3 pb-2">
        <Tabs<DrawerTab>
          label="Seções da coluna de contexto"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'conversas', label: 'Conversas' },
            { id: 'agentes', label: 'Agentes' },
            { id: 'projetos', label: 'Projetos' },
          ]}
        />
      </div>

      <div className="flex-1 overflow-y-auto thin-scroll px-2.5 pb-2.5">
        {error ? (
          <p role="alert" className="m-0 my-2 rounded-xl border border-[#E8C3BE] bg-[#F9E7E5] px-2.5 py-2 text-[11px] text-[#B4473A]">
            {error}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="m-0 my-2 rounded-xl border border-[#E8C3BE] bg-[#F9E7E5] px-2.5 py-2 text-[11px] text-[#B4473A]">
            {actionError}
          </p>
        ) : null}

        {loading ? (
          <p role="status" className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]">
            Carregando…
          </p>
        ) : tab === 'conversas' ? (
          <>
            <div className="flex items-center justify-between px-2.5 py-1.5 text-[12px] font-semibold text-[#1E1D1B]">
              Recentes
              <ChevronDown className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
            </div>

            {/* Pastas: filtrar, criar e excluir */}
            <div className="flex flex-wrap items-center gap-1 px-2.5 pb-1.5">
              <button
                type="button"
                onClick={() => setActiveFolderId('')}
                className={`rounded-full border px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                  activeFolderId === ''
                    ? 'border-[#CFC9BD] bg-[#EFECE5] text-[#1E1D1B]'
                    : 'border-[#E5E0D6] bg-white text-[#8C877E] hover:text-[#1E1D1B]'
                }`}
              >
                Todas
              </button>
              {folders.map((folder) => (
                <span
                  key={folder.id}
                  className={`group/folder inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition-colors ${
                    activeFolderId === folder.id
                      ? 'border-[#CFC9BD] bg-[#EFECE5] text-[#1E1D1B]'
                      : 'border-[#E5E0D6] bg-white text-[#8C877E]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveFolderId(folder.id)}
                    className="cursor-pointer"
                  >
                    {folder.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeFolder(folder)}
                    aria-label={`Excluir pasta ${folder.name}`}
                    className="hidden text-[#B4473A] group-hover/folder:inline cursor-pointer"
                  >
                    ×
                  </button>
                </span>
              ))}
              {creatingFolder ? (
                <input
                  autoFocus
                  value={newFolderName}
                  onChange={(event) => setNewFolderName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void saveFolder();
                    if (event.key === 'Escape') {
                      setCreatingFolder(false);
                      setNewFolderName('');
                    }
                  }}
                  onBlur={() => {
                    setCreatingFolder(false);
                    setNewFolderName('');
                  }}
                  aria-label="Nome da nova pasta"
                  placeholder="Nome da pasta"
                  className="h-5 w-24 rounded-full border border-[#C9C2B6] bg-white px-2 text-[10.5px] text-[#1E1D1B] focus:outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setCreatingFolder(true)}
                  aria-label="Nova pasta"
                  title="Nova pasta"
                  className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-[#CFC9BD] text-[#8C877E] hover:text-[#1E1D1B] cursor-pointer"
                >
                  <Plus className="h-2.5 w-2.5" />
                </button>
              )}
            </div>
            {term ? (
              searching ? (
                <p className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]" role="status">
                  Buscando…
                </p>
              ) : serverHits.length === 0 ? (
                <p className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]">
                  Nenhum resultado para “{search.trim()}”.
                </p>
              ) : (
                serverHits.slice(0, 10).map((hit, index) => (
                  <button
                    key={`${hit.session_id}-${index}`}
                    type="button"
                    onClick={() => onOpenConversation(hit.session_id, hit.title || 'Conversa')}
                    className={itemButton}
                  >
                    <span className="block truncate text-[12.5px] text-[#1E1D1B]">
                      {hit.title || hit.session_id}
                    </span>
                    <span className="mt-0.5 block truncate text-[10.5px] text-[#8C877E]">
                      {hit.role === 'user' ? 'Você' : 'Calmon'}: {hit.snippet}
                    </span>
                  </button>
                ))
              )
            ) : visibleSessions.length === 0 ? (
              <p className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]">Nenhuma conversa salva.</p>
            ) : (
              visibleSessions.map((session) =>
                renamingId === session.session_id ? (
                  <div key={session.session_id} className="flex items-center gap-1 px-2.5 py-1.5">
                    <input
                      autoFocus
                      value={renameValue}
                      onChange={(event) => setRenameValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void saveRename(session.session_id);
                        if (event.key === 'Escape') setRenamingId(null);
                      }}
                      aria-label="Novo título da conversa"
                      className="h-7 min-w-0 flex-1 rounded-lg border border-[#C9C2B6] bg-white px-2 text-[12px] text-[#1E1D1B] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void saveRename(session.session_id)}
                      aria-label="Salvar título"
                      className={actionIcon}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingId(null)}
                      aria-label="Cancelar renomeação"
                      className={actionIcon}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <div key={session.session_id} className="group relative">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenConversation(
                          session.session_id,
                          session.title || session.first_prompt || 'Conversa'
                        )
                      }
                      className={`${itemButton} pr-24`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] text-[#1E1D1B]">
                          {session.title || session.first_prompt || session.session_id}
                        </span>
                        {session.pinned ? (
                          <span className="text-[10px] text-[#D98A6C]">fixada</span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 flex items-center justify-between text-[10.5px] text-[#8C877E]">
                        <span>{session.task_count ?? 0} mensagens</span>
                        <span>{formatSessionDate(session.last_activity)}</span>
                      </span>
                    </button>
                    <div
                      className={`absolute right-1 top-1 items-center gap-0.5 ${
                        confirmDeleteId === session.session_id ? 'flex' : 'hidden group-hover:flex'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void togglePin(session)}
                        title={session.pinned ? 'Desafixar conversa' : 'Fixar conversa'}
                        aria-label={`${session.pinned ? 'Desafixar' : 'Fixar'} ${session.title || session.session_id}`}
                        className={actionIcon}
                      >
                        {session.pinned ? (
                          <PinOff className="h-3 w-3" />
                        ) : (
                          <Pin className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setFolderPickerId((current) =>
                            current === session.session_id ? null : session.session_id
                          )
                        }
                        title="Mover para pasta"
                        aria-label={`Mover ${session.title || session.session_id} para pasta`}
                        className={actionIcon}
                      >
                        <Folder className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => beginRename(session)}
                        title="Renomear conversa"
                        aria-label={`Renomear ${session.title || session.session_id}`}
                        className={actionIcon}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void downloadSession(session)}
                        title="Exportar conversa (markdown)"
                        aria-label={`Exportar ${session.title || session.session_id}`}
                        className={actionIcon}
                      >
                        <Download className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          confirmDeleteId === session.session_id
                            ? void removeSession(session.session_id)
                            : setConfirmDeleteId(session.session_id)
                        }
                        title={
                          confirmDeleteId === session.session_id
                            ? 'Clique de novo para excluir'
                            : 'Excluir conversa'
                        }
                        aria-label={
                          confirmDeleteId === session.session_id
                            ? `Confirmar exclusão de ${session.title || session.session_id}`
                            : `Excluir ${session.title || session.session_id}`
                        }
                        className={`${actionIcon} ${
                          confirmDeleteId === session.session_id
                            ? 'bg-[#F9E7E5] text-[#B4473A] hover:bg-[#F9E7E5] hover:text-[#B4473A]'
                            : ''
                        }`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    {folderPickerId === session.session_id && (
                      <div className="flex flex-wrap gap-1 px-2.5 pb-1.5">
                        <button
                          type="button"
                          onClick={() => void moveToFolder(session, null)}
                          className={folderChip}
                        >
                          Sem pasta
                        </button>
                        {folders.map((folder) => (
                          <button
                            key={folder.id}
                            type="button"
                            onClick={() => void moveToFolder(session, folder.id)}
                            className={folderChip}
                          >
                            {folder.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              )
            )}
          </>
        ) : tab === 'agentes' ? (
          <>
            <div className="px-2.5 py-1.5 text-[12px] font-semibold text-[#1E1D1B]">
              Meus Agentes ({agents.length})
            </div>
            {visibleAgents.length === 0 ? (
              <p className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]">Nenhum agente encontrado.</p>
            ) : (
              visibleAgents.map((agent) => {
                const label = agent.proper_name || agent.name || agent.role;
                return (
                  <div key={agent.role} className="flex items-start gap-1">
                    <button
                      type="button"
                      onClick={() => chooseAgent(agent)}
                      title={`Mencionar ${label} no chat`}
                      className={`${itemButton} min-w-0 flex-1`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] font-medium text-[#1E1D1B]">
                          {label}
                        </span>
                        <span className="shrink-0 text-[10px] text-[#8C877E]">
                          {agent.is_custom ? 'Criado' : agent.handle || agent.category || 'núcleo'}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-[10.5px] text-[#8C877E]">
                        {agent.mission || agent.category || 'Especialista'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenAgentChat(agentItem(agent))}
                      title={`Conversar diretamente com ${label}`}
                      aria-label={`Conversar diretamente com ${label}`}
                      className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#6E6A63] transition-colors hover:bg-[#EFECE5] hover:text-[#1E1D1B] cursor-pointer"
                    >
                      <MessageSquare className="h-3.5 w-3.5 stroke-[1.7]" />
                    </button>
                  </div>
                );
              })
            )}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between px-2.5 py-1.5 text-[12px] font-semibold text-[#1E1D1B]">
              Projetos do Workspace
              <FolderPlus className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
            </div>
            {visibleProjects.length === 0 ? (
              <p className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]">Nenhum projeto no workspace.</p>
            ) : (
              visibleProjects.map((project) => (
                <div key={project.id} className="px-2.5 py-1.5 text-[12px]">
                  <p className="m-0 truncate font-medium text-[#1E1D1B]">
                    {project.name || project.id}
                  </p>
                  <p className="m-0 truncate text-[10.5px] text-[#8C877E]">{project.path || project.id}</p>
                </div>
              ))
            )}
          </>
        )}
      </div>
    </aside>
  );
}
