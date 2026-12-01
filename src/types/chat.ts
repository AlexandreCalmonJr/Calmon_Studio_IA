export interface HybridSourceItem {
  title: string;
  url: string;
}

export interface AgentMascotMeta {
  id: string;
  color: string;
  accessory: string;
  mood?: string;
}

export interface ChatMediaAsset {
  kind: 'image' | 'video' | 'spreadsheet';
  id: string;
  title: string;
  url: string;
  secondary_url?: string;
  status?: 'running' | 'completed' | 'failed';
  status_url?: string;
  mime_type: string;
  model_used?: string;
}

export interface TaskStateResponse {
  task_id: string;
  session_id: string;
  user_prompt: string;
  project_id?: string;
  classified_intent?: string;
  plan_steps: string[];
  selected_agents: string[];
  policy_verified: boolean;
  policy_violations: string[];
  approval_required: boolean;
  approval_id?: string;
  agent_outputs?: any[];
  final_summary?: string;
  is_completed: boolean;
  error?: string | null;
  execution_mode?: 'LOCAL' | 'ONLINE';
  provider?: 'ollama' | 'gemini' | string;
  model_used?: string;
  requested_model?: string;
  model_source?: string;
  fallback_occurred?: boolean;
  skills_used?: Array<{
    id: string;
    name: string;
    domain?: string;
    allowed_tools?: string[];
  }>;
  latency_ms?: number;
  reasoning?: string;
  routing_note?: string;
  sources?: HybridSourceItem[];
  agent_meta?: {
    role: string;
    name: string;
    proper_name: string;
    handle: string;
    mascot?: AgentMascotMeta;
  };
  orchestration_mode?: string;
  artifact_payload?: {
    id: string;
    kind: 'pptx' | 'pdf' | 'png';
    title: string;
    subtitle: string;
    author: string;
    created_at: string;
    slides?: Array<{
      title: string;
      subtitle?: string;
      bullets: string[];
      speakerNotes?: string;
      accent?: string;
    }>;
    sections?: Array<{
      heading: string;
      body: string;
      highlights?: string[];
    }>;
    svg_markup?: string;
    palette?: string[];
    model_used: string;
  } | null;
  media_assets?: ChatMediaAsset[];
}

export interface ChatAttachmentItem {
  name: string;
  mimeType: string;
  kind: 'image' | 'pdf' | 'text';
  sizeBytes?: number;
  dataBase64?: string;
  textContent?: string;
  previewUrl?: string;
}

export interface MessageTelemetry {
  model: string;
  provider?: string;
  ttft_ms: number;
  latency_ms: number;
  tokens_per_sec: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface MessageCitation {
  index: number;
  doc_id: string;
  title: string;
  source_type: string;
  excerpt: string;
  score?: number;
}

export interface ChatSessionSettings {
  thinking_level?: 'AUTO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';
  system_prompt_override?: string;
  memory_scope?: 'auto' | 'project_only' | 'off';
}

export interface ChatFolderItem {
  id: string;
  owner_user_id?: string;
  name: string;
  color: string;
  position: number;
  created_at?: string;
  updated_at?: string;
}

export interface StudioProjectDocumentItem {
  id: string;
  project_id: string;
  title: string;
  source_type: string;
  content: string;
  size_bytes: number;
  chunk_count?: number;
  embedding_model?: string;
  created_at: string;
}

export interface StudioProjectItem {
  id: string;
  name: string;
  description: string;
  system_instructions: string;
  default_model: string;
  default_agent_role: string;
  color: string;
  document_count?: number;
  documents?: StudioProjectDocumentItem[];
  created_at?: string;
  updated_at?: string;
}

export interface PromptTemplateItem {
  id: string;
  title: string;
  category: string;
  description: string;
  content: string;
  variables: string[];
  tags: string[];
  version: number;
  usage_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface PromptVersionItem {
  id: string;
  prompt_id: string;
  version_number: number;
  content: string;
  variables: string[];
  change_note: string;
  created_at: string;
}

export interface ArtifactVersionItem {
  id: string;
  artifact_id: string;
  session_id: string;
  version_number: number;
  title: string;
  kind: string;
  language: string;
  content: string;
  edit_note: string;
  created_at: string;
}

export interface ChatPreflightStatus {
  ready: boolean;
  gemini_configured: boolean;
  ollama_connected: boolean;
  external_providers_count: number;
  default_model: string;
  guidance: string;
}

export interface CompareModelSideResult {
  requested_model: string;
  model_used: string;
  provider: string;
  execution_mode: 'LOCAL' | 'ONLINE';
  text: string;
  reasoning: string;
  telemetry: MessageTelemetry | null;
  error: string | null;
}

export interface ChatSessionItem {
  session_id: string;
  title: string;
  first_prompt?: string;
  task_count: number;
  message_count?: number;
  last_activity: string;
  first_intent?: string;
  pinned?: boolean;
  folder_id?: string | null;
  studio_project_id?: string | null;
  settings?: ChatSessionSettings;
}

export interface ChatMessage {
  id?: string;
  sender: 'user' | 'jarvis';
  text: string;
  taskData?: TaskStateResponse;
  timestamp: string;
  statusMessage?: string;
  parentMessageId?: string | null;
  branchIndex?: number;
  branchCount?: number;
  siblingIds?: string[];
  attachments?: ChatAttachmentItem[];
  telemetry?: MessageTelemetry | null;
  citations?: MessageCitation[];
}

export interface ProviderDiagnosticItem {
  id: string;
  name: string;
  kind: 'cloud' | 'local' | 'vault';
  status: 'ok' | 'degraded' | 'offline' | 'unconfigured';
  model: string;
  latency_ms: number | null;
  detail: string;
}

export interface ProviderDiagnosticsReport {
  checked_at: string;
  active_default_model: string;
  providers: ProviderDiagnosticItem[];
}

export interface UserQuotaConfigItem {
  owner_user_id: string;
  daily_request_limit: number;
  monthly_cost_limit_usd: number;
  max_tokens_per_request: number;
  enforcement_mode: 'enforce' | 'warn_only';
  updated_at: string;
}

export interface UserQuotaUsageSnapshotItem {
  requests_today: number;
  tokens_today: number;
  cost_month_usd: number;
  requests_month: number;
}

export interface UserQuotaEvaluationItem {
  allowed: boolean;
  warning: boolean;
  reason: string | null;
  requests_remaining: number;
  cost_remaining_usd: number;
  requests_percent: number;
  cost_percent: number;
}

export interface PostgresReadinessItem {
  configured: boolean;
  active_engine: 'sqlite_wal' | 'postgresql_pgvector';
  schema_version: string;
  tables_defined: number;
  pg_driver_installed: boolean;
  recommendation: string;
}

export interface UserQuotaSnapshotPayload {
  quota: UserQuotaConfigItem;
  usage: UserQuotaUsageSnapshotItem;
  evaluation: UserQuotaEvaluationItem;
  postgres: PostgresReadinessItem;
  team_quotas?: Array<
    UserQuotaConfigItem & {
      usage: UserQuotaUsageSnapshotItem;
      evaluation: UserQuotaEvaluationItem;
    }
  >;
}

export interface PgvectorSchemaPayload {
  version: string;
  sql: string;
  readiness: PostgresReadinessItem;
}

export interface StudioModulePreferenceItem {
  module_id: string;
  open_count: number;
  is_favorite: boolean;
  last_opened_at: string;
}

/** Converte identificadores técnicos (snake_case, kebab-case, UPPER_CASE) em texto legível. */
export const humanizeLabel = (value?: string | null): string => {
  const clean = (value || '').trim();
  if (!clean) return '';
  return clean
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
};
