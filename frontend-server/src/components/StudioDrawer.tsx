import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, FolderPlus, PanelRightClose, Plus, Search } from 'lucide-react';
import { AgentItem } from '../data/agents';
import { fetchAgents } from '../lib/agents';
import { fetchChatSessions, formatSessionDate, type ChatSessionItem } from '../lib/conversations';
import { fetchWorkspaceProjects, type WorkspaceProjectSummary } from '../lib/git';
import { Tabs } from './ui';

type DrawerTab = 'conversas' | 'agentes' | 'projetos';

interface StudioDrawerProps {
  visible: boolean;
  onNewChat: () => void;
  onSelectAgent: (agent: AgentItem) => void;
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

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.allSettled([fetchChatSessions(), fetchAgents(), fetchWorkspaceProjects()]).then(
      ([sessionsRes, agentsRes, projectsRes]) => {
        if (cancelled) return;
        if (sessionsRes.status === 'fulfilled') setSessions(sessionsRes.value);
        if (agentsRes.status === 'fulfilled') setAgents(agentsRes.value as AgentLike[]);
        if (projectsRes.status === 'fulfilled') setProjects(projectsRes.value);
        const failure = [sessionsRes, agentsRes, projectsRes].find((r) => r.status === 'rejected');
        if (failure && failure.status === 'rejected') {
          setError(
            failure.reason instanceof Error ? failure.reason.message : 'Falha ao carregar a coluna.'
          );
        }
        setLoading(false);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const term = search.trim().toLowerCase();
  const matches = (text: string) => !term || text.toLowerCase().includes(term);

  const visibleSessions = useMemo(
    () =>
      sessions.filter((session) =>
        matches(`${session.title ?? ''} ${session.first_prompt ?? ''}`)
      ),
    [sessions, term]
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

  const chooseAgent = (agent: AgentLike) => {
    const mention = agent.handle?.startsWith('@')
      ? agent.handle
      : `@${(agent.proper_name || agent.name || agent.role).toLowerCase().replace(/\s+/g, '_')}`;
    onSelectAgent({
      id: agent.role,
      name: agent.proper_name || agent.name || agent.role,
      role: agent.mission || agent.category || 'Especialista',
      badge: mention,
      isCreated: Boolean(agent.is_custom),
    });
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
            {visibleSessions.length === 0 ? (
              <p className="m-0 px-2.5 py-2 text-[11.5px] text-[#8C877E]">Nenhuma conversa salva.</p>
            ) : (
              visibleSessions.map((session) => (
                <button
                  key={session.session_id}
                  type="button"
                  onClick={() =>
                    onOpenConversation(
                      session.session_id,
                      session.title || session.first_prompt || 'Conversa'
                    )
                  }
                  className={itemButton}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12.5px] text-[#1E1D1B]">
                      {session.title || session.first_prompt || session.session_id}
                    </span>
                    {session.pinned ? <span className="text-[10px] text-[#D98A6C]">fixada</span> : null}
                  </span>
                  <span className="mt-0.5 flex items-center justify-between text-[10.5px] text-[#8C877E]">
                    <span>{session.task_count ?? 0} mensagens</span>
                    <span>{formatSessionDate(session.last_activity)}</span>
                  </span>
                </button>
              ))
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
              visibleAgents.map((agent) => (
                <button
                  key={agent.role}
                  type="button"
                  onClick={() => chooseAgent(agent)}
                  className={itemButton}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12.5px] font-medium text-[#1E1D1B]">
                      {agent.proper_name || agent.name || agent.role}
                    </span>
                    <span className="shrink-0 text-[10px] text-[#8C877E]">
                      {agent.is_custom ? 'Criado' : agent.handle || agent.category || 'núcleo'}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-[#8C877E]">
                    {agent.mission || agent.category || 'Especialista'}
                  </span>
                </button>
              ))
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
