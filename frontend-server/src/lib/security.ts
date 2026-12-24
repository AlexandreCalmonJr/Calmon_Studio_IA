/** Contratos de segurança/cofre usados pela aba Segurança & Chaves. */
import { apiJson } from './api';

export interface CyberShieldStatus {
  status?: string;
  network_isolated?: boolean;
  pii_shield_enabled?: boolean;
  kill_switch_active?: boolean;
}

export interface SentinelState {
  vault_locked?: boolean;
  kill_switch_active?: boolean;
  pii_shield_enabled?: boolean;
  quarantined_agents?: string[];
  incidents?: unknown[];
}

export interface LocalSecurityState {
  enabled?: boolean;
  method?: string;
  hasCredential?: boolean;
  hasPasswordFallback?: boolean;
}

export const fetchCyberShieldStatus = (): Promise<CyberShieldStatus> =>
  apiJson<CyberShieldStatus>('/security/cyber-shield-status');

export const fetchSentinelState = (): Promise<SentinelState> =>
  apiJson<SentinelState>('/security/sentinel');

export const fetchLocalSecurity = (): Promise<LocalSecurityState> =>
  apiJson<LocalSecurityState>('/auth/local-security');

// --- Matriz de permissões por agente (uso do computador & workspace) ---
export type PermissionMode = 'read_only' | 'ask_approval' | 'autonomous' | 'blocked';
export type PermissionAction =
  | 'read'
  | 'create'
  | 'modify_diff'
  | 'run_terminal'
  | 'network'
  | 'integrations';

export interface AgentPermissionRule {
  agent_role: string;
  agent_name?: string;
  proper_name?: string;
  mode: PermissionMode;
  folder_scope: string;
  capabilities: Partial<Record<PermissionAction, boolean>>;
  updated_at?: string;
}

export interface PermissionsMatrixResponse {
  rules: AgentPermissionRule[];
  vault_locked?: boolean;
}

export const fetchPermissionsMatrix = (): Promise<PermissionsMatrixResponse> =>
  apiJson<PermissionsMatrixResponse>('/security/permissions-matrix');

/** Atualiza a política de um agente (admin; o backend registra na auditoria). */
export const updateAgentPermissionRule = (
  agentRole: string,
  input: {
    mode: PermissionMode;
    folder_scope: string;
    capabilities: Partial<Record<PermissionAction, boolean>>;
  }
): Promise<AgentPermissionRule> =>
  apiJson<AgentPermissionRule>(
    `/security/permissions-matrix/${encodeURIComponent(agentRole)}`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    }
  );

/** Alterna o isolamento de rede (admin). O backend lê o campo `isolated`. */
export const setNetworkIsolation = (isolated: boolean): Promise<unknown> =>
  apiJson('/security/network-isolation', {
    method: 'POST',
    body: JSON.stringify({ isolated }),
  });

/** Define a senha/PIN da segurança local (admin). */
export const setupLocalPassword = (
  password: string
): Promise<{ status: string; method?: string }> =>
  apiJson('/auth/local-security/setup', {
    method: 'POST',
    body: JSON.stringify({ method: 'password', password }),
  });

/** Desativa a segurança local (admin). */
export const disableLocalSecurity = (): Promise<{ status: string }> =>
  apiJson('/auth/local-security/setup', {
    method: 'POST',
    body: JSON.stringify({ method: 'none' }),
  });

/** Trava/destrava o cofre de segredos; destravar exige o PIN do cofre (admin). */
export const updateSentinelVault = (
  action: 'lock_vault' | 'unlock_vault',
  pin?: string
): Promise<SentinelState> =>
  apiJson<SentinelState>('/security/sentinel/vault', {
    method: 'POST',
    body: JSON.stringify(pin ? { action, pin } : { action }),
  });
