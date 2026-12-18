/** Agentes do backend (catálogo usado pelo Diretório, Skills e Agentes & API). */
import { apiJson } from './api';

export type AgentRoutingPolicy = 'auto_hybrid' | 'local_only' | 'online_only';
export type AgentAutonomyLevel = 'read_only' | 'ask_approval' | 'autonomous';

export interface AgentMascot {
  id?: string;
  color?: string;
  accessory?: string;
  mood?: string;
}

/**
 * Item de `GET /agents` (`AgentServerRecord` do backend). A maioria dos
 * campos é opcional para a UI tolerar registros parciais de pacotes antigos.
 */
export interface AgentSummary {
  role: string;
  name?: string;
  proper_name?: string;
  handle?: string;
  status?: string;
  category?: string;
  mission?: string;
  description?: string;
  allowed_tools?: string[];
  is_read_only?: boolean;
  preferred_model?: string;
  routing_policy?: AgentRoutingPolicy;
  autonomy_level?: AgentAutonomyLevel;
  strict_focus?: boolean;
  strict_topic?: string;
  is_custom?: boolean;
  template_id?: string;
  installed_skills?: string[];
  version?: number;
  updated_at?: string;
  mascot?: AgentMascot;
}

export const fetchAgents = (): Promise<AgentSummary[]> => apiJson<AgentSummary[]>('/agents');

/**
 * Estado de cota do usuário exibido no painel do diretório
 * (`GET /usage/quotas`): limite e consumo do dia/mês.
 */
export interface UsageQuotaSnapshot {
  quota?: {
    daily_request_limit?: number;
    monthly_cost_limit_usd?: number;
    max_tokens_per_request?: number;
    enforcement_mode?: string;
  };
  usage?: {
    requests_today?: number;
    tokens_today?: number;
    cost_month_usd?: number;
    requests_month?: number;
  };
}

export const fetchUsageQuota = (): Promise<UsageQuotaSnapshot> =>
  apiJson<UsageQuotaSnapshot>('/usage/quotas');
