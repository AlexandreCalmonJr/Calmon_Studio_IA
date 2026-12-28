import { useEffect, useMemo, useState } from 'react';
import {
  createMcpServer,
  deleteMcpServer,
  discoverMcpServerTools,
  fetchMcpServers,
  reloadMcpServers,
  setMcpServerApproval,
  type McpReloadResponse,
  type McpServerSummary,
} from '../lib/system';
import {
  fetchWebhooksConfig,
  saveWebhooksConfig,
  testWebhooksNotification,
  type WebhooksConfig,
} from '../lib/integrations';
import {
  fetchIntegrationsStore,
  formatSyncDate,
  saveIntegration,
  type IntegrationConnector,
} from '../lib/integrationsStore';
import {
  deleteVaultKey,
  listVaultKeys,
  setDefaultVaultKey,
  testVaultKey,
  type VaultKey,
} from '../lib/providerKeys';
import {
  Activity,
  Check,
  KeyRound,
  Plus,
  Search,
  Server,
  Settings2,
  Zap,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Field,
  SelectInput,
  Spinner,
  Switch,
  TextInput,
} from './ui';
import { PersonalChannelsPanel } from './PersonalChannelsPanel';

type FilterId =
  | 'todos'
  | 'mcp'
  | 'conectores'
  | 'chaves'
  | 'webhooks'
  | 'instalados'
  | 'pessoais';

const FILTERS: Array<{ id: FilterId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'mcp', label: 'Servidores MCP (Local)' },
  { id: 'conectores', label: 'Conectores Locais' },
  { id: 'chaves', label: 'Chaves de API' },
  { id: 'webhooks', label: 'Webhooks & Gatilhos' },
  { id: 'instalados', label: 'Instalados' },
  { id: 'pessoais', label: 'Google, WhatsApp & Telegram' },
];

interface McpServerView {
  id: string;
  name: string;
  description: string;
  endpoint: string;
  transport: string;
  approved: boolean;
  builtin: boolean;
  status: string;
  tools: string[];
}

function toMcpServerView(server: McpServerSummary): McpServerView {
  const tools = Array.isArray(server.tools)
    ? server.tools
        .map((tool) =>
          typeof tool === 'string'
            ? tool
            : String((tool as { name?: unknown } | null)?.name ?? '')
        )
        .filter(Boolean)
    : [];
  return {
    id: server.id,
    name: server.name,
    description: server.description || 'Servidor MCP sem descrição.',
    endpoint: server.endpoint || '',
    transport: server.transport || 'stdio',
    approved: Boolean(server.is_approved),
    builtin: Boolean(server.is_builtin),
    status: server.status || 'standby',
    tools,
  };
}

function statusTone(status: string): 'success' | 'warning' | 'danger' {
  if (status === 'online') return 'success';
  if (status === 'error') return 'danger';
  return 'warning';
}

type Feedback = { tone: 'success' | 'warning' | 'danger'; message: string };

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error ? reason.message : fallback;

const sectionTitle = 'text-[13px] font-semibold text-[#1E1D1B]';
const smallButton =
  'rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50';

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

function LoadingRow({ label }: { label: string }) {
  return (
    <div className="col-span-full flex items-center gap-2 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-4 py-4 text-[12px] text-[#7A756C]">
      <Spinner label={label} />
      {label}…
    </div>
  );
}

/** Central de Integrações e MCP: servidores MCP, conectores, chaves e webhooks. */
export function IntegrationMcpPage() {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterId>('todos');

  // ---- Servidores MCP (GET/POST/PATCH/DELETE /brain/mcp/servers + /mcp/reload) ----
  const [mcpServers, setMcpServers] = useState<McpServerView[]>([]);
  const [mcpLoading, setMcpLoading] = useState(true);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpFeedback, setMcpFeedback] = useState<Feedback | null>(null);
  const [mcpBusyId, setMcpBusyId] = useState<string | null>(null);
  const [openServerId, setOpenServerId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showAddServer, setShowAddServer] = useState(false);
  const [showMcpSettings, setShowMcpSettings] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [reloadResult, setReloadResult] = useState<McpReloadResponse | null>(null);
  const [savingServer, setSavingServer] = useState(false);
  const [serverDraft, setServerDraft] = useState<{
    name: string;
    transport: 'stdio' | 'http';
    endpoint: string;
    description: string;
  }>({ name: '', transport: 'stdio', endpoint: '', description: '' });

  // ---- Conectores de apps (GET/PUT /integrations) ----
  const [connectors, setConnectors] = useState<IntegrationConnector[]>([]);
  const [connectorsLoading, setConnectorsLoading] = useState(true);
  const [connectorsError, setConnectorsError] = useState<string | null>(null);
  const [connectorsFeedback, setConnectorsFeedback] = useState<Feedback | null>(null);
  const [connectorBusyId, setConnectorBusyId] = useState<string | null>(null);
  const [openConnectorId, setOpenConnectorId] = useState<string | null>(null);

  // ---- Cofre de chaves (GET/DELETE/test /models/vault) ----
  const [vaultKeys, setVaultKeys] = useState<VaultKey[]>([]);
  const [vaultLoading, setVaultLoading] = useState(true);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [vaultFeedback, setVaultFeedback] = useState<Feedback | null>(null);
  const [vaultBusyId, setVaultBusyId] = useState<string | null>(null);
  const [confirmKeyId, setConfirmKeyId] = useState<string | null>(null);

  // ---- Webhooks (GET/POST/test /system/webhooks) ----
  const [webhookConfig, setWebhookConfig] = useState<WebhooksConfig | null>(null);
  const [webhookLoading, setWebhookLoading] = useState(true);
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [webhookFeedback, setWebhookFeedback] = useState<Feedback | null>(null);
  const [webhookSaving, setWebhookSaving] = useState(false);
  const [webhookTesting, setWebhookTesting] = useState(false);

  const loadMcpServers = async () => {
    setMcpLoading(true);
    try {
      const data = await fetchMcpServers();
      setMcpServers((data.servers ?? []).map(toMcpServerView));
      setMcpError(null);
    } catch (reason) {
      setMcpServers([]);
      setMcpError(errorMessage(reason, 'Falha ao carregar servidores MCP.'));
    } finally {
      setMcpLoading(false);
    }
  };

  const loadConnectors = async () => {
    setConnectorsLoading(true);
    try {
      const store = await fetchIntegrationsStore();
      setConnectors(Array.isArray(store.connectors) ? store.connectors : []);
      setConnectorsError(null);
    } catch (reason) {
      setConnectors([]);
      setConnectorsError(errorMessage(reason, 'Falha ao carregar conectores.'));
    } finally {
      setConnectorsLoading(false);
    }
  };

  const refreshVault = async () => {
    const data = await listVaultKeys();
    setVaultKeys(Array.isArray(data.keys) ? data.keys : []);
  };

  const loadVault = async () => {
    setVaultLoading(true);
    try {
      await refreshVault();
      setVaultError(null);
    } catch (reason) {
      setVaultKeys([]);
      setVaultError(errorMessage(reason, 'Falha ao carregar o cofre de chaves.'));
    } finally {
      setVaultLoading(false);
    }
  };

  const loadWebhooks = async () => {
    setWebhookLoading(true);
    try {
      const config = await fetchWebhooksConfig();
      setWebhookConfig(config);
      setWebhookError(null);
    } catch (reason) {
      setWebhookConfig(null);
      setWebhookError(errorMessage(reason, 'Falha ao carregar webhooks.'));
    } finally {
      setWebhookLoading(false);
    }
  };

  useEffect(() => {
    void loadMcpServers();
    void loadConnectors();
    void loadVault();
    void loadWebhooks();
  }, []);

  // ---- Ações MCP ----
  const submitServer = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = serverDraft.name.trim();
    const endpoint = serverDraft.endpoint.trim();
    if (!name || !endpoint) {
      setMcpFeedback({ tone: 'warning', message: 'Informe nome e endpoint do servidor MCP.' });
      return;
    }
    setSavingServer(true);
    setMcpFeedback(null);
    try {
      const result = await createMcpServer({
        name,
        transport: serverDraft.transport,
        endpoint,
        description: serverDraft.description.trim() || undefined,
      });
      setMcpServers((result.servers ?? []).map(toMcpServerView));
      setServerDraft({ name: '', transport: 'stdio', endpoint: '', description: '' });
      setShowAddServer(false);
      setMcpFeedback({
        tone: 'success',
        message: `Servidor MCP "${result.created?.name ?? name}" registrado no cérebro.`,
      });
    } catch (reason) {
      setMcpFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao registrar o servidor MCP.'),
      });
    } finally {
      setSavingServer(false);
    }
  };

  const toggleApproval = async (server: McpServerView, next: boolean) => {
    setMcpBusyId(server.id);
    setMcpFeedback(null);
    try {
      const result = await setMcpServerApproval(server.id, next);
      setMcpServers((result.servers ?? []).map(toMcpServerView));
      setMcpFeedback({
        tone: 'success',
        message: `${server.name} ${next ? 'aprovado para executar ferramentas' : 'teve a aprovação removida'}.`,
      });
    } catch (reason) {
      setMcpFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao alterar a aprovação do servidor MCP.'),
      });
    } finally {
      setMcpBusyId(null);
    }
  };

  const discoverServer = async (server: McpServerView) => {
    setMcpBusyId(server.id);
    setMcpFeedback(null);
    try {
      const result = await discoverMcpServerTools(server.id);
      setMcpServers((result.servers ?? []).map(toMcpServerView));
      setMcpFeedback({
        tone: 'success',
        message: result.detail || `Ferramentas de ${server.name} atualizadas.`,
      });
    } catch (reason) {
      setMcpFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao descobrir as ferramentas do servidor MCP.'),
      });
    } finally {
      setMcpBusyId(null);
    }
  };

  const removeServer = async (server: McpServerView) => {
    if (confirmDeleteId !== server.id) {
      setConfirmDeleteId(server.id);
      return;
    }
    setMcpBusyId(server.id);
    setMcpFeedback(null);
    try {
      const result = await deleteMcpServer(server.id);
      setMcpServers((result.servers ?? []).map(toMcpServerView));
      setConfirmDeleteId(null);
      setOpenServerId(null);
      setMcpFeedback({ tone: 'success', message: `Servidor MCP "${server.name}" removido.` });
    } catch (reason) {
      setMcpFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao remover o servidor MCP.'),
      });
    } finally {
      setMcpBusyId(null);
    }
  };

  const reloadMcp = async () => {
    setReloading(true);
    setMcpFeedback(null);
    try {
      const result = await reloadMcpServers();
      setReloadResult(result);
      await loadMcpServers();
      setMcpFeedback({
        tone: 'success',
        message: `MCP recarregado: ${result.servers} servidor(es) e ${result.tools} ferramenta(s) registradas.`,
      });
    } catch (reason) {
      setMcpFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao recarregar os servidores MCP.'),
      });
    } finally {
      setReloading(false);
    }
  };

  // ---- Ações de conectores ----
  const toggleConnector = async (connector: IntegrationConnector, next: boolean) => {
    setConnectorBusyId(connector.id);
    setConnectorsFeedback(null);
    try {
      const saved = await saveIntegration(connector.id, { connected: next });
      setConnectors((prev) =>
        prev.map((item) => (item.id === connector.id ? saved : item))
      );
      setConnectorsFeedback({
        tone: 'success',
        message: `${connector.name} ${next ? 'conectado' : 'desconectado'}.`,
      });
    } catch (reason) {
      setConnectorsFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao salvar o conector.'),
      });
    } finally {
      setConnectorBusyId(null);
    }
  };

  // ---- Ações do cofre ----
  const testKey = async (key: VaultKey) => {
    setVaultBusyId(key.key_id);
    setVaultFeedback(null);
    try {
      const result = await testVaultKey(key.key_id);
      const status = typeof result.status === 'string' ? result.status : 'concluído';
      setVaultFeedback({
        tone: 'success',
        message: `Teste de ${key.provider_name || key.provider}: ${status}`,
      });
      await refreshVault();
    } catch (reason) {
      setVaultFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao testar a chave.'),
      });
    } finally {
      setVaultBusyId(null);
    }
  };

  const makeDefaultKey = async (key: VaultKey) => {
    setVaultBusyId(key.key_id);
    setVaultFeedback(null);
    try {
      await setDefaultVaultKey(key.key_id);
      await refreshVault();
      setVaultFeedback({
        tone: 'success',
        message: `${key.provider_name || key.provider} agora é a chave padrão.`,
      });
    } catch (reason) {
      setVaultFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao definir a chave padrão.'),
      });
    } finally {
      setVaultBusyId(null);
    }
  };

  const removeKey = async (key: VaultKey) => {
    if (confirmKeyId !== key.key_id) {
      setConfirmKeyId(key.key_id);
      return;
    }
    setVaultBusyId(key.key_id);
    setVaultFeedback(null);
    try {
      await deleteVaultKey(key.key_id);
      setVaultKeys((prev) => prev.filter((item) => item.key_id !== key.key_id));
      setConfirmKeyId(null);
      setVaultFeedback({
        tone: 'success',
        message: `Chave de ${key.provider_name || key.provider} removida do cofre.`,
      });
    } catch (reason) {
      setVaultFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao remover a chave.'),
      });
    } finally {
      setVaultBusyId(null);
    }
  };

  // ---- Ações de webhooks ----
  const toggleWebhooks = async (next: boolean) => {
    if (!webhookConfig) return;
    setWebhookSaving(true);
    setWebhookFeedback(null);
    try {
      const saved = await saveWebhooksConfig({ ...webhookConfig, enabled: next });
      setWebhookConfig(saved);
      setWebhookFeedback({
        tone: 'success',
        message: `Webhooks ${next ? 'ativados' : 'desativados'}.`,
      });
    } catch (reason) {
      setWebhookFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao salvar os webhooks.'),
      });
    } finally {
      setWebhookSaving(false);
    }
  };

  const testWebhooks = async () => {
    setWebhookTesting(true);
    setWebhookFeedback(null);
    try {
      const result = await testWebhooksNotification();
      setWebhookFeedback({
        tone: result.status === 'sent' ? 'success' : 'warning',
        message: result.message || 'Teste de webhook executado.',
      });
    } catch (reason) {
      setWebhookFeedback({
        tone: 'danger',
        message: errorMessage(reason, 'Falha ao testar os webhooks.'),
      });
    } finally {
      setWebhookTesting(false);
    }
  };

  // ---- Derivados ----
  const term = query.trim().toLowerCase();
  const matches = (name: string, description = '') =>
    !term || `${name} ${description}`.toLowerCase().includes(term);

  const mcpList = mcpServers.filter((item) => matches(item.name, item.description));
  const connectorList = connectors.filter((item) => matches(item.name, item.tagline));
  const keyList = vaultKeys.filter((item) =>
    matches(`${item.provider_name ?? ''} ${item.provider}`, item.base_url ?? '')
  );
  const destinations = useMemo(
    () =>
      [
        webhookConfig?.discord_url ? 'Discord' : '',
        webhookConfig?.slack_url ? 'Slack' : '',
        webhookConfig?.custom_url ? 'Webhook personalizado' : '',
        webhookConfig?.telegram_bot_token ? 'Telegram' : '',
      ].filter(Boolean),
    [webhookConfig]
  );
  const webhookVisible = matches('Webhooks de notificação', destinations.join(' '));

  const activeMcp = mcpServers.filter((item) => item.approved).length;
  const activeConnectors = connectors.filter((item) => item.connected).length;

  const show = useMemo(
    () => ({
      mcp: filter === 'todos' || filter === 'mcp' || filter === 'instalados',
      conectores: filter === 'todos' || filter === 'conectores' || filter === 'instalados',
      chaves: filter === 'todos' || filter === 'chaves',
      webhooks: filter === 'todos' || filter === 'webhooks',
      pessoais: filter === 'pessoais',
    }),
    [filter]
  );

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Gerencie servidores MCP (Model Context Protocol), conectores locais, chaves de API e
              webhooks.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={showAddServer}
              aria-controls="mcp-add-server"
              onClick={() => setShowAddServer((value) => !value)}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Plus className="h-3.5 w-3.5" /> Adicionar Servidor MCP
            </button>
            <button
              type="button"
              aria-expanded={showMcpSettings}
              aria-controls="mcp-settings"
              onClick={() => setShowMcpSettings((value) => !value)}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Settings2 className="h-3.5 w-3.5" /> Configurações MCP
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
              aria-hidden="true"
            />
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
            value={`${activeMcp} aprovados`}
            detail={`${mcpServers.length} registrados no cérebro`}
            icon={<Server className="h-3.5 w-3.5" aria-hidden="true" />}
          />
          <StatCard
            label="Conectores Locais"
            value={`${activeConnectors} ativos`}
            detail={`${connectors.length} disponíveis em /integrations`}
            icon={<Activity className="h-3.5 w-3.5" aria-hidden="true" />}
          />
          <StatCard
            label="Chaves de API"
            value={`${vaultKeys.length} no cofre`}
            detail="Criptografadas pelo backend (/models/vault)"
            icon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
          />
          <StatCard
            label="Webhooks Ativos"
            value={`${webhookConfig?.enabled ? destinations.length : 0} destinos`}
            detail={`Webhooks ${webhookConfig?.enabled ? 'ativos' : 'desativados'} em /system/webhooks`}
            icon={<Zap className="h-3.5 w-3.5" aria-hidden="true" />}
          />
        </div>

        {show.mcp ? (
          <section className="flex flex-col gap-2">
            <h2 className={sectionTitle}>Servidores MCP (Model Context Protocol)</h2>

            {mcpError ? (
              <Alert tone="danger" title="Servidores MCP indisponíveis">
                {mcpError}
              </Alert>
            ) : null}
            {mcpFeedback ? <Alert tone={mcpFeedback.tone}>{mcpFeedback.message}</Alert> : null}

            {showAddServer ? (
              <form
                id="mcp-add-server"
                onSubmit={(event) => void submitServer(event)}
                className="flex flex-col gap-2 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5"
              >
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  <Field label="Nome do servidor" htmlFor="mcp-name">
                    <TextInput
                      id="mcp-name"
                      value={serverDraft.name}
                      maxLength={64}
                      placeholder="Ex.: MCP Projetos Locais"
                      onChange={(event) =>
                        setServerDraft((prev) => ({ ...prev, name: event.target.value }))
                      }
                    />
                  </Field>
                  <Field label="Transporte" htmlFor="mcp-transport">
                    <SelectInput
                      id="mcp-transport"
                      value={serverDraft.transport}
                      onChange={(event) =>
                        setServerDraft((prev) => ({
                          ...prev,
                          transport: event.target.value === 'http' ? 'http' : 'stdio',
                        }))
                      }
                    >
                      <option value="stdio">stdio (comando local)</option>
                      <option value="http">HTTP (URL)</option>
                    </SelectInput>
                  </Field>
                </div>
                <Field
                  label="Endpoint ou comando"
                  htmlFor="mcp-endpoint"
                  hint="Ex.: builtin://memory-hybrid ou http://127.0.0.1:12001"
                >
                  <TextInput
                    id="mcp-endpoint"
                    value={serverDraft.endpoint}
                    maxLength={240}
                    onChange={(event) =>
                      setServerDraft((prev) => ({ ...prev, endpoint: event.target.value }))
                    }
                  />
                </Field>
                <Field label="Descrição (opcional)" htmlFor="mcp-description">
                  <TextInput
                    id="mcp-description"
                    value={serverDraft.description}
                    onChange={(event) =>
                      setServerDraft((prev) => ({ ...prev, description: event.target.value }))
                    }
                  />
                </Field>
                <div className="flex flex-wrap justify-end gap-1.5">
                  <Button variant="ghost" size="sm" onClick={() => setShowAddServer(false)}>
                    Cancelar
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    type="submit"
                    disabled={savingServer}
                  >
                    {savingServer ? 'Salvando…' : 'Registrar servidor'}
                  </Button>
                </div>
              </form>
            ) : null}

            {showMcpSettings ? (
              <section
                id="mcp-settings"
                aria-label="Configurações MCP"
                className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5"
              >
                <h3 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                  Configurações MCP
                </h3>
                <p className="m-0 mt-0.5 text-[11px] text-[#7A756C]">
                  Recarrega o registro do supervisor a partir do cérebro. Aprovação, descoberta de
                  ferramentas e remoção ficam nos cartões de cada servidor.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void reloadMcp()}
                    disabled={reloading}
                  >
                    {reloading ? 'Recarregando…' : 'Recarregar servidores MCP'}
                  </Button>
                  {reloadResult ? (
                    <span className="text-[10.5px] text-[#8C877E]">
                      {reloadResult.servers} servidor(es) • {reloadResult.tools} ferramenta(s)
                      {reloadResult.status?.reloaded_at
                        ? ` • ${formatSyncDate(reloadResult.status.reloaded_at, 'agora')}`
                        : ''}
                    </span>
                  ) : null}
                </div>
              </section>
            ) : null}

            {mcpLoading ? (
              <div className="flex items-center gap-2 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-4 py-4 text-[12px] text-[#7A756C]">
                <Spinner label="Carregando servidores MCP" />
                Carregando servidores MCP do cérebro…
              </div>
            ) : mcpList.length === 0 ? (
              <EmptyState
                title={term ? 'Nenhum servidor MCP para esta busca' : 'Nenhum servidor MCP registrado'}
                description={
                  term
                    ? 'Limpe a busca para ver os servidores registrados.'
                    : 'Registre um servidor MCP para expor ferramentas ao assistente.'
                }
                icon={<Server className="h-5 w-5" aria-hidden="true" />}
                action={
                  term ? undefined : (
                    <Button variant="secondary" size="sm" onClick={() => setShowAddServer(true)}>
                      <Plus size={13} aria-hidden="true" /> Adicionar Servidor MCP
                    </Button>
                  )
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {mcpList.map((server) => (
                  <CardShell
                    key={server.id}
                    title={server.name}
                    description={server.description}
                    footer={
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={server.approved}
                            onChange={(next) => void toggleApproval(server, next)}
                            label={`Aprovar ${server.name}`}
                            disabled={mcpBusyId === server.id}
                          />
                          <span className="text-[11px] text-[#6E6A63]">
                            {server.approved ? 'Aprovado' : 'Pendente'}
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-expanded={openServerId === server.id}
                          onClick={() =>
                            setOpenServerId((current) =>
                              current === server.id ? null : server.id
                            )
                          }
                          className={smallButton}
                        >
                          Configurar
                        </button>
                      </div>
                    }
                  >
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge tone={statusTone(server.status)}>{server.status}</Badge>
                      {server.builtin ? <Badge tone="neutral">nativo</Badge> : null}
                      <Badge tone="neutral">{server.tools.length} ferramenta(s)</Badge>
                      <Badge tone="neutral">{server.transport}</Badge>
                    </div>
                    <p
                      className="m-0 truncate font-mono text-[10.5px] text-[#8C877E]"
                      title={server.endpoint}
                    >
                      {server.endpoint || 'sem endpoint'}
                    </p>
                    {openServerId === server.id ? (
                      <div className="rounded-xl border border-[#EAE6DF] bg-white/70 p-2">
                        {server.tools.length > 0 ? (
                          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[10.5px] text-[#57534E]">
                            {server.tools.map((tool) => (
                              <li key={tool} className="truncate" title={tool}>
                                • {tool}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="m-0 text-[10.5px] text-[#8C877E]">
                            Nenhuma ferramenta descoberta ainda.
                          </p>
                        )}
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={mcpBusyId === server.id}
                            onClick={() => void discoverServer(server)}
                          >
                            Descobrir ferramentas
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={mcpBusyId === server.id}
                            onClick={() => void removeServer(server)}
                          >
                            {confirmDeleteId === server.id ? 'Confirmar remoção?' : 'Remover'}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </CardShell>
                ))}
              </div>
            )}
          </section>
        ) : null}

        {show.conectores || show.chaves ? (
          <section className="flex flex-col gap-2">
            <h2 className={sectionTitle}>Conectores Locais &amp; Chaves de API</h2>
            {connectorsFeedback ? (
              <Alert tone={connectorsFeedback.tone}>{connectorsFeedback.message}</Alert>
            ) : null}
            {vaultFeedback ? <Alert tone={vaultFeedback.tone}>{vaultFeedback.message}</Alert> : null}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {show.conectores ? (
                connectorsLoading ? (
                  <LoadingRow label="Carregando conectores" />
                ) : connectorsError ? (
                  <div className="col-span-full">
                    <Alert tone="danger" title="Conectores indisponíveis">
                      {connectorsError}
                    </Alert>
                  </div>
                ) : connectorList.length === 0 ? (
                  <div className="col-span-full">
                    <EmptyState
                      title={term ? 'Nenhum conector para esta busca' : 'Nenhum conector disponível'}
                      description={
                        term
                          ? 'Limpe a busca para ver os conectores.'
                          : 'Os conectores de apps são gerenciados em Integrações.'
                      }
                    />
                  </div>
                ) : (
                  connectorList.map((connector) => (
                    <CardShell
                      key={connector.id}
                      title={connector.name}
                      description={connector.tagline}
                      footer={
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Switch
                              checked={connector.connected}
                              onChange={(next) => void toggleConnector(connector, next)}
                              label={`Ativar ${connector.name}`}
                              disabled={connectorBusyId === connector.id}
                            />
                            <span className="text-[11px] text-[#6E6A63]">
                              {connector.connected ? 'Ativo' : 'Pausado'}
                            </span>
                          </div>
                          <button
                            type="button"
                            aria-expanded={openConnectorId === connector.id}
                            onClick={() =>
                              setOpenConnectorId((current) =>
                                current === connector.id ? null : connector.id
                              )
                            }
                            className={smallButton}
                          >
                            Gerenciar
                          </button>
                        </div>
                      }
                    >
                      <p className="m-0 text-[10.5px] text-[#8C877E]">
                        {connector.connected
                          ? connector.masked_token
                            ? 'Conectado'
                            : 'Ativo · sem conta'
                          : 'Desconectado'}{' '}
                        • {connector.masked_token || 'sem token'} • {connector.target_ref}
                      </p>
                      {openConnectorId === connector.id ? (
                        <div className="rounded-xl border border-[#EAE6DF] bg-white/70 p-2 text-[10.5px] text-[#57534E]">
                          <p className="m-0">
                            Agentes autorizados:{' '}
                            {connector.allowed_agents.length > 0
                              ? connector.allowed_agents.join(', ')
                              : 'nenhum'}
                          </p>
                          <p className="m-0 mt-0.5 text-[#8C877E]">
                            Última sincronização: {formatSyncDate(connector.last_synced_at)}
                          </p>
                        </div>
                      ) : null}
                    </CardShell>
                  ))
                )
              ) : null}

              {show.chaves ? (
                vaultLoading ? (
                  <LoadingRow label="Carregando cofre de chaves" />
                ) : vaultError ? (
                  <div className="col-span-full">
                    <Alert tone="danger" title="Cofre de chaves indisponível">
                      {vaultError}
                    </Alert>
                  </div>
                ) : keyList.length === 0 ? (
                  <div className="col-span-full">
                    <EmptyState
                      title={term ? 'Nenhuma chave para esta busca' : 'Nenhuma chave no cofre'}
                      description={
                        term
                          ? 'Limpe a busca para ver as chaves.'
                          : 'Cadastre chaves de provedores em Configurações › Chaves & Provedores.'
                      }
                      icon={<KeyRound className="h-5 w-5" aria-hidden="true" />}
                    />
                  </div>
                ) : (
                  keyList.map((key) => (
                    <CardShell
                      key={key.key_id}
                      title={key.provider_name || key.provider}
                      description={key.base_url || 'Chave do cofre local'}
                      footer={
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {key.is_default ? (
                            <Badge tone="success">padrão</Badge>
                          ) : (
                            <button
                              type="button"
                              className={smallButton}
                              disabled={vaultBusyId === key.key_id}
                              onClick={() => void makeDefaultKey(key)}
                            >
                              Definir padrão
                            </button>
                          )}
                          <button
                            type="button"
                            className={smallButton}
                            disabled={vaultBusyId === key.key_id}
                            onClick={() => void testKey(key)}
                          >
                            Testar
                          </button>
                          <button
                            type="button"
                            className={smallButton}
                            disabled={vaultBusyId === key.key_id}
                            onClick={() => void removeKey(key)}
                          >
                            {confirmKeyId === key.key_id ? 'Confirmar?' : 'Remover'}
                          </button>
                        </div>
                      }
                    >
                      <p className="m-0 font-mono text-[11px] tracking-widest text-[#6E6A63]">
                        {key.masked_key || '(sem máscara)'}{' '}
                        <span className="font-sans text-[10px]">(Criptografado)</span>
                      </p>
                      {key.last_test_status ? (
                        <p className="m-0 text-[10.5px] text-[#8C877E]">
                          Último teste: {key.last_test_status}
                          {key.last_test_message ? ` • ${key.last_test_message}` : ''}
                        </p>
                      ) : null}
                    </CardShell>
                  ))
                )
              ) : null}
            </div>
          </section>
        ) : null}

        {show.pessoais ? (
          <section className="flex flex-col gap-2 pb-4">
            <h2 className={sectionTitle}>Canais pessoais do assistente</h2>
            <PersonalChannelsPanel />
          </section>
        ) : null}

        {show.webhooks && webhookVisible ? (
          <section className="flex flex-col gap-2 pb-4">
            <h2 className={sectionTitle}>Webhooks &amp; Gatilhos Locais</h2>
            {webhookError ? (
              <Alert tone="danger" title="Webhooks indisponíveis">
                {webhookError}
              </Alert>
            ) : null}
            {webhookFeedback ? (
              <Alert tone={webhookFeedback.tone}>{webhookFeedback.message}</Alert>
            ) : null}
            {webhookLoading ? (
              <div className="flex items-center gap-2 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-4 py-4 text-[12px] text-[#7A756C]">
                <Spinner label="Carregando webhooks" />
                Carregando webhooks…
              </div>
            ) : !webhookConfig ? (
              <EmptyState
                title="Webhooks não configurados"
                description="Configure destinos em Integrações › Webhooks."
                icon={<Zap className="h-5 w-5" aria-hidden="true" />}
              />
            ) : (
              <article className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
                <div className="min-w-0">
                  <h3 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                    Webhooks de notificação
                  </h3>
                  <p className="m-0 mt-0.5 text-[11px] text-[#7A756C]">
                    Backend: <span className="font-mono">/api/v1/system/webhooks</span> • Destinos:{' '}
                    {destinations.length > 0 ? destinations.join(', ') : 'nenhum configurado'}
                  </p>
                  <p className="m-0 mt-0.5 flex items-center gap-1 text-[10.5px] text-[#6E6A63]">
                    <Check className="h-3 w-3 text-[#3A7D52]" aria-hidden="true" />
                    {webhookConfig.enabled ? 'Ativos' : 'Desativados'} •{' '}
                    {(webhookConfig.events ?? []).length} evento(s) assinados
                  </p>
                  {(webhookConfig.events ?? []).length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(webhookConfig.events ?? []).map((event) => (
                        <Badge key={event} tone="neutral">
                          {event}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    checked={Boolean(webhookConfig.enabled)}
                    onChange={(next) => void toggleWebhooks(next)}
                    label="Ativar webhooks principais"
                    disabled={webhookSaving}
                  />
                  <span className="text-[11px] text-[#6E6A63]">Ativo</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!webhookConfig.enabled || webhookTesting}
                    onClick={() => void testWebhooks()}
                  >
                    {webhookTesting ? 'Testando…' : 'Testar conexão'}
                  </Button>
                </div>
              </article>
            )}
          </section>
        ) : null}

        <div className="flex items-center gap-1.5 pb-2 text-[10.5px] text-[#8C877E]">
          <Activity className="h-3 w-3" aria-hidden="true" />
          <Badge tone="neutral">Backend</Badge>
          Filtros e busca são locais; servidores MCP, conectores, cofre de chaves e webhooks vêm das
          rotas reais.
        </div>
      </div>
    </main>
  );
}
