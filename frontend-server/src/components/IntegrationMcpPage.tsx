import { useMemo, useState } from 'react';
import {
  Activity,
  Check,
  Database,
  FolderOpen,
  KeyRound,
  Plus,
  Search,
  Server,
  Settings2,
  Terminal,
  Zap,
} from 'lucide-react';
import { Badge, Button, Switch } from './ui';

type FilterId =
  | 'todos'
  | 'mcp'
  | 'conectores'
  | 'chaves'
  | 'webhooks'
  | 'instalados';

const FILTERS: Array<{ id: FilterId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'mcp', label: 'Servidores MCP (Local)' },
  { id: 'conectores', label: 'Conectores Locais' },
  { id: 'chaves', label: 'Chaves de API' },
  { id: 'webhooks', label: 'Webhooks & Gatilhos' },
  { id: 'instalados', label: 'Instalados' },
];

interface McpServer {
  id: string;
  name: string;
  description: string;
  port: number;
  tools: number;
  icon: typeof Server;
}

const MCP_SERVERS: McpServer[] = [
  {
    id: 'filesystem',
    name: 'MCP Filesystem Server',
    description: 'Acesso local a arquivos e diretórios autorizados',
    port: 12001,
    tools: 14,
    icon: FolderOpen,
  },
  {
    id: 'sqlite',
    name: 'MCP SQLite Server',
    description: 'Consulta e inspeção de banco de dados local',
    port: 12002,
    tools: 8,
    icon: Database,
  },
  {
    id: 'terminal',
    name: 'MCP Terminal & Run Server',
    description: 'Execução segura de scripts e comandos em sandbox',
    port: 12003,
    tools: 5,
    icon: Terminal,
  },
];

interface LocalConnector {
  id: string;
  name: string;
  description: string;
  detail: string;
}

const CONNECTORS: LocalConnector[] = [
  {
    id: 'arquivos',
    name: 'Conector Local: Arquivos & Projetos',
    description: 'Acesso ao diretório ~/Projetos e bases locais',
    detail: 'Acesso de leitura e escrita',
  },
];

interface ApiKeyItem {
  id: string;
  name: string;
  description: string;
}

const API_KEYS: ApiKeyItem[] = [
  {
    id: 'cloud',
    name: 'Chave de API: Calmon Cloud API',
    description: 'Token de acesso para serviços auxiliares',
  },
  {
    id: 'search',
    name: 'Chave de API: Serviços de Busca',
    description: 'Integração para pesquisa web local complementar',
  },
];

const WEBHOOK = {
  name: 'Webhook Principal: Entrada de Eventos',
  url: 'http://localhost:8080/webhook/v1/events',
  method: 'POST',
  lastEvent: 'há 4 min',
  status: '200 OK',
};

const sectionTitle = 'text-[13px] font-semibold text-[#1E1D1B]';

function StatCard({
  label,
  value,
  detail,
  icon,
}: {
  label: string;
  value: string;
  detail: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
      <div className="flex items-center justify-between text-[11.5px] text-[#6E6A63]">
        <span>{label}</span>
        <span className="text-[#8C877E]">{icon}</span>
      </div>
      <p className="m-0 mt-1 text-[17px] font-semibold leading-tight text-[#1E1D1B]">{value}</p>
      <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{detail}</p>
    </div>
  );
}

function CardShell({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <article className="flex flex-col gap-2 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
      <h3 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">{title}</h3>
      <p className="m-0 text-[11px] text-[#7A756C]">{description}</p>
      {children}
      {footer ? <div className="mt-auto pt-2">{footer}</div> : null}
    </article>
  );
}

/** Central de Integrações e MCP: servidores MCP, conectores, chaves e webhooks. */
export function IntegrationMcpPage() {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterId>('todos');
  const [mcpEnabled, setMcpEnabled] = useState<Record<string, boolean>>(
    Object.fromEntries(MCP_SERVERS.map((item) => [item.id, true]))
  );
  const [connectorActive, setConnectorActive] = useState(true);
  const [webhookActive, setWebhookActive] = useState(true);

  const term = query.trim().toLowerCase();
  const matches = (name: string, description = '') =>
    !term || `${name} ${description}`.toLowerCase().includes(term);

  const activeMcp = MCP_SERVERS.filter((item) => mcpEnabled[item.id]).length;
  const mcpList = MCP_SERVERS.filter((item) => matches(item.name, item.description));
  const connectorList = CONNECTORS.filter((item) => matches(item.name, item.description));
  const keyList = API_KEYS.filter((item) => matches(item.name, item.description));
  const webhookVisible = matches(WEBHOOK.name, WEBHOOK.url);

  const show = useMemo(
    () => ({
      mcp: filter === 'todos' || filter === 'mcp' || filter === 'instalados',
      conectores: filter === 'todos' || filter === 'conectores' || filter === 'instalados',
      chaves: filter === 'todos' || filter === 'chaves',
      webhooks: filter === 'todos' || filter === 'webhooks',
    }),
    [filter]
  );

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Integrações &amp; MCP</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Central de Integrações e MCP
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Gerencie servidores MCP (Model Context Protocol), conectores locais, chaves de API e
              webhooks.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Plus className="h-3.5 w-3.5" /> Adicionar Servidor MCP
            </button>
            <button
              type="button"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Settings2 className="h-3.5 w-3.5" /> Configurações MCP
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]" aria-hidden="true" />
            <input
              type="text"
              aria-label="Buscar conectores, servidores MCP ou webhooks"
              placeholder="Buscar conectores, servidores MCP ou webhooks..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-3 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtrar integrações">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={filter === item.id}
                onClick={() => setFilter(item.id)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] transition-colors ${
                  filter === item.id
                    ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                    : 'text-[#6E6A63] hover:bg-[#EFECE5]/60'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Servidores MCP Ativos"
            value={`${activeMcp} conectados`}
            detail="Protocolo v1.0 • localhost • Latência: 4ms"
            icon={<Server className="h-3.5 w-3.5" aria-hidden="true" />}
          />
          <StatCard
            label="Conectores Locais"
            value={`${connectorActive ? 6 : 5} ativos`}
            detail="Sistema de arquivos, SQLite, Terminais"
            icon={<FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />}
          />
          <StatCard
            label="Chaves de API"
            value={`${API_KEYS.length} ativas`}
            detail="Criptografadas localmente"
            icon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
          />
          <StatCard
            label="Webhooks Ativos"
            value={`${webhookActive ? 2 : 1} escutando`}
            detail="Fila local ativa • Porta 8080"
            icon={<Zap className="h-3.5 w-3.5" aria-hidden="true" />}
          />
        </div>

        {show.mcp ? (
          <section className="flex flex-col gap-2">
            <h2 className={sectionTitle}>Servidores MCP (Model Context Protocol)</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {mcpList.map((server) => {
                const Icon = server.icon;
                return (
                  <CardShell
                    key={server.id}
                    title={server.name}
                    description={server.description}
                    footer={
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={Boolean(mcpEnabled[server.id])}
                            onChange={(next) =>
                              setMcpEnabled((prev) => ({ ...prev, [server.id]: next }))
                            }
                            label={`Ativar ${server.name}`}
                          />
                          <span className="text-[11px] text-[#6E6A63]">Ativo</span>
                        </div>
                        <button
                          type="button"
                          className="rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
                        >
                          Configurar
                        </button>
                      </div>
                    }
                  >
                    <p className="m-0 flex items-center gap-1 text-[10.5px] text-[#6E6A63]">
                      <Check className="h-3 w-3 text-[#3A7D52]" aria-hidden="true" /> Conectado •
                      Porta {server.port} • {server.tools} ferramentas registradas
                    </p>
                    <p className="m-0 flex items-center gap-1 text-[10.5px] text-[#8C877E]">
                      <Icon className="h-3 w-3" aria-hidden="true" /> Transporte local (stdio/HTTP)
                    </p>
                  </CardShell>
                );
              })}
            </div>
          </section>
        ) : null}

        {show.conectores || show.chaves ? (
          <section className="flex flex-col gap-2">
            <h2 className={sectionTitle}>Conectores Locais &amp; Chaves de API</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {show.conectores
                ? connectorList.map((connector) => (
                    <CardShell
                      key={connector.id}
                      title={connector.name}
                      description={connector.description}
                      footer={
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Switch
                              checked={connectorActive}
                              onChange={setConnectorActive}
                              label={`Ativar ${connector.name}`}
                            />
                            <span className="text-[11px] text-[#6E6A63]">Ativo</span>
                          </div>
                          <button
                            type="button"
                            className="rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
                          >
                            Gerenciar
                          </button>
                        </div>
                      }
                    >
                      <p className="m-0 text-[10.5px] text-[#8C877E]">
                        {connectorActive ? 'Ativo' : 'Pausado'} • {connector.detail}
                      </p>
                    </CardShell>
                  ))
                : null}

              {show.chaves
                ? keyList.map((key) => (
                    <CardShell
                      key={key.id}
                      title={key.name}
                      description={key.description}
                      footer={
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            className="rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
                          >
                            Editar
                          </button>
                          <button
                            type="button"
                            className="rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
                          >
                            Testar
                          </button>
                        </div>
                      }
                    >
                      <p className="m-0 font-mono text-[11px] tracking-widest text-[#6E6A63]">
                        ••••••••••• <span className="font-sans text-[10px]">(Criptografado)</span>
                      </p>
                    </CardShell>
                  ))
                : null}
            </div>
          </section>
        ) : null}

        {show.webhooks && webhookVisible ? (
          <section className="flex flex-col gap-2 pb-4">
            <h2 className={sectionTitle}>Webhooks &amp; Gatilhos Locais</h2>
            <article className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
              <div className="min-w-0">
                <h3 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">{WEBHOOK.name}</h3>
                <p className="m-0 mt-0.5 text-[11px] text-[#7A756C]">
                  URL Local: <span className="font-mono">{WEBHOOK.url}</span> • Método:{' '}
                  {WEBHOOK.method}
                </p>
                <p className="m-0 mt-0.5 flex items-center gap-1 text-[10.5px] text-[#6E6A63]">
                  <Check className="h-3 w-3 text-[#3A7D52]" aria-hidden="true" />
                  {webhookActive ? 'Escutando' : 'Pausado'} • Último evento: {WEBHOOK.lastEvent} •
                  Status {WEBHOOK.status}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  checked={webhookActive}
                  onChange={setWebhookActive}
                  label="Ativar webhook principal"
                />
                <span className="text-[11px] text-[#6E6A63]">Ativo</span>
                <Button variant="secondary" size="sm">
                  Ver logs de eventos
                </Button>
              </div>
            </article>
          </section>
        ) : null}

        <div className="flex items-center gap-1.5 pb-2 text-[10.5px] text-[#8C877E]">
          <Activity className="h-3 w-3" aria-hidden="true" />
          <Badge tone="neutral">Dados locais</Badge>
          Filtros e estados desta central são aplicados localmente nesta prévia.
        </div>
      </div>
    </main>
  );
}
