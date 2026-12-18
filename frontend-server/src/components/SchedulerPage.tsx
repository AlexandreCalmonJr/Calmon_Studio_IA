import { useMemo, useState } from 'react';
import {
  CalendarClock,
  Check,
  Clock,
  ListChecks,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Timer,
  TrendingUp,
} from 'lucide-react';
import { Switch } from './ui';

type TabId = 'todos' | 'cron' | 'eventos' | 'inativos';

interface Schedule {
  id: string;
  name: string;
  flow: string;
  trigger: string;
  triggerDetail: string;
  next: string;
  nextDetail?: string;
  last: string;
  lastDetail: string;
  frequency: string;
  frequencyKind: 'cron' | 'eventos';
  active: boolean;
}

const SCHEDULES: Schedule[] = [
  {
    id: 'sc1', name: 'Backup Local do Cofre de Dados', flow: 'Backups',
    trigger: '0 2 * * *', triggerDetail: 'Todo dia às 02:00',
    next: 'Hoje, 02:00', nextDetail: 'em 15h 18m', last: 'Ontem, 02:00', lastDetail: 'Sucesso (12s)',
    frequency: 'Cron diário', frequencyKind: 'cron', active: true,
  },
  {
    id: 'sc2', name: 'Sincronização de Bases de Conhecimento', flow: 'Indexação',
    trigger: '*/30 * * * *', triggerDetail: 'A cada 30 minutos',
    next: 'Hoje, 11:00', nextDetail: 'em 18m', last: 'Hoje, 10:30', lastDetail: 'Sucesso (4s)',
    frequency: 'Periódico (30m)', frequencyKind: 'cron', active: true,
  },
  {
    id: 'sc3', name: 'Auditoria de Segurança pós Commit', flow: 'Guardrails',
    trigger: 'Evento: Novo commit local', triggerDetail: 'git hook',
    next: 'Ao disparar evento', last: 'Hoje, 09:12', lastDetail: 'Sucesso (18s)',
    frequency: 'Baseado em Evento', frequencyKind: 'eventos', active: true,
  },
  {
    id: 'sc4', name: 'Geração de Relatório de Atividades', flow: 'Relatório',
    trigger: '0 18 * * 5', triggerDetail: 'Toda sexta às 18:00',
    next: 'Hoje, 18:00', nextDetail: 'em 7h 18m', last: '11 Dez, 18:00', lastDetail: 'Sucesso (24s)',
    frequency: 'Cron semanal', frequencyKind: 'cron', active: true,
  },
  {
    id: 'sc5', name: 'Atualização de Índices de Pesquisa', flow: 'Web Search',
    trigger: '0 0 * * *', triggerDetail: 'Todo dia à meia-noite',
    next: 'Amanhã, 00:00', nextDetail: 'em 13h 18m', last: 'Hoje, 00:00', lastDetail: 'Sucesso (38s)',
    frequency: 'Cron diário', frequencyKind: 'cron', active: true,
  },
  {
    id: 'sc6', name: 'Limpeza de Logs e Cache de Inferência', flow: 'Manutenção',
    trigger: '0 4 * * 0', triggerDetail: 'Todo domingo às 04:00',
    next: 'Pausado', last: '13 Dez, 04:00', lastDetail: 'Sucesso (8s)',
    frequency: 'Cron semanal', frequencyKind: 'cron', active: false,
  },
];

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'cron', label: 'Cron / Periódicos' },
  { id: 'eventos', label: 'Baseados em Eventos' },
  { id: 'inativos', label: 'Inativos' },
];

const actionButton =
  'flex h-6 w-6 items-center justify-center rounded-md border border-[#E5E0D6] bg-white text-[#6E6A63] hover:border-[#CFC9BD] hover:text-[#1E1D1B]';

/** Agendador e Automações Locais. */
export function SchedulerPage() {
  const [tab, setTab] = useState<TabId>('todos');
  const [query, setQuery] = useState('');
  const [autoRun, setAutoRun] = useState(true);
  const [active, setActive] = useState<Record<string, boolean>>(
    Object.fromEntries(SCHEDULES.map((item) => [item.id, item.active]))
  );
  const [running, setRunning] = useState<string | null>(null);

  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return SCHEDULES.filter((item) => {
      if (tab === 'cron' && item.frequencyKind !== 'cron') return false;
      if (tab === 'eventos' && item.frequencyKind !== 'eventos') return false;
      if (tab === 'inativos' && active[item.id]) return false;
      return (
        !term ||
        `${item.name} ${item.flow} ${item.trigger} ${item.triggerDetail}`.toLowerCase().includes(term)
      );
    });
  }, [tab, query, active]);

  const runNow = (id: string) => {
    setRunning(id);
    window.setTimeout(() => setRunning(null), 1200);
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F5F0]">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-6 pb-2 pt-4">
          <div className="text-[12.5px]">
            <span className="text-[#7A756C]">Estúdio</span>
            <span className="mx-2 text-[#B8B2A6]">/</span>
            <span className="font-semibold text-[#1E1D1B]">Agendador &amp; Automações Locais</span>
          </div>
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
                Agendador e Automações Locais
              </h1>
              <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
                Gerencie cronogramas, agendamentos cron e automações baseadas em eventos executadas
                localmente.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
                <Plus className="h-3.5 w-3.5" /> Novo Agendamento
              </button>
              <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
                <Play className="h-3.5 w-3.5" /> Executar Tudo
              </button>
              <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
                <Settings className="h-3.5 w-3.5" /> Configurações do Agendador
              </button>
            </div>
          </div>
        </div>

        <div className="grid shrink-0 grid-cols-1 gap-3 px-6 pb-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            { label: 'Tarefas Agendadas', value: '12 ativas', detail: '8 baseadas em cron • 4 por evento', icon: CalendarClock },
            { label: 'Execuções nas Próximas 24h', value: '18 agendadas', detail: 'Próxima em 14 minutos', icon: Clock },
            { label: 'Taxa de Sucesso (Últimos 7 dias)', value: '99.4%', detail: '154 executadas • 1 erro', icon: TrendingUp },
            { label: 'Motor de Agendamento Local', value: 'Ativo • Em execução', detail: 'Serviço cron local • localhost', icon: Timer },
          ].map(({ label, value, detail, icon: Icon }) => (
            <div key={label} className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
              <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
                <Icon className="h-3 w-3" aria-hidden="true" /> {label}
              </p>
              <p className="m-0 mt-1 text-[16px] font-semibold leading-tight text-[#1E1D1B]">{value}</p>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{detail}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 px-6 pb-2">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]" aria-hidden="true" />
            <input
              type="text"
              aria-label="Buscar agendamentos"
              placeholder="Buscar agendamentos por nome, trigger ou cron..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-3 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtrar agendamentos">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] transition-colors ${
                  tab === item.id
                    ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                    : 'text-[#6E6A63] hover:bg-[#EFECE5]/60'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Switch checked={autoRun} onChange={setAutoRun} label="Auto-execução ativa" />
            <span className="text-[11px] text-[#6E6A63]">Auto-execução ativa</span>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-6 pb-3 thin-scroll">
          <div className="overflow-hidden rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7]">
            <table className="w-full min-w-[980px] border-collapse text-left">
              <thead className="bg-[#F6F3EC] text-[10.5px] font-medium text-[#6E6A63]">
                <tr className="border-b border-[#EAE6DF]">
                  {['Nome da Automação', 'Gatilho / Cron', 'Próxima Execução', 'Última Execução', 'Frequência / Evento', 'Ações Rápidas', 'Status'].map((label) => (
                    <th key={label} scope="col" className="px-3 py-2">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="text-[11.5px]">
                {rows.map((item) => {
                  const isActive = Boolean(active[item.id]);
                  return (
                    <tr key={item.id} className="border-b border-[#F0ECE3] last:border-b-0 hover:bg-[#FAF8F4]">
                      <td className="px-3 py-2">
                        <p className="m-0 font-medium text-[#1E1D1B]">{item.name}</p>
                        <p className="m-0 text-[10px] text-[#8C877E]">Fluxo: {item.flow}</p>
                      </td>
                      <td className="px-3 py-2">
                        <p className="m-0 font-mono text-[11px] text-[#1E1D1B]">{item.trigger}</p>
                        <p className="m-0 text-[10px] text-[#8C877E]">{item.triggerDetail}</p>
                      </td>
                      <td className="px-3 py-2">
                        <p className="m-0 text-[#4A4640]">{item.next}</p>
                        {item.nextDetail ? <p className="m-0 text-[10px] text-[#8C877E]">{item.nextDetail}</p> : null}
                      </td>
                      <td className="px-3 py-2">
                        <p className="m-0 text-[#4A4640]">{item.last}</p>
                        <p className="m-0 flex items-center gap-0.5 text-[10px] text-[#3A7D52]">
                          <Check className="h-2.5 w-2.5" aria-hidden="true" /> {item.lastDetail}
                        </p>
                      </td>
                      <td className="px-3 py-2 text-[#6E6A63]">{item.frequency}</td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            title="Executar agora"
                            aria-label={`Executar ${item.name} agora`}
                            className={actionButton}
                            onClick={() => runNow(item.id)}
                          >
                            {running === item.id ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                          </button>
                          <button type="button" title="Editar agendamento" aria-label={`Editar ${item.name}`} className={actionButton}>
                            <ListChecks className="h-3 w-3" />
                          </button>
                          <button type="button" title="Configurar" aria-label={`Configurar ${item.name}`} className={actionButton}>
                            <Settings className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5">
                          <Switch
                            checked={isActive}
                            onChange={(next) => setActive((prev) => ({ ...prev, [item.id]: next }))}
                            label={`Ativar ${item.name}`}
                          />
                          <span className="text-[10.5px] text-[#6E6A63]">{isActive ? 'Ativo' : 'Inativo'}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#8C877E]">
            <span>Exibindo {rows.length} de 12 automações • Fuso horário local: Europe/Lisbon (WET)</span>
            <span>Próxima tarefa geral: Sincronização de Bases (11:00)</span>
          </div>
        </div>
      </div>
    </main>
  );
}
