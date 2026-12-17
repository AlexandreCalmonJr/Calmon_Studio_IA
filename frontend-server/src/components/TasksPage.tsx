import { useState } from 'react';
import { Calendar, Check, ChevronDown, Plus, Search } from 'lucide-react';

type TaskFilterTab = 'Todas' | 'Pendentes' | 'Em andamento' | 'Concluídas';
type TaskStatus = 'Em andamento' | 'Pendente' | 'Não iniciada' | 'Agendada' | 'Concluída';

interface TaskItem {
  id: string;
  title: string;
  tags: string[];
  due: string;
  assignee: string;
  status: TaskStatus;
  priority: 'Alta' | 'Média' | 'Baixa';
  completed: boolean;
}

const INITIAL_TASKS: TaskItem[] = [
  {
    id: 't1',
    title: 'Revisar relatório de arquitetura de software',
    tags: ['Infra', 'Prioridade Alta'],
    due: 'Hoje, 17:00',
    assignee: 'JA',
    status: 'Em andamento',
    priority: 'Alta',
    completed: false,
  },
  {
    id: 't2',
    title: 'Aprovação de diretrizes de design minimalista',
    tags: ['Design', 'Sprint 4'],
    due: 'Amanhã',
    assignee: 'AA',
    status: 'Pendente',
    priority: 'Média',
    completed: false,
  },
  {
    id: 't3',
    title: 'Preparar documentação técnica do módulo de IA',
    tags: ['Documentação'],
    due: '21 Dez',
    assignee: 'DI',
    status: 'Não iniciada',
    priority: 'Média',
    completed: false,
  },
  {
    id: 't4',
    title: 'Sincronização semanal com equipe de desenvolvimento',
    tags: ['Reunião', 'Semanal'],
    due: '22 Dez',
    assignee: 'AG',
    status: 'Agendada',
    priority: 'Baixa',
    completed: false,
  },
  {
    id: 't5',
    title: 'Testes de carga e otimização de consultas de banco de dados',
    tags: ['Backend', 'Performance'],
    due: '24 Dez',
    assignee: 'DR',
    status: 'Pendente',
    priority: 'Alta',
    completed: false,
  },
  {
    id: 't6',
    title: 'Definição de escopo para novo fluxo de agentes',
    tags: ['Planejamento'],
    due: 'Concluída ontem',
    assignee: 'DN',
    status: 'Concluída',
    priority: 'Média',
    completed: true,
  },
];

const STATUS_BADGE_STYLES: Record<TaskStatus, string> = {
  'Em andamento': 'bg-[#FAF0D7] text-[#8C6822] border-[#EFE0B9]',
  Pendente: 'bg-[#FAF0D7] text-[#8C6822] border-[#EFE0B9]',
  'Não iniciada': 'bg-[#EFECE5] text-[#6E6A63] border-[#E2DDD3]',
  Agendada: 'bg-[#E7EFF8] text-[#3B6998] border-[#D2E1F0]',
  Concluída: 'bg-[#EFECE5] text-[#7A756C] border-[#E2DDD3]',
};

export function TasksPage() {
  const [tasks, setTasks] = useState<TaskItem[]>(INITIAL_TASKS);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<TaskFilterTab>('Todas');
  const [priorityFilter, setPriorityFilter] = useState<string>('Todas');
  const [showPriorityMenu, setShowPriorityMenu] = useState(false);

  const toggleTask = (id: string) => {
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const nextCompleted = !t.completed;
        return {
          ...t,
          completed: nextCompleted,
          status: nextCompleted ? 'Concluída' : 'Pendente',
        };
      })
    );
  };

  const filteredTasks = tasks.filter((t) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      t.title.toLowerCase().includes(q) ||
      t.tags.some((tag) => tag.toLowerCase().includes(q));

    const matchesTab =
      activeTab === 'Todas'
        ? true
        : activeTab === 'Pendentes'
          ? t.status === 'Pendente' || t.status === 'Não iniciada'
          : activeTab === 'Em andamento'
            ? t.status === 'Em andamento' || t.status === 'Agendada'
            : t.completed;

    const matchesPriority =
      priorityFilter === 'Todas' ? true : t.priority === priorityFilter;

    return matchesSearch && matchesTab && matchesPriority;
  });

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll">
      {/* Header */}
      <div className="px-7 pt-5 pb-4 border-b border-[#EAE6DF]">
        <div className="max-w-[1260px] mx-auto">
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
            Tarefas
          </h1>
          <div className="text-[12px] text-[#7A756C] mt-1 flex items-center gap-1.5 flex-wrap">
            <span>Trabalho</span>
            <span>/</span>
            <span className="font-medium text-[#1E1D1B]">Tarefas</span>
            <span className="mx-1 text-[#CFC9BD]">|</span>
            <span>12 ativas • 48 concluídas</span>
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="px-7 py-5 max-w-[1260px] mx-auto flex flex-col gap-4">
        {/* Toolbar */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar tarefas..."
              className="w-full h-9 pl-9 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Segmented Filter */}
            <div className="flex items-center bg-[#F1EEE8] border border-[#E5E0D6] rounded-xl p-0.5">
              {(['Todas', 'Pendentes', 'Em andamento', 'Concluídas'] as TaskFilterTab[]).map(
                (tab) => {
                  const active = activeTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveTab(tab)}
                      className={`px-3 py-1 rounded-lg text-[12px] transition-all cursor-pointer ${
                        active
                          ? 'bg-white text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                          : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                      }`}
                    >
                      {tab}
                    </button>
                  );
                }
              )}
            </div>

            {/* Priority Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowPriorityMenu((v) => !v)}
                className="h-9 px-3.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer"
              >
                <span>
                  {priorityFilter === 'Todas' ? 'Prioridade' : priorityFilter}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[#7A756C]" />
              </button>
              {showPriorityMenu && (
                <div className="absolute right-0 mt-1.5 w-36 rounded-xl bg-white border border-[#E5E0D6] shadow-lg py-1 z-20">
                  {['Todas', 'Alta', 'Média', 'Baixa'].map((prio) => (
                    <button
                      key={prio}
                      type="button"
                      onClick={() => {
                        setPriorityFilter(prio);
                        setShowPriorityMenu(false);
                      }}
                      className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-[#F7F5F0] cursor-pointer ${
                        priorityFilter === prio
                          ? 'font-semibold text-[#1E1D1B]'
                          : 'text-[#57534E]'
                      }`}
                    >
                      {prio}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* + Nova Tarefa */}
            <button
              type="button"
              className="h-9 px-3.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
            >
              <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
              <span>Nova Tarefa</span>
            </button>
          </div>
        </div>

        {/* Tasks List Card */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] overflow-hidden shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
          <div className="divide-y divide-[#EFECE5]">
            {filteredTasks.map((task) => (
              <div
                key={task.id}
                className="px-5 py-4 flex items-center justify-between gap-4 hover:bg-[#FAF8F4]/70 transition-colors"
              >
                {/* Left: Checkbox + Title + Tags */}
                <div className="flex items-start gap-3.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => toggleTask(task.id)}
                    aria-label={`Marcar ${task.title}`}
                    className={`mt-1 w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                      task.completed
                        ? 'bg-[#C4BEB2] border-[#C4BEB2] text-white'
                        : 'bg-white border-[#D4CEC3] hover:border-[#A8A196]'
                    }`}
                  >
                    {task.completed && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </button>

                  <div className="min-w-0">
                    <div
                      className={`text-[13.5px] font-medium leading-snug ${
                        task.completed ? 'text-[#8C877E]' : 'text-[#1E1D1B]'
                      }`}
                    >
                      {task.title}
                    </div>
                    <div className="mt-1.5 flex items-center flex-wrap gap-1.5">
                      {task.tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-2 py-0.5 rounded-md bg-[#F3F0EA] border border-[#E8E4DC] text-[11px] text-[#57534E]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right: Due Date + Avatar + Status */}
                <div className="flex items-center gap-5 sm:gap-7 shrink-0">
                  <div
                    className={`hidden sm:flex items-center gap-1.5 w-32 text-[12px] ${
                      task.completed ? 'text-[#8C877E]' : 'text-[#4A4640]'
                    }`}
                  >
                    <Calendar className="w-3.5 h-3.5 text-[#8C877E] stroke-[1.6] shrink-0" />
                    <span className="truncate">{task.due}</span>
                  </div>

                  <div className="w-7 h-7 rounded-full bg-[#EFECE5] text-[#57534E] text-[10.5px] font-medium flex items-center justify-center shrink-0">
                    {task.assignee}
                  </div>

                  <span
                    className={`w-28 text-center px-2.5 py-1 rounded-full border text-[11.5px] font-medium ${STATUS_BADGE_STYLES[task.status]}`}
                  >
                    {task.status}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Footer */}
          <div className="px-5 py-3 bg-[#FAF8F4] border-t border-[#EFECE5] text-[12px] text-[#7A756C]">
            Exibindo {filteredTasks.length} de 12 tarefas • Próxima entrega hoje às 17:00
          </div>
        </section>
      </div>
    </main>
  );
}
