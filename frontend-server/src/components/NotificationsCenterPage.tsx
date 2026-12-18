import { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Cpu,
  DownloadCloud,
  Search,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import { Button, Switch } from './ui';

type Category = 'SEGURANÇA' | 'DOWNLOAD DE MODELO' | 'FLUXO CONCLUÍDO' | 'SISTEMA';
type TabId = 'todos' | 'sistema' | 'downloads' | 'fluxos' | 'seguranca' | 'lidas';

interface NotificationItem {
  id: string;
  category: Category;
  title: string;
  description: string;
  time: string;
  source: string;
  actions: string[];
  progress?: number;
  read: boolean;
}

const INITIAL_NOTIFICATIONS: NotificationItem[] = [
  {
    id: 'n1',
    category: 'SEGURANÇA',
    title: 'Nova regra de sandbox aplicada para o agente Dante',
    description: 'Isolamento de acesso a disco verificado com sucesso após atualização de dependências.',
    time: 'Há 12 min',
    source: 'Sistema Local',
    actions: ['Ver Detalhes', 'Dispensar'],
    read: false,
  },
  {
    id: 'n2',
    category: 'DOWNLOAD DE MODELO',
    title: 'Download em andamento: Llama 3.2 8B (Calmon Local)',
    description: 'Baixando shards do modelo local (2.1 GB / 4.7 GB • 18.2 MB/s • Est. 2 min restante).',
    time: 'Há 18 min',
    source: 'Motor Local',
    actions: ['Pausar', 'Detalhes'],
    progress: 44,
    read: false,
  },
  {
    id: 'n3',
    category: 'FLUXO CONCLUÍDO',
    title: "Fluxo 'Automação de Relatórios Mensais' executado com sucesso",
    description: 'Relatório gerado em PDF, armazenado localmente em ~/Projetos/Alpha e 4 agentes sincronizados.',
    time: 'Há 34 min',
    source: 'Fluxos',
    actions: ['Abrir Relatório', 'Ver Logs'],
    read: false,
  },
  {
    id: 'n4',
    category: 'SISTEMA',
    title: 'Espaço em disco SSD abaixo de 20% no destino de backups',
    description: 'Espaço livre atual em /Volumes/BackupExterno: 42.4 GB. Recomenda-se limpeza de caches antigos.',
    time: 'Há 1 hora',
    source: 'Armazenamento',
    actions: ['Liberar Espaço', 'Dispensar'],
    read: false,
  },
  {
    id: 'n5',
    category: 'FLUXO CONCLUÍDO',
    title: 'Sincronização agendada de Bases de Conhecimento concluída',
    description: '12 novos documentos indexados na base vetorial ChromaDB local.',
    time: 'Há 2 horas',
    source: 'Conhecimento',
    actions: ['Ver Base Vetorial', 'Ver Logs'],
    read: true,
  },
  {
    id: 'n6',
    category: 'SISTEMA',
    title: 'Motor de inferência local reiniciado com sucesso',
    description: 'Otimização de memória GPU concluída. 7.2 GB de VRAM liberados para novas tarefas.',
    time: 'Hoje, 09:15',
    source: 'Hardware',
    actions: ['Monitor de Hardware', 'Dispensar'],
    read: true,
  },
  {
    id: 'n7',
    category: 'SEGURANÇA',
    title: 'Chave local de criptografia AES-256-GCM rotacionada',
    description: 'Cofre de dados local atualizado conforme rotina mensal de segurança.',
    time: 'Ontem, 18:40',
    source: 'Privacidade',
    actions: ['Ver Auditoria', 'Dispensar'],
    read: true,
  },
];

const CATEGORY_STYLE: Record<Category, string> = {
  SEGURANÇA: 'bg-[#F7E9E1] text-[#8C5B3E]',
  'DOWNLOAD DE MODELO': 'bg-[#FBF1DF] text-[#8A6A24]',
  'FLUXO CONCLUÍDO': 'bg-[#EAF3EC] text-[#3A7D52]',
  SISTEMA: 'bg-[#EFECE5] text-[#57534E]',
};

const CATEGORY_ICON: Record<Category, typeof ShieldCheck> = {
  SEGURANÇA: ShieldCheck,
  'DOWNLOAD DE MODELO': DownloadCloud,
  'FLUXO CONCLUÍDO': CheckCircle2,
  SISTEMA: Cpu,
};

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'sistema', label: 'Alertas do Sistema' },
  { id: 'downloads', label: 'Downloads de Modelos' },
  { id: 'fluxos', label: 'Fluxos Concluídos' },
  { id: 'seguranca', label: 'Avisos de Segurança' },
  { id: 'lidas', label: 'Lidas' },
];

const TAB_CATEGORY: Partial<Record<TabId, Category>> = {
  sistema: 'SISTEMA',
  downloads: 'DOWNLOAD DE MODELO',
  fluxos: 'FLUXO CONCLUÍDO',
  seguranca: 'SEGURANÇA',
};

function StatCard({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
      <p className="m-0 text-[11px] text-[#8C877E]">{label}</p>
      <p className="m-0 mt-1 text-[17px] font-semibold leading-tight text-[#1E1D1B]">{value}</p>
      <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{detail}</p>
    </div>
  );
}

/** Centro de Notificações e Alertas: filtros, busca, não lidas e ações locais. */
export function NotificationsCenterPage() {
  const [items, setItems] = useState<NotificationItem[]>(INITIAL_NOTIFICATIONS);
  const [tab, setTab] = useState<TabId>('todos');
  const [query, setQuery] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);

  const unread = items.filter((item) => !item.read).length;

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const category = TAB_CATEGORY[tab];
    return items.filter((item) => {
      if (tab === 'lidas' && !item.read) return false;
      if (category && item.category !== category) return false;
      if (onlyUnread && item.read) return false;
      if (
        term &&
        !`${item.title} ${item.description} ${item.source}`.toLowerCase().includes(term)
      ) {
        return false;
      }
      return true;
    });
  }, [items, tab, query, onlyUnread]);

  const countFor = (id: TabId): number => {
    if (id === 'todos') return items.length;
    if (id === 'lidas') return items.filter((item) => item.read).length;
    const category = TAB_CATEGORY[id];
    return category ? items.filter((item) => item.category === category).length : 0;
  };

  const markAllRead = () =>
    setItems((prev) => prev.map((item) => ({ ...item, read: true })));

  const handleAction = (id: string, action: string) => {
    if (action === 'Dispensar') {
      setItems((prev) => prev.filter((item) => item.id !== id));
      return;
    }
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, read: true } : item)));
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Notificações e Alertas</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Centro de Notificações e Alertas
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Acompanhe alertas do sistema, downloads de modelos locais, conclusões de fluxos e avisos
              de segurança.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={markAllRead}>
              <Check size={13} aria-hidden="true" /> Marcar Todas como Lidas
            </Button>
            <Button variant="secondary" size="sm">
              <Settings size={13} aria-hidden="true" /> Configurações de Notificação
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="Buscar notificações"
              placeholder="Buscar notificações..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-3 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtrar notificações">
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
                {item.label} ({countFor(item.id)})
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Switch checked={onlyUnread} onChange={setOnlyUnread} label="Apenas não lidas" />
            <span className="text-[11px] text-[#6E6A63]">Apenas não lidas</span>
            <span className="text-[11px] text-[#8C877E]">{unread} não lidas</span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="Não Lidas" value={`${unread} pendentes`} detail="Ação necessária em 2" />
          <StatCard label="Downloads Locais" value="1 em andamento" detail="Llama 3.2 8B • 42% concluído" />
          <StatCard label="Último Alerta" value="Há 12 min" detail="Fluxo 'Backup Diário' concluído" />
          <StatCard label="Status do Sistema" value="Operacional" detail="Motor local ativo • localhost" />
        </div>

        <ul className="m-0 flex list-none flex-col gap-2 p-0 pb-2">
          {visible.length === 0 ? (
            <li className="rounded-2xl border border-dashed border-[#E5E0D6] bg-[#FDFBF7] px-4 py-8 text-center text-[12px] text-[#7A756C]">
              Nenhuma notificação para este filtro.
            </li>
          ) : (
            visible.map((item) => {
              const Icon = CATEGORY_ICON[item.category];
              return (
                <li
                  key={item.id}
                  className={`flex flex-wrap items-start gap-3 rounded-2xl border bg-[#FDFBF7] p-3.5 ${
                    item.read ? 'border-[#EAE6DF]' : 'border-[#E5D6C8]'
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${CATEGORY_STYLE[item.category]}`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span
                      className={`inline-block rounded-full px-1.5 py-0.5 text-[9px] font-medium tracking-wide ${CATEGORY_STYLE[item.category]}`}
                    >
                      {item.category}
                    </span>
                    <p className="m-0 mt-1 text-[12.5px] font-medium text-[#1E1D1B]">{item.title}</p>
                    <p className="m-0 mt-0.5 text-[11px] text-[#7A756C]">{item.description}</p>
                    {typeof item.progress === 'number' ? (
                      <div className="mt-1.5 flex max-w-[320px] items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EAE6DF]">
                          <div className="h-full rounded-full bg-[#D98A6C]" style={{ width: `${item.progress}%` }} />
                        </div>
                        <span className="text-[10px] tabular-nums text-[#8C877E]">{item.progress}%</span>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <span className="text-[10.5px] text-[#8C877E]">
                      {item.time} • {item.source}
                      {!item.read ? <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[#D98A6C]" /> : null}
                    </span>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {item.actions.map((action) => (
                        <Button
                          key={action}
                          variant={action === 'Dispensar' ? 'ghost' : 'secondary'}
                          size="sm"
                          onClick={() => handleAction(item.id, action)}
                        >
                          {action}
                        </Button>
                      ))}
                    </div>
                  </div>
                </li>
              );
            })
          )}
        </ul>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EAE6DF] pt-2 text-[11px] text-[#8C877E]">
          <span>
            Exibindo 1-{visible.length} de {items.length} notificações • Calmon Studio v1.0.0
          </span>
          <div className="flex items-center gap-1">
            <button type="button" className="rounded-md border border-[#E5E0D6] bg-white px-2 py-1">
              Anterior
            </button>
            {[1, 2, 3].map((pageNumber) => (
              <button
                key={pageNumber}
                type="button"
                aria-current={pageNumber === 1 ? 'page' : undefined}
                className={`h-6 w-6 rounded-md border text-[11px] ${
                  pageNumber === 1
                    ? 'border-[#CFC9BD] bg-[#EFECE5] font-medium text-[#1E1D1B]'
                    : 'border-[#E5E0D6] bg-white text-[#6E6A63]'
                }`}
              >
                {pageNumber}
              </button>
            ))}
            <button type="button" className="rounded-md border border-[#E5E0D6] bg-white px-2 py-1">
              Próximo
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
