import {
  Download,
  FileText,
  GraduationCap,
  Plus,
  Search,
  Shield,
  Wrench,
} from 'lucide-react';

interface RecentActivity {
  id: string;
  text: string;
  time: string;
  icon: 'shield' | 'wrench' | 'file' | 'cap';
}

interface OngoingProject {
  id: string;
  name: string;
  progress: number;
  agentsLabel: string;
}

const RECENT_ACTIVITIES: RecentActivity[] = [
  {
    id: 'act-1',
    text: 'Análise de segurança concluída por Sentinela',
    time: 'há 14m',
    icon: 'shield',
  },
  {
    id: 'act-2',
    text: "Projeto 'Arquitetura Core' atualizado por Vetor",
    time: 'há 42m',
    icon: 'wrench',
  },
  {
    id: 'act-3',
    text: 'Relatório de pesquisa finalizado por Atlas',
    time: 'há 1h',
    icon: 'file',
  },
  {
    id: 'act-4',
    text: 'Nova sessão de treinamento iniciada',
    time: 'há 3h',
    icon: 'cap',
  },
];

const ONGOING_PROJECTS: OngoingProject[] = [
  {
    id: 'proj-1',
    name: 'Desenvolvimento Full-Stack',
    progress: 72,
    agentsLabel: '4 agentes',
  },
  {
    id: 'proj-2',
    name: 'Auditoria de Segurança',
    progress: 90,
    agentsLabel: '2 agentes',
  },
  {
    id: 'proj-3',
    name: 'Análise de Dados de Mercado',
    progress: 45,
    agentsLabel: '1 agente',
  },
  {
    id: 'proj-4',
    name: 'Documentação Técnica',
    progress: 100,
    agentsLabel: 'Concluído',
  },
];

const CHART_POINTS = [
  { x: 0, y: 122 },
  { x: 160, y: 78 },
  { x: 320, y: 100 },
  { x: 480, y: 36 },
  { x: 640, y: 78 },
  { x: 800, y: 78 },
  { x: 960, y: 20 },
];

export function OverviewPage() {
  const renderActivityIcon = (type: RecentActivity['icon']) => {
    const cls = 'w-4 h-4 text-[#7A756C] stroke-[1.6]';
    switch (type) {
      case 'shield':
        return <Shield className={cls} />;
      case 'wrench':
        return <Wrench className={cls} />;
      case 'file':
        return <FileText className={cls} />;
      case 'cap':
        return <GraduationCap className={cls} />;
    }
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] flex flex-col overflow-y-auto thin-scroll">
      {/* Top Bar */}
      <div className="px-7 pt-3.5 pb-3 border-b border-[#EAE6DF] flex items-center justify-end shrink-0">
        <div className="relative w-[240px] sm:w-[270px]">
          <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            placeholder="Buscar conversas"
            className="w-full h-8 pl-8 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
        </div>
      </div>

      {/* Main Content */}
      <div className="px-7 py-6 flex flex-col gap-5 max-w-[1360px] w-full mx-auto">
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
            <button
              type="button"
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
              <span>Novo projeto</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Download className="w-3.5 h-3.5 stroke-[1.8]" />
              <span>Exportar</span>
            </button>
          </div>
        </div>

        {/* KPI Cards Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* KPI 1 */}
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4 flex items-center justify-between gap-3 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
            <div>
              <div className="text-[12.5px] text-[#6E6A63]">Atividades Ativas</div>
              <div className="text-[30px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight mt-1">
                34
              </div>
              <div className="text-[11.5px] font-medium text-[#5B7C67] mt-1">
                +12% esta semana
              </div>
            </div>
            <svg width="72" height="36" viewBox="0 0 72 36" className="shrink-0 overflow-visible">
              <defs>
                <linearGradient id="kpi1-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#B8B2A6" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#B8B2A6" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M 2 28 L 16 20 L 28 24 L 44 12 L 56 16 L 70 6 L 70 36 L 2 36 Z"
                fill="url(#kpi1-fill)"
              />
              <path
                d="M 2 28 L 16 20 L 28 24 L 44 12 L 56 16 L 70 6"
                fill="none"
                stroke="#B3ACA0"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>

          {/* KPI 2 */}
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4 flex items-center justify-between gap-3 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
            <div>
              <div className="text-[12.5px] text-[#6E6A63]">Agentes em Execução</div>
              <div className="text-[30px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight mt-1">
                8
              </div>
              <div className="text-[11.5px] text-[#7A756C] mt-1">
                Todos operacionais
              </div>
            </div>
            <svg width="72" height="36" viewBox="0 0 72 36" className="shrink-0">
              <line
                x1="2"
                y1="26"
                x2="70"
                y2="26"
                stroke="#B3ACA0"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </div>

          {/* KPI 3 */}
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4 flex items-center justify-between gap-3 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
            <div>
              <div className="text-[12.5px] text-[#6E6A63]">Horas de Execução</div>
              <div className="text-[30px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight mt-1">
                142h
              </div>
              <div className="text-[11.5px] text-[#7A756C] mt-1">
                Eficiência estável
              </div>
            </div>
            <svg width="72" height="36" viewBox="0 0 72 36" className="shrink-0">
              <defs>
                <linearGradient id="kpi3-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#B8B2A6" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="#B8B2A6" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M 2 18 Q 14 15, 24 18 T 46 18 T 70 18 L 70 36 L 2 36 Z"
                fill="url(#kpi3-fill)"
              />
              <path
                d="M 2 18 Q 14 15, 24 18 T 46 18 T 70 18"
                fill="none"
                stroke="#B3ACA0"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </div>

          {/* KPI 4 */}
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4 flex items-center justify-between gap-3 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
            <div>
              <div className="text-[12.5px] text-[#6E6A63]">Tarefas Concluídas</div>
              <div className="text-[30px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight mt-1">
                89%
              </div>
              <div className="text-[11.5px] text-[#7A756C] mt-1">
                Meta alcançada
              </div>
            </div>
            <svg width="72" height="36" viewBox="0 0 72 36" className="shrink-0 overflow-visible">
              <defs>
                <linearGradient id="kpi4-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#B8B2A6" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#B8B2A6" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M 2 28 Q 18 16, 30 20 T 52 14 T 68 8 L 68 36 L 2 36 Z"
                fill="url(#kpi4-fill)"
              />
              <path
                d="M 2 28 Q 18 16, 30 20 T 52 14 T 68 8"
                fill="none"
                stroke="#B3ACA0"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle cx="68" cy="8" r="2.2" fill="#B3ACA0" />
            </svg>
          </div>
        </div>

        {/* Middle 2-Column Section */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Atividades recentes */}
          <section className="lg:col-span-5 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
            <h2 className="text-[15px] font-semibold text-[#1E1D1B] mb-4">
              Atividades recentes
            </h2>
            <div className="flex flex-col">
              {RECENT_ACTIVITIES.map((item, idx) => (
                <div key={item.id} className="relative flex items-start justify-between gap-3 pb-5 last:pb-0">
                  {idx < RECENT_ACTIVITIES.length - 1 && (
                    <span
                      className="absolute left-[9px] top-6 bottom-1 w-px bg-[#E5E0D6]"
                      aria-hidden="true"
                    />
                  )}
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-5 h-5 flex items-center justify-center shrink-0 mt-0.5 bg-[#FDFBF7]">
                      {renderActivityIcon(item.icon)}
                    </div>
                    <span className="text-[13px] text-[#2C2A27] leading-snug">
                      {item.text}
                    </span>
                  </div>
                  <span className="text-[12px] text-[#8C877E] shrink-0 pt-0.5">
                    {item.time}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Projetos em andamento */}
          <section className="lg:col-span-7 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
            <h2 className="text-[15px] font-semibold text-[#1E1D1B] mb-3.5">
              Projetos em andamento
            </h2>
            <div className="w-full">
              <div className="grid grid-cols-12 text-[11.5px] text-[#8C877E] pb-2.5 border-b border-[#EFECE5]">
                <div className="col-span-6">Nome</div>
                <div className="col-span-4">Progress</div>
                <div className="col-span-2 text-right">Agentes</div>
              </div>
              <div className="divide-y divide-[#F0ECE4]">
                {ONGOING_PROJECTS.map((proj) => (
                  <div
                    key={proj.id}
                    className="grid grid-cols-12 items-center py-3.5 text-[13px]"
                  >
                    <div className="col-span-6 text-[#1E1D1B] font-normal pr-3 truncate">
                      {proj.name}
                    </div>
                    <div className="col-span-4 flex items-center gap-3 pr-3">
                      <div className="flex-1 h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#B4AEA2]"
                          style={{ width: `${proj.progress}%` }}
                        />
                      </div>
                      <span className="text-[12.5px] text-[#2C2A27] w-9 text-right tabular-nums">
                        {proj.progress}%
                      </span>
                    </div>
                    <div className="col-span-2 text-right text-[12.5px] text-[#6E6A63]">
                      {proj.agentsLabel}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>

        {/* Bottom Chart Card */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
          <h2 className="text-[15px] font-semibold text-[#1E1D1B] mb-4">
            Uso e Desempenho (Últimos 7 dias)
          </h2>
          <div className="w-full h-[155px]">
            <svg
              viewBox="0 0 960 150"
              preserveAspectRatio="none"
              className="w-full h-full overflow-visible"
            >
              <defs>
                <linearGradient id="perf-area" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#B8B2A6" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#B8B2A6" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {/* Vertical Dashed Grid Lines */}
              {CHART_POINTS.slice(1, -1).map((pt) => (
                <line
                  key={pt.x}
                  x1={pt.x}
                  y1={8}
                  x2={pt.x}
                  y2={145}
                  stroke="#EAE6DF"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                />
              ))}

              {/* Area Fill */}
              <path
                d="M 0 122 C 60 100, 110 78, 160 78 C 215 78, 265 104, 320 100 C 375 96, 425 36, 480 36 C 535 36, 585 78, 640 78 C 695 78, 745 84, 800 78 C 855 72, 910 38, 960 20 L 960 148 L 0 148 Z"
                fill="url(#perf-area)"
              />

              {/* Smooth Curve */}
              <path
                d="M 0 122 C 60 100, 110 78, 160 78 C 215 78, 265 104, 320 100 C 375 96, 425 36, 480 36 C 535 36, 585 78, 640 78 C 695 78, 745 84, 800 78 C 855 72, 910 38, 960 20"
                fill="none"
                stroke="#B6B0A4"
                strokeWidth="1.75"
                strokeLinecap="round"
              />

              {/* Data Points */}
              {CHART_POINTS.map((pt) => (
                <circle
                  key={`${pt.x}-${pt.y}`}
                  cx={pt.x}
                  cy={pt.y}
                  r="4"
                  fill="#C6C0B4"
                  stroke="#FDFBF7"
                  strokeWidth="2"
                />
              ))}
            </svg>
          </div>
        </section>
      </div>
    </main>
  );
}
