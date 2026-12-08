/**
 * Serviços da Central de Operações: Control Plane, automações, playbooks,
 * Cérebro Offline, domínios, conectores, ferramentas de sistema e voz.
 *
 * Rotas que já existiam no backend e passam a ter consumo explícito no front.
 */
import { API_BASE, handleApiResponse } from './client';
import { apiFetch } from '../chat/sessionTransport';

async function getJson<T>(path: string, errorMsg: string): Promise<T> {
  const res = await apiFetch(`${API_BASE}${path}`);
  return handleApiResponse<T>(res, errorMsg);
}

async function sendJson<T>(
  path: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body: unknown,
  errorMsg: string
): Promise<T> {
  const res = await apiFetch(`${API_BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handleApiResponse<T>(res, errorMsg);
}

// ==================== CONTROL PLANE ====================

export interface ControlPlaneHealth {
  ok: boolean;
  capabilities: number;
  commands: number;
  kill_switch_active: boolean;
}

export interface ControlPlaneCapability {
  id: string;
  namespace: string;
  title?: string;
  description?: string;
  risk?: string;
  approval?: string;
  tags?: string[];
  [key: string]: unknown;
}

export interface ControlPlaneCommands {
  total: number;
  commands: Array<{
    id: string;
    title: string;
    description: string;
    capabilityId?: string;
    examples?: string[];
    universal?: boolean;
  }>;
}

export interface ControlPlaneCapabilities {
  total: number;
  namespaces: string[];
  capabilities: ControlPlaneCapability[];
}

export interface CommandResolution {
  text: string;
  match: {
    command: ControlPlaneCommands['commands'][number] & { examples?: string[] };
    confidence: number;
    args?: Record<string, unknown>;
    needsDisambiguation?: boolean;
    disambiguation?: unknown;
  } | null;
  alternatives?: unknown[];
}

export interface LiveSession {
  id: string;
  userId: string;
  status: 'opening' | 'active' | 'muted' | 'closing' | 'closed';
  transport: 'webrtc' | 'websocket' | 'fallback';
  mode: 'live' | 'discreet' | 'focus';
  createdAt: string;
  updatedAt: string;
  lastBargeInAt?: string;
  fallbackToText: boolean;
  toolCalls: number;
}

export interface ContextSnapshot {
  id: string;
  userId: string;
  app: string;
  windowTitle: string;
  text: string;
  piiFound: boolean;
  createdAt: string;
}

export interface ControlContext {
  available: boolean;
  summary: string;
  snapshot?: ContextSnapshot;
}

export interface ProactivityPreferences {
  enabled: boolean;
  min_interval_minutes: number;
  quiet_hours_start: number;
  quiet_hours_end: number;
  snoozed_until?: string | null;
  last_suggestion_at?: string | null;
  suggestions?: Array<{ id: string; title: string; body?: string; created_at?: string }>;
}

export interface ProactivityStatus {
  preferences: ProactivityPreferences;
  decision: {
    allowed: boolean;
    reason: string;
    nextAllowedAt?: string;
    suggestion?: unknown;
  };
}

export interface MetricsSummary {
  total: number;
  byStatus: Record<string, number>;
  byRisk: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  slowest: Array<{ capabilityId: string; durationMs: number; status: string; timestamp: string }>;
  failures: number;
  pendingApprovals: number;
  budgetExceeded: number;
  budgetCompliance: number;
  budgetBreaches: Array<{
    capabilityId: string;
    durationMs: number;
    budgetMs: number;
    overByMs: number;
    timestamp: string;
  }>;
}

export interface MetricsExport {
  exportedAt: string;
  persistenceEnabled: boolean;
  totalPersisted: number;
  count: number;
  metrics: Array<Record<string, unknown>>;
}

export interface CostSummary {
  estimatedUsd: number;
  tokens: number;
  records: number;
  maxBudgetUsd: number;
  spendUsd: number;
  remainingUsd: number;
}

export interface UndoEntry {
  id: string;
  capabilityId: string;
  actor: string;
  label: string;
  createdAt: string;
  undoneAt?: string;
}

export interface ApprovalItem {
  id: string;
  status: string;
  capabilityId?: string;
  summary?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export function fetchControlPlaneHealth(): Promise<ControlPlaneHealth> {
  return getJson('/control-plane/health', 'Falha ao consultar a saúde do Control Plane.');
}

export function fetchControlPlaneCapabilities(): Promise<ControlPlaneCapabilities> {
  return getJson('/control-plane/capabilities', 'Falha ao carregar capacidades do Control Plane.');
}

export function fetchControlPlaneCommands(): Promise<ControlPlaneCommands> {
  return getJson('/control-plane/commands', 'Falha ao carregar comandos do Control Plane.');
}

export function resolveControlPlaneCommand(text: string): Promise<CommandResolution> {
  return sendJson('/control-plane/commands/resolve', 'POST', { text }, 'Falha ao resolver comando.');
}

export function executeControlPlaneCommand(text: string): Promise<Record<string, unknown>> {
  return sendJson(
    '/control-plane/commands/execute',
    'POST',
    { text, source: 'ui' },
    'Falha ao executar comando.'
  );
}

export function fetchLiveSessions(): Promise<{ sessions: LiveSession[] }> {
  return getJson('/control-plane/live/sessions', 'Falha ao listar sessões ao vivo.');
}

export function openLiveSession(input?: {
  mode?: 'live' | 'discreet' | 'focus';
  transport?: 'webrtc' | 'websocket' | 'fallback';
}): Promise<Record<string, unknown>> {
  return sendJson('/control-plane/live/session', 'POST', input || {}, 'Falha ao abrir sessão ao vivo.');
}

export function closeLiveSession(id: string): Promise<{ session: LiveSession }> {
  return sendJson(
    `/control-plane/live/session/${encodeURIComponent(id)}`,
    'DELETE',
    undefined,
    'Falha ao encerrar sessão ao vivo.'
  );
}

export function interruptLiveSession(id: string): Promise<{ session: LiveSession; budget_ms: number }> {
  return sendJson(
    `/control-plane/live/session/${encodeURIComponent(id)}/interrupt`,
    'POST',
    {},
    'Falha ao interromper sessão.'
  );
}

export function setLiveSessionMuted(id: string, muted: boolean): Promise<{ session: LiveSession }> {
  return sendJson(
    `/control-plane/live/session/${encodeURIComponent(id)}/mute`,
    'POST',
    { muted },
    'Falha ao alterar mudo da sessão.'
  );
}

export function setLiveSessionMode(
  id: string,
  mode: 'live' | 'discreet' | 'focus'
): Promise<{ session: LiveSession }> {
  return sendJson(
    `/control-plane/live/session/${encodeURIComponent(id)}/mode`,
    'POST',
    { mode },
    'Falha ao alterar modo da sessão.'
  );
}

export function fetchControlContext(): Promise<ControlContext> {
  return getJson('/control-plane/context', 'Falha ao carregar contexto.');
}

export function snapshotControlContext(input: {
  app?: string;
  window_title?: string;
  text?: string;
}): Promise<{ snapshot: ControlContext }> {
  return sendJson('/control-plane/context/snapshot', 'POST', input, 'Falha ao capturar contexto.');
}

export function redactControlText(text: string): Promise<Record<string, unknown>> {
  return sendJson('/control-plane/context/redact', 'POST', { text }, 'Falha ao redigir texto.');
}

export function fetchProactivity(): Promise<ProactivityStatus> {
  return getJson('/control-plane/proactivity', 'Falha ao carregar proatividade.');
}

export function configureProactivity(patch: {
  enabled?: boolean;
  min_interval_minutes?: number;
  quiet_hours_start?: number;
  quiet_hours_end?: number;
}): Promise<ProactivityPreferences> {
  return sendJson('/control-plane/proactivity/configure', 'POST', patch, 'Falha ao salvar proatividade.');
}

export function snoozeProactivity(minutes: number): Promise<{ snoozed_until: string }> {
  return sendJson(
    '/control-plane/proactivity/snooze',
    'POST',
    { minutes },
    'Falha ao silenciar proatividade.'
  );
}

export interface ProactiveCandidate {
  id: string;
  userId: string;
  title: string;
  body: string;
  dueAt?: string;
  createdAt: string;
  sentAt?: string;
}

export function fetchProactivityQueue(): Promise<{
  candidates: ProactiveCandidate[];
  preview: {
    preferences: ProactivityPreferences;
    pending: number;
  };
}> {
  return getJson('/control-plane/proactivity/queue', 'Falha ao carregar fila proativa.');
}

export function queueProactiveCandidate(input: {
  title: string;
  body?: string;
  due_at?: string;
}): Promise<{ candidate: ProactiveCandidate }> {
  return sendJson('/control-plane/proactivity/queue', 'POST', input, 'Falha ao enfileirar sugestão.');
}

export function tickProactivity(): Promise<Record<string, unknown>> {
  return sendJson('/control-plane/proactivity/tick', 'POST', {}, 'Falha ao executar ciclo proativo.');
}

export interface MemorySummary {
  sessionId: string;
  userId: string;
  summary: string;
  turnCount: number;
  updatedAt: string;
}

export function fetchMemorySummaries(limit = 20): Promise<{
  summaries: MemorySummary[];
}> {
  return getJson(
    `/control-plane/memory/summaries?limit=${encodeURIComponent(String(limit))}`,
    'Falha ao carregar memórias.'
  );
}

export function summarizeSession(input: {
  session_id: string;
  turns?: Array<{ role: 'user' | 'assistant'; content: string }>;
  force?: boolean;
}): Promise<{ summary: Record<string, unknown> }> {
  return sendJson('/control-plane/memory/summarize', 'POST', input, 'Falha ao resumir sessão.');
}

export function fetchMetricsSummary(): Promise<MetricsSummary> {
  return getJson('/control-plane/metrics/summary', 'Falha ao carregar métricas.');
}

export function fetchMetricsTrace(limit = 20): Promise<{ trace: Array<Record<string, unknown>> }> {
  return getJson(
    `/control-plane/metrics/trace?limit=${encodeURIComponent(String(limit))}`,
    'Falha ao carregar trace.'
  );
}

export interface CommandHelpGroup {
  group: string;
  commands: Array<{
    id: string;
    title: string;
    description: string;
    examples: string[];
    universal: boolean;
  }>;
}

export function fetchCommandHelp(): Promise<{ groups: CommandHelpGroup[] }> {
  return getJson('/control-plane/commands/help', 'Falha ao carregar ajuda de comandos.');
}

export function invokeControlPlaneCapability(input: {
  capability_id: string;
  input?: unknown;
  session_id?: string;
  source?: 'voice' | 'chat' | 'ui' | 'agent' | 'api' | 'workflow' | 'system';
  approval_id?: string;
}): Promise<Record<string, unknown>> {
  return sendJson(
    '/control-plane/invoke',
    'POST',
    { ...input, source: input.source || 'ui' },
    'Falha ao invocar capacidade.'
  );
}

export interface AutonomyOverrideItem {
  capabilityId: string;
  override: 'autonomous' | 'ask_approval';
}

export interface AutonomyRecommendation extends AutonomyOverrideItem {
  executions: number;
  failures: number;
  failureRate: number;
  current: 'autonomous' | 'ask_approval';
  recommended: 'autonomous' | 'ask_approval';
  reason: string;
}

export function fetchAutonomy(): Promise<{
  overrides: AutonomyOverrideItem[];
  recommendations: AutonomyRecommendation[];
}> {
  return getJson('/control-plane/autonomy', 'Falha ao carregar autonomia.');
}

export function setAutonomyOverride(
  capabilityId: string,
  override: 'autonomous' | 'ask_approval'
): Promise<{ capability_id: string; override: 'autonomous' | 'ask_approval' }> {
  return sendJson(
    '/control-plane/autonomy',
    'POST',
    { capability_id: capabilityId, override },
    'Falha ao salvar autonomia.'
  );
}

export interface McpInfo {
  protocolVersion: string;
  server: string;
  tools: number;
  endpoint: string;
}

export function fetchMcpInfo(): Promise<McpInfo> {
  return getJson('/control-plane/mcp', 'Falha ao carregar informações do MCP.');
}

export function callMcp(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return sendJson('/control-plane/mcp', 'POST', payload, 'Falha ao chamar o MCP.');
}

export function fetchMetricsLoops(): Promise<{ loops: Array<Record<string, unknown>> }> {
  return getJson('/control-plane/metrics/loops', 'Falha ao detectar loops.');
}

export function fetchMetricsExport(limit = 200): Promise<MetricsExport> {
  return getJson(
    `/control-plane/metrics/export?limit=${encodeURIComponent(String(limit))}`,
    'Falha ao exportar métricas.'
  );
}

export function fetchMetricsCost(): Promise<CostSummary> {
  return getJson('/control-plane/metrics/cost', 'Falha ao carregar custos.');
}

export function fetchUndoEntries(limit = 20): Promise<{ entries: UndoEntry[] }> {
  return getJson(
    `/control-plane/undo?limit=${encodeURIComponent(String(limit))}`,
    'Falha ao listar undo.'
  );
}

export function undoLatest(): Promise<Record<string, unknown>> {
  return sendJson('/control-plane/undo/latest', 'POST', {}, 'Falha ao desfazer última ação.');
}

export function executeUndo(id: string): Promise<Record<string, unknown>> {
  return sendJson(
    `/control-plane/undo/${encodeURIComponent(id)}`,
    'POST',
    {},
    'Falha ao executar undo.'
  );
}

export function fetchControlPlaneApprovals(status: 'pending' | 'all' = 'pending'): Promise<{
  approvals: ApprovalItem[];
}> {
  return getJson(
    `/control-plane/approvals?status=${encodeURIComponent(status)}`,
    'Falha ao carregar aprovações.'
  );
}

export function decideControlPlaneApproval(
  id: string,
  action: 'approve' | 'reject',
  reason?: string
): Promise<Record<string, unknown>> {
  return sendJson(
    `/control-plane/approvals/${encodeURIComponent(id)}/decide`,
    'POST',
    { action, reason },
    'Falha ao decidir aprovação.'
  );
}

// ==================== PLAYBOOKS & AUTOMAÇÕES ====================

export interface PlaybookSpec {
  id: string;
  namePt: string;
  domain: string;
  methodologyPt: string;
  tools: string[];
  validationCriteriaPt: string;
  autoWebFallback: boolean;
}

export function fetchAssistantPlaybooks(): Promise<{ playbooks: PlaybookSpec[] }> {
  return getJson('/assistant/playbooks', 'Falha ao carregar playbooks.');
}

export interface AutomationItem {
  id: string;
  status: string;
  trigger_type: string;
  rule_text: string | null;
  user_id: string;
  last_run_at?: string | null;
  decided_at?: string | null;
}

export interface AutomationRun {
  id: string;
  automation_id: string;
  rule_text?: string | null;
  fired_at: string;
  status: string;
  action_kind: string;
  summary_pt?: string | null;
  outbox_id?: string | null;
}

export function fetchAutomations(): Promise<{ automations: AutomationItem[] }> {
  return getJson('/assistant/automations', 'Falha ao carregar automações.');
}

export function fetchAutomationRuns(): Promise<{ runs: AutomationRun[] }> {
  return getJson('/assistant/automations/runs', 'Falha ao carregar execuções.');
}

export function runAutomation(id: string): Promise<Record<string, unknown>> {
  return sendJson(
    `/assistant/automations/${encodeURIComponent(id)}/run`,
    'POST',
    {},
    'Falha ao executar automação.'
  );
}

export type AutomationDecision = 'approve' | 'reject';

export function decideAutomation(input: {
  id: string;
  decision: AutomationDecision;
  triggerType?: string;
  actionPt?: string;
}): Promise<{ id: string; status: string; messagePt?: string }> {
  return sendJson(
    '/assistant/automations/decide',
    'POST',
    {
      id: input.id,
      decision: input.decision,
      rule: {
        triggerType: input.triggerType || 'cron',
        actionPt: input.actionPt || '',
      },
    },
    'Falha ao registrar automação.'
  );
}

export type AutomationOutboxStatus = 'delivered' | 'acked' | 'failed';

export interface AutomationOutboxItem {
  id: string;
  userId: string;
  automationId: string;
  actionKind: string;
  payload: Record<string, unknown> | null;
  status: AutomationOutboxStatus | 'pending';
  createdAt: string;
  updatedAt: string;
}

export function fetchAutomationOutbox(limit = 20): Promise<{ actions: AutomationOutboxItem[] }> {
  return getJson(
    `/assistant/automations/outbox?limit=${encodeURIComponent(String(limit))}`,
    'Falha ao carregar a outbox de automações.'
  );
}

export function ackAutomationOutboxItem(
  id: string,
  status: AutomationOutboxStatus
): Promise<{ id: string; status: string }> {
  return sendJson(
    `/assistant/automations/outbox/${encodeURIComponent(id)}/ack`,
    'POST',
    { status },
    'Falha ao confirmar ação da outbox.'
  );
}

// ==================== OFFLINE BRAIN ====================

export interface OfflineQueueItem {
  id: string;
  user_id: string;
  entity_type: 'nota' | 'tarefa' | 'lembrete' | 'memoria';
  payload_json: string;
  payload_sha256: string;
  status: 'pending' | 'synced';
  created_at: string;
  synced_at: string | null;
}

export function fetchOfflineBrainQueue(): Promise<{ items: OfflineQueueItem[] }> {
  return getJson('/offline-brain/queue', 'Falha ao carregar fila offline.');
}

export function enqueueOfflineAction(
  entityType: string,
  payload: Record<string, unknown>
): Promise<{ item: OfflineQueueItem }> {
  return sendJson(
    '/offline-brain/queue',
    'POST',
    { entityType, payload },
    'Falha ao enfileirar ação offline.'
  );
}

export function syncOfflineBrain(ids: string[]): Promise<{ syncedCount: number }> {
  return sendJson('/offline-brain/sync', 'POST', { ids }, 'Falha ao sincronizar fila offline.');
}

export function queryOfflineBrain(question: string): Promise<{
  hit: { answer: string; sourceLabel: string; [key: string]: unknown } | null;
}> {
  return sendJson('/offline-brain/query', 'POST', { question }, 'Falha ao consultar cache offline.');
}

export function cacheOfflineBrain(input: {
  question: string;
  answer: string;
  sourceLabel?: string;
}): Promise<{ stored: boolean }> {
  return sendJson('/offline-brain/cache', 'POST', input, 'Falha ao gravar cache offline.');
}

// ==================== DOMÍNIOS & MAESTRO ====================

export interface DomainCard {
  source: string;
  timestamp: string;
  summary: string;
  items: Array<{ label: string; value: string; delta?: string; url?: string }>;
  disclaimer?: string;
}

export function fetchSelicSnapshot(): Promise<DomainCard> {
  return getJson('/domains/economy/selic', 'Falha ao consultar Selic.');
}

export function searchScience(query: string): Promise<DomainCard> {
  return getJson(
    `/domains/science/search?q=${encodeURIComponent(query)}`,
    'Falha ao consultar OpenAlex.'
  );
}

export function fetchHealthProduct(barcode: string): Promise<DomainCard> {
  return getJson(
    `/domains/health/product/${encodeURIComponent(barcode)}`,
    'Falha ao consultar o produto.'
  );
}

export function routeMaestroCommand(prompt: string): Promise<Record<string, unknown>> {
  return sendJson('/maestro/route', 'POST', { prompt }, 'Falha ao rotear comando.');
}

// ==================== CONECTORES & SISTEMA ====================

export function callHomeAssistant(input: {
  baseUrl: string;
  token: string;
  domain: string;
  service: string;
  entityId: string;
}): Promise<Record<string, unknown>> {
  return sendJson(
    '/assistant/connectors/home-assistant',
    'POST',
    input,
    'Falha ao chamar Home Assistant.'
  );
}

export function searchYouTube(
  query: string,
  apiKey?: string
): Promise<{ card: DomainCard }> {
  return sendJson(
    '/assistant/connectors/youtube-search',
    'POST',
    { query, apiKey },
    'Falha na busca do YouTube.'
  );
}

export function fetchMetaSupport(type: 'pessoal' | 'profissional' | 'pagina'): Promise<
  Record<string, unknown>
> {
  return getJson(
    `/assistant/meta/support?type=${encodeURIComponent(type)}`,
    'Falha ao consultar suporte Meta.'
  );
}

export function checkAllowedApp(app: string): Promise<Record<string, unknown>> {
  return sendJson('/assistant/system/app-check', 'POST', { app }, 'Falha ao validar aplicativo.');
}

export function clampSystemVolume(volume: number): Promise<{ volume: number }> {
  return sendJson('/assistant/system/volume-clamp', 'POST', { volume }, 'Falha ao ajustar volume.');
}

export function searchWinget(q: string): Promise<{ results: Array<Record<string, unknown>> }> {
  return getJson(
    `/assistant/system/winget-search?q=${encodeURIComponent(q)}`,
    'Falha ao buscar pacotes winget.'
  );
}

export function validateWinget(packageId: string): Promise<Record<string, unknown>> {
  return sendJson(
    '/assistant/system/winget-validate',
    'POST',
    { packageId },
    'Falha ao validar pacote winget.'
  );
}

export function fetchLockCommand(): Promise<Record<string, unknown>> {
  return getJson('/assistant/system/lock-command', 'Falha ao obter comando de bloqueio.');
}

export function fetchSystemDiagnostics(): Promise<{ report: Record<string, unknown> }> {
  return getJson('/assistant/system/diagnostics', 'Falha ao executar diagnóstico.');
}

// ==================== VOZ & MODELO LOCAL ====================

export interface LocalVoiceModel {
  id: string;
  engine: string;
  labelPt: string;
  filename: string;
  expectedSha256: string;
  sizeHintMb: number;
}

export function fetchLocalVoiceModels(): Promise<{
  manifest: LocalVoiceModel[];
  piperConfigured: boolean;
}> {
  return getJson('/voice/local-models', 'Falha ao carregar modelos de voz locais.');
}

export function splitTtsSentences(text: string): Promise<{ sentences: string[] }> {
  return sendJson('/voice/tts/sentences', 'POST', { text }, 'Falha ao dividir texto em sentenças.');
}

export function provisionCalmonIaLocal(input?: {
  ollama_url?: string;
  base_model?: string;
}): Promise<Record<string, unknown>> {
  return sendJson(
    '/models/calmon-ia/provision',
    'POST',
    input || {},
    'Falha ao provisionar o Calmon IA local.'
  );
}

// ==================== CÉREBRO (OPERACIONAL) ====================

export interface BrainHealth {
  status: string;
  brain_mode: string;
  database_engine: string;
  journal_mode: string;
  sqlite_integrity: string;
  db_size_bytes: number;
  active_workspace: string;
  gemini_configured: boolean;
  uptime_seconds: number;
  timestamp: string;
}

export function fetchBrainHealth(): Promise<BrainHealth> {
  return getJson('/brain/health', 'Falha ao consultar a saúde do Cérebro.');
}

export function fetchBrainBackups(): Promise<{
  backups_dir: string;
  backups: Array<Record<string, unknown>>;
}> {
  return getJson('/brain/backups', 'Falha ao listar backups do Cérebro.');
}

export function patchBrainIdentity(input: {
  name?: string;
  assistant_name?: string;
}): Promise<{ identity: Record<string, unknown> }> {
  return sendJson('/brain/identity', 'PATCH', input, 'Falha ao atualizar identidade do Cérebro.');
}

export function fetchBrainSchedulerStatus(): Promise<{ daemon: Record<string, unknown> }> {
  return getJson('/brain/scheduler/status', 'Falha ao consultar o agendador do Cérebro.');
}

export function createBrainBackup(): Promise<{
  backup: Record<string, unknown>;
  backups: Array<Record<string, unknown>>;
  message: string;
}> {
  return sendJson('/brain/backup', 'POST', {}, 'Falha ao criar backup do Cérebro.');
}

export function tickBrainScheduler(): Promise<Record<string, unknown>> {
  return sendJson('/brain/scheduler/tick', 'POST', {}, 'Falha ao executar o ciclo do agendador.');
}

export function postBrainChannelWebhook(
  provider: string,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return sendJson(
    `/brain/channels/webhook/${encodeURIComponent(provider)}`,
    'POST',
    payload,
    'Falha ao enviar webhook do canal.'
  );
}

export function fetchWorkspaceSymbols(input?: {
  project_path?: string;
  max_files?: number;
}): Promise<Record<string, unknown>> {
  return sendJson('/workspace/symbols', 'POST', input || {}, 'Falha ao indexar símbolos.');
}
