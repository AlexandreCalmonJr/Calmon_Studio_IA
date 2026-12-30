import { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Check,
  CheckCircle2,
  Clock3,
  Cpu,
  DownloadCloud,
  Search,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import {
  ackAllAssistantNotifications,
  ackAssistantNotification,
  listAssistantNotifications,
  type AssistantNotification,
} from '../lib/notifications';
import { formatRelativeTime } from '../lib/overview';
import { subscribeRealtime } from '../lib/realtime';
import { Alert, Button, EmptyState, Spinner, Switch } from './ui';

type TabId = 'todos' | 'sistema' | 'downloads' | 'fluxos' | 'seguranca' | 'lidas';

interface NotificationItem {
  id: string;
  category: string;
  title: string;
  description: string;
  time: string;
  timestamp?: number;
  source: string;
  actions: string[];
  progress?: number;
  read: boolean;
  /** Veio do backend (ações podem chamar ack) ou é a lista local de fallback. */
  live?: boolean;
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

const CATEGORY_STYLE: Record<string, string> = {
  SEGURANÇA: 'bg-[#F7E9E1] text-[#8C5B3E]',
  'DOWNLOAD DE MODELO': 'bg-[#FBF1DF] text-[#8A6A24]',
  'FLUXO CONCLUÍDO': 'bg-[#EAF3EC] text-[#3A7D52]',
  SISTEMA: 'bg-[#EFECE5] text-[#57534E]',
  TIMER: 'bg-[#F1EEE8] text-[#57534E]',
};
const DEFAULT_CATEGORY_STYLE = 'bg-[#EFECE5] text-[#57534E]';

const CATEGORY_ICON: Record<string, typeof ShieldCheck> = {
  SEGURANÇA: ShieldCheck,
  'DOWNLOAD DE MODELO': DownloadCloud,
  'FLUXO CONCLUÍDO': CheckCircle2,
  SISTEMA: Cpu,
  TIMER: Clock3,
};

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'sistema', label: 'Alertas do Sistema' },
  { id: 'downloads', label: 'Downloads de Modelos' },
  { id: 'fluxos', label: 'Fluxos Concluídos' },
  { id: 'seguranca', label: 'Avisos de Segurança' },
  { id: 'lidas', label: 'Lidas' },
];

const TAB_CATEGORY: Partial<Record<TabId, string>> = {
  sistema: 'SISTEMA',
  downloads: 'DOWNLOAD DE MODELO',
  fluxos: 'FLUXO CONCLUÍDO',
  seguranca: 'SEGURANÇA',
};

const PAGE_SIZE = 8;

interface CenterPrefs {
  hideRead: boolean;
  showSource: boolean;
  startUnreadOnly: boolean;
}

const PREFS_KEY = 'calmon_new_ui_notifications_center';
const DEFAULT_PREFS: CenterPrefs = {
  hideRead: false,
  showSource: true,
  startUnreadOnly: false,
};

function loadPrefs(): CenterPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<CenterPrefs>) } : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

function categoryStyle(category: string): string {
  return CATEGORY_STYLE[category] ?? DEFAULT_CATEGORY_STYLE;
}

function categoryIcon(category: string): typeof ShieldCheck {
  return CATEGORY_ICON[category] ?? Bell;
}

function mapNotification(row: AssistantNotification): NotificationItem {
  const timestamp = row.created_at ? Date.parse(row.created_at) : Number.NaN;
  const read = Boolean(row.read_at) || row.status === 'read';
  return {
    id: row.id,
    category: (row.kind || 'SISTEMA').toUpperCase(),
    title: row.title || 'Notificação do assistente',
    description: row.body || '',
    time: formatRelativeTime(row.created_at),
    timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
    source: 'Servidor',
    read,
    actions: read ? [] : ['Marcar como lida'],
    live: true,
  };
}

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
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fallback, setFallback] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    message: string;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const [tab, setTab] = useState<TabId>('todos');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const [prefs, setPrefs] = useState<CenterPrefs>(loadPrefs);
  const [showPrefs, setShowPrefs] = useState(false);
  const [onlyUnread, setOnlyUnread] = useState(prefs.startUnreadOnly);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // storage indisponível
    }
  }, [prefs]);

  useEffect(() => {
    const unsubscribe = subscribeRealtime((event) => {
      if (event.type === 'assistant_notification') setReloadToken((value) => value + 1);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    listAssistantNotifications('all')
      .then((data) => {
        if (!active) return;
        setItems((data.notifications ?? []).map(mapNotification));
        setFallback(false);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(
          reason instanceof Error ? reason.message : 'Falha ao carregar as notificações.'
        );
        setItems(INITIAL_NOTIFICATIONS);
        setFallback(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadToken]);

  const unread = items.filter((item) => !item.read).length;

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const category = TAB_CATEGORY[tab];
    return items.filter((item) => {
      if (tab === 'lidas' && !item.read) return false;
      if (category && item.category !== category) return false;
      if (onlyUnread && item.read) return false;
      if (prefs.hideRead && item.read && tab !== 'lidas') return false;
      if (term && !`${item.title} ${item.description} ${item.source}`.toLowerCase().includes(term)) {
        return false;
      }
      return true;
    });
  }, [items, tab, query, onlyUnread, prefs.hideRead]);

  useEffect(() => {
    setPage(1);
  }, [tab, query, onlyUnread, prefs.hideRead]);

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageItems = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const firstVisible = visible.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const lastVisible = Math.min(currentPage * PAGE_SIZE, visible.length);

  const countFor = (id: TabId): number => {
    if (id === 'todos') return items.length;
    if (id === 'lidas') return items.filter((item) => item.read).length;
    const category = TAB_CATEGORY[id];
    return category ? items.filter((item) => item.category === category).length : 0;
  };

  const latest = useMemo(
    () =>
      items.reduce<NotificationItem | null>((acc, item) => {
        if (!item.timestamp) return acc;
        if (!acc || !acc.timestamp || item.timestamp > acc.timestamp) return item;
        return acc;
      }, null),
    [items]
  );
  const downloads = items.filter((item) => item.category === 'DOWNLOAD DE MODELO');

  const updatePref = <K extends keyof CenterPrefs>(key: K, value: CenterPrefs[K]) =>
    setPrefs((prev) => ({ ...prev, [key]: value }));

  const markAllRead = async () => {
    if (fallback) {
      setItems((prev) => prev.map((item) => ({ ...item, read: true })));
      return;
    }
    setMarkingAll(true);
    setFeedback(null);
    try {
      const result = await ackAllAssistantNotifications();
      setItems((prev) => prev.map((item) => ({ ...item, read: true, actions: [] })));
      setFeedback({
        tone: 'success',
        message: `${result.cleared ?? 0} notificação(ões) marcadas como lidas no servidor.`,
      });
    } catch (reason) {
      setFeedback({
        tone: 'danger',
        message: reason instanceof Error ? reason.message : 'Falha ao marcar as notificações.',
      });
    } finally {
      setMarkingAll(false);
    }
  };

  const handleAction = async (item: NotificationItem, action: string) => {
    if (action === 'Dispensar') {
      setItems((prev) => prev.filter((entry) => entry.id !== item.id));
      return;
    }
    if (!item.live) {
      setItems((prev) =>
        prev.map((entry) => (entry.id === item.id ? { ...entry, read: true } : entry))
      );
      return;
    }
    if (action !== 'Marcar como lida') return;
    setBusyId(item.id);
    setFeedback(null);
    try {
      await ackAssistantNotification(item.id);
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id ? { ...entry, read: true, actions: [] } : entry
        )
      );
    } catch (reason) {
      setFeedback({
        tone: 'danger',
        message: reason instanceof Error ? reason.message : 'Falha ao confirmar a leitura.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const hasFilter = Boolean(query.trim()) || tab !== 'todos' || onlyUnread || prefs.hideRead;

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Acompanhe alertas do sistema, downloads de modelos locais, conclusões de fluxos e avisos
              de segurança.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void markAllRead()}
              disabled={markingAll || unread === 0}
            >
              <Check size={13} aria-hidden="true" />
              {markingAll ? 'Marcando…' : 'Marcar Todas como Lidas'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              aria-expanded={showPrefs}
              aria-controls="notification-preferences"
              onClick={() => setShowPrefs((value) => !value)}
            >
              <Settings size={13} aria-hidden="true" /> Configurações de Notificação
            </Button>
          </div>
        </div>

        {showPrefs ? (
          <section
            id="notification-preferences"
            aria-label="Preferências de notificação"
            className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
                Preferências de notificação
              </h2>
              <Button variant="ghost" size="sm" onClick={() => setPrefs(DEFAULT_PREFS)}>
                Restaurar padrões
              </Button>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-[#4A4640]">Recolher lidas</span>
                <Switch
                  checked={prefs.hideRead}
                  onChange={(next) => updatePref('hideRead', next)}
                  label="Recolher notificações lidas"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-[#4A4640]">Mostrar origem</span>
                <Switch
                  checked={prefs.showSource}
                  onChange={(next) => updatePref('showSource', next)}
                  label="Mostrar origem das notificações"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-[#4A4640]">Abrir só não lidas</span>
                <Switch
                  checked={prefs.startUnreadOnly}
                  onChange={(next) => {
                    updatePref('startUnreadOnly', next);
                    setOnlyUnread(next);
                  }}
                  label="Abrir mostrando apenas não lidas"
                />
              </div>
            </div>
            <p className="m-0 mt-2 text-[10.5px] text-[#8C877E]">
              Salvas neste navegador (localStorage) e aplicadas a esta central.
            </p>
          </section>
        ) : null}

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
          <StatCard
            label="Não Lidas"
            value={`${unread} pendentes`}
            detail={`${items.length} notificação(ões) no total`}
          />
          <StatCard
            label="Downloads Locais"
            value={`${downloads.length} registrado(s)`}
            detail={downloads[0]?.title ?? 'Nenhum download recente'}
          />
          <StatCard
            label="Último Alerta"
            value={latest ? latest.time : 'Sem alertas'}
            detail={latest?.title ?? 'Nada recebido ainda'}
          />
          <StatCard
            label="Status do Sistema"
            value={loading ? 'Carregando' : error ? 'Fallback local' : 'Conectado'}
            detail={
              loading
                ? 'Consultando o backend'
                : error
                  ? 'GET /assistant/notifications falhou'
                  : 'GET /assistant/notifications'
            }
          />
        </div>

        {feedback ? (
          <Alert tone={feedback.tone}>{feedback.message}</Alert>
        ) : null}

        {error ? (
          <Alert tone="warning" title="Notificações do servidor indisponíveis">
            {error} Exibindo a lista local de exemplo como fallback.{' '}
            <button
              type="button"
              className="underline"
              onClick={() => setReloadToken((token) => token + 1)}
            >
              Tentar novamente
            </button>
          </Alert>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-4 py-6 text-[12px] text-[#7A756C]">
            <Spinner label="Carregando notificações" />
            Carregando notificações do servidor…
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            title={
              hasFilter ? 'Nenhuma notificação para este filtro.' : 'Nenhuma notificação recebida'
            }
            description={
              hasFilter
                ? 'Ajuste a busca ou os filtros para ver outros alertas.'
                : 'Alertas e aprovações do assistente aparecerão aqui quando o backend registrar eventos.'
            }
            icon={<Bell className="h-5 w-5" aria-hidden="true" />}
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0 pb-2">
            {pageItems.map((item) => {
              const Icon = categoryIcon(item.category);
              return (
                <li
                  key={item.id}
                  className={`flex flex-wrap items-start gap-3 rounded-2xl border bg-[#FDFBF7] p-3.5 ${
                    item.read ? 'border-[#EAE6DF]' : 'border-[#E5D6C8]'
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${categoryStyle(item.category)}`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span
                      className={`inline-block rounded-full px-1.5 py-0.5 text-[9px] font-medium tracking-wide ${categoryStyle(item.category)}`}
                    >
                      {item.category}
                    </span>
                    <p className="m-0 mt-1 text-[12.5px] font-medium text-[#1E1D1B]">{item.title}</p>
                    {item.description ? (
                      <p className="m-0 mt-0.5 text-[11px] text-[#7A756C]">{item.description}</p>
                    ) : null}
                    {typeof item.progress === 'number' ? (
                      <div className="mt-1.5 flex max-w-[320px] items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EAE6DF]">
                          <div
                            className="h-full rounded-full bg-[#D98A6C]"
                            style={{ width: `${item.progress}%` }}
                          />
                        </div>
                        <span className="text-[10px] tabular-nums text-[#8C877E]">
                          {item.progress}%
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <span className="text-[10.5px] text-[#8C877E]">
                      {item.time}
                      {prefs.showSource ? ` • ${item.source}` : ''}
                      {!item.read ? (
                        <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[#D98A6C]" />
                      ) : null}
                    </span>
                    {item.actions.length > 0 ? (
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {item.actions.map((action) => (
                          <Button
                            key={action}
                            variant={action === 'Dispensar' ? 'ghost' : 'secondary'}
                            size="sm"
                            disabled={busyId === item.id}
                            onClick={() => void handleAction(item, action)}
                          >
                            {action}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EAE6DF] pt-2 text-[11px] text-[#8C877E]">
          <span>
            Exibindo {firstVisible}-{lastVisible} de {visible.length} notificações • Calmon Studio
            v1.0.0
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="rounded-md border border-[#E5E0D6] bg-white px-2 py-1 disabled:opacity-50"
              disabled={currentPage <= 1}
              onClick={() => setPage((value) => Math.max(1, value - 1))}
            >
              Anterior
            </button>
            {Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNumber) => (
              <button
                key={pageNumber}
                type="button"
                aria-current={pageNumber === currentPage ? 'page' : undefined}
                onClick={() => setPage(pageNumber)}
                className={`h-6 w-6 rounded-md border text-[11px] ${
                  pageNumber === currentPage
                    ? 'border-[#CFC9BD] bg-[#EFECE5] font-medium text-[#1E1D1B]'
                    : 'border-[#E5E0D6] bg-white text-[#6E6A63]'
                }`}
              >
                {pageNumber}
              </button>
            ))}
            <button
              type="button"
              className="rounded-md border border-[#E5E0D6] bg-white px-2 py-1 disabled:opacity-50"
              disabled={currentPage >= pageCount}
              onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
            >
              Próximo
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
