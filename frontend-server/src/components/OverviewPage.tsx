import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Download,
  FileText,
  GraduationCap,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Wrench,
} from 'lucide-react';
import { Alert, EmptyState, Page, Spinner } from './ui';
import {
  OVERVIEW_SOURCE_LABELS,
  buildRecentActivities,
  loadOverview,
  type OverviewActivityKind,
  type OverviewSnapshot,
  type OverviewSource,
} from '../lib/overview';

const PANEL =
  'rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] shadow-[0_1px_3px_rgba(30,29,27,0.02)]';
const DETAIL = 'text-[11.5px] text-[#7A756C] mt-1';
const ACTION =
  'flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)] disabled:opacity-50 disabled:cursor-not-allowed';

const ACTIVITY_ICON: Record<OverviewActivityKind, ReactNode> = {
  approval: <Shield className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />,
  task: <FileText className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />,
  project: <Wrench className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />,
  memory: <GraduationCap className="w-4 h-4 text-[#7A756C] stroke-[1.6]" />,
};

type SparkVariant = 'trend' | 'flat' | 'wave' | 'dot';

function Sparkline({ id, variant }: { id: string; variant: SparkVariant }) {
  const fillId = `${id}-fill`;
  return (
    <svg width="72" height="36" viewBox="0 0 72 36" className="shrink-0 overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#B8B2A6" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#B8B2A6" stopOpacity="0" />
        </linearGradient>
      </defs>
      {variant === 'trend' && (
        <>
          <path d="M 2 28 L 16 20 L 28 24 L 44 12 L 56 16 L 70 6 L 70 36 L 2 36 Z" fill={`url(#${fillId})`} />
          <path d="M 2 28 L 16 20 L 28 24 L 44 12 L 56 16 L 70 6" fill="none" stroke="#B3ACA0" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {variant === 'flat' && (
        <line x1="2" y1="26" x2="70" y2="26" stroke="#B3ACA0" strokeWidth="1.6" strokeLinecap="round" />
      )}
      {variant === 'wave' && (
        <>
          <path d="M 2 18 Q 14 15, 24 18 T 46 18 T 70 18 L 70 36 L 2 36 Z" fill={`url(#${fillId})`} />
          <path d="M 2 18 Q 14 15, 24 18 T 46 18 T 70 18" fill="none" stroke="#B3ACA0" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {variant === 'dot' && (
        <>
          <path d="M 2 28 Q 18 16, 30 20 T 52 14 T 68 8 L 68 36 L 2 36 Z" fill={`url(#${fillId})`} />
          <path d="M 2 28 Q 18 16, 30 20 T 52 14 T 68 8" fill="none" stroke="#B3ACA0" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="68" cy="8" r="2.2" fill="#B3ACA0" />
        </>
      )}
    </svg>
  );
}

function KpiCard({
  label,
  value,
  detail,
  spark,
}: {
  label: string;
  value: ReactNode;
  detail: string;
  spark: ReactNode;
}) {
  return (
    <div className={`${PANEL} px-5 py-4 flex items-center justify-between gap-3`}>
      <div>
        <div className="text-[12.5px] text-[#6E6A63]">{label}</div>
        <div className="text-[30px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight mt-1">
          {value}
        </div>
        <div className={DETAIL}>{detail}</div>
      </div>
      {spark}
    </div>
  );
}

export function OverviewPage({ onCreateProject }: { onCreateProject?: () => void } = {}) {
  const [snapshot, setSnapshot] = useState<Partial<OverviewSnapshot>>({});
  const [errors, setErrors] = useState<Partial<Record<OverviewSource, string>>>({});
  const [loading, setLoading] = useState(true);
  const [exportedAt, setExportedAt] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const handleExport = () => {
    const payload = {
      exported_at: new Date().toISOString(),
      health: snapshot.health ?? null,
      resources: snapshot.resources ?? null,
      approvals: snapshot.approvals ?? [],
      agents: snapshot.agents ?? [],
      tasks: snapshot.tasks ?? [],
      projects: snapshot.projects ?? [],
      brain: snapshot.brain ?? null,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'calmon-visao-geral.json';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    setExportedAt(new Date().toLocaleTimeString('pt-BR'));
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await loadOverview();
      setSnapshot((previous) => ({ ...previous, ...result.data }));
      setErrors(result.errors);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const { health, resources, approvals, agents, tasks, projects, brain } = snapshot;

  const pendingApprovals = approvals?.filter((item) => item.status === 'pending').length;
  const totalTasks = tasks?.length;
  const completedTasks = tasks?.filter(
    (task) => task.is_completed || task.status === 'completed'
  ).length;
  const activeTasks = totalTasks === undefined ? undefined : totalTasks - (completedTasks ?? 0);
  const completionRate = totalTasks
    ? Math.round(((completedTasks ?? 0) / totalTasks) * 100)
    : undefined;
  const queueActive = health?.components?.inference_queue?.active ?? resources?.inference_queue_active;
  const queueWaiting = health?.components?.inference_queue?.waiting ?? resources?.inference_queue_waiting;
  const activities = buildRecentActivities({ approvals, tasks, projects, brain });
  const term = query.trim().toLowerCase();
  const matches = (values: Array<string | undefined>) =>
    !term || values.some((value) => typeof value === 'string' && value.toLowerCase().includes(term));
  const filteredActivities = activities.filter((item) => matches([item.text, item.kind]));
  const projectRows = (projects ?? []).filter((project) =>
    matches([project.name, project.path, project.description, project.type, project.id])
  );

  const healthLabel = health
    ? health.status === 'healthy'
      ? 'Sistema operacional'
      : health.status === 'degraded'
        ? 'Sistema degradado'
        : `Sistema ${health.status}`
    : 'Sistema sem dados';

  const value = (node: ReactNode, ready: boolean): ReactNode =>
    loading && !ready ? <Spinner label="Carregando indicador" className="h-6 w-6" /> : node;

  const resourceLine = resources
    ? `Instantâneo: CPU ${resources.cpu_percent ?? '—'}% · RAM ${resources.ram_percent ?? '—'}% · disco ${resources.disk_percent ?? '—'}%.`
    : 'O backend não expôs os recursos do anfitrião nesta consulta.';

  return (
    <Page>
      {/* Top Bar */}
      <div className="px-7 pt-3.5 pb-3 border-b border-[#EAE6DF] flex items-center justify-end shrink-0">
        <div className="relative w-[240px] sm:w-[270px]">
          <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar conversas, projetos e atividades"
            aria-label="Buscar na visão geral"
            className="w-full h-8 pl-8 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
        </div>
      </div>

      {/* Main Content */}
      <div className="px-7 py-6 flex flex-col gap-5 max-w-[1360px] w-full mx-auto" aria-busy={loading}>
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Visão Geral
            </h1>
            <p className="text-[13px] text-[#7A756C] mt-1">
              Acompanhamento de atividades, projetos e desempenho geral
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button type="button" onClick={() => void load()} disabled={loading} className={ACTION}>
              <RefreshCw className={`w-3.5 h-3.5 stroke-[1.8] ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
            </button>
            <button type="button" onClick={onCreateProject} className={ACTION}>
              <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
              <span>Novo projeto</span>
            </button>
            <button type="button" onClick={handleExport} className={ACTION}>
              <Download className="w-3.5 h-3.5 stroke-[1.8]" />
              <span>Exportar</span>
            </button>
          </div>
        </div>

        {(Object.keys(errors) as OverviewSource[]).map((source) => (
          <Alert key={source} tone="danger" title={`Falha ao carregar ${OVERVIEW_SOURCE_LABELS[source]}`}>
            {errors[source]}
          </Alert>
        ))}
        {exportedAt ? (
          <Alert tone="success">Snapshot da Visão Geral exportado às {exportedAt}.</Alert>
        ) : null}

        {/* KPI Cards Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <KpiCard
            label="Atividades Ativas"
            value={value(activeTasks ?? '—', tasks !== undefined)}
            detail={`${pendingApprovals ?? '—'} aprovação(ões) · ${healthLabel}`}
            spark={<Sparkline id="kpi-1" variant="trend" />}
          />
          <KpiCard
            label="Agentes em Execução"
            value={value(queueActive ?? '—', health !== undefined || resources !== undefined)}
            detail={`${agents?.length ?? '—'} agente(s) · ${projects?.length ?? '—'} projeto(s)${
              queueWaiting ? ` · ${queueWaiting} na fila` : ''
            }`}
            spark={<Sparkline id="kpi-2" variant="flat" />}
          />
          <KpiCard
            label="Horas de Execução"
            value="—"
            detail="Sem série histórica neste backend"
            spark={<Sparkline id="kpi-3" variant="wave" />}
          />
          <KpiCard
            label="Tarefas Concluídas"
            value={value(completionRate === undefined ? '—' : `${completionRate}%`, tasks !== undefined)}
            detail={`${completedTasks ?? '—'} de ${totalTasks ?? '—'} concluída(s)`}
            spark={<Sparkline id="kpi-4" variant="dot" />}
          />
        </div>

        {/* Middle 2-Column Section */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Atividades recentes */}
          <section className={`lg:col-span-5 ${PANEL} p-5`}>
            <h2 className="text-[15px] font-semibold text-[#1E1D1B] mb-4">Atividades recentes</h2>
            {loading && activities.length === 0 ? (
              <p className="flex items-center gap-2 py-4 text-[12px] text-[#7A756C]">
                <Spinner label="Carregando atividades" /> Carregando atividades…
              </p>
            ) : filteredActivities.length === 0 ? (
              <EmptyState
                className="border-none bg-transparent px-0 py-6"
                title={activities.length === 0 ? 'Nenhuma atividade recente' : 'Nada encontrado na busca'}
                description={
                  activities.length === 0
                    ? 'Tarefas, aprovações, projetos e memórias do cérebro aparecem aqui.'
                    : 'Ajuste o termo da busca para ver outros itens.'
                }
              />
            ) : (
              <div className="flex flex-col">
                {filteredActivities.map((item, index) => (
                  <div key={item.id} className="relative flex items-start justify-between gap-3 pb-5 last:pb-0">
                    {index < filteredActivities.length - 1 && (
                      <span className="absolute left-[9px] top-6 bottom-1 w-px bg-[#E5E0D6]" aria-hidden="true" />
                    )}
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-5 h-5 flex items-center justify-center shrink-0 mt-0.5 bg-[#FDFBF7]">
                        {ACTIVITY_ICON[item.kind]}
                      </div>
                      <span className="text-[13px] text-[#2C2A27] leading-snug">{item.text}</span>
                    </div>
                    <span className="text-[12px] text-[#8C877E] shrink-0 pt-0.5">{item.time}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Projetos em andamento */}
          <section className={`lg:col-span-7 ${PANEL} p-5`}>
            <h2 className="text-[15px] font-semibold text-[#1E1D1B] mb-3.5">Projetos em andamento</h2>
            {loading && projects === undefined ? (
              <p className="flex items-center gap-2 py-4 text-[12px] text-[#7A756C]">
                <Spinner label="Carregando projetos" /> Carregando projetos…
              </p>
            ) : projectRows.length === 0 ? (
              <EmptyState
                className="border-none bg-transparent px-0 py-6"
                title="Nenhum projeto no workspace"
                description="Crie ou importe um projeto para vê-lo aqui."
              />
            ) : (
              <div className="w-full">
                <div className="grid grid-cols-12 text-[11.5px] text-[#8C877E] pb-2.5 border-b border-[#EFECE5]">
                  <div className="col-span-6">Nome</div>
                  <div className="col-span-4">Progress</div>
                  <div className="col-span-2 text-right">Agentes</div>
                </div>
                <div className="divide-y divide-[#F0ECE4]">
                  {projectRows.map((project) => (
                    <div key={project.id} className="grid grid-cols-12 items-center py-3.5 text-[13px]">
                      <div className="col-span-6 text-[#1E1D1B] font-normal pr-3 truncate">
                        {project.name}
                      </div>
                      <div className="col-span-4 flex items-center gap-3 pr-3">
                        <div className="flex-1 h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden" aria-hidden="true" />
                        <span className="text-[12.5px] text-[#8C877E] w-9 text-right tabular-nums">—</span>
                      </div>
                      <div className="col-span-2 text-right text-[12.5px] text-[#6E6A63]">—</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Bottom Chart Card */}
        <section className={`${PANEL} p-5`}>
          <h2 className="text-[15px] font-semibold text-[#1E1D1B] mb-4">
            Uso e Desempenho (Últimos 7 dias)
          </h2>
          <EmptyState
            className="border-none bg-transparent px-0 py-8"
            title="Sem histórico de 7 dias disponível"
            description={`O backend não expõe uma série temporal de uso. ${resourceLine}`}
          />
        </section>
      </div>
    </Page>
  );
}
